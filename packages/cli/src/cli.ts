#!/usr/bin/env node
/* oxlint-disable typescript/no-unsafe-type-assertion */
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [branch] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.

import { spawn, spawnSync, type ChildProcess, type StdioOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { chromium } from 'playwright';

import { cacheDamage, checkCache, clearCache, isEntry, trimCache } from './base-cache.ts';
import { buildEnvironment, changedLockfiles, dependencyWarning, installedDependencies } from './dependencies.ts';
import { setAsideEarlierBuild } from './earlier-build.ts';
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
import { choosePlatform, type Detected } from './native/platform.ts';
import { captureNative, completeCapture, nativeA11yNote, nativeCaptureFailure, nativeOptions, type NativeOptions } from './native/run.ts';
import { nativeCacheName } from './native/simulator.ts';
import { parseOptions, type Options } from './options.ts';
import { runGit } from './processes.ts';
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
} from './review.ts';
import type { StaticServer } from './review/static.ts';
import { focusTerminal } from './review/terminal.ts';
import { nodeServices, type NodeServices } from './runtime.ts';
import { SIGNAL_EXIT, onStopSignals, type StopSignal } from './signals.ts';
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

let options: Options;
try {
  options = parseOptions(process.argv.slice(2));
} catch (e) {
  console.error(`storydiff: ${(e as Error).message} See storydiff --help.`);
  process.exit(1);
}
const { args } = options;
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (args.version) {
  console.log(readJson<{ version: string }>(path.join(import.meta.dirname, '..', 'package.json')).version);
  process.exit(0);
}
// With --json stdout holds only the result: progress and messages move to stderr.
if (args.json) console.log = console.error;
const opt = (name: string, fallback: string): string => (typeof args[name] === 'string' ? args[name] : fallback);

// A git hook runs with GIT_INDEX_FILE (and sometimes GIT_DIR) pointing at the commit being made:
// the temporary base worktree must not touch that index, so git finds the repository from cwd again.
for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete process.env[name];

// ---- web or React Native ----
let detected: Detected;
let native: NativeOptions;
try {
  native = nativeOptions(args);
  detected = choosePlatform(
    typeof args.platform === 'string' ? args.platform : args.platform === undefined ? undefined : '',
    process.cwd(),
    native.configPath,
  );
} catch (e) {
  console.error(`storydiff: ${(e as Error).message} See storydiff --help.`);
  process.exit(1);
}
const platform = detected.platform;
if (platform === 'web') {
  const used = ['device', 'os', 'config-path', 'start-command', 'ws-port'].filter((name) => args[name] !== undefined);
  if (used.length) {
    console.error(
      `storydiff: --${used.join(', --')} only appl${used.length === 1 ? 'ies' : 'y'} to React Native stories` +
        `${detected.reactNative ? ': add --platform react-native' : ', and no React Native Storybook was found here (.rnstorybook or @storybook/react-native)'}.`,
    );
    process.exit(1);
  }
}

const scripts = import.meta.dirname;
const ext = path.extname(import.meta.filename); // .ts from a checkout, .js from the npm package
const buildCommand = opt('build-command', 'npx storybook build');
const staticDir = opt('static-dir', 'storybook-static');
const themes = opt('themes', 'light,dark');
if (themesProblem(themes)) {
  console.error(`storydiff: --themes: ${themesProblem(themes)}. See storydiff --help.`);
  process.exit(1);
}
const work = path.resolve(opt('out', WORK_FOLDER));
/** A number option from its flag, else its environment variable, else the default; exits for a value out of range. */
function numberOption(
  flag: string,
  {
    envName,
    parse,
    fallback,
  }: { envName: string; parse: (raw: string | undefined, name: string, fallback: number) => number; fallback: number },
): string {
  const isFromFlag = typeof args[flag] === 'string';
  try {
    return String(parse(isFromFlag ? (args[flag] as string) : process.env[envName], isFromFlag ? `--${flag}` : envName, fallback));
  } catch (e) {
    console.error(`storydiff: ${(e as Error).message}. See storydiff --help.`);
    process.exit(1);
  }
}
/**
 * Both sides come from one machine and one browser, so unchanged stories match exactly, and a low
 * tolerance is safe. At pixelmatch's own 0.1 (still the web action's default) a box that goes from
 * white to #e5e5e5, or an outline button that loses its round corners, is unchanged.
 */
const DEFAULT_THRESHOLD = 0.03;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=ExperimentalWarning`.trim(),
  MIN_DIFF_PIXELS: numberOption('min-diff-pixels', { envName: 'MIN_DIFF_PIXELS', parse: minDiffPixelsOf, fallback: 20 }),
  PIXELMATCH_THRESHOLD: numberOption('threshold', {
    envName: 'PIXELMATCH_THRESHOLD',
    parse: thresholdOf,
    fallback: DEFAULT_THRESHOLD,
  }),
  STORYDIFF_IGNORE_STORY_NAMES: opt('ignore-story-names', process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants'),
};

/** Until all of this script is an effect. */
const run = <A, E>(effect: Effect.Effect<A, E, NodeServices>): Promise<A> => Effect.runPromise(Effect.provide(effect, nodeServices));

/** What to undo before the process ends early (a failure, Ctrl+C), newest last. */
const cleanups: (() => void)[] = [];
/** Undo nothing any more: it is done, or no longer to be undone. False when it was undone already. */
function forget(undo: () => void): boolean {
  const at = cleanups.indexOf(undo);
  if (at !== -1) cleanups.splice(at, 1);
  return at !== -1;
}
function fail(message: string): never {
  console.error(`\nstorydiff: ${message}`);
  for (const undo of cleanups.splice(0).reverse()) undo();
  process.exit(1);
}
const step = (message: string): void => console.log(`\n▸ ${message}`);
/** What makes this run's result less sure than it looks: printed as it comes up, and in the JSON. */
const warnings: string[] = [];
function warn(message: string): void {
  warnings.push(message);
  console.warn(`\n! ${message}`);
}
/** Do something to one of storydiff's folders; stops when it holds files of the user's. */
function ownFolder(use: () => void): void {
  try {
    use();
  } catch (e) {
    fail((e as Error).message);
  }
}

/** The command that is waited for: a signal stops it before the cleanups run. */
let running: ChildProcess | null = null;
/** The checkout of the base, while git makes it: a signal stops that too. */
let checkingOut: Fiber.Fiber<unknown, unknown> | null = null;
/** Set once a signal is being handled: a child that ends then is not reported as a failure. */
let isStopping = false;
/** The React Native capture under way: it stops Metro and Expo Go itself, however long that takes. */
let nativeCapture: ChildProcess | null = null;
const isWindows = process.platform === 'win32';
/**
 * Run a command without blocking the event loop (unlike spawnSync, during which no signal handler
 * can run), streaming its output; resolves false if it failed, and never once a signal stops it.
 * It runs in a session of its own, so also in a process group of its own: what it starts (`a && b`
 * runs in a shell) can be stopped with it, except a process that leaves the group. The session has no
 * terminal, so there is no keyboard input, and a question on /dev/tty fails too.
 */
function runChild(
  command: string,
  commandArgs: string[],
  options: { cwd?: string; shell?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const stdio: StdioOptions = args.json ? ['ignore', 2, 2] : ['ignore', 'inherit', 'inherit'];
    const child = spawn(command, commandArgs, { env, ...options, stdio, detached: !isWindows });
    running = child;
    const ended = (code: number | null): void => {
      if (running === child) running = null;
      if (!isStopping) resolve(code === 0);
    };
    child.once('error', () => ended(null));
    child.once('exit', ended);
  });
}
/** Signal the process group of a runChild() child (Windows: its process tree); false when none of it is left. */
function signalTree(child: ChildProcess, sig: NodeJS.Signals | 0): boolean {
  if (!child.pid) return false; // it never started
  if (isWindows) {
    // No process groups and no signals there: end the tree at once.
    const isRunning = child.exitCode === null && child.signalCode === null;
    if (isRunning && sig) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return isRunning;
  }
  try {
    process.kill(-child.pid, sig);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
/** Give what a signal stops this long to end by itself. */
const STOP_TIMEOUT_MS = 5000;
/** Undo what was set up, and exit as a signal does. */
function exitOnSignal(signal: StopSignal): never {
  for (const undo of cleanups.splice(0).reverse()) undo();
  process.exit(SIGNAL_EXIT[signal]);
}
/** Stop whatever runs, undo what was set up (the base checkout), and exit as a signal does. */
async function stopOnSignal(signal: StopSignal): Promise<void> {
  if (isStopping) return;
  isStopping = true;
  console.error(`\nstorydiff: stopped (${signal})`);
  if (nativeCapture) {
    // Right when it ends: the run would go on with a capture that is not complete.
    nativeCapture.once('exit', () => exitOnSignal(signal));
    nativeCapture.kill('SIGTERM');
    return;
  }
  if (checkingOut) await Effect.runPromise(Fiber.interrupt(checkingOut));
  const child = running;
  // SIGQUIT would end the capture before it closes the browser, whose temporary profile would stay.
  if (child && signalTree(child, signal === 'SIGQUIT' ? 'SIGTERM' : signal)) {
    // The shell can end before the commands it ran: wait for all of them, or they would go on in a
    // checkout that is being removed.
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    while (signalTree(child, 0) && Date.now() < deadline) await sleep(50);
    signalTree(child, 'SIGKILL');
  }
  exitOnSignal(signal);
}
/** Run git commands that can take long; they can be stopped as runChild's can. */
const runStoppable = <A, E>(effect: Effect.Effect<A, E, NodeServices>): Promise<A> =>
  new Promise((resolve, reject) => {
    const fiber = Effect.runFork(Effect.provide(effect, nodeServices));
    checkingOut = fiber;
    const keepAlive = setInterval(() => {}, 60_000); // as runMain() does
    void Effect.runPromise(Fiber.join(fiber)).then(
      (result) => {
        clearInterval(keepAlive);
        checkingOut = null;
        resolve(result);
      },
      (e: unknown) => {
        if (!isStopping) reject(e as Error);
      },
    );
  });
/** Run one of the storydiff scripts; false if it failed. */
const script = (name: string, scriptArgs: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<boolean> =>
  runChild(process.execPath, [path.join(scripts, name + ext), ...scriptArgs], { env: { ...env, ...extraEnv } });

/** Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). */
async function ensureBrowser(): Promise<void> {
  if (fs.existsSync(chromium.executablePath())) return;
  step('Downloading Chromium for screenshots (once per Playwright version)');
  const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  if (!(await runChild(process.execPath, [playwrightCli, 'install', 'chromium']))) {
    fail('Downloading Chromium failed. Try: npx playwright install chromium');
  }
}

/** Run a Storybook build that must leave a new build in `staticPath`; stops with `failure` when the command fails. */
async function buildStorybook(staticPath: string, build: () => Promise<boolean>, failure: string): Promise<void> {
  const earlier = setAsideEarlierBuild(staticPath);
  cleanups.push(earlier.restore);
  if (!(await build())) fail(failure);
  if (!fs.existsSync(path.join(staticPath, 'index.json'))) {
    const old = earlier.from && ` The Storybook there is an earlier one (${earlier.from.toLocaleString()}), and is not compared.`;
    fail(
      `The build command left no Storybook build in ${staticPath} (no new index.json).${old ?? ''} ` +
        `--static-dir must name the folder that --build-command (${buildCommand}) writes to.`,
    );
  }
  forget(earlier.restore);
}

/** Stop when the build in `staticPath` has no story to compare: a wrong stories glob must not pass as "nothing changed". */
function requireStories(staticPath: string): void {
  const count = (ignored: string): number => {
    try {
      return listStories(staticPath, ignored).length;
    } catch (e) {
      return fail(`${path.join(staticPath, 'index.json')} cannot be read: ${(e as Error).message}`);
    }
  };
  const ignored = env.STORYDIFF_IGNORE_STORY_NAMES ?? '';
  if (count(ignored)) return;
  const all = count('');
  if (all) fail(`No stories to compare: --ignore-story-names (${ignored}) skips all ${all} of them.`);
  fail('No stories found: the Storybook of your working tree is empty. Check the `stories` globs in .storybook/main.');
}

/** Take the screenshots of a build of `checkout` into `out`; `side` names it in the warnings. */
async function capture(staticPath: string, out: string, side: string, checkout: string): Promise<void> {
  ownFolder(() => resetFolder(out));
  const didSucceed = await script('capture', [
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
  if (!fs.existsSync(path.join(out, 'manifest.json'))) {
    fail('Taking screenshots failed (see above).');
  }
  // Printed already, by the capture.
  for (const m of readJson<ManifestEntry[]>(path.join(out, 'manifest.json')))
    if (m.unsettled) warnings.push(`${m.title} › ${m.name} [${m.theme}], ${side}: ${m.unsettled}`);
  if (!didSucceed)
    console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
}

// ---- resolve what to compare ----
const repoRoot = (await run(git(['rev-parse', '--show-toplevel']))) ?? fail('Run storydiff inside a git repository.');
if (args['clear-approvals']) {
  try {
    const file = approvalsPath(repoRoot);
    const didExist = fs.existsSync(file);
    fs.rmSync(file, { force: true });
    console.log(didExist ? `Cleared the approvals (${file})` : `No saved approvals (${file})`);
  } catch (e) {
    fail(`Cannot clear the approvals: ${(e as Error).message}`);
  }
  process.exit(0);
}
/** One for the repository, whichever of its worktrees this is and whatever --out says. */
const cacheFolder = path.join(await run(mainCheckout(repoRoot)), WORK_FOLDER, 'cache');
const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;
/** Say what is in the cache and not storydiff's: it does not count, and is never removed. */
function sayLeft(left: string[]): void {
  if (left.length) console.log(`Left in ${cacheFolder}, as this version of storydiff did not make them: ${left.toSorted().join(', ')}`);
}
if (args['clear-cache']) {
  try {
    const { freed, left } = clearCache(cacheFolder);
    console.log(`Cleared the cache of base screenshots: ${megabytes(freed)} freed (${cacheFolder})`);
    sayLeft(left);
  } catch (e) {
    fail(`Cannot clear the cache: ${(e as Error).message}`);
  }
  process.exit(0);
}
const prefix = (await run(git(['rev-parse', '--show-prefix']))) ?? ''; // cwd relative to the repo root
const isCommit = async (ref: string): Promise<boolean> =>
  (await run(git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))) !== null;
if (!(await isCommit('HEAD'))) fail('This repository has no commits yet, so there is nothing to compare with. Commit your work first.');
/** Why a commit is not here, in a clone that has only the newest ones (what CI makes by default). */
const shallowHint =
  (await run(git(['rev-parse', '--is-shallow-repository']))) === 'true'
    ? '\nThis is a shallow clone, which lacks older commits. Get them with "git fetch --unshallow" (in actions/checkout: fetch-depth: 0).'
    : '';
const wanted = options.ref;
/** The first of these that is there. */
async function firstCommit(refs: (string | null)[]): Promise<string | undefined> {
  for (const ref of refs) if (ref && (await isCommit(ref))) return ref;
  return undefined;
}
const baseLabel = wanted
  ? // A branch that only exists on the remote works by its short name too.
    ((await firstCommit([wanted, `origin/${wanted}`])) ?? fail(`Unknown branch or ref: ${wanted}${shallowHint}`))
  : ((await firstCommit([
      await run(git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])),
      'origin/main',
      'origin/master',
      'main',
      'master',
    ])) ?? fail(`Cannot find the default branch. Pass it: storydiff <branch>${shallowHint}`));
// Compare with where this branch forked off, like a pull request does. For a commit that is
// already an ancestor (a tag, HEAD~3) this is that commit itself.
const baseSha = (await run(git(['merge-base', 'HEAD', baseLabel]))) ?? fail(`No common ancestor with ${baseLabel}.${shallowHint}`);
const shortBase = baseSha.slice(0, 7);

// Now, not after the builds and the screenshots, which take minutes.
if (args.review && typeof args.port === 'string') await checkPort(Number(args.port)).catch((e: unknown) => fail((e as Error).message));

/** Where the approvals are kept, for --review. */
let approvalsFile = '';
/** The saved approvals, for --review. A file that cannot be read stops the review. */
function savedApprovals(): ReturnType<typeof readApprovals> {
  try {
    approvalsFile ||= approvalsPath(repoRoot);
    return readApprovals(approvalsFile);
  } catch (e) {
    fail(`Cannot keep approvals: ${(e as Error).message}`);
  }
}
if (args.review) savedApprovals(); // now too, not only after the builds

/** Why there is nothing at the base to build (this folder, or its Storybook, is new since then), or null. */
async function missingAtBase(): Promise<string | null> {
  const isFolderNew = prefix !== '' && (await run(git(['cat-file', '-e', `${baseSha}:${prefix.replace(/\/$/, '')}`]))) === null;
  if (isFolderNew) return `${prefix} does not exist at ${shortBase}`;
  if (platform !== 'web' || !fs.existsSync('.storybook')) return null;
  // A config folder of another name, or a script of package.json, can be the Storybook of the base.
  const files = (await run(git(['ls-tree', '-r', '--name-only', baseSha]))) ?? '';
  const isThere = /storybook/i.test(files) || /storybook/i.test((await run(git(['show', `${baseSha}:./package.json`]))) ?? '');
  return isThere ? null : `There is no Storybook at ${shortBase}`;
}
const missing = await missingAtBase();
if (missing && platform === 'web') warn(`${missing}, so there is nothing to compare with: every story shows as added.`);
else if (missing) fail(`${missing}, so there is nothing to compare with.`);

const lastHead = path.join(work, 'head');
/** Where a simulator's screenshots of the base are taken: Metro's log stays there when that fails, as in head/. */
const nativeBase = path.join(work, 'base');
// A review waits for a person: its report stays its own, whatever is run meanwhile.
const outDir = args.review ? reviewFolder(work) : path.join(work, 'out');
try {
  fs.accessSync(os.tmpdir(), fs.constants.W_OK);
} catch {
  fail(`The temp folder ${os.tmpdir()} does not exist, or cannot be written to. Set TMPDIR to one that can.`);
}
// Now, not after the builds: they are checked again just before anything in them is removed.
for (const dir of [lastHead, outDir, ...(platform === 'web' ? [] : [nativeBase])]) ownFolder(() => checkFolder(dir));
ownFolder(() => checkCache(cacheFolder));
if (path.relative(cacheFolder, work).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(cacheFolder, work)))
  fail(`--out ${work} is in the cache of base screenshots (${cacheFolder}), whose oldest folders are removed. Pass another folder.`);
// From here on a signal must not leave anything behind: this run's folder, a build that runs, the base
// checkout (a full one, and an entry in `git worktree list`), or the device changed.
const stopHandling = onStopSignals((signal) => void stopOnSignal(signal));
// What this run makes goes to a folder of its own, and takes the place of the last run's when it is
// complete. (A device has one run at a time, whose errors name files in head/: that stays in place.)
let runDir = '';
ownFolder(() => {
  runDir = makeRunFolder(work);
});
const headBuild = path.join(runDir, 'storybook');
const headDir = platform === 'web' ? path.join(runDir, 'head') : lastHead;
const baseDir = path.join(runDir, 'base');
if (detected.note) console.log(`\n${detected.note}`);
const baseInstall = opt('base-install', '') || null;
const outdated =
  baseInstall === null && !missing ? dependencyWarning(await run(changedLockfiles({ repoRoot, prefix, baseSha })), shortBase) : null;
if (outdated) warn(outdated);

/**
 * Check the base commit out into a throwaway worktree (your files are never touched), give it
 * dependencies, and run `use` in the folder that matches the current one.
 */
async function withBaseTree<T>(use: (treeCwd: string) => Promise<T>): Promise<T> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-base-'));
  let isRemoved = false;
  const remove = (): void => {
    if (isRemoved) return;
    isRemoved = true;
    const git = (...gitArgs: string[]): unknown => spawnSync('git', gitArgs, { stdio: 'ignore' });
    git('worktree', 'remove', '--force', '--force', tree); // twice: a checkout that was stopped is locked
    fs.rmSync(tree, { recursive: true, force: true });
    git('worktree', 'prune');
  };
  cleanups.push(remove);
  try {
    step(`Checking out ${baseLabel} (${shortBase}) into a temporary worktree`);
    const added = await runStoppable(runGit(['worktree', 'add', '--quiet', '--detach', '--force', tree, baseSha], process.cwd()));
    if (!added.ok) fail(`The base could not be checked out: git worktree add failed.\n${added.said}`);
    if (added.said) console.warn(added.said); // of a hook
    const submodules = await runStoppable(checkOutSubmodules({ repo: repoRoot, tree, sha: baseSha }));
    if (submodules.filled.length) console.log(`Submodules at ${shortBase}: ${submodules.filled.join(', ')}`);
    const treeCwd = path.join(tree, prefix);
    if (baseInstall !== null) {
      for (const { at, reason } of submodules.missing)
        console.warn(
          `! The submodule ${at} could not be checked out for ${shortBase}, unless the --base-install command gets it: ${reason}`,
        );
      step(`Installing base dependencies: ${baseInstall}`);
      if (!(await runChild(baseInstall, [], { cwd: treeCwd, shell: true }))) fail('Installing base dependencies failed.');
    } else {
      // Your installed dependencies, with workspace packages taken from the base checkout.
      const linked = linkDependencies(repoRoot, tree);
      if (linked.workspace.length) console.log(`Workspace packages from ${shortBase}: ${linked.workspace.join(', ')}`);
      for (const { dir, entry } of linked.unbuilt) {
        console.warn(
          `! ${dir} at ${shortBase} has no ${entry} (it is built, not committed). If the base build fails, pass --base-install "<command that installs and builds>".`,
        );
      }
    }
    for (const submodule of submodules.missing) {
      if (!(await run(isEmptySubmodule(tree, submodule.at)))) continue; // the command got it
      isBaseWhole = false;
      warn(missingSubmoduleWarning(submodule, { shortBase, isInstalled: baseInstall !== null }));
    }
    return await use(treeCwd);
  } finally {
    if (forget(remove)) remove();
  }
}

/** False when the base was built without a submodule: its screenshots are not kept, as the submodule may be there next time. */
let isBaseWhole = true;
/** The device the stories were captured on (React Native). */
let device: ReadyDevice | undefined;
/** Why a React Native run has no accessibility results. */
let a11yNote: string | undefined;

/** What the base is built with, unless --base-install gives it dependencies of its own. */
const dependencies = baseInstall === null ? await run(installedDependencies({ repoRoot, prefix })) : null;

/**
 * Everything that decides what the base screenshots look like, and the name in the cache that says
 * so: changing any of them (or updating storydiff or Playwright) takes the screenshots again.
 */
async function webCacheEntry(): Promise<{ name: string; inputs: Record<string, unknown> }> {
  const requireHere = createRequire(import.meta.url);
  const version = (file: string): string => readJson<{ version: string }>(file).version;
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
    emptySubmodules: await run(emptySubmodules(repoRoot)),
    storydiff: version(path.join(scripts, '..', 'package.json')),
    playwright: version(requireHere.resolve('playwright/package.json')),
  };
  const key = crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16);
  return { name: `${shortBase}-${safe(themes)}-${key}`, inputs };
}

/** Wait for other runs that write to `folder`, saying so, and keep them out until the returned function is called. */
const lockOut = (folder: string, doing: string): Promise<() => void> =>
  lockFolder(folder, {
    doing,
    onWait: ({ pid, file }) =>
      console.log(
        `Another storydiff run (pid ${pid}) ${doing}: waiting for that, ${MAX_WAIT_MINUTES} minutes at most (lock file: ${file}).`,
      ),
  });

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
function keepCached(entry: string): void {
  try {
    const kept = path.join(runDir, 'cache');
    copyFolder(baseDir, kept);
    checkCache(cacheFolder);
    refuseLink(entry);
    makeWorkFolder(path.dirname(cacheFolder));
    replaceFolder(kept, entry);
  } catch (e) {
    console.warn(`\n! The screenshots of ${shortBase} are not kept for the next run: ${(e as Error).message}`);
  }
}

/**
 * Fill `baseDir` from the cache, or else with `take`, which says whether its screenshots can be kept.
 * Of the runs that need the same ones, in any worktree, one takes them and the others wait for it.
 */
async function provideBase(name: string, take: () => Promise<boolean>): Promise<void> {
  const entry = path.join(cacheFolder, name);
  const doing = `is taking the screenshots of ${shortBase}`;
  const unlock = args['no-cache']
    ? null
    : await lockOut(entry, doing).catch((e: unknown) => console.warn(`\n! ${(e as Error).message}\nGoing on without waiting.`));
  if (!args['no-cache'] && takeCached(entry)) step(`Reusing the cached screenshots of ${shortBase} (--no-cache takes them again)`);
  else if (await take()) keepCached(entry);
  unlock?.();
  try {
    const { freed, left } = trimCache(cacheFolder, { used: entry, maxBytes: Number(opt('cache-limit', '1000')) * 1e6 });
    if (freed) console.log(`Removed the least recently used base screenshots from the cache: ${megabytes(freed)} freed (--cache-limit)`);
    sayLeft(left);
  } catch (e) {
    console.warn(`\n! The cache cannot be kept to its size: ${(e as Error).message}`);
  }
}

if (platform === 'web') {
  const cached = await webCacheEntry(); // before the build, which can change what it is made of

  // ---- head: the working tree as it is, uncommitted changes included ----
  step(`Building Storybook for your working tree: ${buildCommand}`);
  // Every run in this folder builds to the same place: one at a time, and each takes a copy of its own.
  const unlock = await lockOut(path.resolve(staticDir), `is building into ${path.resolve(staticDir)}`).catch((e: unknown) =>
    fail((e as Error).message),
  );
  await buildStorybook(path.resolve(staticDir), () => runChild(buildCommand, [], { shell: true }), 'The Storybook build failed.');
  requireStories(path.resolve(staticDir));
  copyFolder(path.resolve(staticDir), headBuild);
  unlock();
  await ensureBrowser();
  step('Taking screenshots of your working tree');
  await capture(headBuild, headDir, 'in your working tree', process.cwd());

  // ---- base ----
  if (missing) {
    resetFolder(baseDir);
    fs.writeFileSync(path.join(baseDir, 'manifest.json'), '[]\n');
  } else {
    await provideBase(cached.name, async () => {
      await withBaseTree(async (treeCwd) => {
        step(`Building Storybook for ${shortBase}`);
        await buildStorybook(
          path.resolve(treeCwd, staticDir),
          () => runChild(buildCommand, [], { cwd: treeCwd, shell: true }),
          'The base Storybook build failed. If the base has different dependencies, or workspace packages that must be built first, pass --base-install "<install command>".',
        );
        step(`Taking screenshots of ${shortBase}`);
        await capture(path.resolve(treeCwd, staticDir), baseDir, `on ${shortBase}`, treeCwd);
        if (args.review) copyFolder(path.resolve(treeCwd, staticDir), path.join(baseDir, 'storybook'));
      });
      const isCaptured = readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json')).every((m) => m.file && !m.unsettled);
      if (!isCaptured)
        console.warn(`Some screenshots of ${shortBase} could not be taken, or not of a loaded story: they are not kept for the next run.`);
      // For whoever wonders why a run did not reuse them.
      fs.writeFileSync(path.join(baseDir, 'cache.json'), `${JSON.stringify(cached.inputs, null, 2)}\n`);
      return isCaptured && isBaseWhole;
    });
  }
  if (!missing && !readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json')).length)
    warn(`${shortBase} has no stories: all of yours show as added.`);
} else {
  // ---- React Native: Expo Go on an iPhone simulator or an Android emulator ----
  const appDir = process.cwd();
  if (!fs.existsSync(path.join(appDir, native.configPath))) {
    fail(`There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`);
  }
  if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim()))) {
    fail(`React Native stories are captured in the device's light and dark appearance: --themes ${themes} cannot be used.`);
  }
  const chosen = await chooseDevice(native).catch((e: unknown) => fail((e as Error).message));
  if (chosen.warning) console.warn(`\n! ${chosen.warning}`);
  let sdk: number;
  try {
    sdk = expoSdk(appDir);
  } catch (e) {
    fail((e as Error).message);
  }

  const undoDevice: (() => void)[] = [];
  const restoreDevice = (): void => {
    for (const undo of undoDevice.splice(0).reverse()) {
      try {
        undo();
      } catch {
        // the device is gone already
      }
    }
  };
  cleanups.push(restoreDevice);
  step(`Preparing ${chosen.device.name}${chosen.device.platform === 'ios' ? ` (${chosen.device.os})` : ''}`);
  const picked = await prepareDevice(chosen.device, { appDir, log: (m) => console.log(m), undo: undoDevice }).catch((e: unknown) =>
    fail((e as Error).message),
  );
  device = picked;
  const settings = {
    a11y: !args['no-a11y'],
    configPath: native.configPath,
    startCommand: native.startCommand,
    ignoreStoryNames: env.STORYDIFF_IGNORE_STORY_NAMES ?? '',
    mask: process.env.STORYDIFF_SCREENSHOT_MASK || 'black', // the capture script's default
    baseInstall: opt('base-install', ''),
    emptySubmodules: await run(emptySubmodules(repoRoot)),
    dependencies,
    environment: buildEnvironment(),
    expoSdk: sdk,
    screen: picked.screen,
    folder: prefix,
  };

  /** The stories captured into `out`, and whether every one of them was (only then may a base be cached). */
  const captureSide = async (dir: string, out: string, what: string): Promise<{ entries: ManifestEntry[]; complete: boolean }> => {
    await picked.pin?.().catch((e: unknown) => fail((e as Error).message));
    const didSucceed = await captureNative({
      appDir: dir,
      out,
      device: picked,
      themes,
      options: native,
      env,
      a11y: !args['no-a11y'],
      // The capture process does not get the terminal's Ctrl+C (it runs detached): it is stopped from here.
      stdio: ['ignore', args.json ? 2 : 'inherit', args.json ? 2 : 'inherit'],
      onChild: (c) => {
        nativeCapture = c;
      },
      cleanups,
    });
    const manifest = path.join(out, 'manifest.json');
    if (!fs.existsSync(manifest)) fail(nativeCaptureFailure(out, what));
    if (picked.isPinned?.() === false)
      fail(
        `Android restarted the status bar of ${picked.name} during the capture, so its screenshots cannot be compared. Run storydiff again.`,
      );
    if (!didSucceed)
      console.warn('Some stories could not be captured (see above): they are not compared, and are listed again below the totals.');
    const entries = JSON.parse(fs.readFileSync(manifest, 'utf8')) as ManifestEntry[];
    return { entries, complete: completeCapture({ exitedOk: didSucceed, manifest: entries }) };
  };

  try {
    // ---- head: the working tree as it is, uncommitted changes included ----
    step(`Taking screenshots of your working tree on ${picked.name} (Metro bundles the stories first: about a minute)`);
    const head = (await captureSide(appDir, headDir, 'your working tree')).entries;
    if (!head.length) {
      fail(`Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`);
    }

    // ---- base ----
    await provideBase(nativeCacheName(shortBase, themes, { ...picked, settings }), () =>
      withBaseTree(async (treeCwd) => {
        step(`Taking screenshots of ${shortBase} on ${picked.name}`);
        const base = await captureSide(treeCwd, nativeBase, shortBase);
        if (!base.entries.length && fs.existsSync(path.join(treeCwd, native.configPath))) {
          console.warn(
            `! ${shortBase} listed no stories: every story will show as added. If its dependencies differ, pass --base-install "<install command>".`,
          );
        }
        ownFolder(() => replaceFolder(nativeBase, baseDir));
        // A later run would show the missing stories as added: compare with this capture once, then drop it.
        if (!base.complete) console.warn(`! Not all of ${shortBase} was captured: its screenshots are used for this run only, not cached.`);
        return base.complete && isBaseWhole;
      }),
    );
  } finally {
    forget(restoreDevice);
    restoreDevice();
  }
  // Never "no issues" for a run that checked nothing: the report and --json say why instead.
  a11yNote = nativeA11yNote(headDir, Boolean(args['no-a11y']));
  if (a11yNote && !args['no-a11y']) console.warn(`\n! Accessibility not checked: ${a11yNote}`);
}

// ---- diff + report ----
step('Comparing');
const madeDir = path.join(runDir, 'out');
resetFolder(madeDir);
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
if (!(await script('diff', diffArgs, { STORYDIFF_CAPTURE: JSON.stringify(captureInfo) }))) fail('Diffing failed.');
const reportJson = path.join(outDir, 'report.json');
const reportHtml = path.join(outDir, 'storydiff-report.html');
const branch = (await run(git(['rev-parse', '--abbrev-ref', 'HEAD']))) ?? 'HEAD';
const reviewToken = crypto.randomBytes(24).toString('hex');
/** Loaded when it is called: Hono, which serves the files, would slow down the start of every other run. */
const startStatic = async (dir: string): Promise<StaticServer> => {
  const server = await import('./review/static.ts').catch((e: Error) => fail(`Cannot load the server of the live stories: ${e.message}`));
  return server.startStatic(dir);
};
// With --review the built Storybooks are served, each at the root of a port of its own (as capture serves
// them, so that absolute URLs such as /fonts/x.woff2 work), and stories can be used live in the report.
const baseBuild = path.join(baseDir, 'storybook');
const liveHead = args.review && platform === 'web' ? await startStatic(headBuild).catch(() => null) : null;
const liveBase = liveHead && fs.existsSync(baseBuild) ? await startStatic(baseBuild).catch(() => null) : null;
const live = liveHead && {
  head: `http://127.0.0.1:${liveHead.port}`,
  base: liveBase && `http://127.0.0.1:${liveBase.port}`,
};
const isReportWritten = await script(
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
ownFolder(() => {
  if (!isReportWritten) {
    // What it left can be cut short (a full disk), and with --review the page holds the run's token.
    for (const file of ['storydiff-report.html', 'review.json']) fs.rmSync(path.join(madeDir, file), { force: true });
  }
  if (headDir !== lastHead) replaceFolder(headDir, lastHead);
  replaceFolder(madeDir, outDir);
  if (args.review) removeOldReviews(work);
});
stopHandling(); // nothing is left to undo, and --review has handlers of its own

const reportData = JSON.parse(fs.readFileSync(reportJson, 'utf8')) as Report;
const { totals } = reportData;
/** Stories that could not be captured on a side: neither changed nor unchanged, and never passed over. */
const errors = reportData.errors ?? [];
const notCaptured = [...new Set(errors.map((e) => e.id))];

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
const NOTHING: ReviewResult = { approved: [], rejected: [], undecided: [], stories: { approved: [], rejected: [], undecided: [] } };
/** With --json: the result as the last line of stdout. Then exit. */
let wasReviewOpened = false;
function finish(code: number, review: ReviewOutcome = outcome('not-run', NOTHING)): never {
  if (args.json) {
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
  if (wasReviewOpened) focusTerminal({ json: Boolean(args.json), disabled: Boolean(args['no-focus']) });
  process.exit(code);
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

function openInBrowser(target: string): void {
  const [cmd, cmdArgs] =
    process.platform === 'darwin'
      ? ['open', [target]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', target]]
        : ['xdg-open', [target]];
  spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref();
}

// The comparison is done and kept: only the page is missing.
if (!isReportWritten) {
  const isLarger = !args['no-unchanged-screenshots'] && reportData.items.some((i) => i.status === 'unchanged' && i.images);
  const hint = isLarger ? ' If it is too large, pass --no-unchanged-screenshots.' : '';
  warn(`Writing the HTML report failed; the results are in ${reportJson}.${hint}`);
  finish(1);
}

if (args.review) {
  // The page with the run's token is served from memory only. The report left on disk is a plain one:
  // whoever can read the file later (a backup, a tool that uploads .storydiff/) finds no token in it. Nor
  // does it look for live stories: their servers stop with the review, and another program can take the ports.
  const reviewPage = fs.readFileSync(reportHtml, 'utf8');
  const plain = reviewPage
    .replace(`,"review":${JSON.stringify({ api: '/api', token: reviewToken })}`, '')
    .replace(`,"live":${JSON.stringify(live)}`, '');
  fs.writeFileSync(reportHtml, plain.replaceAll(reviewToken, ''));
  console.log(`The report is in ${reportHtml}`);
  const items = (JSON.parse(fs.readFileSync(path.join(outDir, 'review.json'), 'utf8')) as { items: ReviewItem[] }).items;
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
  if (!items.length) finish(printEnd(errors.length ? 'No story changed' : 'Nothing to review', NOTHING), outcome(passed, NOTHING));
  console.log(`Approvals are saved in ${approvalsFile}`);
  const savedNow = (): ReviewResult => {
    const saved = savedApprovals();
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
  };
  if (savedNow().undecided.length === 0) {
    resetRejections(approvalsFile);
    const code = printEnd(`All ${storiesText} were already approved`, errors.length ? savedNow() : NOTHING);
    finish(code, outcome(passed, savedNow()));
  }
  const wantedPort = typeof args.port === 'string' ? Number(args.port) : 0;
  /** The server, once it runs: a signal can come before. */
  const started: { review?: Awaited<ReturnType<typeof startReview>> } = {};
  /** Set by the first way the review ends (all approved, submitted, a signal, --timeout): the others do nothing. */
  let isEnding = false;
  const forever = new Promise<never>(() => {});
  const stop = async (message: string, footer = '', isSubmitted = false): Promise<never> => {
    if (isEnding) return forever; // a second Ctrl+C, or a signal while the result is printed and the server closes
    isEnding = true;
    const result = started.review?.result() ?? savedNow();
    const text = [message, formatResult(result, hasManyThemes), formatErrors(errors, hasManyThemes), footer];
    console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
    await started.review?.close();
    // Signals and timeouts leave the review incomplete; a submission is rejected when anything was rejected.
    finish(1, outcome(isSubmitted && result.rejected.length ? 'rejected' : 'incomplete', result));
  };
  const notFinished = (why: string): string => `${why}: ${summary(started.review?.result() ?? savedNow())}`;
  // Before the server starts, and so before the URL is printed: whoever reads it (a person, a hook, a
  // test) may stop the review at once, and a signal that comes before its handler would kill the
  // process without the summary.
  onStopSignals(() => void stop(notFinished('Review not finished')));
  const review = await startReview({ html: reviewPage, items, token: reviewToken, file: approvalsFile, port: wantedPort }).catch(
    (e: Error) => fail(`Cannot start the review server: ${e.message}`),
  );
  started.review = review;
  const timeout = typeof args.timeout === 'string' ? Number(args.timeout) : 0;
  if (timeout > 0) {
    setTimeout(() => void stop(notFinished(`Review not finished after ${args.timeout} minutes`)), timeout * 60_000).unref();
  }

  console.log(`\nReview ${storiesText} (${savedNow().stories.approved.length} approved already): ${review.url}`);
  console.log('Waiting until every story is approved, or you press Submit review. Ctrl+C stops without approving.');
  if (!args['no-open']) {
    openInBrowser(review.url);
    wasReviewOpened = true; // the browser took the focus: take it back at the end
  }

  const how = await review.ended;
  const result = review.result();
  if (how === 'submitted') {
    // Everything goes to stderr when the exit code is 1: a failed hook or tool shows that.
    await stop(`review submitted: ${summary(result)}`, closingLine(result), true);
  }
  if (isEnding) await forever; // a signal came first: it prints the result and exits
  isEnding = true;
  if (!errors.length) console.log();
  const code = printEnd(`All ${storiesText} approved`, result);
  await review.close();
  finish(code, outcome(passed, result));
}

console.log(`Report: ${reportHtml}`);
if (!args['no-open']) openInBrowser(reportHtml);
// A story that could not be compared may have changed: it fails the check too.
const isDifferent = totals.changed + totals.added + totals.removed + errors.length > 0;
finish(args['fail-on-changes'] && isDifferent ? 1 : 0);
