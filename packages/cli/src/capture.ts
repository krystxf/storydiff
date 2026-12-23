/* oxlint-disable typescript/no-unsafe-type-assertion */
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
// the whole job) the error screen is screenshotted like any other story.

import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { AxeBuilder } from '@axe-core/playwright';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';
import * as Result from 'effect/Result';
import { chromium, errors, type Browser, type Page, type Request } from 'playwright';

import { storyArea, type StoryArea } from './capture/in-page/story-area.ts';
import { snapshotStory } from './capture/in-page/story-snapshot.ts';
import { messageOf } from './errors.ts';
import { listStories, serveStatic, safeId, scriptArgs, themesProblem, type ManifestEntry, type A11yRule, type A11yResults } from './lib.ts';
import { startProgress } from './progress.ts';
import { Failure, runMain, stopSignal, wordsOf } from './runtime.ts';
import { storyFiles } from './story-file.ts';

// A snapshot above this size is skipped: the report embeds every snapshot.
const MAX_SNAPSHOT_BYTES = 3 * 1024 * 1024;

/** Runs inside the story page: whether Storybook says the story finished rendering (its play function included). */
function storyRendered(): boolean {
  const preview = (window as { __STORYBOOK_PREVIEW__?: { currentRender?: { phase?: string } } }).__STORYBOOK_PREVIEW__;
  if (!preview) return document.readyState === 'complete'; // not a Storybook build that has it: the other waits are all there is
  const phase = preview.currentRender?.phase;
  return !!phase && ['completed', 'afterEach', 'finished', 'errored', 'aborted'].includes(phase);
}

/**
 * Runs inside the story page: why Storybook shows one of its own screens instead of the story, or
 * null. The error screen prints a stack trace with the URL of this run, so its screenshot is never
 * the same twice.
 */
function storyFailure(): string | null {
  const shows = (screen: string): boolean => document.body.classList.contains(`sb-show-${screen}`);
  if (shows('nopreview')) return 'Storybook has no preview for the story';
  if (!shows('errordisplay')) return null;
  const message = document.getElementById('error-message')?.textContent?.trim().replaceAll(location.origin, '');
  return `The story threw an error: ${message || '(no message)'}`;
}

// How long a story may take, in ms.
const PAGE_TIMEOUT = 30_000; // its HTML and scripts
const RENDER_TIMEOUT = 15_000; // Storybook's root, and then its word that the story rendered
const NETWORK_TIMEOUT = 30_000; // after that, until nothing was loading for half a second
const LATE_TIMEOUT = 10_000; // after that, for the fonts, and for the files of the snapshot: most are there by now
const POLLING_AFTER = 5_000; // into that wait: from when on requests that only repeat do not count
const POLLS = 3; // a request that was answered this often is a poll
const EXTRA_TIMEOUT = 60_000; // the snapshot, and the accessibility check: a page that hangs there keeps its screenshot
const STORY_TIMEOUT = 360_000; // all of it: more than its parts can take together, for a page that stops answering in between

/** Fails, as `what` it waited for, when the effect takes longer. */
const within = (duration: number, what: string) =>
  Effect.timeoutOrElse({ duration, orElse: () => Effect.fail(new Failure({ message: `Waited ${duration / 1000} seconds for ${what}` })) });

/** One of Playwright's calls. Its messages have colors for a terminal. */
const browserCall = <A>(call: () => Promise<A>) =>
  Effect.tryPromise({ try: call, catch: (cause) => new Failure({ message: stripVTControlCharacters(messageOf(cause)), cause }) });

/** Follows what a page loads from now on. */
function followRequests(page: Page) {
  const open = new Set<Request>();
  const answered = new Map<string, number>();
  let last = Date.now();
  const idOf = (request: Request): string => `${request.method()} ${request.url()} ${request.postData() ?? ''}`;
  /** Whether a request says nothing about the story being ready: one more poll, or a stream of events, which never ends. */
  const isRepeated = (request: Request): boolean => request.resourceType() === 'eventsource' || (answered.get(idOf(request)) ?? 0) >= POLLS;
  const onRequest = (request: Request): void => {
    open.add(request);
    if (!isRepeated(request)) last = Date.now();
  };
  const onEnd = (request: Request): void => {
    if (!open.delete(request)) return; // of the story before
    if (!isRepeated(request)) last = Date.now();
    answered.set(idOf(request), (answered.get(idOf(request)) ?? 0) + 1);
  };
  page.on('request', onRequest).on('requestfinished', onEnd).on('requestfailed', onEnd);
  return {
    pending: () => [...open].find((request) => !isRepeated(request)),
    isQuiet: () => ![...open].some((request) => !isRepeated(request)) && Date.now() - last > 500,
    stop: () => void page.off('request', onRequest).off('requestfinished', onEnd).off('requestfailed', onEnd),
  };
}

/** Wait for `ready`, and name what was waited for when it takes too long (Playwright's own message is about its call). */
const waitFor = (what: string, ms: number, ready: () => Promise<unknown>) =>
  Effect.mapError(browserCall(ready), (e) =>
    e.cause instanceof errors.TimeoutError ? new Failure({ message: `Waited ${ms / 1000} seconds for ${what}`, cause: e.cause }) : e,
  );

/**
 * Wait until the story has loaded. A quiet network is the sign of that, but a story that polls never
 * has one: after a while requests that only repeat do not count. Gives what was still loading when
 * the time was over, or null.
 */
const loaded = (page: Page, requests: ReturnType<typeof followRequests>) => {
  const quiet = browserCall(() => page.waitForLoadState('networkidle', { timeout: NETWORK_TIMEOUT })).pipe(
    Effect.as(null),
    Effect.orElseSucceed(() => requests.pending()?.url() ?? 'one request after the other'),
  );
  const quietButForPolls = Effect.gen(function* () {
    yield* Effect.sleep(POLLING_AFTER);
    while (!requests.isQuiet()) yield* Effect.sleep(50);
    return null;
  });
  return Effect.raceFirst(quiet, quietButForPolls);
};

/** Open a story and wait until it stands still. Gives what it was still loading when that took too long, or null. */
const settle = Effect.fnUntraced(function* (page: Page, url: string) {
  const requests = yield* Effect.acquireRelease(
    Effect.sync(() => followRequests(page)),
    ({ stop }) => Effect.sync(stop),
  );
  yield* waitFor("the story's page", PAGE_TIMEOUT, () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_TIMEOUT }));
  yield* waitFor("Storybook's root element (#storybook-root)", RENDER_TIMEOUT, () =>
    page.waitForSelector('#storybook-root', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Storybook's own signal, where the build has it; a story that never gives it is captured as it is.
  const rendered = Effect.isSuccess(browserCall(() => page.waitForFunction(storyRendered, undefined, { timeout: RENDER_TIMEOUT })));
  const isRendered = yield* rendered;
  let loading = yield* loaded(page, requests);
  // What comes next has no limit of its own, and a page in an endless loop never answers it.
  yield* waitFor("the story's page to answer", RENDER_TIMEOUT, () =>
    page.waitForSelector('html', { state: 'attached', timeout: RENDER_TIMEOUT }),
  );
  // Kill animations/transitions and the blinking caret for stable pixels.
  yield* browserCall(() =>
    page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none!important;transition:none!important;animation-duration:0s!important;caret-color:transparent!important}',
    }),
  );
  // Again: what loaded in between can have rendered the story anew.
  if (isRendered) yield* rendered;
  // Never ready while an image is loading, and the screenshot waits for them too: give up on what does not come.
  const timeout = loading ? LATE_TIMEOUT : NETWORK_TIMEOUT;
  const fonts = browserCall(() => page.waitForFunction(() => document.fonts.ready.then(() => true), undefined, { timeout }));
  if (!(yield* Effect.isSuccess(fonts))) {
    loading ??= requests.pending()?.url() ?? 'its fonts'; // before the stop, which ends the request
    yield* Effect.ignore(browserCall(() => page.evaluate(() => window.stop())));
  }
  yield* Effect.sleep(150);
  return loading;
}, Effect.scoped);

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
    }));
  return { violations: slim(results.violations), incomplete: slim(results.incomplete) };
}

/** The root of the story and what it draws outside it (a dialog, a popover, a toast, a child that sticks out). */
async function screenshot(page: Page, { area }: StoryArea): Promise<Buffer> {
  if (area && area.width >= 1 && area.height >= 1) return page.screenshot({ animations: 'disabled', fullPage: true, clip: area });
  const root = await page.$('#storybook-root');
  const box = root && (await root.boundingBox());
  if (root && box && box.width > 1 && box.height > 1) return root.screenshot({ animations: 'disabled' });
  return page.screenshot({ animations: 'disabled', fullPage: true });
}

/** Less than the CLI waits for this process before it kills it. */
const CLOSE_TIMEOUT = '4 seconds';

/** The browser, until the scope closes. */
const openBrowser = Effect.gen(function* () {
  // The scope has it before it runs: a browser that is only starting has a temporary profile already, which its
  // close() removes. Ctrl+C is ours: Playwright would close the browser, and each story that is left would fail.
  const launching = yield* Effect.acquireRelease(
    Effect.sync(() => ({ browser: chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }) })),
    ({ browser }) => browserCall(async () => (await browser).close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore),
  );
  return yield* browserCall(() => launching.browser);
});

const VIEWPORT = { width: 1280, height: 900 };

/**
 * A page in a browser profile of its own, until the scope closes: a story must not see what an earlier one saved
 * (localStorage, cookies, IndexedDB…), nor get a page that froze or crashed. Chromium also lays text out a little
 * differently in a page that had a screenshot beyond the window.
 */
const openPage = Effect.fnUntraced(function* (browser: Browser) {
  const context = yield* Effect.acquireRelease(
    browserCall(() => browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, reducedMotion: 'reduce' })),
    // Not when the run is stopped: the browser closes then, with all its pages.
    (opened) => (stopSignal() ? Effect.void : browserCall(() => opened.close()).pipe(Effect.timeout(CLOSE_TIMEOUT), Effect.ignore)),
    { interruptible: true }, // or the story's time limit could not end it
  );
  return yield* browserCall(() => context.newPage());
});

const USAGE = 'Usage: capture.ts --static <dir> --out <dir> [--themes light,dark]';

const captureStories = Effect.gen(function* () {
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
  const { static: staticDir, out: outDir } = args;
  const themes = args.themes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const isA11yOn = !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false';
  const isErrorScreenFailure = Boolean(args['story-errors']);
  if (!staticDir || !outDir) return yield* new Failure({ message: USAGE });
  const themeProblem = themesProblem(args.themes);
  if (themeProblem) return yield* new Failure({ message: `capture.ts: ${themeProblem}` });

  const fs = yield* FileSystem;
  yield* fs.makeDirectory(outDir, { recursive: true });
  const stories = yield* listStories(staticDir);
  const files = yield* storyFiles(yield* listStories(staticDir, ''), args.checkout);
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
    const failure = isErrorScreenFailure && (yield* browserCall(() => page.evaluate(storyFailure)));
    if (failure) return yield* new Failure({ message: failure });

    const outside = yield* browserCall(() => page.evaluate(storyArea));
    const file = `${safeId(story.id)}__${theme}.png`;
    yield* fs.writeFile(path.join(outDir, file), yield* browserCall(() => screenshot(page, outside)));
    const entry: ManifestEntry = { id: story.id, title: story.title, name: story.name, theme, file, storyFile: files.get(story.id) };
    if (loading) {
      entry.unsettled = `captured while it was still loading, after ${NETWORK_TIMEOUT / 1000} seconds: ${loading.replace(origin, '')}`;
      say('!', task, entry.unsettled);
    }
    // The screenshot is what is checked; a snapshot or an accessibility check that fails is only a missing extra.
    const saveSnapshot = Effect.gen(function* () {
      const { snapshot, late } = yield* browserCall(() => page.evaluate(snapshotStory, { ...outside, timeout: LATE_TIMEOUT }));
      if (late.length) say('!', task, `snapshot without what did not load in ${LATE_TIMEOUT / 1000} seconds: ${late.join(', ')}`);
      const json = JSON.stringify(snapshot);
      const size = Buffer.byteLength(json);
      if (size > MAX_SNAPSHOT_BYTES) return say('!', task, `snapshot is ${(size / 1024 / 1024).toFixed(1)} MB (over 3 MB), skipped`);
      const snapshotFile = file.replace(/\.png$/, '.snapshot.json');
      yield* fs.writeFileString(path.join(outDir, snapshotFile), json);
      entry.snapshot = snapshotFile;
    }).pipe(within(EXTRA_TIMEOUT, 'it'));
    yield* Effect.catch(saveSnapshot, (e) => Effect.sync(() => say('!', task, `no snapshot: ${wordsOf(e)}`)));
    if (isA11yOn) {
      const results = yield* Effect.result(browserCall(() => checkA11y(page)).pipe(within(EXTRA_TIMEOUT, 'it')));
      if (Result.isSuccess(results)) entry.a11y = results.success;
      else say('!', task, `accessibility not checked: ${results.failure.message}`);
    }
    return entry;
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
    { concurrency: parseInt(args.concurrency, 10) || 1 },
  );
  progress.clear();
  yield* fs.writeFileString(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const ok = manifest.filter((m) => m.file).length;
  console.log(`captured ${ok}/${tasks.length} screenshots (themes: ${themes.join(', ')})`);
  if (ok < tasks.length) process.exitCode = 1;
});

runMain(captureStories);
