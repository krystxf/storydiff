#!/usr/bin/env node
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [branch] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { chromium } from 'playwright';

import {
  isRunning,
  linkDependencies,
  minDiffPixelsOf,
  processTree,
  readJson,
  safe,
  themesProblem,
  thresholdOf,
  type ManifestEntry,
  type Report,
} from './lib.ts';
import { ensureExpoGo } from './native/expo-go.ts';
import { choosePlatform, type Detected } from './native/platform.ts';
import {
  captureNative,
  completeCapture,
  nativeA11yNote,
  nativeCaptureFailure,
  nativeOptions,
  NATIVE_THRESHOLD,
  type NativeOptions,
} from './native/run.ts';
import { loadSimulators } from './native/shared.ts';
import {
  deviceScale,
  listDevices,
  nativeCacheName,
  prepareDevice,
  resolveDevice,
  simulatorProblem,
  type Device,
  type Prepared,
} from './native/simulator.ts';
import { makeReviewFolder } from './review-folder.ts';
import {
  approvalsPath,
  checkPort,
  closingLine,
  decideStories,
  focusTerminal,
  formatErrors,
  formatResult,
  groupErrors,
  groupStories,
  plural,
  readApprovals,
  resetRejections,
  startReview,
  startStatic,
  summary,
  type ReviewItem,
  type ReviewResult,
} from './review.ts';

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
  --themes <list>         Storybook themes to capture (React Native: the simulator's appearance,
                          light and dark only). Default: light,dark
  --ignore-story-names <list>  Story-name substrings to skip. Default: All Variants
  --min-diff-pixels <n>   Ignore diffs smaller than this. Default: 20
  --threshold <0-1>       Per-pixel color sensitivity. Default: 0.1 (React Native: 0.03)
  --out <dir>             Work and output directory. Default: .storydiff
  --base-install <cmd>    Install dependencies in the base checkout with this command instead of
                          reusing your node_modules (use it when the base has different deps).
  --no-a11y               Skip the accessibility checks (axe-core on the web; for React Native, the
                          checks of the storydiffA11y decorator, which the app must include).
  --no-cache              Rebuild the base screenshots even if this commit was captured before.
  --no-open               Do not open the report in the browser.
  --fail-on-changes       Exit with code 1 when stories changed. Not with --review.
  --review                Review the changes before you open a pull request (or in a git hook):
                          serve the report on 127.0.0.1 and wait until every changed story is
                          approved, or the review is submitted. A story is decided once for all its
                          themes. Exit 0 when all are approved; exit 1 when any is rejected (the
                          reasons are printed), not reviewed, or on Ctrl+C or --timeout. Approvals
                          are saved for your user, per repository, for those exact pixels (the path
                          is printed; STORYDIFF_STATE_DIR sets another folder).
  --port <n>              Port for --review. Default: a free one.
  --timeout <minutes>     With --review: give up (exit 1) after this long. Default: 0, no limit.
  --json                  Print one JSON object with the result as the last thing on stdout; all other
                          output goes to stderr. For scripts and coding agents.
  --no-focus              With --review on macOS, do not bring the terminal back to the front when the
                          review ends (also: STORYDIFF_NO_FOCUS=1).
  --clear-approvals       Forget this repository's saved approvals and exit.

React Native stories are captured in Expo Go on an iOS simulator (macOS with Xcode):
  --device <name|udid>    The iPhone simulator. Default: iPhone 18 Pro Max; when it is not installed,
                          the newest Pro Max, else the newest iPhone (a warning says which).
  --os <version>          The iOS version, when the device exists with several (e.g. 26.5).
  --config-path <dir>     The Storybook config folder. Default: .rnstorybook
  --start-command <cmd>   Starts Metro without opening the app.
                          Default: npx expo start --localhost --no-dev --minify
  --ws-port <n>           Port of the Storybook channel server. Default: a free one.
`;

// Flags that take no value, so `storydiff --no-open main` still reads `main` as the branch.
const FLAGS = new Set(['help', 'no-cache', 'no-open', 'no-a11y', 'fail-on-changes', 'review', 'clear-approvals', 'json', 'no-focus']);
// Options that take one (the next argument, or --name=value).
const VALUED = new Set([
  'base',
  'platform',
  'build-command',
  'static-dir',
  'themes',
  'ignore-story-names',
  'min-diff-pixels',
  'threshold',
  'out',
  'base-install',
  'port',
  'timeout',
  'device',
  'os',
  'config-path',
  'start-command',
  'ws-port',
]);

/** Edit distance, for "did you mean" on a mistyped option. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** An unknown option would swallow the next argument as its value: stop instead. */
function unknownOption(given: string): never {
  const name = given.replace(/^-+/, '');
  const near = [...FLAGS, ...VALUED]
    .map((known) => ({ known, d: distance(name, known) }))
    .filter(({ known, d }) => d <= Math.max(1, Math.floor(known.length / 4)) || (name.length >= 3 && known.startsWith(name)))
    .sort((x, y) => x.d - y.d)[0];
  console.error(`storydiff: unknown option ${given}${near ? ` (did you mean --${near.known}?)` : ''}. See storydiff --help.`);
  process.exit(1);
}

const args: Record<string, string | boolean> = {};
const positional: string[] = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h') args.help = true;
  else if (!a.startsWith('-')) positional.push(a);
  else if (!a.startsWith('--')) unknownOption(a);
  else if (a.includes('=')) {
    const name = a.slice(2, a.indexOf('='));
    if (!VALUED.has(name) && !FLAGS.has(name)) unknownOption(`--${name}`);
    args[name] = a.slice(a.indexOf('=') + 1);
  } else if (FLAGS.has(a.slice(2))) args[a.slice(2)] = true;
  else if (!VALUED.has(a.slice(2))) unknownOption(a);
  else if (i + 1 < argv.length) args[a.slice(2)] = argv[++i];
  else {
    console.error(`storydiff: ${a} needs a value. See storydiff --help.`);
    process.exit(1);
  }
}
if (args.help) {
  console.log(HELP);
  process.exit(0);
}
if (positional.length > 1) {
  console.error(`storydiff: expected one branch, got: ${positional.join(' ')}`);
  process.exit(1);
}
if (args.timeout !== undefined && !/^\d+(\.\d+)?$/.test(String(args.timeout))) {
  console.error('storydiff: --timeout needs a number of minutes, 0 or more (0: no limit). See storydiff --help.');
  process.exit(1);
}
// Both say what the exit code means: a review whose changes are all approved is a success, and --fail-on-changes would fail it.
if (args.review && args['fail-on-changes']) {
  console.error(
    'storydiff: --review and --fail-on-changes cannot be used together: with --review the exit code says whether the changes were approved (0) or not (1). Leave one out.',
  );
  process.exit(1);
}
for (const name of ['port', 'timeout']) {
  if (args[name] !== undefined && !/^\d+(\.\d+)?$/.test(String(args[name]))) {
    console.error(`storydiff: --${name} needs a number. See storydiff --help.`);
    process.exit(1);
  }
}
if (args.review && args.port !== undefined) {
  // Before the build and the screenshots, which take minutes.
  await checkPort(Number(args.port)).catch((e: Error) => {
    console.error(`storydiff: ${e.message} See storydiff --help.`);
    process.exit(1);
  });
}
// With --json stdout holds only the result: progress and messages move to stderr.
if (args.json) console.log = console.error;
const childStdio: 'inherit' | ['inherit', number, number] = args.json ? ['inherit', 2, 2] : 'inherit';
const opt = (name: string, fallback: string): string => (typeof args[name] === 'string' ? args[name] : fallback);

// A git hook runs with GIT_INDEX_FILE (and sometimes GIT_DIR) pointing at the commit being made:
// the temporary base worktree must not touch that index, so git finds the repository from cwd again.
for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX']) delete process.env[name];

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
const work = path.resolve(opt('out', '.storydiff'));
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
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=ExperimentalWarning`.trim(),
  MIN_DIFF_PIXELS: numberOption('min-diff-pixels', { envName: 'MIN_DIFF_PIXELS', parse: minDiffPixelsOf, fallback: 20 }),
  PIXELMATCH_THRESHOLD: numberOption('threshold', {
    envName: 'PIXELMATCH_THRESHOLD',
    parse: thresholdOf,
    fallback: platform === 'web' ? 0.1 : Number(NATIVE_THRESHOLD),
  }),
  STORYDIFF_IGNORE_STORY_NAMES: opt('ignore-story-names', process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants'),
};

/** What to undo before the process ends early (a failure, Ctrl+C), newest last. */
const cleanups: (() => void)[] = [];
let hasFailed = false;
function fail(message: string): never {
  hasFailed = true;
  console.error(`\nstorydiff: ${message}`);
  for (const undo of cleanups.splice(0).reverse()) undo();
  process.exit(1);
}
const step = (message: string): void => console.log(`\n▸ ${message}`);

function git(gitArgs: string[], cwd = process.cwd()): string | null {
  const r = spawnSync('git', gitArgs, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
type StopSignal = keyof typeof SIGNAL_EXIT;
/** Handle Ctrl+C (SIGINT), SIGTERM and SIGHUP with `handler`, until the returned function is called. */
function onStopSignals(handler: (signal: StopSignal) => void): () => void {
  const signals = Object.keys(SIGNAL_EXIT) as StopSignal[];
  for (const sig of signals) process.on(sig, handler);
  return () => {
    for (const sig of signals) process.removeListener(sig, handler);
  };
}
/** The command that runChild is waiting for: a signal stops it before the cleanups run. */
let running: ChildProcess | null = null;
/** Set once a signal is being handled: a child that ends then is not reported as a failure. */
let isStopping = false;
/**
 * Run a command without blocking the event loop (unlike spawnSync, during which no signal handler
 * can run), streaming its output; resolves false if it failed, and never once a signal stops it.
 */
function runChild(
  command: string,
  commandArgs: string[],
  options: { cwd?: string; shell?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { ...options, env: { ...env, ...options.env }, stdio: childStdio });
    running = child;
    const ended = (code: number | null): void => {
      if (running === child) running = null;
      if (!isStopping) resolve(code === 0);
    };
    child.once('error', () => ended(null));
    child.once('exit', ended);
  });
}
/** Stop whatever runs, undo what was set up (the base checkout), and exit as a signal does. */
function stopOnSignal(signal: StopSignal): void {
  if (isStopping) return;
  isStopping = true;
  console.error(`\nstorydiff: stopped (${signal})`);
  const done = (): never => {
    for (const undo of cleanups.splice(0).reverse()) undo();
    process.exit(SIGNAL_EXIT[signal]);
  };
  if (!running?.pid) return done();
  // A terminal's Ctrl+C reaches them already; a signal sent to storydiff alone does not.
  const pids = processTree(running.pid);
  const kill = (sig: NodeJS.Signals): void => {
    for (const pid of pids) {
      try {
        process.kill(pid, sig);
      } catch {
        // gone already
      }
    }
  };
  kill(signal);
  const start = Date.now();
  setInterval(() => {
    const isLate = Date.now() - start > 5000;
    if (isLate) kill('SIGKILL');
    if (isLate || !pids.some(isRunning)) done();
  }, 50);
}
/** Run one of the storydiff scripts; false if it failed. */
function script(name: string, scriptArgs: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<boolean> {
  return runChild(process.execPath, [path.join(scripts, name + ext), ...scriptArgs], { env: extraEnv });
}

/** Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). */
async function ensureBrowser(): Promise<void> {
  if (fs.existsSync(chromium.executablePath())) return;
  step('Downloading Chromium for screenshots (once per Playwright version)');
  const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  if (!(await runChild(process.execPath, [playwrightCli, 'install', 'chromium']))) {
    fail('Downloading Chromium failed. Try: npx playwright install chromium');
  }
}

function requireBuild(staticPath: string): void {
  if (fs.existsSync(path.join(staticPath, 'index.json'))) return;
  fail(`No Storybook build at ${staticPath}. Check --build-command and --static-dir.`);
}

async function capture(staticPath: string, out: string): Promise<void> {
  requireBuild(staticPath);
  fs.rmSync(out, { recursive: true, force: true });
  const ok = await runChild(process.execPath, [
    path.join(scripts, 'capture' + ext),
    '--static',
    staticPath,
    '--out',
    out,
    '--themes',
    themes,
    ...(args['no-a11y'] ? ['--no-a11y'] : []),
  ]);
  if (!fs.existsSync(path.join(out, 'manifest.json'))) {
    fail('Taking screenshots failed (see above).');
  }
  if (!ok) console.warn('Some stories could not be captured (see above): the report lists them as errors, not as changes.');
}

// ---- resolve what to compare ----
const repoRoot = git(['rev-parse', '--show-toplevel']) ?? fail('Run storydiff inside a git repository.');
if (args['clear-approvals']) {
  const file = approvalsPath(repoRoot);
  const had = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  console.log(had ? `Cleared the approvals (${file})` : `No saved approvals (${file})`);
  process.exit(0);
}
const prefix = git(['rev-parse', '--show-prefix']) ?? ''; // cwd relative to the repo root
const commit = (ref: string): string | null => git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
const wanted = positional[0] ?? (typeof args.base === 'string' ? args.base : undefined);
let baseLabel: string;
if (wanted) {
  // A branch that only exists on the remote works by its short name too.
  baseLabel = [wanted, `origin/${wanted}`].find((r) => commit(r) !== null) ?? fail(`Unknown branch or ref: ${wanted}`);
} else {
  const found = [git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']), 'origin/main', 'origin/master', 'main', 'master'].find(
    (r) => !!r && commit(r) !== null,
  );
  baseLabel = found ?? fail('Cannot find the default branch. Pass it: storydiff <branch>');
}
// Compare with where this branch forked off, like a pull request does. For a commit that is
// already an ancestor (a tag, HEAD~3) this is that commit itself.
const baseSha = git(['merge-base', 'HEAD', baseLabel]) ?? fail(`No common ancestor with ${baseLabel}.`);
const shortBase = baseSha.slice(0, 7);

// A review keeps its pictures and report in a folder of its own: another run must not change what it shows.
const runDir = args.review ? makeReviewFolder(work) : work;
const headDir = path.join(runDir, 'head');
const outDir = path.join(runDir, 'out');
/** The working tree's Storybook that is captured. A review takes a copy: Storybook can be built again while it waits. */
const headBuild = args.review ? path.join(runDir, 'storybook') : path.resolve(staticDir);
if (args.review) {
  process.on('exit', () => {
    // Only served while the review runs, and as big as a Storybook build.
    fs.rmSync(headBuild, { recursive: true, force: true });
    // Without a report there is nothing to keep, but for what a failed capture left: the error names its log and screen.
    const isWorthReading = fs.existsSync(path.join(outDir, 'report.json')) || (hasFailed && fs.existsSync(headDir));
    if (!isWorthReading) fs.rmSync(runDir, { recursive: true, force: true });
  });
}
if (detected.note) console.log(`\n${detected.note}`);

/**
 * Check the base commit out into a throwaway worktree (your files are never touched), give it
 * dependencies, and run `use` in the folder that matches the current one.
 */
async function withBaseTree(use: (treeCwd: string) => void | Promise<void>): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-base-'));
  let isRemoved = false;
  const remove = (): void => {
    if (isRemoved) return;
    isRemoved = true;
    git(['worktree', 'remove', '--force', tree]);
    fs.rmSync(tree, { recursive: true, force: true });
    git(['worktree', 'prune']);
  };
  cleanups.push(remove);
  try {
    step(`Checking out ${baseLabel} (${shortBase}) into a temporary worktree`);
    if (git(['worktree', 'add', '--detach', '--force', tree, baseSha]) === null) fail('git worktree add failed.');
    const treeCwd = path.join(tree, prefix);
    if (!fs.existsSync(treeCwd)) fail(`${prefix} does not exist at ${shortBase}.`);
    if (typeof args['base-install'] === 'string') {
      step(`Installing base dependencies: ${args['base-install']}`);
      if (!(await runChild(args['base-install'], [], { cwd: treeCwd, shell: true }))) fail('Installing base dependencies failed.');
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
    await use(treeCwd);
  } finally {
    if (cleanups.includes(remove)) {
      cleanups.splice(cleanups.indexOf(remove), 1);
      remove();
    }
  }
}

let baseDir: string;
/** The simulator the stories were captured on (React Native). */
let device: (Device & { scale: number }) | undefined;
/** Why a React Native run has no accessibility results. */
let a11yNote: string | undefined;

/**
 * Everything that decides what the base screenshots look like. A cache is reused only when its
 * cache.json has the same key, so changing any of them (or updating storydiff or Playwright)
 * takes the screenshots again.
 */
function webCacheKey(): { key: string; inputs: Record<string, unknown> } {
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
    baseInstall: typeof args['base-install'] === 'string' ? args['base-install'] : null,
    storydiff: version(path.join(scripts, '..', 'package.json')),
    playwright: version(requireHere.resolve('playwright/package.json')),
  };
  return { key: crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 16), inputs };
}

if (platform === 'web') {
  // Ctrl+C or a signal stops what runs, and leaves no base checkout behind (a full one, and an entry in `git worktree list`).
  const stopHandling = onStopSignals(stopOnSignal);
  baseDir = path.join(work, 'cache', `${shortBase}-${safe(themes)}`);
  const cacheKey = webCacheKey();
  const cacheFile = path.join(baseDir, 'cache.json');

  // ---- head: the working tree as it is, uncommitted changes included ----
  step(`Building Storybook for your working tree: ${buildCommand}`);
  if (!(await runChild(buildCommand, [], { shell: true }))) fail('The Storybook build failed.');
  await ensureBrowser();
  step('Taking screenshots of your working tree');
  if (args.review) {
    requireBuild(path.resolve(staticDir));
    // A clone where the disk can make one, which takes no time or space. Relative links stay so: the server refuses
    // those that lead out of the build it serves.
    fs.cpSync(path.resolve(staticDir), headBuild, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
  }
  await capture(headBuild, headDir);

  // ---- base ----
  // --review serves the base build too, so it is kept next to the cached screenshots (a cache made without it is rebuilt).
  const baseBuild = path.join(baseDir, 'storybook');
  const sameInputs = (): boolean => {
    try {
      return readJson<{ key?: string }>(cacheFile).key === cacheKey.key;
    } catch {
      return false; // none (a cache from before cache.json, or one that was never finished), or unreadable
    }
  };
  const cached = sameInputs() && fs.existsSync(path.join(baseDir, 'manifest.json')) && (!args.review || fs.existsSync(baseBuild));
  if (!args['no-cache'] && cached) {
    step(`Reusing the cached screenshots of ${shortBase} (--no-cache rebuilds them)`);
  } else {
    await withBaseTree(async (treeCwd) => {
      step(`Building Storybook for ${shortBase}`);
      if (!(await runChild(buildCommand, [], { cwd: treeCwd, shell: true }))) {
        fail(
          'The base Storybook build failed. If the base has different dependencies, or workspace packages that must be built first, pass --base-install "<install command>".',
        );
      }
      step(`Taking screenshots of ${shortBase}`);
      // Into a folder of its own, renamed when complete: an interrupted capture or copy must not look like a cache.
      const partial = `${baseDir}.partial`;
      await capture(path.resolve(treeCwd, staticDir), partial);
      if (args.review) fs.cpSync(path.resolve(treeCwd, staticDir), path.join(partial, 'storybook'), { recursive: true });
      fs.rmSync(baseDir, { recursive: true, force: true });
      fs.renameSync(partial, baseDir);
    });
    // cache.json comes last and marks the cache as usable; one with a failed capture is used this time only.
    const manifest = readJson<ManifestEntry[]>(path.join(baseDir, 'manifest.json'));
    if (manifest.every((m) => m.file)) fs.writeFileSync(cacheFile, `${JSON.stringify(cacheKey, null, 2)}\n`);
    else console.warn(`Some screenshots of ${shortBase} could not be taken: they are not kept for the next run.`);
  }
  stopHandling();
} else {
  // ---- React Native: Expo Go on an iPhone simulator ----
  const problem = simulatorProblem();
  if (problem) fail(problem);
  const appDir = process.cwd();
  if (!fs.existsSync(path.join(appDir, native.configPath))) {
    fail(`There is no ${native.configPath} folder in ${appDir}. Run storydiff in the Expo app's folder, or pass --config-path <dir>.`);
  }
  if (themes.split(',').some((t) => !['light', 'dark'].includes(t.trim()))) {
    fail(`React Native stories are captured in the simulator's light and dark appearance: --themes ${themes} cannot be used.`);
  }
  const sims = await loadSimulators();
  let resolved;
  try {
    resolved = resolveDevice(listDevices(), sims, native.device, native.os);
  } catch (e) {
    fail((e as Error).message);
  }
  if (resolved.warning) console.warn(`\n! ${resolved.warning}`);
  const picked = resolved.device;
  device = { ...picked, scale: deviceScale(picked.udid) };
  baseDir = path.join(work, 'cache', nativeCacheName(shortBase, themes, picked));

  let prepared: Prepared | undefined;
  let child: ChildProcess | null = null;
  const restoreDevice = (): void => prepared?.restore();
  cleanups.push(restoreDevice);
  // Ctrl+C: stop the capture (it stops Metro and Expo Go), then put the simulator back and remove the base checkout.
  const interrupted = (): void => {
    const done = (): never => {
      for (const undo of cleanups.splice(0).reverse()) undo();
      process.exit(130);
    };
    if (!child) done();
    child!.once('exit', done);
    child!.kill('SIGTERM');
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const sig of signals) process.on(sig, interrupted);

  /** The stories captured into `out`, and whether every one of them was (only then may a base be cached). */
  const captureSide = async (dir: string, out: string, what: string): Promise<{ entries: ManifestEntry[]; complete: boolean }> => {
    const ok = await captureNative({
      appDir: dir,
      out,
      udid: picked.udid,
      scale: device!.scale,
      themes,
      options: native,
      env,
      a11y: !args['no-a11y'],
      // The capture process does not get the terminal's Ctrl+C (it runs detached): it is stopped from here.
      stdio: ['ignore', args.json ? 2 : 'inherit', args.json ? 2 : 'inherit'],
      onChild: (c) => {
        child = c;
      },
      cleanups,
    });
    const manifest = path.join(out, 'manifest.json');
    if (!fs.existsSync(manifest)) fail(nativeCaptureFailure(out, what));
    if (!ok) console.warn('Some stories could not be captured (see above); they are left out of the diff.');
    const entries = JSON.parse(fs.readFileSync(manifest, 'utf8')) as ManifestEntry[];
    return { entries, complete: completeCapture({ exitedOk: ok, manifest: entries }) };
  };

  try {
    step(`Preparing ${picked.name} (${picked.os})`);
    try {
      prepared = prepareDevice(picked, sims, (m) => console.log(m));
      await ensureExpoGo(picked.udid, appDir, (m) => console.log(m));
    } catch (e) {
      fail((e as Error).message);
    }

    // ---- head: the working tree as it is, uncommitted changes included ----
    step(`Taking screenshots of your working tree on ${picked.name} (Metro bundles the stories first: about a minute)`);
    const head = (await captureSide(appDir, headDir, 'your working tree')).entries;
    if (!head.length) {
      fail(`Storybook listed no stories. Check the stories globs in ${native.configPath}/main.ts and --ignore-story-names.`);
    }

    // ---- base ----
    if (!args['no-cache'] && fs.existsSync(path.join(baseDir, 'manifest.json'))) {
      step(`Reusing the cached screenshots of ${shortBase} on ${picked.name} (--no-cache takes them again)`);
    } else {
      await withBaseTree(async (treeCwd) => {
        step(`Taking screenshots of ${shortBase} on ${picked.name}`);
        const tmp = `${baseDir}.partial`; // a capture that was interrupted must not look like a cache
        const base = await captureSide(treeCwd, tmp, shortBase);
        if (!base.entries.length && fs.existsSync(path.join(treeCwd, native.configPath))) {
          console.warn(
            `! ${shortBase} listed no stories: every story will show as added. If its dependencies differ, pass --base-install "<install command>".`,
          );
        }
        if (base.complete) {
          fs.rmSync(baseDir, { recursive: true, force: true });
          fs.renameSync(tmp, baseDir);
        } else {
          // A later run would show the missing stories as added: compare with this capture once, then drop it.
          console.warn(`! Not all of ${shortBase} was captured: its screenshots are used for this run only, not cached.`);
          baseDir = tmp;
          process.once('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
        }
      });
    }
  } finally {
    for (const sig of signals) process.removeListener(sig, interrupted);
    if (cleanups.includes(restoreDevice)) cleanups.splice(cleanups.indexOf(restoreDevice), 1);
    restoreDevice();
  }
  // Never "no issues" for a run that checked nothing: the report and --json say why instead.
  a11yNote = nativeA11yNote(headDir, Boolean(args['no-a11y']));
  if (a11yNote && !args['no-a11y']) console.warn(`\n! Accessibility not checked: ${a11yNote}`);
}

// ---- diff + report ----
const stopHandlingReport = onStopSignals(stopOnSignal);
step('Comparing');
fs.rmSync(outDir, { recursive: true, force: true });
const captureInfo = {
  platform,
  ...(device && { device: { name: device.name, os: device.os, udid: device.udid, scale: device.scale } }),
  ...(a11yNote && { a11yNote }),
};
if (!(await script('diff', ['--base', baseDir, '--head', headDir, '--out', outDir], { STORYDIFF_CAPTURE: JSON.stringify(captureInfo) })))
  fail('Diffing failed.');
const reportJson = path.join(outDir, 'report.json');
const reportHtml = path.join(outDir, 'storydiff-report.html');
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'HEAD';
const reviewToken = crypto.randomBytes(24).toString('hex');
// With --review the built Storybooks are served, each at the root of a port of its own (as capture serves
// them, so that absolute URLs such as /fonts/x.woff2 work), and stories can be used live in the report.
const baseBuild = path.join(baseDir, 'storybook');
const liveHead = args.review && platform === 'web' ? await startStatic(headBuild).catch(() => null) : null;
const liveBase = liveHead && fs.existsSync(baseBuild) ? await startStatic(baseBuild).catch(() => null) : null;
const live = liveHead && {
  head: `http://127.0.0.1:${liveHead.port}`,
  base: liveBase && `http://127.0.0.1:${liveBase.port}`,
};
const built = await script('html-report', ['--report', reportJson, '--out', reportHtml], {
  ...(args.review ? { STORYDIFF_REVIEW_TOKEN: reviewToken } : {}),
  ...(live ? { STORYDIFF_LIVE_HEAD: live.head, STORYDIFF_LIVE_BASE: live.base ?? '' } : {}),
  STORYDIFF_LABEL: `working tree (${branch}) vs ${baseLabel} @ ${shortBase}${device ? ` · ${device.name}, ${device.os}` : ''}`,
  GITHUB_REPOSITORY: '',
  PR_NUMBER: '',
  HEAD_SHA: '',
});
if (!built) fail('Writing the HTML report failed.');

const reportData = JSON.parse(fs.readFileSync(reportJson, 'utf8')) as Report;
const { totals } = reportData;
/** Stories that could not be captured on a side: neither changed nor unchanged, and never passed over. */
const errors = reportData.errors ?? [];
const notCaptured = groupErrors(errors);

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
      notCaptured: notCaptured.map((x) => x.id),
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
let reviewOpened = false;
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
    const target = (t: (string | string[])[]): string => t.map((x) => (Array.isArray(x) ? x.join(' ') : x)).join(' >> ');
    const a11y = reportData.a11yTotals && {
      ...reportData.a11yTotals,
      issues: reportData.items.flatMap((i) =>
        (i.a11y?.violations ?? []).map((r) => ({
          key: i.key,
          title: i.title,
          name: i.name,
          theme: i.theme,
          rule: r.id,
          impact: r.impact,
          help: r.help,
          helpUrl: r.helpUrl,
          isNew: i.a11y!.newViolations.includes(r.id),
          targets: r.nodes.map((n) => target(n.target)),
        })),
      ),
    };
    const json = {
      version: 1,
      platform,
      ...(captureInfo.device && { device: captureInfo.device }),
      base: `${baseLabel}@${baseSha}`,
      report: reportHtml,
      reportJson,
      totals,
      changes,
      errors: errors.map(({ key, title, name, theme, side, error }) => ({ key, title, name, theme, side, error })),
      ...(a11y ? { a11y } : {}),
      // Never "0 issues" for a run that checked nothing.
      ...(platform !== 'web' && !a11y ? { accessibility: { checked: false, reason: a11yNote ?? 'No story could be checked.' } } : {}),
      review,
    };
    fs.writeSync(1, `${JSON.stringify(json)}\n`);
  }
  if (reviewOpened) focusTerminal({ json: Boolean(args.json), disabled: Boolean(args['no-focus']) });
  process.exit(code);
}
console.log(
  `\n${totals.changed} changed · ${totals.added} added · ${totals.removed} removed · ${totals.unchanged} unchanged` +
    (errors.length ? ` · ${errors.length} not captured` : ''),
);
if (errors.length) {
  const where = { base: `on ${shortBase}`, head: 'in your working tree', both: 'on either side' };
  console.warn(`\n! Not compared: ${errors.length} screenshot${errors.length === 1 ? '' : 's'} could not be taken`);
  for (const e of errors) console.warn(`  ✗ ${e.title} › ${e.name} [${e.theme}], ${where[e.side]}: ${e.error.split('\n')[0]}`);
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
  const storiesText = `${stories} ${stories === 1 ? 'story' : 'stories'}`;
  const manyThemes = themes.split(',').filter((t) => t.trim()).length > 1;
  /** Ends a review that has nothing left to decide: it passes, unless a story could not be captured. */
  const printEnd = (said: string, result: ReviewResult): number => {
    const details = formatResult(result, manyThemes);
    if (!errors.length) {
      console.log(`${said}${details ? `\n\n${details}` : ''}`);
      return 0;
    }
    const failed = `${plural(notCaptured.length, 'story', 'stories')} could not be captured`;
    const fix = `Fix the ${notCaptured.length === 1 ? 'story' : 'stories'} that could not be captured and run again. Approved stories stay approved.`;
    const text = [`${said[0].toLowerCase()}${said.slice(1)}, but ${failed}`, details, formatErrors(errors, manyThemes), fix];
    console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
    return 1;
  };
  const passed = errors.length ? 'errors' : 'approved';
  if (!items.length) finish(printEnd(errors.length ? 'No story changed' : 'Nothing to review', NOTHING), outcome(passed, NOTHING));
  let file: string;
  try {
    file = approvalsPath(repoRoot);
  } catch (e) {
    fail(`Cannot keep approvals: ${(e as Error).message}`);
  }
  console.log(`Approvals are saved in ${file}`);
  const savedNow = (): ReviewResult => {
    const saved = readApprovals(file);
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
    resetRejections(file);
    const code = printEnd(`All ${storiesText} were already approved`, errors.length ? savedNow() : NOTHING);
    finish(code, outcome(passed, savedNow()));
  }
  const wantedPort = typeof args.port === 'string' ? Number(args.port) : 0;
  /** The server, once it runs: a signal can come before. */
  const started: { review?: Awaited<ReturnType<typeof startReview>> } = {};
  /** Set by the first way the review ends (all approved, submitted, a signal, --timeout): the others do nothing. */
  let isEnding = false;
  const forever = new Promise<never>(() => {});
  const stop = async (message: string, footer = '', submitted = false): Promise<never> => {
    if (isEnding) return forever; // a second Ctrl+C, or a signal while the result is printed and the server closes
    isEnding = true;
    const result = started.review?.result() ?? savedNow();
    const text = [message, formatResult(result, manyThemes), formatErrors(errors, manyThemes), footer];
    console.error(`\nstorydiff: ${text.filter(Boolean).join('\n\n')}`);
    await started.review?.close();
    // Signals and timeouts leave the review incomplete; a submission is rejected when anything was rejected.
    finish(1, outcome(submitted && result.rejected.length ? 'rejected' : 'incomplete', result));
  };
  const notFinished = (why: string): string => `${why}: ${summary(started.review?.result() ?? savedNow())}`;
  // Before the server starts, and so before the URL is printed: whoever reads it (a person, a hook, a
  // test) may stop the review at once, and a signal that comes before its handler would kill the
  // process without the summary.
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop(notFinished('Review not finished')));
  stopHandlingReport();
  const review = await startReview({ html: reviewPage, items, token: reviewToken, file, port: wantedPort }).catch((e: Error) =>
    fail(`Cannot start the review server: ${e.message}`),
  );
  started.review = review;
  const timeout = typeof args.timeout === 'string' ? Number(args.timeout) : 0;
  if (timeout > 0) {
    // A timer longer than 2^31 - 1 ms (24.8 days) would go off at once.
    const ms = Math.min(timeout * 60_000, 2 ** 31 - 1);
    setTimeout(() => void stop(notFinished(`Review not finished after ${args.timeout} minutes`)), ms).unref();
  }

  console.log(`\nReview ${storiesText} (${savedNow().stories.approved.length} approved already): ${review.url}`);
  console.log('Waiting until every story is approved, or you press Submit review. Ctrl+C stops without approving.');
  if (!args['no-open']) {
    openInBrowser(review.url);
    reviewOpened = true; // the browser took the focus: take it back at the end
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
finish(args['fail-on-changes'] && (totals.changed > 0 || errors.length > 0) ? 1 : 0);
