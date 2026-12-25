// Screenshot every Storybook story (per theme) from a built `storybook-static` dir.
//
//   node capture.ts --static <storybook-static> --out <dir> [--themes light,dark] [--concurrency 4] [--no-a11y]
//                   [--story-errors] [--checkout <dir>]
//
// Writes <out>/<storyId>__<theme>.png and <out>/manifest.json.
// --checkout is a folder of the commit that was built (default: this one), where storyFiles() looks for
// the file of each story.
// A story that throws shows Storybook's error screen. With --story-errors (the CLI) it is recorded as
// not captured, with its message; without it (the action, where one story that is not captured fails
// the whole job) the error screen is screenshotted like any other story, without the stack, and the log
// has the message.

import path from 'node:path';

import { AxeBuilder } from '@axe-core/playwright';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Result from 'effect/Result';
import type { Page } from 'playwright';

import { browserCall, openBrowser, openPage, runInPage } from './capture/browser.ts';
import * as areaCode from './capture/in-page/story-area.ts';
import { storyArea, type StoryArea } from './capture/in-page/story-area.ts';
import * as snapshotCode from './capture/in-page/story-snapshot.ts';
import { snapshotStory } from './capture/in-page/story-snapshot.ts';
import { LATE_TIMEOUT, settle } from './capture/settle.ts';
import { serveStatic } from './capture/static-server.ts';
import { listStories, safeId, scriptArgs, themesProblem } from './lib.ts';
import { startProgress } from './progress.ts';
import type { A11yResults, A11yRule, ManifestEntry } from './report.ts';
import { Failure, runMain, wordsOf } from './runtime.ts';
import { storyFiles } from './story-file.ts';

// A snapshot above this size is skipped: the report embeds every snapshot.
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

// How long a story may take, in ms, once it stands still (before that: capture/settle.ts).
const EXTRA_TIMEOUT = 60_000; // the snapshot, and the accessibility check: a page that hangs there keeps its screenshot
const STORY_TIMEOUT = 360_000; // all of it, from its start: more than its parts can take together, for a page that stops answering in between

/** Fails, as `what` it waited for, when the effect takes longer. */
const within = (duration: number, what: string) =>
  Effect.timeoutOrElse({ duration, orElse: () => Effect.fail(new Failure({ message: `Waited ${duration / 1000} seconds for ${what}` })) });

// The same setup as Storybook's a11y addon: the story's body without Storybook's own chrome,
// the `region` rule off (a component rarely has landmarks), violations plus "needs review".
const AXE_EXCLUDE = ['.sb-wrapper', '#storybook-docs', '#storybook-highlights-root'];
const MAX_NODES_PER_RULE = 20;

/** axe's results cut down to what the report shows. */
async function checkA11y(page: Page): Promise<A11yResults> {
  const results = await new AxeBuilder({ page })
    .include('body')
    .exclude(AXE_EXCLUDE)
    .options({ resultTypes: ['violations', 'incomplete'] }) // before disableRules: options() replaces the rules
    .disableRules(['region'])
    .analyze();
  const slim = (rules: typeof results.violations): A11yRule[] =>
    rules.map((r) => ({
      id: r.id,
      impact: r.impact ?? null,
      help: r.help,
      helpUrl: r.helpUrl,
      nodes: r.nodes.slice(0, MAX_NODES_PER_RULE).map((n) => ({
        target: n.target,
        html: n.html.slice(0, 300),
        failureSummary: (n.failureSummary ?? '').slice(0, 600),
      })),
      ...(r.nodes.length > MAX_NODES_PER_RULE && { allTargets: r.nodes.map((n) => n.target) }),
    }));
  return { violations: slim(results.violations), incomplete: slim(results.incomplete) };
}

/**
 * Runs inside the story page: why Storybook shows one of its own screens instead of the story, or
 * null. Takes off the error screen what would make its screenshot differ when the story did not
 * change: the address of this run's server, and the stack, whose files have a new name in each build.
 */
function storyFailure(): string | null {
  const shows = (screen: string): boolean => document.body.classList.contains(`sb-show-${screen}`);
  if (shows('nopreview')) return 'Storybook has no preview for the story';
  if (!shows('errordisplay')) return null;
  // #error-stack is not hidden as a whole: it has the lines after the first of a longer message. The
  // browser puts exactly four spaces before each line of a stack.
  for (const el of document.querySelectorAll('#error-message, #error-stack'))
    el.innerHTML = el.innerHTML.replace(/^ {4}at .*\n?/gm, '').replaceAll(location.origin, '');
  const message = document.getElementById('error-message')?.textContent?.trim();
  return `The story threw an error: ${message || '(no message)'}`;
}

/** The root of the story and what it draws outside it (a dialog, a popover, a toast, a child that sticks out). */
async function screenshot(page: Page, { area }: StoryArea): Promise<Buffer> {
  if (area && area.width >= 1 && area.height >= 1) return page.screenshot({ animations: 'disabled', fullPage: true, clip: area });
  const root = await page.$('#storybook-root');
  const box = root && (await root.boundingBox());
  if (root && box && box.width > 1 && box.height > 1) return root.screenshot({ animations: 'disabled' });
  return page.screenshot({ animations: 'disabled', fullPage: true });
}

const USAGE = 'Usage: capture.ts --static <dir> --out <dir> [--themes light,dark]';

/** What the run was asked for. */
const readOptions = Effect.gen(function* () {
  const args = yield* scriptArgs(
    {
      static: { type: 'string' },
      out: { type: 'string' },
      themes: { type: 'string', default: 'light' },
      'no-a11y': { type: 'boolean' },
      'story-errors': { type: 'boolean' },
      concurrency: { type: 'string', default: '4' },
      checkout: { type: 'string', default: '.' },
    },
    USAGE,
  );
  const { static: staticDir, out: outDir, checkout } = args;
  const themes = args.themes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const isA11yOn = !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false';
  const isErrorScreenFailure = Boolean(args['story-errors']);
  if (!staticDir || !outDir) return yield* new Failure({ message: USAGE });
  const themeProblem = themesProblem(args.themes);
  if (themeProblem) return yield* new Failure({ message: `capture.ts: ${themeProblem}` });
  return { staticDir, outDir, checkout, themes, isA11yOn, isErrorScreenFailure, concurrency: parseInt(args.concurrency, 10) || 1 };
});

const captureStories = Effect.gen(function* () {
  const { staticDir, outDir, checkout, themes, isA11yOn, isErrorScreenFailure, concurrency } = yield* readOptions;
  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const stories = yield* listStories(staticDir);
  const files = yield* storyFiles(yield* listStories(staticDir, ''), checkout);
  const origin = `http://127.0.0.1:${yield* serveStatic(staticDir)}`;
  const browser = yield* openBrowser;
  // Playwright leaves a page unanswered that was being opened when the browser went away.
  const gone = yield* Deferred.make<never, Failure>();
  browser.once('disconnected', () => Deferred.doneUnsafe(gone, Effect.fail(new Failure({ message: 'The browser was closed' }))));

  const tasks = stories.flatMap((story) => themes.map((theme) => ({ story, theme })));
  const progress = yield* startProgress(tasks.length);
  /** Print a line about one story, in place of the progress. */
  const say = (mark: string, { story, theme }: (typeof tasks)[number], line: string): void => {
    progress.clear();
    console.error(`  ${mark} ${story.id} [${theme}]: ${line}`);
  };

  const captureStory = Effect.fnUntraced(function* (task: (typeof tasks)[number]) {
    const { story, theme } = task;
    const page = yield* openPage(browser);
    const loading = yield* settle(page, `${origin}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story&globals=theme:${theme}`);
    const failure = yield* browserCall(() => page.evaluate(storyFailure));
    if (failure && isErrorScreenFailure) return yield* new Failure({ message: failure });
    if (failure) say('!', task, failure);

    // The error screen is the whole page, whatever the story left outside its root when it threw.
    const outside = failure ? { portals: [], area: null } : yield* runInPage(page, areaCode, storyArea, undefined);
    const file = `${safeId(story.id)}__${theme}.png`;
    yield* fs.writeFile(path.join(outDir, file), yield* browserCall(() => screenshot(page, outside)));
    const unsettled = loading && `captured while it was still loading: ${loading.replace(origin, '')}`;
    if (unsettled) say('!', task, unsettled);
    // The screenshot is what is checked; a snapshot or an accessibility check that fails is only a missing extra.
    const saveSnapshot = Effect.gen(function* () {
      if (failure) return undefined; // only the screenshot has the error screen: a snapshot leaves out what is Storybook's own, as axe does
      const { snapshot, late } = yield* runInPage(page, snapshotCode, snapshotStory, { ...outside, timeout: LATE_TIMEOUT });
      if (late.length) say('!', task, `snapshot without what did not load in ${LATE_TIMEOUT / 1000} seconds: ${late.join(', ')}`);
      const json = JSON.stringify(snapshot);
      const size = Buffer.byteLength(json);
      if (size > MAX_SNAPSHOT_BYTES) {
        say('!', task, `snapshot is ${(size / 1024 / 1024).toFixed(1)} MB (over 3 MB), skipped`);
        return undefined;
      }
      const snapshotFile = file.replace(/\.png$/, '.snapshot.json');
      yield* fs.writeFileString(path.join(outDir, snapshotFile), json);
      return snapshotFile;
    }).pipe(within(EXTRA_TIMEOUT, 'it'));
    const savedSnapshot = yield* Effect.catch(saveSnapshot, (e) =>
      Effect.sync(() => {
        say('!', task, `no snapshot: ${wordsOf(e)}`);
        return undefined;
      }),
    );
    let a11y: A11yResults | undefined;
    if (isA11yOn && !failure) {
      const results = yield* Effect.result(browserCall(() => checkA11y(page)).pipe(within(EXTRA_TIMEOUT, 'it')));
      if (Result.isSuccess(results)) a11y = results.success;
      else say('!', task, `accessibility not checked: ${results.failure.message}`);
    }
    const { id, title, name } = story;
    return {
      id,
      title,
      name,
      theme,
      file,
      storyFile: files.get(id),
      ...(failure && { error: failure }),
      ...(unsettled && { unsettled }),
      ...(savedSnapshot && { snapshot: savedSnapshot }),
      ...(a11y && { a11y }),
    } satisfies ManifestEntry;
  }, Effect.scoped);

  const manifest = yield* Effect.forEach(
    tasks,
    (task) =>
      captureStory(task).pipe(
        Effect.raceFirst(Deferred.await(gone)),
        within(STORY_TIMEOUT, 'the story'),
        Effect.catch((e) => {
          const { id, title, name } = task.story;
          const error = wordsOf(e);
          say('✗', task, error);
          return Effect.succeed<ManifestEntry>({ id, title, name, theme: task.theme, file: null, storyFile: files.get(id), error });
        }),
        Effect.tap(() => Effect.sync(progress.step)),
      ),
    { concurrency },
  );
  progress.clear();
  yield* fs.writeFileString(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const ok = manifest.filter((m) => m.file).length;
  console.log(`captured ${ok}/${tasks.length} screenshots (themes: ${themes.join(', ')})`);
  if (ok < tasks.length) process.exitCode = 1;
});

// Nothing tells this process that the CLI was killed with kill -9, only that it has another parent then.
const parent = process.ppid;
setInterval(() => process.ppid === parent || process.kill(process.pid, 'SIGTERM'), 500).unref();
runMain(captureStories);
