/* oxlint-disable typescript/no-unsafe-type-assertion */
// What the end-to-end test files share: the fixture Storybook, running the scripts and the CLI,
// and a review session in a browser. Not a test file itself (the runner picks *.test.ts).
//
// Node's test runner runs each test file in a process of its own, in parallel, so a file never
// writes where another one does: each makes its own temporary directory (tempDir), builds its own
// fixture there, and lets the CLI pick free ports. The one shared output, dist/, is rebuilt under
// a lock (withBuildLock).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, mock } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';
import { chromium, type Browser, type Page } from 'playwright';
import { PNG } from 'pngjs';

import type { ManifestEntry, Report } from '../src/lib.ts';
import { nodeServices, type NodeServices } from '../src/runtime.ts';

/** packages/cli */
export const root = path.resolve(import.meta.dirname, '..');
const fixtureBuild = path.join(import.meta.dirname, 'fixture', 'build.ts');

/** The addresses that the servers started by `start` listen on, asked of the servers themselves. */
export async function listeningOn(start: () => Promise<unknown>): Promise<string[]> {
  const listen = mock.method(net.Server.prototype, 'listen');
  try {
    await start();
    return listen.mock.calls.map(({ this: server }) => {
      assert.ok(server instanceof net.Server);
      const at = server.address();
      return typeof at === 'object' && at ? at.address : String(at);
    });
  } finally {
    listen.mock.restore();
  }
}

export const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;
export const readPng = (file: string): PNG => PNG.sync.read(fs.readFileSync(file));
/** What capture.ts wrote into `dir`. */
export const manifestOf = (dir: string): ManifestEntry[] => readJson<ManifestEntry[]>(path.join(dir, 'manifest.json'));
/** What diff.ts wrote into `dir`. */
export const reportOf = (dir: string): Report => readJson<Report>(path.join(dir, 'report.json'));
/** The color of the pixel at the top left. */
export const corner = (file: string): number[] => [...readPng(file).data.subarray(0, 3)];

/** A new temporary directory for one test file, removed when the file is done. */
export function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export type FixtureStory = {
  id: string;
  title: string;
  name: string;
  /** The story's file, as Storybook's index names it. */
  importPath?: string;
  width: number;
  height: number;
  color: string;
  darkColor?: string;
  page?: string;
  darkPage?: string;
  dot?: number;
  overflow?: number;
  a11y?: 'img' | 'button';
  broken?: boolean;
  portal?: string;
  portalClips?: 'fixed' | 'absolute';
  liveRegion?: boolean;
  throws?: string;
  noPreview?: boolean;
  polls?: boolean;
  events?: string;
  loads?: string[];
  image?: string;
  freezes?: number;
  saves?: boolean;
  text?: string;
  child?: string;
  around?: string;
  after?: string;
  grows?: boolean;
};

// The components on the base branch…
export const BASE = [
  { id: 'button--primary', title: 'UI/Button', name: 'Primary', width: 200, height: 40, color: '#ff0000' },
  { id: 'button--ghost', title: 'UI/Button', name: 'Ghost', width: 200, height: 40, color: '#808080', overflow: 60, a11y: 'button' }, // a violation on both sides
  { id: 'button--all-variants', title: 'UI/Button', name: 'All Variants', width: 400, height: 40, color: '#ff0000' },
  { id: 'card--default', title: 'UI/Card', name: 'Default', width: 300, height: 100, color: '#00aa00' },
  { id: 'badge--tiny', title: 'UI/Badge', name: 'Tiny', width: 100, height: 20, color: '#ffcc00' },
  {
    id: 'switch--on',
    title: 'UI/Switch',
    name: 'On',
    width: 64,
    height: 32,
    color: '#2222ff',
    darkColor: '#111111',
    page: '#f0f0f0',
    darkPage: '#202020',
  },
  { id: 'legacy--old', title: 'UI/Legacy', name: 'Old', width: 80, height: 80, color: '#aa00aa', a11y: 'img' },
] satisfies [FixtureStory, ...FixtureStory[]];
// …and what the pull request does to them.
export const HEAD: FixtureStory[] = [
  { ...BASE[0], color: '#0000ff' }, // Button/Primary: recolored
  BASE[1], // Button/Ghost: untouched
  { ...BASE[2], color: '#0000ff' }, // "All Variants": recolored, but ignored by name
  { ...BASE[3], height: 140, a11y: 'img' }, // Card: 40px taller, and with a new violation
  { ...BASE[4], dot: 2 }, // Badge: a 2×2px mark, below the reporting threshold
  { ...BASE[5], darkColor: '#eeeeee' }, // Switch: changed in the dark theme only
  // Legacy/Old: deleted
  { id: 'tooltip--new', title: 'UI/Tooltip', name: 'New <b>&', width: 120, height: 30, color: '#00aaaa', a11y: 'button' }, // added
];
// Screenshots are taken at 2x on a 1280px wide page, and a story's root spans the page.
export const SCALE = 2;
export const PAGE_WIDTH = 1280 * SCALE;

export type Result = {
  status: number | null;
  stdout: string;
  stderr: string;
};
export function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result {
  const r = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning', ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** Run one of the scripts in src/ (capture.ts, diff.ts, …). */
export const script = (name: string, args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Result =>
  run(process.execPath, [path.join(root, 'src', name), ...args], cwd, env);
export function ok(r: Result): Result {
  assert.equal(r.status, 0, `exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r;
}
/** Build the fixture Storybook for `stories` in `dir` (into dir/storybook-static). */
export function buildStorybook(dir: string, stories: FixtureStory[]): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stories.json'), JSON.stringify(stories, null, 2));
  ok(run(process.execPath, [fixtureBuild], dir));
}

/**
 * What the action does on a pull request, without GitHub: build the fixture for BASE and HEAD in
 * `work`, capture both in light and dark, and diff them into `out` (report.json and the images).
 */
export function captureAndDiff(work: string, out: string): void {
  for (const [side, stories] of [
    ['base', BASE],
    ['head', HEAD],
  ] as const) {
    buildStorybook(path.join(work, side), stories);
    ok(
      script(
        'capture.ts',
        ['--static', path.join(work, side, 'storybook-static'), '--out', path.join(work, `shots-${side}`), '--themes', 'light,dark'],
        work,
      ),
    );
  }
  ok(script('diff.ts', ['--base', path.join(work, 'shots-base'), '--head', path.join(work, 'shots-head'), '--out', out], work));
}
/** The pull request the HTML report is made for, as the action passes it. */
export const PR_ENV: NodeJS.ProcessEnv = {
  GITHUB_REPOSITORY: 'acme/app',
  PR_NUMBER: '7',
  HEAD_SHA: 'abcdef1234567890',
  GITHUB_STEP_SUMMARY: '',
};

/** Run an effect with real files and commands. As with runMain(), Node does not end while it waits. */
export const runEffect = <A, E>(effect: Effect.Effect<A, E, NodeServices | Scope.Scope>): Promise<A> => {
  const keepAlive = setInterval(() => {}, 60_000);
  return effect.pipe(Effect.scoped, Effect.provide(nodeServices), Effect.runPromise).finally(() => clearInterval(keepAlive));
};

/** Starts servers that run until the test file is done. */
export function untilDone(): <A, E>(start: Effect.Effect<A, E, Scope.Scope>) => Promise<A> {
  const scope = Scope.makeUnsafe('parallel');
  after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return (start) => Effect.runPromise(Scope.provide(start, scope));
}

/** Whether a process is still there. */
export function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** The processes that `pid` started, and those that they started. */
export function descendants(pid: number): number[] {
  const rows = ok(run('ps', ['-A', '-o', 'pid=,ppid='], root))
    .stdout.trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const childrenOf = (parent: number): number[] =>
    rows.filter(([, ppid]) => ppid === parent).flatMap(([child]) => (child ? [child, ...childrenOf(child)] : []));
  return childrenOf(pid);
}

/** A git command in `repo`, as a test user that never signs. */
export const gitIn =
  (repo: string) =>
  (...args: string[]): Result =>
    ok(run('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], repo));

/**
 * A repository with the fixture Storybook in `app` (a package inside it, like a monorepo), the
 * BASE stories committed on main. The caller then makes its changes.
 */
export function fixtureRepo(repo: string, app: string): void {
  const git = gitIn(repo);
  fs.mkdirSync(app, { recursive: true });
  fs.copyFileSync(fixtureBuild, path.join(app, 'build.ts'));
  fs.copyFileSync(path.join(path.dirname(fixtureBuild), 'font.woff2'), path.join(app, 'font.woff2'));
  fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(BASE, null, 2));
  fs.writeFileSync(path.join(repo, '.gitignore'), '.storydiff/\nstorybook-static/\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
}

/**
 * Run `fn` while no other test process rebuilds the npm package: `npm run build` replaces dist/
 * as a whole, and ui.test.ts and cli.test.ts both build it.
 */
export function withBuildLock<T>(fn: () => T): T {
  const lock = path.join(os.tmpdir(), `storydiff-build-${crypto.createHash('sha256').update(root).digest('hex').slice(0, 12)}.lock`);
  const deadline = Date.now() + 300_000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      // A lock left behind by a test process that was killed: no build takes minutes.
      const held = fs.statSync(lock, { throwIfNoEntry: false });
      if (held && Date.now() - held.mtimeMs > 120_000) fs.rmSync(lock, { recursive: true, force: true });
      if (Date.now() > deadline) throw new Error(`${lock} is still held after 5 minutes`, { cause: e });
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * `storydiff HEAD --review` on the fixture: the working tree (HEAD stories) against the last
 * commit (BASE), like a pre-commit hook, with a browser to decide in. The CLI's state folder and
 * os.tmpdir() are the test's own, so the real approvals are never touched.
 */
export function reviewSession(tmp: string) {
  const repo = path.join(tmp, 'review-repo');
  const app = path.join(repo, 'apps', 'web');
  const isolated = path.join(tmp, 'review-tmp'); // the CLI's os.tmpdir(), where approvals were kept before
  const state = path.join(tmp, 'review-state'); // the CLI's state folder, so the real approvals are never touched
  const git = gitIn(repo);
  const cliArgs = (...args: string[]): string[] => [
    path.join(root, 'src', 'cli.ts'),
    'HEAD',
    ...args,
    '--build-command',
    'node build.ts',
    '--no-open',
  ];
  const env = (): NodeJS.ProcessEnv => ({
    ...process.env,
    NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
    TMPDIR: isolated,
    STORYDIFF_STATE_DIR: state,
  });
  const sync = (...args: string[]): Result => {
    const r = spawnSync(process.execPath, cliArgs(...args), { cwd: app, encoding: 'utf8', env: env() });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const children = new Set<ReturnType<typeof spawn>>();
  /** Start the CLI and keep it running; resolves once it printed the review URL. */
  async function start(...args: string[]) {
    const child = spawn(process.execPath, cliArgs(...args), { cwd: app, env: env() });
    children.add(child); // a failed test must not leave it running (the file would never end)
    child.on('close', () => children.delete(child));
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c));
    child.stderr.on('data', (c: Buffer) => (stderr += c));
    let code: number | null | undefined;
    const exited = new Promise<number | null>((resolve) => child.on('close', (c) => resolve((code = c))));
    const deadline = Date.now() + 120_000;
    let url = '';
    while (!url) {
      url = (stdout + stderr).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0] ?? '';
      if (!url && (code !== undefined || Date.now() > deadline)) assert.fail(`no review URL\n${stdout}\n${stderr}`);
      if (!url) await new Promise((r) => setTimeout(r, 50));
    }
    /** The folder this run keeps its report in. */
    const outDir = path.dirname((stdout + stderr).match(/^The report is in (.*)$/m)?.[1] ?? assert.fail('no report'));
    return { child, url, exited, outDir, out: () => stdout, err: () => stderr, running: () => code === undefined };
  }
  const post = (
    url: string,
    route: string,
    headers: Record<string, string>,
    body: unknown = {},
  ): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const u = new URL(route, url);
      const req = http.request(
        { host: '127.0.0.1', port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', ...headers } },
        (res) => {
          let data = '';
          res.on('data', (c: Buffer) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });
  const approvalsFile = (): string => {
    const top = git('rev-parse', '--show-toplevel').stdout.trim();
    return path.join(state, crypto.createHash('sha256').update(top).digest('hex').slice(0, 12), 'approvals.json');
  };
  let browser: Browser;
  let page: Page;
  const text = async (selector: string): Promise<string> => (await page.locator(selector).innerText()).trim();
  // A story's title is the same in both themes, and its list row is one for all of them: the open
  // capture (story and theme) is the current row in the chosen theme. The link follows a moment later.
  const openKey = async (): Promise<string> => {
    const story = await page.locator('.row[aria-current="true"]').getAttribute('data-story');
    return `${story}__${await page.locator('#themes').getAttribute('data-value')}`;
  };
  /** Wait until another story is open than the one of `key`. */
  const movedFrom = (key: string): Promise<void> =>
    page.locator(`.row[aria-current="true"]:not([data-story="${key.split('__')[0]}"])`).waitFor();
  /** The story title as the CLI prints it: "UI/Button › Primary", where the page shows "UI / Button › Primary". */
  const asPrinted = (title: string): string => title.replace(/ \/ /g, '/');
  const progress = (t: string): Promise<unknown> =>
    page.waitForFunction((want) => document.querySelector('#progress-text')?.textContent === want, t);
  /** Open the review page on a capture. */
  const openAt = async (url: string, key: string): Promise<void> => {
    // Until the link has followed the open story it can be this very one, which would load the page anew.
    if (page.url().startsWith(url)) await page.waitForFunction((k) => location.hash.slice(1).split(':')[0] === k, await openKey());
    await page.goto(`${url}#${key}`);
    await page.waitForFunction(
      (k) =>
        decodeURIComponent(location.hash.slice(1)).split(':')[0] === k &&
        document.querySelector('#progress-text')?.textContent?.includes('decided'),
      key,
    );
  };

  /** The repository, and a browser with one page. */
  async function setUp(): Promise<{ browser: Browser; page: Page }> {
    fixtureRepo(repo, app);
    fs.mkdirSync(isolated, { recursive: true });
    // Like a pre-commit hook: the working tree against the last commit.
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(HEAD, null, 2));
    browser = await chromium.launch();
    page = await browser.newPage();
    return { browser, page };
  }
  async function tearDown(): Promise<void> {
    for (const child of children) child.kill('SIGKILL');
    await browser?.close();
  }

  return { app, git, sync, start, post, approvalsFile, text, openKey, movedFrom, asPrinted, progress, openAt, setUp, tearDown };
}
