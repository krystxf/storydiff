#!/usr/bin/env node
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [branch] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import crypto from 'node:crypto';
import { safe } from './lib.mts';
import { approvalsPath, readApprovals, startReview, type ReviewItem } from './review.mts';

const HELP = `storydiff — local visual diff of your Storybook against a base commit

Usage: storydiff [branch] [options]      (run where you build Storybook)

  branch                  Branch, tag or commit to compare against. Default: the default branch.
                          Your working tree is compared with the commit it forked from that branch.
  --base <ref>            Same as passing the branch as an argument.
  --build-command <cmd>   Builds Storybook into the static dir. Default: npx storybook build
  --static-dir <dir>      Where the build lands. Default: storybook-static
  --themes <list>         Storybook themes to capture. Default: light,dark
  --ignore-story-names <list>  Story-name substrings to skip. Default: All Variants
  --min-diff-pixels <n>   Ignore diffs smaller than this. Default: 20
  --threshold <0-1>       Per-pixel color sensitivity. Default: 0.1
  --out <dir>             Work and output directory. Default: .storydiff
  --base-install <cmd>    Install dependencies in the base checkout with this command instead of
                          reusing your node_modules (use it when the base has different deps).
  --no-a11y               Skip the accessibility checks (axe-core).
  --no-cache              Rebuild the base screenshots even if this commit was captured before.
  --no-open               Do not open the report in the browser.
  --fail-on-changes       Exit with code 1 when stories changed.
  --review                Review before committing: serve the report on 127.0.0.1, wait until every
                          change is approved in it, then exit 0 (exit 1 if you reject, stop it or
                          --timeout passes). Approvals are saved in the temp folder, per repository,
                          and only count for those exact pixels. Works in a git pre-commit hook.
  --port <n>              Port for --review. Default: a free one.
  --timeout <minutes>     With --review: give up (exit 1) after this long. Default: wait for ever.
  --clear-approvals       Forget this repository's saved approvals and exit.
`;

// Flags that take no value, so `storydiff --no-open main` still reads `main` as the branch.
const FLAGS = new Set(['help', 'no-cache', 'no-open', 'no-a11y', 'fail-on-changes', 'review', 'clear-approvals']);
const args: Record<string, string | boolean> = {};
const positional: string[] = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '-h') args.help = true;
  else if (!a.startsWith('--')) positional.push(a);
  else if (a.includes('=')) args[a.slice(2, a.indexOf('='))] = a.slice(a.indexOf('=') + 1);
  else if (FLAGS.has(a.slice(2))) args[a.slice(2)] = true;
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
for (const name of ['port', 'timeout']) {
  if (args[name] !== undefined && !/^\d+(\.\d+)?$/.test(String(args[name]))) {
    console.error(`storydiff: --${name} needs a number. See storydiff --help.`);
    process.exit(1);
  }
}
const opt = (name: string, fallback: string): string =>
  typeof args[name] === 'string' ? (args[name] as string) : fallback;

// A git hook runs with GIT_INDEX_FILE (and sometimes GIT_DIR) pointing at the commit being made:
// the temporary base worktree must not touch that index, so git finds the repository from cwd again.
for (const name of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_PREFIX']) delete process.env[name];

const scripts = import.meta.dirname;
const ext = path.extname(import.meta.filename); // .mts from a checkout, .mjs from the npm package
const buildCommand = opt('build-command', 'npx storybook build');
const staticDir = opt('static-dir', 'storybook-static');
const themes = opt('themes', 'light,dark');
const work = path.resolve(opt('out', '.storydiff'));
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --disable-warning=ExperimentalWarning`.trim(),
  MIN_DIFF_PIXELS: opt('min-diff-pixels', process.env.MIN_DIFF_PIXELS ?? '20'),
  PIXELMATCH_THRESHOLD: opt('threshold', process.env.PIXELMATCH_THRESHOLD ?? '0.1'),
  STORYDIFF_IGNORE_STORY_NAMES: opt('ignore-story-names', process.env.STORYDIFF_IGNORE_STORY_NAMES ?? 'All Variants'),
};

function fail(message: string): never {
  console.error(`\nstorydiff: ${message}`);
  process.exit(1);
}
const step = (message: string): void => console.log(`\n▸ ${message}`);

function git(gitArgs: string[], cwd = process.cwd()): string | null {
  const r = spawnSync('git', gitArgs, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}
/** Run a shell command, streaming its output; false if it failed. */
function sh(command: string, cwd: string): boolean {
  return spawnSync(command, { cwd, env, stdio: 'inherit', shell: true }).status === 0;
}
/** Run one of the storydiff scripts; false if it failed. */
function script(name: string, scriptArgs: string[], extraEnv: NodeJS.ProcessEnv = {}): boolean {
  const r = spawnSync(process.execPath, [path.join(scripts, name + ext), ...scriptArgs], {
    env: { ...env, ...extraEnv },
    stdio: 'inherit',
  });
  return r.status === 0;
}

/** Playwright ships without browsers; fetch Chromium the first time (and after Playwright updates). */
function ensureBrowser(): void {
  if (fs.existsSync(chromium.executablePath())) return;
  step('Downloading Chromium for screenshots (once per Playwright version)');
  const playwrightCli = path.join(path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  if (spawnSync(process.execPath, [playwrightCli, 'install', 'chromium'], { stdio: 'inherit' }).status !== 0) {
    fail('Downloading Chromium failed. Try: npx playwright install chromium');
  }
}

function capture(staticPath: string, out: string): void {
  if (!fs.existsSync(path.join(staticPath, 'index.json'))) {
    fail(`No Storybook build at ${staticPath}. Check --build-command and --static-dir.`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  const ok = script('capture', ['--static', staticPath, '--out', out, '--themes', themes, ...(args['no-a11y'] ? ['--no-a11y'] : [])]);
  if (!fs.existsSync(path.join(out, 'manifest.json'))) {
    fail('Taking screenshots failed (see above).');
  }
  if (!ok) console.warn('Some stories could not be captured (see above); they are left out of the diff.');
}

/** Directories named node_modules in the repo, outside other node_modules, relative to `root`. */
function findNodeModules(root: string, rel = '', depth = 0): string[] {
  const found: string[] = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (!e.isDirectory() && !e.isSymbolicLink()) continue;
    const p = path.join(rel, e.name);
    if (e.name === 'node_modules') found.push(p);
    else if (e.isDirectory() && !e.name.startsWith('.') && depth < 4) found.push(...findNodeModules(root, p, depth + 1));
  }
  return found;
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
  const candidates = [
    git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    'origin/main', 'origin/master', 'main', 'master',
  ].filter((r): r is string => !!r && commit(r) !== null);
  baseLabel = candidates[0] ?? fail('Cannot find the default branch. Pass it: storydiff <branch>');
}
// Compare with where this branch forked off, like a pull request does. For a commit that is
// already an ancestor (a tag, HEAD~3) this is that commit itself.
const baseSha = git(['merge-base', 'HEAD', baseLabel]) ?? fail(`No common ancestor with ${baseLabel}.`);
const shortBase = baseSha.slice(0, 7);

const headDir = path.join(work, 'head');
const outDir = path.join(work, 'out');
const baseDir = path.join(work, 'cache', `${shortBase}-${safe(themes)}`);

// ---- head: the working tree as it is, uncommitted changes included ----
step(`Building Storybook for your working tree: ${buildCommand}`);
if (!sh(buildCommand, process.cwd())) fail('The Storybook build failed.');
ensureBrowser();
step('Taking screenshots of your working tree');
capture(path.resolve(staticDir), headDir);

// ---- base: a throwaway worktree, so your files are never touched ----
if (!args['no-cache'] && fs.existsSync(path.join(baseDir, 'manifest.json'))) {
  step(`Reusing the cached screenshots of ${shortBase} (--no-cache rebuilds them)`);
} else {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'storydiff-base-'));
  try {
    step(`Checking out ${baseLabel} (${shortBase}) into a temporary worktree`);
    if (git(['worktree', 'add', '--detach', '--force', tree, baseSha]) === null) fail('git worktree add failed.');
    const treeCwd = path.join(tree, prefix);
    if (!fs.existsSync(treeCwd)) fail(`${prefix} does not exist at ${shortBase}.`);
    if (typeof args['base-install'] === 'string') {
      step(`Installing base dependencies: ${args['base-install']}`);
      if (!sh(args['base-install'], treeCwd)) fail('Installing base dependencies failed.');
    } else {
      for (const nm of findNodeModules(repoRoot)) {
        const target = path.join(tree, nm);
        if (fs.existsSync(path.dirname(target)) && !fs.existsSync(target)) {
          fs.symlinkSync(path.join(repoRoot, nm), target, 'junction');
        }
      }
    }
    step(`Building Storybook for ${shortBase}`);
    if (!sh(buildCommand, treeCwd)) {
      fail('The base Storybook build failed. If the base has different dependencies, pass --base-install "<install command>".');
    }
    step(`Taking screenshots of ${shortBase}`);
    capture(path.resolve(treeCwd, staticDir), baseDir);
  } finally {
    git(['worktree', 'remove', '--force', tree]);
    fs.rmSync(tree, { recursive: true, force: true });
    git(['worktree', 'prune']);
  }
}

// ---- diff + report ----
step('Comparing');
fs.rmSync(outDir, { recursive: true, force: true });
if (!script('diff', ['--base', baseDir, '--head', headDir, '--out', outDir])) fail('Diffing failed.');
const reportJson = path.join(outDir, 'report.json');
const reportHtml = path.join(outDir, 'storydiff-report.html');
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'HEAD';
const reviewToken = crypto.randomBytes(24).toString('hex');
const built = script('html-report', ['--report', reportJson, '--out', reportHtml], {
  ...(args.review ? { STORYDIFF_REVIEW_TOKEN: reviewToken } : {}),
  STORYDIFF_LABEL: `working tree (${branch}) vs ${baseLabel} @ ${shortBase}`,
  GITHUB_REPOSITORY: '', PR_NUMBER: '', HEAD_SHA: '',
});
if (!built) fail('Writing the HTML report failed.');

const { totals } = JSON.parse(fs.readFileSync(reportJson, 'utf8')) as { totals: Record<string, number> };
console.log(`\n${totals.changed} changed · ${totals.added} added · ${totals.removed} removed · ${totals.unchanged} unchanged`);

function openInBrowser(target: string): void {
  const [cmd, cmdArgs] =
    process.platform === 'darwin' ? ['open', [target]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', target]]
    : ['xdg-open', [target]];
  spawn(cmd as string, cmdArgs as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

if (args.review) {
  const items = (JSON.parse(fs.readFileSync(path.join(outDir, 'review.json'), 'utf8')) as { items: ReviewItem[] }).items;
  if (!items.length) {
    console.log('Nothing to review');
    process.exit(0);
  }
  const file = approvalsPath(repoRoot);
  console.log(`Approvals are saved in ${file}`);
  const approvedNow = (): number => {
    const saved = readApprovals(file);
    return items.filter((i) => i.look in saved).length;
  };
  if (approvedNow() === items.length) {
    console.log(`All ${items.length} changes were already approved`);
    process.exit(0);
  }
  const wantedPort = typeof args.port === 'string' ? Number(args.port) : 0;
  const review = await startReview({ html: fs.readFileSync(reportHtml, 'utf8'), items, token: reviewToken, file, port: wantedPort }).catch((e: Error) =>
    fail(`Cannot start the review server: ${e.message}`),
  );
  console.log(`\nReview ${items.length} changes (${approvedNow()} approved already): ${review.url}`);
  console.log('Waiting until every change is approved. Ctrl+C stops without approving.');
  if (!args['no-open']) openInBrowser(review.url);

  const stop = async (message: string): Promise<never> => {
    console.error(`\nstorydiff: ${message}`);
    await review.close();
    process.exit(1);
  };
  const notFinished = (why: string): string => `${why}: ${review.approvedCount()} of ${items.length} changes approved`;
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => void stop(notFinished('Review not finished')));
  const timeout = typeof args.timeout === 'string' ? Number(args.timeout) : 0;
  if (timeout > 0) {
    setTimeout(() => void stop(notFinished(`Review not finished after ${args.timeout} minutes`)), timeout * 60_000).unref();
  }

  const how = await review.ended;
  if (how === 'rejected') await stop('Changes rejected');
  console.log(`\nAll ${items.length} changes approved`);
  await review.close();
  process.exit(0);
}

console.log(`Report: ${reportHtml}`);
if (!args['no-open']) openInBrowser(reportHtml);
if (args['fail-on-changes'] && totals.changed > 0) process.exitCode = 1;
