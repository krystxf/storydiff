// What the end-to-end tests of `storydiff --review` share: a repository with something to review, the
// CLI running in it, and a browser to decide in. Not a test file itself.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { chromium, type Browser, type Page } from 'playwright';

import { fixtureRepo, gitIn, HEAD, root, type Result } from './helpers.ts';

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
