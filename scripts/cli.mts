#!/usr/bin/env node
// Local preview: screenshot the Storybook of your working tree and of a base commit, diff them,
// and open a standalone HTML report. Nothing is uploaded and nothing is posted anywhere.
//
//   storydiff [--base <ref>] [--build-command <cmd>] [--static-dir <dir>] [--themes light,dark]
//
// Run it from the directory you build Storybook in. `storydiff --help` lists every option.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs, safe } from './lib.mts';

const HELP = `storydiff — local visual diff of your Storybook against a base commit

Usage: storydiff [options]      (run where you build Storybook)

  --base <ref>            Compare against this ref. Default: the merge-base with the default branch.
  --build-command <cmd>   Builds Storybook into the static dir. Default: npx storybook build
  --static-dir <dir>      Where the build lands. Default: storybook-static
  --themes <list>         Storybook themes to capture. Default: light,dark
  --ignore-story-names <list>  Story-name substrings to skip. Default: All Variants
  --min-diff-pixels <n>   Ignore diffs smaller than this. Default: 20
  --threshold <0-1>       Per-pixel color sensitivity. Default: 0.1
  --out <dir>             Work and output directory. Default: .storydiff
  --base-install <cmd>    Install dependencies in the base checkout with this command instead of
                          reusing your node_modules (use it when the base has different deps).
  --no-cache              Rebuild the base screenshots even if this commit was captured before.
  --no-open               Do not open the report in the browser.
  --fail-on-changes       Exit with code 1 when stories changed.
`;

const args = parseArgs(process.argv.slice(2));
if (args.help || process.argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
const opt = (name: string, fallback: string): string =>
  typeof args[name] === 'string' ? (args[name] as string) : fallback;

const scripts = import.meta.dirname;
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
  const r = spawnSync(process.execPath, [path.join(scripts, name), ...scriptArgs], {
    env: { ...env, ...extraEnv },
    stdio: 'inherit',
  });
  return r.status === 0;
}

function capture(staticPath: string, out: string): void {
  if (!fs.existsSync(path.join(staticPath, 'index.json'))) {
    fail(`No Storybook build at ${staticPath}. Check --build-command and --static-dir.`);
  }
  fs.rmSync(out, { recursive: true, force: true });
  const ok = script('capture.mts', ['--static', staticPath, '--out', out, '--themes', themes]);
  if (!fs.existsSync(path.join(out, 'manifest.json'))) {
    fail('Taking screenshots failed. If Chromium is missing, run: npx playwright install chromium');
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
const prefix = git(['rev-parse', '--show-prefix']) ?? ''; // cwd relative to the repo root
let baseLabel: string;
let baseSha: string | null;
if (typeof args.base === 'string') {
  baseLabel = args.base;
  baseSha = git(['rev-parse', '--verify', `${args.base}^{commit}`]);
  if (!baseSha) fail(`Unknown ref: ${args.base}`);
} else {
  const candidates = [
    git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']),
    'origin/main', 'origin/master', 'main', 'master',
  ].filter((r): r is string => !!r && git(['rev-parse', '--verify', '--quiet', `${r}^{commit}`]) !== null);
  if (!candidates.length) fail('Cannot find the default branch. Pass --base <ref>.');
  baseLabel = candidates[0];
  baseSha = git(['merge-base', 'HEAD', baseLabel]);
  if (!baseSha) fail(`No common ancestor with ${baseLabel}. Pass --base <ref>.`);
}
const shortBase = baseSha.slice(0, 7);

const headDir = path.join(work, 'head');
const outDir = path.join(work, 'out');
const baseDir = path.join(work, 'cache', `${shortBase}-${safe(themes)}`);

// ---- head: the working tree as it is, uncommitted changes included ----
step(`Building Storybook for your working tree: ${buildCommand}`);
if (!sh(buildCommand, process.cwd())) fail('The Storybook build failed.');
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
if (!script('diff.mts', ['--base', baseDir, '--head', headDir, '--out', outDir])) fail('Diffing failed.');
const reportJson = path.join(outDir, 'report.json');
const reportHtml = path.join(outDir, 'storydiff-report.html');
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'HEAD';
const built = script('html-report.mts', ['--report', reportJson, '--out', reportHtml], {
  STORYDIFF_LABEL: `working tree (${branch}) vs ${baseLabel} @ ${shortBase}`,
  GITHUB_REPOSITORY: '', PR_NUMBER: '', HEAD_SHA: '',
});
if (!built) fail('Writing the HTML report failed.');

const { totals } = JSON.parse(fs.readFileSync(reportJson, 'utf8')) as { totals: Record<string, number> };
console.log(`\n${totals.changed} changed · ${totals.added} added · ${totals.removed} removed · ${totals.unchanged} unchanged`);
console.log(`Report: ${reportHtml}`);

if (!args['no-open']) {
  const [cmd, cmdArgs] =
    process.platform === 'darwin' ? ['open', [reportHtml]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', reportHtml]]
    : ['xdg-open', [reportHtml]];
  spawn(cmd as string, cmdArgs as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
if (args['fail-on-changes'] && totals.changed > 0) process.exitCode = 1;
