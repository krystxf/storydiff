#!/usr/bin/env node
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [branch] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.

import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { FileSystem } from 'effect/FileSystem';
import * as Option from 'effect/Option';
import { isPlatformError } from 'effect/PlatformError';
import { chromium } from 'playwright';

import { cacheDamage, checkCache, clearCache, isEntry, trimCache } from './base-cache.ts';
import { buildEnvironment, changedLockfiles, dependencyWarning, installedDependencies } from './dependencies.ts';
import { setAsideEarlierBuild } from './earlier-build.ts';
import { messageOf } from './errors.ts';
import { MAX_WAIT_MINUTES, lockFolder } from './folder-lock.ts';
import { git, mainCheckout } from './git.ts';
import {
  a11yIssues,
  linkDependencies,
  listStories,
  minDiffPixelsOf,
  readJson,
  safe,
  themesProblem,
  thresholdOf,
  type ManifestEntry,
  type Report,
} from './lib.ts';
import { chooseDevice, prepareDevice, type ReadyDevice } from './native/device.ts';
import { expoSdk } from './native/expo-go.ts';
import { choosePlatform } from './native/platform.ts';
import { captureNative, completeCapture, nativeA11yNote, nativeCaptureFailure, nativeOptions } from './native/run.ts';
import { nativeCacheName } from './native/simulator.ts';
import { parseOptions, type Options } from './options.ts';
import { openInBrowser, runChild, runGit } from './processes.ts';
import {
  approvalsPath,
  checkPort,
  closingLine,
  decideStories,
  formatErrors,
  formatResult,
  groupStories,
  plural,
  printable,
  readApprovals,
  resetRejections,
  startReview,
  summary,
  type ReviewItem,
  type ReviewResult,
  type ReviewServer,
} from './review.ts';
import { focusTerminal } from './review/terminal.ts';
import { Failure, runMain } from './runtime.ts';
import { checkOutSubmodules, emptySubmodules, isEmptySubmodule, missingSubmoduleWarning } from './submodules.ts';
import {
  WORK_FOLDER,
  checkFolder,
  copyFolder,
  makeRunFolder,
  makeWorkFolder,
  refuseLink,
  removeOldReviews,
  replaceFolder,
  resetFolder,
  reviewFolder,
} from './work-folder.ts';

const HELP = `storydiff — local visual diff of your Storybook against a base commit

Usage: storydiff [branch] [options]      (run where you build Storybook; for React Native, in the Expo app)

  branch                  Branch, tag or commit to compare against. Default: the default branch.
                          Your working tree is compared with the commit it forked from that branch.
  --base <ref>            Same as passing the branch as an argument.
  --platform <name>       web or react-native. Default: detected. A .rnstorybook folder or the
                          @storybook/react-native package means react-native; a project with a web
                          Storybook too runs web.
  --build-command <cmd>   Web: builds Storybook into the static dir. Default: npx storybook build
  --static-dir <dir>      Web: where the build lands. Default: storybook-static
  --themes <list>         Storybook themes to capture (React Native: the device's appearance,
                          light and dark only). Default: light,dark
  --ignore-story-names <list>  Story-name substrings to skip. Default: All Variants
  --min-diff-pixels <n>   Ignore diffs smaller than this. Default: 20
  --threshold <0-1>       Per-pixel color sensitivity. Default: 0.03
  --out <dir>             Work and output directory. Default: .storydiff
  --base-install <cmd>    Install dependencies in the base checkout with this command instead of
                          reusing your node_modules (use it when the base has different deps).
                          Like the build command, it gets no keyboard input: a question it asks
                          gets no answer, and npx installs a missing package without asking.
  --no-a11y               Skip the accessibility checks (axe-core on the web; for React Native, the
                          checks of the storydiffA11y decorator, which the app must include).
  --no-unchanged-screenshots
                          React Native: leave the screenshots of unchanged stories out of the
                          report, which makes it smaller.
  --no-cache              Rebuild the base screenshots even if this commit was captured before.
  --cache-limit <MB>      Size of the base screenshots that are kept, for all worktrees of the
                          repository together; the least recently used go first. Default: 1000
  --clear-cache           Remove the base screenshots that are kept, and exit.
  --no-open               Do not open the report in the browser.
  --fail-on-changes       Exit with code 1 when a story changed, was added or removed, or could not be
                          captured. Not with --review.
  --review                Review the changes before you open a pull request (or in a git hook):
                          serve the report on 127.0.0.1 and wait until every changed story is
                          approved, or the review is submitted. A story is decided once for all its
                          themes. Exit 0 when all are approved; exit 1 when any is rejected (the
                          reasons are printed), not reviewed or could not be captured, or on Ctrl+C
                          or --timeout. A signal before the review is open exits with its own code
                          (Ctrl+C 130, SIGTERM 143, SIGHUP 129). Approvals are saved per repository,
                          for those exact pixels, in a folder of yours:
                          ~/Library/Application Support/storydiff (macOS), ~/.local/state/storydiff
                          or $XDG_STATE_HOME/storydiff (Linux), %LOCALAPPDATA%\\storydiff (Windows),
                          or the one STORYDIFF_STATE_DIR names.
  --port <n>              Port for --review. Default: a free one.
  --timeout <minutes>     With --review: give up (exit 1) after this long. Default: 0, no limit.
  --json                  Print one JSON object with the result as the last thing on stdout; all other
                          output goes to stderr. For scripts and coding agents.
  --no-focus              With --review on macOS, do not bring the terminal back to the front when the
                          review ends (also: STORYDIFF_NO_FOCUS=1).
  --clear-approvals       Forget this repository's saved approvals and exit.
  --version               Print the version and exit.

React Native stories are captured in Expo Go on an iPhone simulator (macOS with Xcode) or an Android
emulator (the Android SDK):
  --device <name|id>      An iPhone simulator (name or UDID), or an Android virtual device (the name
                          that "emulator -list-avds" prints, or the adb serial of a running one).
                          Default: iPhone 18 Pro Max; when it is not installed, the newest Pro Max,
                          else the newest iPhone (a warning says which). On Linux and Windows: the
                          Android emulator that runs, else the first virtual device.
  --os <version>          The iOS version, when the iPhone exists with several (e.g. 26.5).
  --config-path <dir>     The Storybook config folder. Default: .rnstorybook
  --start-command <cmd>   Starts Metro without opening the app.
                          Default: npx expo start --localhost --no-dev --minify
  --ws-port <n>           Port of the Storybook channel server. Default: a free one.
`;

const fail = (message: string): Failure => new Failure({ message });
/** For what throws an Error whose message is for the user; `why` goes before it. */
const attempt = <A>(use: () => A, why = ''): Effect.Effect<A, Failure> =>
  Effect.try({ try: use, catch: (cause) => new Failure({ message: why + messageOf(cause), cause }) });
const attemptPromise = <A>(use: () => Promise<A>, why = ''): Effect.Effect<A, Failure> =>
  Effect.tryPromise({ try: use, catch: (cause) => new Failure({ message: why + messageOf(cause), cause }) });

const badOption = (message: string): Failure => fail(`storydiff: ${message} See storydiff --help.`);
const readOption = <A>(read: () => A): Effect.Effect<A, Failure> => Effect.mapError(attempt(read), (e) => badOption(e.message));

/**
 * Both sides come from one machine and one browser, so unchanged stories match exactly, and a low
 * tolerance is safe. At pixelmatch's own 0.1 (still the web action's default) a box that goes from
 * white to #e5e5e5, or an outline button that loses its round corners, is unchanged.
 */
const DEFAULT_THRESHOLD = 0.03;

/** What the options and the environment ask for. Fails on one that cannot be used. */
const readSettings = Effect.fnUntraced(function* ({ args, ref }: Options) {
  const opt = (name: string, fallback: string): string => (typeof args[name] === 'string' ? args[name] : fallback);
  /** A number option from its flag, else its environment variable, else the default. */
  const numberOption = (flag: string, envName: string, parse: typeof minDiffPixelsOf, fallback: number) => {
    const given = args[flag];
    const isFromFlag = typeof given === 'string';
    return Effect.mapError(
      attempt(() => String(parse(isFromFlag ? given : process.env[envName], isFromFlag ? `--${flag}` : envName, fallback))),
      (e) => badOption(`${e.message}.`),
    );
  };

  const native = yield* readOption(() => nativeOptions(args));
  const { platform, reactNative, note } = yield* readOption(() =>
    choosePlatform(
      typeof args.platform === 'string' ? args.platform : args.platform === undefined ? undefined : '',
      process.cwd(),
      native.configPath,
    ),
  );
  if (platform === 'web') {
    const used = ['device', 'os', 'config-path', 'start-command', 'ws-port'].filter((name) => args[name] !== undefined);
    if (used.length)
      return yield* fail(
        `storydiff: --${used.join(', --')} only appl${used.length === 1 ? 'ies' : 'y'} to React Native stories` +
          `${reactNative ? ': add --platform react-native' : ', and no React Native Storybook was found here (.rnstorybook or @storybook/react-native)'}.`,
      );
  }
  const themes = opt('themes', 'light,dark');
  const problem = themesProblem(themes);
  if (problem) return yield* badOption(`--themes: ${problem}.`);
  return {
    args,
    ref,
    native,
    platform,
    note,
    themes,
    buildCommand: opt('build-command', 'npx storybook build'),
    staticDir: opt('static-dir', 'storybook-static'),
    baseInstall: opt('base-install', ''),
    cacheLimit: Number(opt('cache-limit', '1000')) * 1e6,
    work: path.resolve(opt('out', WORK_FOLDER)),
    env: {
      ...process.env,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=ExperimentalWarning`.trim(),
      MIN_DIFF_PIXELS: yield* numberOption('min-diff-pixels', 'MIN_DIFF_PIXELS', minDiffPixelsOf, 20),
      PIXELMATCH_THRESHOLD: yield* numberOption('threshold', 'PIXELMATCH_THRESHOLD', thresholdOf, DEFAULT_THRESHOLD),
      STORYDIFF_IGNORE_STORY_NAMES: opt('ignore-story-names', process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants'),
    },
  };
});

type ReviewOutcome = {
  // `errors`: nothing is rejected or left open, but a story could not be captured, so the review did not pass.
  result: 'approved' | 'rejected' | 'incomplete' | 'errors' | 'not-run';
  // Per capture (story and theme), as in 0.3.0.
  approved: string[];
  rejected: { key: string; title: string; name: string; theme: string; reason: string }[];
  notReviewed: string[];
  // Per story, which is what the reviewer decides: Storybook ids, and a rejection with its themes.
  stories: {
    approved: string[];
    rejected: { id: string; title: string; name: string; themes: string[]; reason: string }[];
    notReviewed: string[];
    /** Nobody could decide these (they are not in the total). Why is in the top-level `errors`. */
    notCaptured: string[];
  };
  storyCounts: { total: number; approved: number; rejected: number; notReviewed: number; notCaptured: number };
};
const NOTHING: ReviewResult = { approved: [], rejected: [], undecided: [], stories: { approved: [], rejected: [], undecided: [] } };

const scripts = import.meta.dirname;
const ext = path.extname(import.meta.filename); // .ts from a checkout, .js from the npm package

const step = (message: string): void => console.log(`\n▸ ${message}`);
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

/** Whether a signal ends a review, which then says itself how far it came. */
let isReviewing = false;

/** Compare the working tree with the base, and review the changes. */
const compare = Effect.fnUntraced(function* (settings: Effect.Success<ReturnType<typeof readSettings>>) {
  const { args, native, platform, themes, buildCommand, staticDir, work, env } = settings;
  const disk = yield* FileSystem;
  /** What makes this run's result less sure than it looks: printed as it comes up, and in the JSON. */
  const warnings: string[] = [];
  function warn(message: string): void {
    warnings.push(message);
    console.warn(`\n! ${message}`);
  }
  /** With --json stdout holds only the result. */
  const stdout = args.json ? 2 : 'inherit';
  const run = (command: string, commandArgs: string[], options: Parameters<typeof runChild>[2] = {}) =>
    runChild(command, commandArgs, { env, stdout, stderr: 'inherit', ...options });
  /** Run one of the storydiff scripts; false if it failed. */
  const script = (name: string, scriptArgs: string[], extraEnv: NodeJS.ProcessEnv = {}) =>
    run(process.execPath, [path.join(scripts, name + ext), ...scriptArgs], { env: { ...env, ...extraEnv } });

  /** Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). */
  const ensureBrowser = Effect.fnUntraced(function* () {
    if (fs.existsSync(chromium.executablePath())) return;
    step('Downloading Chromium for screenshots (once per Playwright version)');
    const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
    if (!(yield* run(process.execPath, [playwrightCli, 'install', 'chromium'])))
      return yield* fail('Downloading Chromium failed. Try: npx playwright install chromium');
  });

  /** Run a Storybook build that must leave a new build in `staticPath`; fails with `failure` when the command fails. */
  const buildStorybook = (staticPath: string, build: ReturnType<typeof run>, failure: string) =>
    Effect.acquireUseRelease(
      attempt(() => setAsideEarlierBuild(staticPath)),
      Effect.fnUntraced(function* (earlier) {
        if (!(yield* build)) return yield* fail(failure);
        if (fs.existsSync(path.join(staticPath, 'index.json'))) return;
        const old = earlier.from && ` The Storybook there is an earlier one (${earlier.from.toLocaleString()}), and is not compared.`;
        return yield* fail(
          `The build command left no Storybook build in ${staticPath} (no new index.json).${old ?? ''} ` +
            `--static-dir must name the folder that --build-command (${buildCommand}) writes to.`,
        );
      }),
      (earlier, exit) => (Exit.isSuccess(exit) ? Effect.void : Effect.ignore(attempt(earlier.restore))),
    );

  /** Fail when the build in `staticPath` has no story to compare: a wrong stories glob must not pass as "nothing changed". */
  const requireStories = Effect.fnUntraced(function* (staticPath: string) {
    const count = (ignored: string) =>
      attempt(() => listStories(staticPath, ignored).length, `${path.join(staticPath, 'index.json')} cannot be read: `);
    const ignored = env.STORYDIFF_IGNORE_STORY_NAMES;
    if (yield* count(ignored)) return;
    const all = yield* count('');
    if (all) return yield* fail(`No stories to compare: --ignore-story-names (${ignored}) skips all ${all} of them.`);
    return yield* fail('No stories found: the Storybook of your working tree is empty. Check the `stories` globs in .storybook/main.');
  });

  const readManifest = (dir: string) => attempt(() => readJson<ManifestEntry[]>(path.join(dir, 'manifest.json')));
  /** Take the screenshots of a build of `checkout` into `out`; `side` names it in the warnings. */
  const capture = Effect.fnUntraced(function* (staticPath: string, out: string, side: string, checkout: string) {
    yield* attempt(() => resetFolder(out));
    const didSucceed = yield* script('capture', [
      '--static',
      staticPath,
      '--out',
      out,
      '--themes',
      themes,
      '--story-errors',
      '--checkout',
      checkout,
      ...(args['no-a11y'] ? ['--no-a11y'] : []),
    ]);
    if (!fs.existsSync(path.join(out, 'manifest.json'))) return yield* fail('Taking screenshots failed (see above).');
    // Printed already, by the capture.
    for (const m of yield* readManifest(out))
      if (m.unsettled) warnings.push(`${m.title} › ${m.name} [${m.theme}], ${side}: ${m.unsettled}`);
    if (!didSucceed)
      console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
  });

  // ---- resolve what to compare ----
  const repoRoot = yield* git(['rev-parse', '--show-toplevel']);
  if (repoRoot === null) return yield* fail('Run storydiff inside a git repository.');
  if (args['clear-approvals']) {
    yield* attempt(() => {
      const file = approvalsPath(repoRoot);
      const didExist = fs.existsSync(file);
      fs.rmSync(file, { force: true });
      console.log(didExist ? `Cleared the approvals (${file})` : `No saved approvals (${file})`);
    }, 'Cannot clear the approvals: ');
    return;
  }
  /** One for the repository, whichever of its worktrees this is and whatever --out says. */
  const cacheFolder = path.join(yield* mainCheckout(repoRoot), WORK_FOLDER, 'cache');
  /** Say what is in the cache and not storydiff's: it does not count, and is never removed. */
  function sayLeft(left: string[]): void {
    if (left.length) console.log(`Left in ${cacheFolder}, as this version of storydiff did not make them: ${left.toSorted().join(', ')}`);
  }
  if (args['clear-cache']) {
    const { freed, left } = yield* attempt(() => clearCache(cacheFolder), 'Cannot clear the cache: ');
    console.log(`Cleared the cache of base screenshots: ${megabytes(freed)} freed (${cacheFolder})`);
    sayLeft(left);
    return;
  }
  const prefix = (yield* git(['rev-parse', '--show-prefix'])) ?? ''; // cwd relative to the repo root
  const isCommit = (ref: string) => Effect.map(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]), (sha) => sha !== null);
  if (!(yield* isCommit('HEAD')))
    return yield* fail('This repository has no commits yet, so there is nothing to compare with. Commit your work first.');
  /** Why a commit is not here, in a clone that has only the newest ones (what CI makes by default). */
  const shallowHint =
    (yield* git(['rev-parse', '--is-shallow-repository'])) === 'true'
      ? '\nThis is a shallow clone, which lacks older commits. Get them with "git fetch --unshallow" (in actions/checkout: fetch-depth: 0).'
      : '';
  const wanted = settings.ref;
  const refs = wanted
    ? [wanted, `origin/${wanted}`] // a branch that only exists on the remote works by its short name too
    : [(yield* git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) ?? '', 'origin/main', 'origin/master', 'main', 'master'];
  const baseLabel = Option.getOrUndefined(yield* Effect.findFirst(refs.filter(Boolean), isCommit));
  if (baseLabel === undefined)
    return yield* fail(
      wanted
        ? `Unknown branch or ref: ${wanted}${shallowHint}`
        : `Cannot find the default branch. Pass it: storydiff <branch>${shallowHint}`,
    );
  // Compare with where this branch forked off, like a pull request does. For a commit that is
  // already an ancestor (a tag, HEAD~3) this is that commit itself.
  const baseSha = yield* git(['merge-base', 'HEAD', baseLabel]);
  if (baseSha === null) return yield* fail(`No common ancestor with ${baseLabel}.${shallowHint}`);
  const shortBase = baseSha.slice(0, 7);

  // Now, not after the builds and the screenshots, which take minutes.
  if (args.review && typeof args.port === 'string') yield* attemptPromise(() => checkPort(Number(args.port)));

  /** Where the approvals are kept, for --review. */
  let approvalsFile = '';
  /** The saved approvals, for --review. A file that cannot be read stops the review. */
  const savedApprovals = attempt(() => {
    approvalsFile ||= approvalsPath(repoRoot);
    return readApprovals(approvalsFile);
  }, 'Cannot keep approvals: ');
  if (args.review) yield* savedApprovals; // now too, not only after the builds

  /** Why there is nothing at the base to build (this folder, or its Storybook, is new since then), or null. */
  const missingAtBase = Effect.fnUntraced(function* () {
    const isFolderNew = prefix !== '' && (yield* git(['cat-file', '-e', `${baseSha}:${prefix.replace(/\/$/, '')}`])) === null;
    if (isFolderNew) return `${prefix} does not exist at ${shortBase}`;
    if (platform !== 'web' || !fs.existsSync('.storybook')) return null;
    // A config folder of another name, or a script of package.json, can be the Storybook of the base.
    const files = (yield* git(['ls-tree', '-r', '--name-only', baseSha])) ?? '';
    const isThere = /storybook/i.test(files) || /storybook/i.test((yield* git(['show', `${baseSha}:./package.json`])) ?? '');
    return isThere ? null : `There is no Storybook at ${shortBase}`;
  });
  const missing = yield* missingAtBase();
  if (missing && platform === 'web') warn(`${missing}, so there is nothing to compare with: every story shows as added.`);
  else if (missing) return yield* fail(`${missing}, so there is nothing to compare with.`);

  const lastHead = path.join(work, 'head');
  /** Where a simulator's screenshots of the base are taken: Metro's log stays there when that fails, as in head/. */
  const nativeBase = path.join(work, 'base');
  // A review waits for a person: its report stays its own, whatever is run meanwhile.
  const outDir = args.review ? reviewFolder(work) : path.join(work, 'out');
  yield* Effect.mapError(disk.access(os.tmpdir(), { writable: true }), () =>
    fail(`The temp folder ${os.tmpdir()} does not exist, or cannot be written to. Set TMPDIR to one that can.`),
  );
  // Now, not after the builds: they are checked again just before anything in them is removed.
  yield* attempt(() => {
    for (const dir of [lastHead, outDir, ...(platform === 'web' ? [] : [nativeBase])]) checkFolder(dir);
    checkCache(cacheFolder);
  });
  if (path.relative(cacheFolder, work).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(cacheFolder, work)))
    return yield* fail(
      `--out ${work} is in the cache of base screenshots (${cacheFolder}), whose oldest folders are removed. Pass another folder.`,
    );
  // What this run makes goes to a folder of its own, and takes the place of the last run's when it is
  // complete. (A device has one run at a time, whose errors name files in head/: that stays in place.)
  const runDir = yield* attempt(() => makeRunFolder(work));
  const headBuild = path.join(runDir, 'storybook');
  const headDir = platform === 'web' ? path.join(runDir, 'head') : lastHead;
  const baseDir = path.join(runDir, 'base');
  if (settings.note) console.log(`\n${settings.note}`);
  const baseInstall = settings.baseInstall || null;
  const outdated =
    baseInstall === null && !missing ? dependencyWarning(yield* changedLockfiles({ repoRoot, prefix, baseSha }), shortBase) : null;
  if (outdated) warn(outdated);

  /** False when the base was built without a submodule: its screenshots are not kept, as the submodule may be there next time. */
  let isBaseWhole = true;
  /** An empty folder for a worktree, which git forgets again at the end. */
  const baseTree = Effect.acquireRelease(
    disk.makeTempDirectory({ prefix: 'storydiff-base-' }),
    Effect.fnUntraced(function* (tree) {
      yield* git(['worktree', 'remove', '--force', '--force', tree]); // twice: a checkout that was stopped is locked
      yield* Effect.ignore(disk.remove(tree, { recursive: true, force: true }));
      yield* git(['worktree', 'prune']);
    }),
  );
  /**
   * Check the base commit out into a throwaway worktree (your files are never touched) and give it
   * dependencies: the folder in it that matches the current one.
   */
  const checkOutBase = Effect.fnUntraced(function* () {
    const tree = yield* baseTree;
    step(`Checking out ${baseLabel} (${shortBase}) into a temporary worktree`);
    const added = yield* runGit(['worktree', 'add', '--quiet', '--detach', '--force', tree, baseSha], process.cwd());
    if (!added.ok) return yield* fail(`The base could not be checked out: git worktree add failed.\n${added.said}`);
    if (added.said) console.warn(added.said); // of a hook
    const submodules = yield* checkOutSubmodules({ repo: repoRoot, tree, sha: baseSha });
    if (submodules.filled.length) console.log(`Submodules at ${shortBase}: ${submodules.filled.join(', ')}`);
    const treeCwd = path.join(tree, prefix);
    if (baseInstall !== null) {
      for (const { at, reason } of submodules.missing)
        console.warn(
          `! The submodule ${at} could not be checked out for ${shortBase}, unless the --base-install command gets it: ${reason}`,
        );
      step(`Installing base dependencies: ${baseInstall}`);
      if (!(yield* run(baseInstall, [], { cwd: treeCwd, shell: true }))) return yield* fail('Installing base dependencies failed.');
    } else {
      // Your installed dependencies, with workspace packages taken from the base checkout.
      const linked = yield* attempt(() => linkDependencies(repoRoot, tree));
      if (linked.workspace.length) console.log(`Workspace packages from ${shortBase}: ${linked.workspace.join(', ')}`);
      for (const { dir, entry } of linked.unbuilt) {
        console.warn(
          `! ${dir} at ${shortBase} has no ${entry} (it is built, not committed). If the base build fails, pass --base-install "<command that installs and builds>".`,
        );
      }
    }
    for (const submodule of submodules.missing) {
      if (!(yield* isEmptySubmodule(tree, submodule.at))) continue; // the command got it
      isBaseWhole = false;
      warn(missingSubmoduleWarning(submodule, { shortBase, isInstalled: baseInstall !== null }));
    }
    return treeCwd;
  });

  /** The device the stories were captured on (React Native). */
  let device: ReadyDevice | undefined;
  /** Why a React Native run has no accessibility results. */
  let a11yNote: string | undefined;

  /** What the base is built with, unless --base-install gives it dependencies of its own. */
  const dependencies = baseInstall === null ? yield* installedDependencies({ repoRoot, prefix }) : null;

  /**
   * Everything that decides what the base screenshots look like, and the name in the cache that says
   * so: changing any of them (or updating storydiff or Playwright) takes the screenshots again.
   */
  const webCacheEntry = Effect.fnUntraced(function* () {
    const requireHere = createRequire(import.meta.url);
    const version = (file: string) =>
      Effect.map(
        attempt(() => readJson<{ version: string }>(file)),
        (pkg) => pkg.version,
      );
    const inputs = {
      base: baseSha,
      folder: prefix,
      buildCommand,
      staticDir,
      themes,
      ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
      a11y: !args['no-a11y'] && String(process.env.STORYDIFF_A11Y ?? 'true').toLowerCase() !== 'false',
      baseInstall,
      dependencies,
      environment: buildEnvironment(),
      emptySubmodules: yield* emptySubmodules(repoRoot),
      storydiff: yield* version(path.join(scripts, '..', 'package.json')),
      playwright: yield* version(requireHere.resolve('playwright/package.json')),
    };
    const key = crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
    return { name: `${shortBase}-${safe(themes)}-${key}`, inputs };
  });

  /** Wait for other runs that write to `folder`, saying so, and keep them out until the scope closes. */
  const lockOut = (folder: string, doing: string) =>
    Effect.acquireRelease(
      attemptPromise(() =>
        lockFolder(folder, {
          doing,
          onWait: ({ pid, file }) =>
            console.log(
              `Another storydiff run (pid ${pid}) ${doing}: waiting for that, ${MAX_WAIT_MINUTES} minutes at most (lock file: ${file}).`,
            ),
        }),
      ),
      (unlock) => Effect.sync(unlock),
      { interruptible: true },
    );

  /**
   * Take the base screenshots that the cache has; false when it has none that can be used. A copy:
   * another run can replace or remove them at any time.
   */
  function takeCached(entry: string): boolean {
    const needsBuild = platform === 'web' && Boolean(args.review); // the base build, which --review serves too
    try {
      checkCache(cacheFolder); // again: the builds ran since
      if (!isEntry(entry) || (needsBuild && !fs.existsSync(path.join(entry, 'storybook')))) return false;
      const cachedBuild = path.join(fs.realpathSync(entry), 'storybook');
      resetFolder(baseDir);
      copyFolder(entry, baseDir, (file) => needsBuild || file !== cachedBuild);
    } catch {
      return false; // replaced or removed while it was copied
    }
    const damage = cacheDamage(baseDir);
    if (damage) console.warn(`\n! The cached screenshots of ${shortBase} are damaged (${damage}): taking them again.`);
    return !damage;
  }

  /** Keep the base screenshots for the next runs: complete, or not at all. */
  const keepCached = (entry: string) =>
    attempt(() => {
      const kept = path.join(runDir, 'cache');
      copyFolder(baseDir, kept);
      checkCache(cacheFolder);
      refuseLink(entry);
      makeWorkFolder(path.dirname(cacheFolder));
      replaceFolder(kept, entry);
    }).pipe(
      Effect.catch((e) =>
        Effect.sync(() => console.warn(`\n! The screenshots of ${shortBase} are not kept for the next run: ${e.message}`)),
      ),
    );

  /**
   * Fill `baseDir` from the cache, or else with `take`, which says whether its screenshots can be kept.
   * Of the runs that need the same ones, in any worktree, one takes them and the others wait for it.
   */
  const provideBase = Effect.fnUntraced(function* <E, R>(name: string, take: Effect.Effect<boolean, E, R>) {
    const entry = path.join(cacheFolder, name);
    const fill = Effect.fnUntraced(function* () {
      if (!args['no-cache'])
        yield* Effect.catch(lockOut(entry, `is taking the screenshots of ${shortBase}`), (e) =>
          Effect.sync(() => console.warn(`\n! ${e.message}\nGoing on without waiting.`)),
        );
      if (!args['no-cache'] && takeCached(entry)) step(`Reusing the cached screenshots of ${shortBase} (--no-cache takes them again)`);
      else if (yield* take) yield* keepCached(entry);
    }, Effect.scoped);
    yield* fill();
    yield* attempt(() => trimCache(cacheFolder, { used: entry, maxBytes: settings.cacheLimit })).pipe(
      Effect.match({
        onSuccess: ({ freed, left }) => {
          if (freed)
            console.log(`Removed the least recently used base screenshots from the cache: ${megabytes(freed)} freed (--cache-limit)`);
          sayLeft(left);
        },
        onFailure: (e) => console.warn(`\n! The cache cannot be kept to its size: ${e.message}`),
      }),
    );
  });

  if (platform === 'web') {
    const cached = yield* webCacheEntry(); // before the build, which can change what it is made of

    // ---- head: the working tree as it is, uncommitted changes included ----
    step(`Building Storybook for your working tree: ${buildCommand}`);
    const buildHead = Effect.fnUntraced(function* (folder: string) {
      // Every run in this folder builds to the same place: one at a time, and each takes a copy of its own.
      yield* lockOut(folder, `is building into ${folder}`);
      yield* buildStorybook(folder, run(buildCommand, [], { shell: true }), 'The Storybook build failed.');
      yield* requireStories(folder);
      yield* attempt(() => copyFolder(folder, headBuild));
    }, Effect.scoped);
    yield* buildHead(path.resolve(staticDir));
    yield* ensureBrowser();
    step('Taking screenshots of your working tree');
    yield* capture(headBuild, headDir, 'in your working tree', process.cwd());

    // ---- base ----
    const captureBase = Effect.fnUntraced(function* () {
      const treeCwd = yield* checkOutBase();
      const build = path.resolve(treeCwd, staticDir);
      step(`Building Storybook for ${shortBase}`);
      yield* buildStorybook(
        build,
        run(buildCommand, [], { cwd: treeCwd, shell: true }),
        'The base Storybook build failed. If the base has different dependencies, or workspace packages that must be built first, pass --base-install "<install command>".',
      );
      step(`Taking screenshots of ${shortBase}`);
      yield* capture(build, baseDir, `on ${shortBase}`, treeCwd);
      if (args.review) yield* attempt(() => copyFolder(build, path.join(baseDir, 'storybook')));
    }, Effect.scoped);
    const takeBase = Effect.fnUntraced(function* () {
      yield* captureBase();
      const isCaptured = (yield* readManifest(baseDir)).every((m) => m.file && !m.unsettled);
      if (!isCaptured)
        console.warn(`Some screenshots of ${shortBase} could not be taken, or not of a loaded story: they are not kept for the next run.`);
      // For whoever wonders why a run did not reuse them.
      yield* disk.writeFileString(path.join(baseDir, 'cache.json'), `${JSON.stringify(cached.inputs, null, 2)}\n`);
      return isCaptured && isBaseWhole;
    });
    if (missing) {
      yield* attempt(() => resetFolder(baseDir));
      yield* disk.writeFileString(path.join(baseDir, 'manifest.json'), '[]\n');
    } else {
      yield* provideBase(cached.name, takeBase());
      if (!(yield* readManifest(baseDir)).length) warn(`${shortBase} has no stories: all of yours show as added.`);
    }
  } else {
    // ---- React Native: Expo Go on an iPhone simulator or an Android emulator ----
    const appDir = process.cwd();
    if (!fs.existsSync(path.join(appDir, native.configPath)))
      return yield* fail(
        `There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`,
      );
    if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim())))
      return yield* fail(`React Native stories are captured in the device's light and dark appearance: --themes ${themes} cannot be used.`);
    const chosen = yield* attemptPromise(() => chooseDevice(native));
    if (chosen.warning) console.warn(`\n! ${chosen.warning}`);
    const sdk = yield* attempt(() => expoSdk(appDir));

    /** The stories captured into `out`, and whether every one of them was (only then may a base be cached). */
    const captureSide = Effect.fnUntraced(function* (picked: ReadyDevice, dir: string, out: string, what: string) {
      yield* attemptPromise(async () => picked.pin?.());
      let capturing: ChildProcess | null = null;
      const captured = captureNative({
        appDir: dir,
        out,
        device: picked,
        themes,
        options: native,
        env,
        a11y: !args['no-a11y'],
        stdio: ['ignore', stdout, 'inherit'],
        onChild: (child) => {
          capturing = child;
        },
      });
      const didSucceed = yield* Effect.onInterrupt(
        attemptPromise(() => captured),
        () => {
          capturing?.kill('SIGTERM'); // it stops Metro and Expo Go itself, however long that takes
          return Effect.ignore(attemptPromise(() => captured));
        },
      );
      if (!fs.existsSync(path.join(out, 'manifest.json'))) return yield* fail(nativeCaptureFailure(out, what));
      if (picked.isPinned?.() === false)
        return yield* fail(
          `Android restarted the status bar of ${picked.name} during the capture, so its screenshots cannot be compared. Run storydiff again.`,
        );
      if (!didSucceed)
        console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
      const entries = yield* readManifest(out);
      return { entries, complete: completeCapture({ exitedOk: didSucceed, manifest: entries }) };
    });

    const captureBoth = Effect.fnUntraced(function* () {
      const undo: (() => void)[] = [];
      yield* Effect.addFinalizer(() => Effect.forEach(undo.toReversed(), (step) => Effect.ignore(attempt(step)), { discard: true }));
      step(`Preparing ${chosen.device.name}${chosen.device.platform === 'ios' ? ` (${chosen.device.os})` : ''}`);
      const picked = yield* attemptPromise(() => prepareDevice(chosen.device, { appDir, log: (m) => console.log(m), undo }));
      device = picked;
      const deviceSettings = {
        a11y: !args['no-a11y'],
        configPath: native.configPath,
        startCommand: native.startCommand,
        ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES,
        mask: process.env.STORYDIFF_SCREENSHOT_MASK || 'black', // the capture script's default
        baseInstall: settings.baseInstall,
        emptySubmodules: yield* emptySubmodules(repoRoot),
        dependencies,
        environment: buildEnvironment(),
        expoSdk: sdk,
        screen: picked.screen,
        folder: prefix,
      };

      // ---- head: the working tree as it is, uncommitted changes included ----
      step(`Taking screenshots of your working tree on ${picked.name} (Metro bundles the stories first: about a minute)`);
      const head = (yield* captureSide(picked, appDir, headDir, 'your working tree')).entries;
      if (!head.length)
        return yield* fail(
          `Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`,
        );

      // ---- base ----
      const takeBase = Effect.fnUntraced(function* () {
        const treeCwd = yield* checkOutBase();
        step(`Taking screenshots of ${shortBase} on ${picked.name}`);
        const base = yield* captureSide(picked, treeCwd, nativeBase, shortBase);
        if (!base.entries.length && fs.existsSync(path.join(treeCwd, native.configPath))) {
          console.warn(
            `! ${shortBase} listed no stories: every story will show as added. If its dependencies differ, pass --base-install "<install command>".`,
          );
        }
        yield* attempt(() => replaceFolder(nativeBase, baseDir));
        // A later run would show the missing stories as added: compare with this capture once, then drop it.
        if (!base.complete) console.warn(`! Not all of ${shortBase} was captured: its screenshots are used for this run only, not cached.`);
        return base.complete && isBaseWhole;
      }, Effect.scoped);
      yield* provideBase(nativeCacheName(shortBase, themes, { ...picked, settings: deviceSettings }), takeBase());
    }, Effect.scoped);
    yield* captureBoth();
    // Never "no issues" for a run that checked nothing: the report and --json say why instead.
    a11yNote = nativeA11yNote(headDir, Boolean(args['no-a11y']));
    if (a11yNote && !args['no-a11y']) console.warn(`\n! Accessibility not checked: ${a11yNote}`);
  }

  // ---- diff + report ----
  step('Comparing');
  const madeDir = path.join(runDir, 'out');
  yield* attempt(() => resetFolder(madeDir));
  const captureInfo = {
    platform,
    ...(device && { device: { name: device.name, os: device.os, udid: device.udid, scale: device.scale } }),
    ...(a11yNote && { a11yNote }),
  };
  const diffArgs = [
    '--base',
    baseDir,
    '--head',
    headDir,
    '--out',
    madeDir,
    ...(args['no-unchanged-screenshots'] ? [] : ['--unchanged-screenshots']),
  ];
  if (!(yield* script('diff', diffArgs, { STORYDIFF_CAPTURE: JSON.stringify(captureInfo) }))) return yield* fail('Diffing failed.');
  const reportJson = path.join(outDir, 'report.json');
  const reportHtml = path.join(outDir, 'storydiff-report.html');
  const branch = (yield* git(['rev-parse', '--abbrev-ref', 'HEAD'])) ?? 'HEAD';
  const reviewToken = crypto.randomBytes(24).toString('hex');
  /** Null when it cannot be served. */
  const startStatic = Effect.fnUntraced(function* (dir: string) {
    // Loaded here: Hono, which serves the files, would slow down the start of every other run.
    const server = yield* attemptPromise(() => import('./review/static.ts'), 'Cannot load the server of the live stories: ');
    return yield* Effect.acquireRelease(
      attemptPromise(() => server.startStatic(dir)),
      (served) => Effect.sync(() => served.close()),
    ).pipe(Effect.orElseSucceed(() => null));
  });
  // With --review the built Storybooks are served, each at the root of a port of its own (as capture serves
  // them, so that absolute URLs such as /fonts/x.woff2 work), and stories can be used live in the report.
  const baseBuild = path.join(baseDir, 'storybook');
  const liveHead = args.review && platform === 'web' ? yield* startStatic(headBuild) : null;
  const liveBase = liveHead && fs.existsSync(baseBuild) ? yield* startStatic(baseBuild) : null;
  const live = liveHead && {
    head: `http://127.0.0.1:${liveHead.port}`,
    base: liveBase && `http://127.0.0.1:${liveBase.port}`,
  };
  const isReportWritten = yield* script(
    'html-report',
    ['--report', path.join(madeDir, 'report.json'), '--out', path.join(madeDir, 'storydiff-report.html')],
    {
      ...(args.review ? { STORYDIFF_REVIEW_TOKEN: reviewToken } : {}),
      ...(live ? { STORYDIFF_LIVE_HEAD: live.head, STORYDIFF_LIVE_BASE: live.base ?? '' } : {}),
      STORYDIFF_LABEL: `working tree (${branch}) vs ${baseLabel} @ ${shortBase}${device ? ` · ${device.name}, ${device.os}` : ''}`,
      GITHUB_REPOSITORY: '',
      PR_NUMBER: '',
      HEAD_SHA: '',
    },
  );
  if (!isReportWritten) {
    // What it left can be cut short (a full disk), and with --review the page holds the run's token.
    for (const file of ['storydiff-report.html', 'review.json']) yield* disk.remove(path.join(madeDir, file), { force: true });
  }
  yield* attempt(() => {
    if (headDir !== lastHead) replaceFolder(headDir, lastHead);
    replaceFolder(madeDir, outDir);
    if (args.review) removeOldReviews(work);
  });

  const reportData = yield* attempt(() => readJson<Report>(reportJson));
  const { totals } = reportData;
  /** Stories that could not be captured on a side: neither changed nor unchanged, and never passed over. */
  const errors = reportData.errors ?? [];
  const notCaptured = [...new Set(errors.map((e) => e.id))];

  /** The JSON's review part for a review result. */
  function outcome(result: ReviewOutcome['result'], r: ReviewResult): ReviewOutcome {
    const s = r.stories;
    return {
      result,
      approved: r.approved.map((i) => i.key),
      rejected: r.rejected.map(({ item, reason }) => ({ key: item.key, title: item.title, name: item.name, theme: item.theme, reason })),
      notReviewed: r.undecided.map((i) => i.key),
      stories: {
        approved: s.approved.map((x) => x.id),
        rejected: s.rejected.map((x) => ({ id: x.id, title: x.title, name: x.name, themes: x.themes, reason: x.reason })),
        notReviewed: s.undecided.map((x) => x.id),
        notCaptured,
      },
      storyCounts: {
        total: s.approved.length + s.rejected.length + s.undecided.length,
        approved: s.approved.length,
        rejected: s.rejected.length,
        notReviewed: s.undecided.length,
        notCaptured: notCaptured.length,
      },
    };
  }
  /** The exit code, and with --json the result as the last line of stdout. */
  function finish(code: number, review: ReviewOutcome = outcome('not-run', NOTHING)): void {
    process.exitCode = code;
    if (!args.json) return;
    const abs = (f?: string): string | undefined => (f ? path.join(outDir, f) : undefined);
    const changes = reportData.items
      .filter((i) => i.status !== 'unchanged')
      .map((i) => ({
        key: i.key,
        title: i.title,
        name: i.name,
        theme: i.theme,
        status: i.status,
        diffPixels: i.diffPixels,
        ratio: i.ratio,
        images: { before: abs(i.images?.before), after: abs(i.images?.after), diff: abs(i.images?.diff) },
      }));
    const a11y = reportData.a11yTotals && { ...reportData.a11yTotals, issues: a11yIssues(reportData.items) };
    const json = {
      version: 1,
      platform,
      ...(captureInfo.device && { device: captureInfo.device }),
      base: `${baseLabel}@${baseSha}`,
      report: isReportWritten ? reportHtml : undefined,
      reportJson,
      totals,
      changes,
      errors: errors.map(({ key, title, name, theme, side, error }) => ({ key, title, name, theme, side, error })),
      ...(a11y ? { a11y } : {}),
      // Never "0 issues" for a run that checked nothing.
      ...(platform !== 'web' && !a11y ? { accessibility: { checked: false, reason: a11yNote ?? 'No story could be checked.' } } : {}),
      warnings,
      review,
    };
    fs.writeSync(1, `${JSON.stringify(json)}\n`);
  }
  console.log(
    `\n${totals.changed} changed · ${totals.added} added · ${totals.removed} removed · ${totals.unchanged} unchanged` +
      (errors.length ? ` · ${errors.length} not captured` : ''),
  );
  if (errors.length) {
    const where = { base: `on ${shortBase}`, head: 'in your working tree', both: 'on either side' };
    console.warn(`\n! Not compared: ${errors.length} screenshot${errors.length === 1 ? '' : 's'} could not be taken`);
    for (const e of errors) {
      console.warn(printable(`  ✗ ${e.title} › ${e.name} [${e.theme}], ${where[e.side]}: ${e.error.split('\n')[0]}`));
    }
  }

  // The comparison is done and kept: only the page is missing.
  if (!isReportWritten) {
    const isLarger = !args['no-unchanged-screenshots'] && reportData.items.some((i) => i.status === 'unchanged' && i.images);
    const hint = isLarger ? ' If it is too large, pass --no-unchanged-screenshots.' : '';
    warn(`Writing the HTML report failed; the results are in ${reportJson}.${hint}`);
    return finish(1);
  }
  if (!args.review) {
    console.log(`Report: ${reportHtml}`);
    if (!args['no-open']) yield* openInBrowser(reportHtml);
    // A story that could not be compared may have changed: it fails the check too.
    const isDifferent = totals.changed + totals.added + totals.removed + errors.length > 0;
    return finish(args['fail-on-changes'] && isDifferent ? 1 : 0);
  }

  // ---- review ----
  // The page with the run's token is served from memory only. The report left on disk is a plain one:
  // whoever can read the file later (a backup, a tool that uploads .storydiff/) finds no token in it. Nor
  // does it look for live stories: their servers stop with the review, and another program can take the ports.
  const reviewPage = yield* disk.readFileString(reportHtml);
  const plain = reviewPage
    .replace(`,"review":${JSON.stringify({ api: '/api', token: reviewToken })}`, '')
    .replace(`,"live":${JSON.stringify(live)}`, '');
  yield* disk.writeFileString(reportHtml, plain.replaceAll(reviewToken, ''));
  console.log(`The report is in ${reportHtml}`);
  const { items } = yield* attempt(() => readJson<{ items: ReviewItem[] }>(path.join(outDir, 'review.json')));
  // The reviewer decides stories (each in all its themes); approvals are kept per capture, by its pixels.
  const stories = groupStories(items).length;
  const storiesText = plural(stories, 'story', 'stories');
  const hasManyThemes = themes.split(',').filter((t) => t.trim()).length > 1;
  /** Ends a review that has nothing left to decide: it passes, unless a story could not be captured. */
  const printEnd = (said: string, result: ReviewResult): number => {
    const details = formatResult(result, hasManyThemes);
    if (!errors.length) {
      console.log(`${said}${details ? `\n\n${details}` : ''}`);
      return 0;
    }
    const failed = `${plural(notCaptured.length, 'story', 'stories')} could not be captured`;
    const which = `the ${notCaptured.length === 1 ? 'story' : 'stories'} that could not be captured`;
    const fix = errors.every((e) => e.side === 'base')
      ? `Only the base fails to show ${which}, so there is nothing to fix here: the review can pass once the base has the fix.`
      : `Fix ${which} and run again. Approved stories stay approved.`;
    const text = [`${said[0].toLowerCase()}${said.slice(1)}, but ${failed}`, details, formatErrors(errors, hasManyThemes), fix];
    console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
    return 1;
  };
  const passed = errors.length ? 'errors' : 'approved';
  if (!items.length) return finish(printEnd(errors.length ? 'No story changed' : 'Nothing to review', NOTHING), outcome(passed, NOTHING));
  yield* savedApprovals; // so that `approvalsFile` is known
  console.log(`Approvals are saved in ${approvalsFile}`);
  const savedNow = Effect.map(savedApprovals, (saved): ReviewResult => {
    const approved = items.filter((i) => i.look in saved);
    return {
      approved,
      rejected: [],
      undecided: items.filter((i) => !(i.look in saved)),
      stories: decideStories(
        items,
        (i) => i.look in saved,
        () => undefined,
      ),
    };
  });
  const before = yield* savedNow;
  if (before.undecided.length === 0) {
    yield* attempt(() => resetRejections(approvalsFile));
    const code = printEnd(`All ${storiesText} were already approved`, errors.length ? before : NOTHING);
    return finish(code, outcome(passed, before));
  }

  /** The server, once it runs: a signal can come before. */
  let review: ReviewServer | undefined;
  const resultNow = Effect.suspend(() => (review ? Effect.succeed(review.result()) : savedNow));
  let wasReviewOpened = false;
  /** Serve the report until the review ends; undefined when --timeout does that. */
  const serveReview = Effect.fnUntraced(function* () {
    review = yield* Effect.acquireRelease(
      attemptPromise(
        () => startReview({ html: reviewPage, items, token: reviewToken, file: approvalsFile, port: Number(args.port ?? 0) }),
        'Cannot start the review server: ',
      ),
      (server) => Effect.promise(() => server.close()),
    );
    const { url, ended } = review;
    console.log(`\nReview ${storiesText} (${before.stories.approved.length} approved already): ${url}`);
    console.log('Waiting until every story is approved, or you press Submit review. Ctrl+C stops without approving.');
    if (!args['no-open']) {
      yield* openInBrowser(url);
      wasReviewOpened = true; // the browser took the focus: take it back at the end
    }
    const minutes = Number(args.timeout ?? 0);
    const how = Effect.promise(() => ended);
    return minutes > 0 ? Option.getOrUndefined(yield* Effect.timeoutOption(how, `${minutes} minutes`)) : yield* how;
  });
  /** Print how the review ended (approved, submitted, by --timeout or by a signal), once: nothing ends it a second time. */
  const endReview = Effect.fnUntraced(function* (how: Effect.Success<ReturnType<typeof serveReview>> | 'stopped') {
    const result = yield* resultNow;
    if (how === 'approved') {
      if (!errors.length) console.log();
      return { code: printEnd(`All ${storiesText} approved`, result), outcome: outcome(passed, result) };
    }
    const isSubmitted = how === 'submitted';
    const why = how === 'stopped' ? 'Review not finished' : `Review not finished after ${args.timeout} minutes`;
    const text = [
      `${isSubmitted ? 'review submitted' : why}: ${summary(result)}`,
      formatResult(result, hasManyThemes),
      formatErrors(errors, hasManyThemes),
      isSubmitted ? closingLine(result) : '',
    ];
    // On stderr, as the exit code is 1: a failed hook or tool shows that.
    console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
    // Signals and timeouts leave the review incomplete; a submission is rejected when anything was rejected.
    return { code: 1, outcome: outcome(isSubmitted && result.rejected.length ? 'rejected' : 'incomplete', result) };
  });
  // From before the server starts, and so before the URL is printed: whoever reads it (a person, a hook, a
  // test) may stop the review at once.
  isReviewing = true;
  yield* Effect.uninterruptibleMask(
    Effect.fnUntraced(function* (restore) {
      const served = Effect.exit(restore(serveReview()));
      const end = yield* Effect.scoped(
        Effect.flatMap(served, (exit) => (Exit.hasInterrupts(exit) ? endReview('stopped') : Effect.flatMap(exit, endReview))),
      );
      finish(end.code, end.outcome);
      if (wasReviewOpened) focusTerminal({ json: Boolean(args.json), disabled: Boolean(args['no-focus']) });
    }),
  );
});

const program = Effect.gen(function* () {
  const options = yield* readOption(() => parseOptions(process.argv.slice(2)));
  const { args } = options;
  if (args.help) return console.log(HELP);
  if (args.version)
    return console.log((yield* attempt(() => readJson<{ version: string }>(path.join(scripts, '..', 'package.json')))).version);
  // With --json stdout holds only the result: progress and messages move to stderr.
  if (args.json) console.log = console.error;
  // A git hook runs with GIT_INDEX_FILE (and sometimes GIT_DIR) pointing at the commit being made:
  // the temporary base worktree must not touch that index, so git finds the repository from cwd again.
  for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete process.env[name];
  const settings = yield* readSettings(options);
  yield* Effect.mapError(compare(settings), (cause) => {
    // Node's own words for a file, which name the error code and the path.
    const said = messageOf(isPlatformError(cause) ? (cause.cause ?? cause) : cause);
    return new Failure({ message: `\nstorydiff: ${said}`, cause });
  });
});
runMain(program, (signal) => {
  if (!isReviewing) console.error(`\nstorydiff: stopped (${signal})`);
});
