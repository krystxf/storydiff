/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The storydiff CLI end to end, on a git repository with the fixture Storybook (base on main,
// the changes uncommitted on a feature branch), and the npm package it is published as.
//
//   pnpm --filter storydiff-cli test
//   (needs Chromium: cd packages/cli && pnpm exec playwright install chromium)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import * as Effect from 'effect/Effect';
import { chromium } from 'playwright';

import { cacheDamage } from '../src/base-cache.ts';
import type { Report } from '../src/lib.ts';
import {
  BASE,
  HEAD,
  descendants,
  fixtureRepo,
  gitIn,
  isRunning,
  ok,
  readJson,
  root,
  run,
  script,
  tempDir,
  withBuildLock,
  type FixtureStory,
  type Result,
} from './helpers.ts';

const tmp = tempDir('storydiff-cli-');

describe('storydiff CLI', () => {
  const repo = path.join(tmp, 'repo');
  const app = path.join(repo, 'apps', 'web'); // a package inside the repo, like a monorepo
  const git = gitIn(repo);
  const cli = (...args: string[]): Result => script('cli.ts', [...args, '--build-command', 'node build.ts', '--no-open'], app);
  const SUMMARY = '5 changed · 2 added · 2 removed · 5 unchanged';
  const cache = path.join(repo, '.storydiff', 'cache');
  /** The folder in the cache with what `cli()` without more options takes. */
  const defaultEntry = (): string =>
    fs
      .readdirSync(cache)
      .map((name) => path.join(cache, name))
      .find((dir) => {
        const inputs = readJson<Record<string, unknown>>(path.join(dir, 'cache.json'));
        return inputs.a11y === true && inputs.buildCommand === 'node build.ts' && inputs.ignoreStoryNames === 'All Variants';
      })!;

  before(() => {
    fixtureRepo(repo, app);
    git('checkout', '-q', '-b', 'feature');
    // The pull request's changes, left uncommitted.
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(HEAD, null, 2));
  });

  it('compares the working tree with the default branch', () => {
    const r = ok(cli());
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(app, '.storydiff', 'out', 'report.json'), 'utf8')) as Report;
    assert.deepEqual(report.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    // A web story is shown from its snapshot: no screenshot is kept for it.
    assert.deepEqual(
      report.items.filter((i) => i.status === 'unchanged' && i.images),
      [],
    );
    const html = fs.readFileSync(path.join(app, '.storydiff', 'out', 'storydiff-report.html'), 'utf8');
    assert.match(html, /"label":"working tree \(feature\) vs main @ [0-9a-f]{7}"/);
  });

  it('leaves the working tree and the worktree list as they were', () => {
    assert.equal(git('status', '--short').stdout.trim(), 'M apps/web/stories.json');
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });

  it('takes the branch as an argument and reuses the cached base', () => {
    const r = ok(cli('main'));
    assert.match(r.stdout, /Reusing the cached screenshots/);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('takes the base screenshots again when what they depend on changed', () => {
    const reused = (r: Result): boolean => r.stdout.includes('Reusing the cached screenshots');
    assert.ok(reused(ok(cli('main'))));
    // Another set of skipped stories, a11y off, another build command: each has screenshots of its own.
    assert.ok(!reused(ok(cli('main', '--ignore-story-names', 'Nothing'))));
    assert.ok(reused(ok(cli('main', '--ignore-story-names', 'Nothing'))));
    assert.ok(!reused(ok(cli('main', '--no-a11y'))));
    assert.ok(!reused(ok(script('cli.ts', ['main', '--build-command', 'node ./build.ts', '--no-open'], app))));
    // …and they do not take the place of the first ones.
    assert.ok(reused(ok(cli('main'))));
    assert.equal(fs.readdirSync(cache).length, 4);
    const inputs = readJson<Record<string, unknown>>(path.join(defaultEntry(), 'cache.json'));
    assert.deepEqual(Object.keys(inputs), [
      'base',
      'folder',
      'buildCommand',
      'staticDir',
      'themes',
      'ignoreStoryNames',
      'a11y',
      'baseInstall',
      'dependencies',
      'environment',
      'emptySubmodules',
      'storydiff',
      'playwright',
    ]);
    assert.equal(inputs.folder, 'apps/web/');
  });

  it('takes the base screenshots again when the cached ones are damaged', () => {
    const dir = defaultEntry();
    const png = fs.readdirSync(dir).find((f) => f.endsWith('.png'))!;
    fs.truncateSync(path.join(dir, png), 100);
    const r = ok(cli('main'));
    assert.equal(r.stderr.split(`are damaged (${png} is missing or cut short): taking them again.`).length, 2, r.stderr);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    assert.equal(Effect.runSync(cacheDamage(dir)), null);
    fs.writeFileSync(path.join(dir, 'manifest.json'), '[{"id"');
    assert.equal(Effect.runSync(cacheDamage(dir)), 'manifest.json cannot be read');
    fs.rmSync(dir, { recursive: true });
  });

  it('compares with the fork point of the branch, not its tip', () => {
    // main moves on after the feature branch forked off; the report must not change.
    git('stash', '-q');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify([BASE[1]], null, 2));
    git('commit', '-q', '-am', 'main moves on');
    git('checkout', '-q', 'feature');
    git('stash', 'pop', '-q');
    assert.ok(ok(cli('main')).stdout.includes(SUMMARY));
  });

  it('keeps the results when the report is too large for one HTML file', () => {
    // What a page over V8's string limit does: building it throws, here at once.
    const tooLarge = `--disable-warning=ExperimentalWarning --import=data:text/javascript,${encodeURIComponent(`
      const stringify = JSON.stringify;
      if (process.argv[1].endsWith('html-report.ts'))
        JSON.stringify = (v, ...rest) => (v && v.styles ? (() => { throw new RangeError('Invalid string length'); })() : stringify(v, ...rest));`)}`;
    const out = path.join(app, '.storydiff', 'out');
    fs.rmSync(out, { recursive: true, force: true });
    const r = script('cli.ts', ['--build-command', 'node build.ts', '--no-open'], app, { NODE_OPTIONS: tooLarge });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /The report is too large for one HTML file \(14 stories\)/);
    assert.match(r.stderr, /Writing the HTML report failed; the results are in \S+\/apps\/web\/\.storydiff\/out\/report\.json\./);
    assert.deepEqual(readJson<Report>(path.join(out, 'report.json')).totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.ok(!fs.existsSync(path.join(out, 'storydiff-report.html')));
  });

  it('keeps the results, and nothing half-written, when the disk fills up during the report', () => {
    // The page is written with the review's token in it, then review.json is cut short.
    const fullDisk = `--disable-warning=ExperimentalWarning --import=data:text/javascript,${encodeURIComponent(`
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const write = fs.writeFile;
      if (process.argv[1].endsWith('html-report.ts'))
        fs.writeFile = (file, data, options, done) => {
          if (!file.endsWith('review.json')) return write(file, data, options, done);
          const full = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
          write(file, data.slice(0, 20), options, () => done(full));
        };
      syncBuiltinESMExports();`)}`;
    const r = script('cli.ts', ['--review', '--build-command', 'node build.ts', '--no-open'], app, { NODE_OPTIONS: fullDisk });
    assert.equal(r.status, 1, r.stderr);
    const reviews = path.join(app, '.storydiff', 'reviews');
    const out = path.join(reviews, fs.readdirSync(reviews)[0] ?? '');
    assert.match(r.stderr, /ENOSPC[^]*Writing the HTML report failed; the results are in /);
    assert.deepEqual(readJson<Report>(path.join(out, 'report.json')).totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.deepEqual(
      fs.readdirSync(out).filter((f) => /report\.html|review/.test(f)),
      [],
    );
  });

  it('exits 1 with --fail-on-changes when stories changed', () => {
    const r = cli('--fail-on-changes');
    assert.equal(r.status, 1);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
  });

  it('reports no changes for a clean tree', () => {
    git('stash', '-q');
    try {
      const r = ok(cli('--fail-on-changes'));
      assert.ok(r.stdout.includes('0 changed · 0 added · 0 removed · 12 unchanged'), r.stdout);
    } finally {
      git('stash', 'pop', '-q');
    }
  });

  it('prints all of a result that a pipe does not take at once', () => {
    const file = path.join(app, 'stories.json');
    const before = fs.readFileSync(file, 'utf8');
    const name = 'x'.repeat(200_000); // a pipe holds 64 KB
    const added = { id: 'long--name', title: 'UI/Long', name, width: 40, height: 20, color: '#00aaaa' };
    fs.writeFileSync(file, JSON.stringify([...(JSON.parse(before) as object[]), added]));
    try {
      const r = ok(cli('--json', '--themes', 'light'));
      const json: { changes: { name: string }[]; review: { result: string } } = JSON.parse(r.stdout);
      assert.ok(json.changes.some((c) => c.name === name));
      assert.equal(json.review.result, 'not-run');
    } finally {
      fs.writeFileSync(file, before);
    }
  });

  it('prints the result as one JSON object, and nothing else, on stdout with --json', () => {
    const r = ok(cli('main', '--json'));
    const lines = r.stdout.trim().split('\n');
    assert.equal(lines.length, 1, r.stdout);
    assert.ok(r.stderr.includes(SUMMARY), 'the progress goes to stderr');
    const json: Record<string, unknown> & {
      totals: unknown;
      changes: { key: string; status: string; images: Record<string, string | undefined> }[];
      errors: unknown[];
      warnings: unknown[];
      a11y: {
        stories: number;
        violations: number;
        new: number;
        issues: { key: string; rule: string; isNew: boolean; targets: string[] }[];
      };
      review: { result: string };
    } = JSON.parse(lines[0] ?? '');
    for (const name of ['version', 'platform', 'base', 'report', 'reportJson', 'totals', 'changes', 'errors', 'a11y', 'warnings', 'review'])
      assert.ok(name in json, name);
    assert.equal(json.version, 1);
    assert.equal(json.platform, 'web');
    assert.match(String(json.base), /^main@[0-9a-f]{40}$/);
    assert.ok(fs.existsSync(String(json.report)) && String(json.report).endsWith('storydiff-report.html'));
    assert.ok(fs.existsSync(String(json.reportJson)));
    assert.deepEqual(json.totals, { changed: 5, added: 2, removed: 2, unchanged: 5 });
    assert.deepEqual(json.errors, []);
    assert.deepEqual(json.warnings, []);
    // Every story that is not unchanged, with absolute paths to its images.
    assert.equal(json.changes.length, 9);
    const primary = json.changes.find((c) => c.key === 'button--primary__light')!;
    assert.deepEqual(Object.keys(primary), ['key', 'title', 'name', 'theme', 'status', 'diffPixels', 'ratio', 'images']);
    assert.equal(primary.status, 'changed');
    // Saved as WebP in place of the PNGs that were compared.
    for (const which of ['before', 'after', 'diff']) {
      assert.match(primary.images[which]!, /\.webp$/);
      assert.ok(fs.existsSync(primary.images[which]!), which);
      assert.ok(!fs.existsSync(primary.images[which]!.replace(/webp$/, 'png')), which);
    }
    assert.deepEqual(
      [json.a11y.stories, json.a11y.violations, json.a11y.new, json.a11y.issues.length],
      [6, 6, 4, 8], // the issues list the removed story's too
    );
    assert.deepEqual(
      json.a11y.issues.find((i) => i.key === 'card--default__light'),
      {
        ...json.a11y.issues.find((i) => i.key === 'card--default__light'),
        rule: 'image-alt',
        isNew: true,
        targets: ['#a11y-img'],
      },
    );
    assert.equal(json.review.result, 'not-run');
  });

  it('rejects an unknown branch', () => {
    const r = cli('no-such-branch');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Unknown branch or ref: no-such-branch/);
  });

  it('prints help', () => {
    assert.match(ok(cli('--help')).stdout, /Usage: storydiff \[branch\] \[options\]/);
  });

  it('says in --help when a review exits with what', () => {
    const help = ok(cli('--help')).stdout.replace(/\s+/g, ' ');
    assert.match(help, /exit 1 when any is rejected \(the reasons are printed\), not reviewed or could not be captured/);
    assert.match(help, /before the review is open exits with its own code \(Ctrl\+C 130, SIGTERM 143, SIGHUP 129\)/);
  });

  describe('hono, which only a review needs', () => {
    /** Node options under which importing hono fails, as in a broken install. */
    const withoutHono = `--disable-warning=ExperimentalWarning --import=data:text/javascript,${encodeURIComponent(`
      import { registerHooks } from 'node:module';
      registerHooks({ resolve(name, context, next) {
        if (/^@?hono\\b/.test(name)) throw new Error('no ' + name);
        return next(name, context);
      } });`)}`;

    it('is not loaded by any other run', () => {
      ok(script('cli.ts', ['--help'], app, { NODE_OPTIONS: withoutHono }));
    });

    it('stops a review when it cannot be loaded, saying so', () => {
      const env = { NODE_OPTIONS: withoutHono, STORYDIFF_STATE_DIR: path.join(tmp, 'state') };
      const r = script('cli.ts', ['--review', '--timeout', '0.02', '--build-command', 'node build.ts', '--no-open'], app, env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /storydiff: Cannot load the server of the live stories: no @hono\/node-server\n/);
    });
  });

  it('says why --clear-approvals failed, without a stack', () => {
    const notAFolder = path.join(tmp, 'state-file');
    fs.writeFileSync(notAFolder, '');
    const r = script('cli.ts', ['--clear-approvals'], app, { STORYDIFF_STATE_DIR: notAFolder });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^\nstorydiff: Cannot clear the approvals: .*state-file/);
    assert.doesNotMatch(r.stderr, /\n +at /);
  });

  it('says in --help where approvals are kept, and what fails a check', () => {
    const help = ok(cli('--help')).stdout.replace(/\s+/g, ' ');
    assert.doesNotMatch(help, /temp folder/);
    for (const folder of ['~/Library/Application Support/storydiff', '~/.local/state/storydiff', '%LOCALAPPDATA%\\storydiff']) {
      assert.ok(help.includes(folder), folder);
    }
    assert.match(help, /STORYDIFF_STATE_DIR/);
    assert.match(help, /--fail-on-changes Exit with code 1 when a story changed, was added or removed, or could not be captured\./);
  });

  it('says in --help that commands get no keyboard input', () => {
    assert.match(
      ok(cli('--help')).stdout.replaceAll(/\s+/g, ' '),
      /it gets no keyboard input: .* npx installs a missing package without asking\./,
    );
  });

  it('accepts every option that --help lists', () => {
    const help = ok(cli('--help')).stdout;
    const options = [...help.matchAll(/^ {2}--([a-z][a-z0-9-]*)( <[^>]+>)?/gm)].flatMap(([, name, value]) =>
      value ? [`--${name}`, '1'] : [`--${name}`],
    );
    assert.ok(options.length > 20, options.join(' '));
    // Options are all read before --help is acted on: an unknown one would stop with an error.
    assert.match(ok(cli('--help', ...options)).stdout, /Usage: storydiff/);
  });

  it('rejects a --min-diff-pixels or --threshold that is not a number in range, before building anything', () => {
    for (const [flag, value, message] of [
      ['--min-diff-pixels', '1.5', '--min-diff-pixels must be a whole number of pixels, 0 or more (got "1.5")'],
      ['--min-diff-pixels', 'many', '--min-diff-pixels must be a whole number of pixels, 0 or more (got "many")'],
      ['--threshold', '2', '--threshold must be a number from 0 to 1 (got "2")'],
      ['--threshold', 'x', '--threshold must be a number from 0 to 1 (got "x")'],
    ] as const) {
      const r = cli(flag, value);
      assert.equal(r.status, 1, `${flag} ${value}`);
      assert.ok(r.stderr.includes(message), r.stderr);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
  });

  it('rejects --port without --review, which is what serves on it', () => {
    for (const port of ['5000', '99999']) {
      const r = cli('--port', port);
      assert.equal(r.status, 1);
      assert.equal(r.stderr, 'storydiff: --port only applies to --review. See storydiff --help.\n');
      assert.equal(r.stdout, '');
    }
  });

  it('rejects a theme name that cannot go into a file name or report key', () => {
    const r = cli('--themes', 'light,high contrast');
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('--themes: theme "high contrast" cannot be used'), r.stderr);
    assert.ok(r.stderr.includes('(for example high-contrast)'), r.stderr);
    assert.doesNotMatch(r.stdout, /Building Storybook/);
  });

  it('rejects an unknown option instead of taking the next argument as its value', () => {
    for (const [given, near] of [
      [['--treshold', '0.2'], '--threshold'],
      [['--no-opn', 'main'], '--no-open'],
      [['--min-diff=5'], '--min-diff-pixels'],
      [['--frobnicate'], undefined],
      [['-x'], undefined],
    ] as const) {
      const r = cli(...given);
      assert.equal(r.status, 1, given.join(' '));
      assert.ok(r.stderr.includes(`unknown option ${given[0].split('=')[0]}`), r.stderr);
      if (near) assert.ok(r.stderr.includes(`did you mean ${near}?`), r.stderr);
      else assert.doesNotMatch(r.stderr, /did you mean/);
    }
  });
});

describe('a story that cannot be captured', () => {
  const repo = path.join(tmp, 'broken-repo');
  const app = path.join(repo, 'apps', 'web');
  const cli = (...args: string[]): Result => script('cli.ts', [...args, '--build-command', 'node build.ts', '--no-open'], app);

  before(() => {
    fixtureRepo(repo, app);
    // The card cannot be captured in the working tree; nothing else changed.
    const stories = BASE.map((s) => (s.id === 'card--default' ? { ...s, name: 'Default\u001b[2J', broken: true } : s));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories, null, 2));
  });

  it('is reported as not captured, not as removed, and fails --fail-on-changes', () => {
    const r = cli('HEAD', '--fail-on-changes', '--json');
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('0 changed · 0 added · 0 removed · 10 unchanged · 2 not captured'), r.stderr);
    assert.match(r.stderr, /could not be captured \(see above\): they are not compared, and are listed again below the totals\.\n/);
    // The escape sequence in the story's name (it would clear the screen) does not reach the terminal.
    assert.match(r.stderr, /✗ UI\/Card › Default \[light\], in your working tree: .*Content Security Policy/);
    const json: { totals: unknown; errors: { key: string; side: string; error: string }[] } = JSON.parse(r.stdout);
    assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: 10 });
    assert.deepEqual(
      json.errors.map((e) => [e.key, e.side]),
      [
        ['card--default__dark', 'head'],
        ['card--default__light', 'head'],
      ],
    );
  });

  it('is listed in the HTML report, with the reason', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.goto(`file://${path.join(app, '.storydiff', 'out', 'storydiff-report.html')}`);
      const list = page.locator('#not-captured');
      assert.equal(await list.locator('summary').innerText(), '2 not captured, so not compared');
      assert.match(
        await list.locator('li').first().innerText(),
        /^UI\/Card › Default\S* \(dark\)\s+Failed with your changes: .*Content Security/,
      );
    } finally {
      await browser.close();
    }
  });

  it('does not fail without --fail-on-changes', () => {
    const r = ok(cli('HEAD'));
    assert.ok(r.stdout.includes('· 2 not captured'), r.stdout);
  });

  it('is not kept in the cache when it is the base that failed', () => {
    gitIn(repo)('commit', '-q', '-am', 'the card breaks');
    for (let n = 0; n < 2; n++) {
      const r = cli('HEAD', '--json');
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stderr, /Reusing the cached screenshots/);
      assert.match(r.stderr, /are not kept for the next run/);
      const json: { errors: { side: string }[] } = JSON.parse(r.stdout);
      assert.deepEqual(
        json.errors.map((e) => e.side),
        ['both', 'both'],
      );
    }
  });
});

describe('a repository that has no base to compare with', () => {
  const cli = (repo: string, ...args: string[]): Result => {
    const r = script('cli.ts', [...args, '--build-command', 'node build.ts', '--no-open', '--no-a11y'], repo);
    assert.equal(r.status, 1, r.stdout);
    return r;
  };

  it('is told that it has no commits', () => {
    const repo = path.join(tmp, 'no-commits');
    fs.mkdirSync(repo);
    gitIn(repo)('init', '-q');
    assert.match(cli(repo).stderr, /This repository has no commits yet/);
  });

  it('is told how to get the rest of a shallow clone', () => {
    const repo = path.join(tmp, 'deep');
    fixtureRepo(repo, repo);
    gitIn(repo)('commit', '-q', '--allow-empty', '-m', 'second');
    const shallow = path.join(tmp, 'shallow');
    gitIn(tmp)('clone', '-q', '--depth', '1', `file://${repo}`, shallow);
    assert.match(cli(shallow, 'HEAD~1').stderr, /Unknown branch or ref: HEAD~1\nThis is a shallow clone.*git fetch --unshallow/);
    assert.doesNotMatch(cli(repo, 'HEAD~9').stderr, /shallow/);
  });

  it("is told git's reason when the base cannot be checked out", () => {
    const repo = path.join(tmp, 'hook');
    fixtureRepo(repo, repo);
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho "the hook says no" >&2\nexit 1\n', { mode: 0o755 });
    assert.match(cli(repo, 'HEAD').stderr, /git worktree add failed\.\n[^]*the hook says no/);
    assert.equal(gitIn(repo)('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
});

describe('a submodule that is empty in the working tree', () => {
  it('is empty for the base too, which is built again once the submodule is there', () => {
    const library = path.join(tmp, 'late-library');
    fixtureRepo(library, library);
    fs.writeFileSync(path.join(library, 'stories.json'), JSON.stringify([BASE[3]]));
    gitIn(library)('commit', '-q', '-am', 'one story');
    const repo = path.join(tmp, 'late-submodule');
    fixtureRepo(repo, repo);
    const git = gitIn(repo);
    const allowed = ['-c', 'protocol.file.allow=always', 'submodule', '--quiet'];
    git(...allowed, 'add', library, 'library');
    git('commit', '-q', '-m', 'a library');
    git('submodule', '--quiet', 'deinit', '--force', 'library');
    // The stories of the library, when it is there.
    const build = 'cp library/stories.json . 2>/dev/null; node build.ts';
    const cli = (): Result => ok(script('cli.ts', ['HEAD', '--build-command', build, '--no-open', '--no-a11y', '--themes', 'light'], repo));
    const REUSED = /Reusing the cached screenshots/;
    assert.match(cli().stdout, /0 changed · 0 added · 0 removed · 6 unchanged/);
    assert.match(cli().stdout, REUSED);
    git(...allowed, 'update', '--init');
    const filled = cli().stdout;
    assert.match(filled, /0 changed · 0 added · 0 removed · 1 unchanged/);
    assert.doesNotMatch(filled, REUSED);
  });
});

describe('a submodule that cannot be had for the base', () => {
  it('is a warning, and the base is not kept', () => {
    const library = path.join(tmp, 'lost-library');
    fixtureRepo(library, library);
    const repo = path.join(tmp, 'lost-submodule');
    fixtureRepo(repo, repo);
    const git = gitIn(repo);
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
    // The base names a commit that nobody has.
    git('update-index', '--cacheinfo', `160000,${'1'.repeat(40)},library`);
    git('commit', '-q', '-m', 'a library');
    const args = ['HEAD', '--build-command', 'node build.ts', '--no-open', '--no-a11y', '--themes', 'light', '--json'];
    const warnings = (env: NodeJS.ProcessEnv, install = '', isKept = false): string => {
      const json = JSON.parse(ok(script('cli.ts', [...args, ...(install ? ['--base-install', install] : [])], repo, env)).stdout) as {
        totals: unknown;
        warnings: string[];
      };
      assert.deepEqual(json.totals, { changed: 0, added: 0, removed: 0, unchanged: 6 });
      assert.equal(fs.existsSync(path.join(repo, '.storydiff', 'cache')), isKept);
      return json.warnings.join('\n');
    };
    // Git refuses to read a folder on this disk, so nothing says that the commit is gone.
    const unread = warnings({});
    assert.match(unread, /^The submodule library is empty at \w{7}: stories that use it can show as changed/);
    assert.match(unread, /fetch its commit 1{40} in the submodule of your checkout, or pass --base-install [^]*\nGit said: \S/);
    // The library can be read, and does not have the commit: nothing the user can run brings it back.
    const lost = warnings({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' });
    assert.match(lost, /^The submodule library is empty at \w{7}: [^\n]* does not have the commit that \w{7} names, 1{40}\.\nGit said: \S/);
    assert.doesNotMatch(lost, /--base-install|git submodule update --init/);

    // The same when --base-install does not get it, but not when it does.
    assert.match(
      warnings({}, 'true'),
      /^The submodule library is empty at \w{7}: [^]* or make the --base-install command get it: it did not\./,
    );
    assert.equal(warnings({}, 'echo > library/index.js', true), '');
  });
});

describe('a git hook in the checkout of the base', () => {
  it('has its output shown, and git says nothing of its own', () => {
    const repo = path.join(tmp, 'talking-hook');
    fixtureRepo(repo, repo);
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\necho "the hook ran"\n', { mode: 0o755 });
    const r = ok(script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--no-a11y', '--themes', 'light'], repo));
    assert.match(r.stderr, /^the hook ran$/m);
    assert.doesNotMatch(r.stderr, /Preparing worktree/);
  });
});

describe('--fail-on-changes', () => {
  it('counts a story that was only added or removed', () => {
    const repo = path.join(tmp, 'add-remove');
    fixtureRepo(repo, repo);
    const status = (stories: FixtureStory[]): number | null => {
      fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(stories));
      const args = ['HEAD', '--build-command', 'node build.ts', '--no-open', '--no-a11y', '--themes', 'light', '--fail-on-changes'];
      return script('cli.ts', args, repo).status;
    };
    assert.equal(status(BASE), 0);
    assert.equal(status([...BASE, { ...BASE[0], id: 'one--more', name: 'More' }]), 1, 'added');
    assert.equal(status(BASE.slice(1)), 1, 'removed');
  });
});

describe('a Storybook that the base does not have', () => {
  const added = (repo: string, cwd: string): string[] => {
    const r = ok(script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--no-a11y', '--json'], cwd));
    assert.doesNotMatch(r.stderr, /Checking out/);
    const json = JSON.parse(r.stdout) as { totals: unknown; warnings: string[] };
    assert.deepEqual(json.totals, { changed: 0, added: 12, removed: 0, unchanged: 0 });
    assert.equal(gitIn(repo)('worktree', 'list').stdout.trim().split('\n').length, 1);
    return json.warnings;
  };

  it('shows every story as added, in a new folder', () => {
    const repo = path.join(tmp, 'new-folder');
    fixtureRepo(repo, path.join(repo, 'apps', 'old'));
    fs.cpSync(path.join(repo, 'apps', 'old'), path.join(repo, 'apps', 'new'), { recursive: true });
    const [warning] = added(repo, path.join(repo, 'apps', 'new'));
    assert.match(warning ?? '', /^apps\/new\/ does not exist at \w{7}, so there is nothing to compare with: every story shows as added\.$/);
  });

  it('shows every story as added, in a folder that had none', () => {
    const repo = path.join(tmp, 'new-storybook');
    fixtureRepo(repo, repo);
    fs.mkdirSync(path.join(repo, '.storybook'));
    fs.writeFileSync(path.join(repo, '.storybook', 'main.ts'), '');
    // .gitignore names storybook-static, which is no Storybook.
    assert.match(added(repo, repo)[0] ?? '', /^There is no Storybook at \w{7}/);
  });
});

describe('a small change of color', () => {
  it('is found with the default threshold', () => {
    const repo = path.join(tmp, 'color-repo');
    fixtureRepo(repo, repo);
    const write = (colors: string[]): void => {
      const stories = colors.map((color, n) => ({ id: `box--${n}`, title: 'Box', name: `Box ${n}`, width: 200, height: 200, color }));
      fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(stories));
    };
    write(['#ffffff', '#000000', '#333333', '#777777']);
    gitIn(repo)('commit', '-q', '-am', 'boxes');
    write(['#e5e5e5', '#1a1a1a', '#533333', '#777777']);
    const r = ok(script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--themes', 'light', '--no-a11y'], repo));
    assert.ok(r.stdout.includes('3 changed · 0 added · 0 removed · 1 unchanged'), r.stdout);
  });
});

describe('a story that throws', () => {
  const repo = path.join(tmp, 'throwing-repo');
  const stories = (throws?: string): string => JSON.stringify([BASE[0], { ...BASE[3], throws }]);
  const cli = (...args: string[]): { errors: unknown[]; totals: Record<string, number> } => {
    const command = ['HEAD', '--build-command', 'node build.ts', '--no-open', '--themes', 'light', '--no-a11y', '--json', ...args];
    return JSON.parse(ok(script('cli.ts', command, repo)).stdout) as ReturnType<typeof cli>;
  };
  const error = { key: 'card--default__light', title: 'UI/Card', name: 'Default', theme: 'light' };

  before(() => {
    fixtureRepo(repo, repo);
    fs.writeFileSync(path.join(repo, 'stories.json'), stories());
    gitIn(repo)('commit', '-q', '-am', 'two stories');
  });

  it('is not captured, with its message, and never a change', () => {
    // In color, as Playwright and some test libraries write their messages.
    fs.writeFileSync(path.join(repo, 'stories.json'), stories('\u001B[31mNo theme provider\u001B[39m'));
    const started = cli();
    assert.deepEqual(started.totals, { changed: 0, added: 0, removed: 0, unchanged: 1 });
    assert.deepEqual(started.errors, [{ ...error, side: 'head', error: 'The story threw an error: No theme provider' }]);

    gitIn(repo)('commit', '-q', '-am', 'the card throws');
    const both = cli();
    assert.deepEqual(both.totals, { changed: 0, added: 0, removed: 0, unchanged: 1 });
    assert.deepEqual(both.errors, [{ ...error, side: 'both', error: 'The story threw an error: No theme provider' }]);
  });

  it('is told from one that Storybook has no preview for', () => {
    fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify([BASE[0], { ...BASE[3], noPreview: true }]));
    assert.deepEqual(cli().errors, [{ ...error, side: 'both', error: 'Storybook has no preview for the story' }]);
  });
});

describe('a Storybook without stories', () => {
  const repo = path.join(tmp, 'empty-repo');
  const cli = (...args: string[]): Result =>
    script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--themes', 'light', '--no-a11y', ...args], repo);

  before(() => fixtureRepo(repo, repo));

  it('is an error, not a success or a list of removed stories', () => {
    const skipped = cli('--ignore-story-names', 'primary,ghost,variants,default,tiny,on,old');
    assert.equal(skipped.status, 1, skipped.stdout);
    assert.match(skipped.stderr, /--ignore-story-names \(primary,.*\) skips all 7 of them/);

    fs.writeFileSync(path.join(repo, 'stories.json'), '[]');
    const empty = cli();
    assert.equal(empty.status, 1, empty.stdout);
    assert.match(empty.stderr, /No stories found: .*Check the `stories` globs/);
    assert.doesNotMatch(empty.stdout, /Taking screenshots/);
  });

  it('is only a warning when it is the base', () => {
    gitIn(repo)('commit', '-q', '-am', 'no stories');
    fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(BASE));
    const r = ok(cli('--json'));
    const json: { totals: Record<string, number>; warnings: string[] } = JSON.parse(r.stdout);
    assert.deepEqual(json.totals, { changed: 0, added: 6, removed: 0, unchanged: 0 });
    assert.match(json.warnings.join(), /^[0-9a-f]{7} has no stories: all of yours show as added/);
  });
});

describe('stopped by a signal', () => {
  const repo = path.join(tmp, 'signal-repo');
  const app = path.join(repo, 'apps', 'web');
  const isolated = path.join(tmp, 'signal-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const slowDiff = path.join(tmp, 'slow-diff.mjs');
  const template = path.join(tmp, 'signal-template'); // what git copies into a new clone, that of a submodule
  const hooks = path.join(template, 'hooks');
  const git = gitIn(repo);
  const baseCheckouts = (): string[] => fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-'));
  const runFolders = (): string[] => {
    const work = path.join(app, '.storydiff');
    return fs.existsSync(work) ? fs.readdirSync(work).filter((d) => d.startsWith('run-')) : [];
  };
  const worktrees = (): number => git('worktree', 'list').stdout.trim().split('\n').length;
  // Capturing the slow ones takes some seconds: long enough to be stopped.
  const slow = Array.from({ length: 12 }, (_, n) => ({ ...BASE[0], id: `slow--${n}`, name: `Slow ${n}`, polls: true }));
  const committed: FixtureStory[] = [BASE[0], ...slow];
  // A server that never answers, to download Chromium from.
  const silent = http.createServer(() => {});

  before(async () => {
    fixtureRepo(repo, app);
    // Builds at once, but on the side SLOW_SIDE names it writes its pid and waits until it is stopped.
    fs.writeFileSync(
      path.join(app, 'slow-build.ts'),
      `import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const side = process.cwd().includes('storydiff-base-') ? 'base' : 'head';
if (side === process.env.SLOW_SIDE) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGQUIT']) {
    process.on(signal, () => {
      fs.writeFileSync(process.env.SLOW_BUILD_PID + '.signal', signal);
      if (!process.env.STUBBORN) process.exit(1);
    });
  }
  fs.writeFileSync(process.env.SLOW_BUILD_PID, String(process.pid));
  setInterval(() => {}, 1000);
} else execFileSync(process.execPath, ['build.ts'], { stdio: 'inherit' });
`,
    );
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(committed));
    const library = path.join(tmp, 'signal-library');
    fixtureRepo(library, library);
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', library, 'library');
    git('add', '-A');
    git('commit', '-q', '-m', 'a slow build');
    // The same for a checkout of the base, as of a large repository. The hook is a child of git's,
    // and has started another process.
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(
      path.join(hooks, 'post-checkout'),
      // In the clone of a submodule .git is a folder, in the checkout of the base a file.
      '#!/bin/sh\nif [ -d .git ]; then here=submodule; else here=checkout; fi\nif [ "$SLOW_SIDE" = $here ]; then sleep 61 & echo $$ > "$SLOW_BUILD_PID"; exec sleep 60; fi\n',
      { mode: 0o755 },
    );
    git('config', 'core.hooksPath', hooks);
    // And for the script that compares, which Node loads this before.
    fs.writeFileSync(
      slowDiff,
      `import fs from 'node:fs';
if (process.env.SLOW_SIDE === 'comparison' && /[\\\\/]diff\\.ts$/.test(process.argv[1] ?? '')) {
  fs.writeFileSync(process.env.SLOW_BUILD_PID, String(process.pid));
  await new Promise(() => setInterval(() => {}, 1000));
}
`,
    );
    fs.mkdirSync(isolated);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  });
  after(() => {
    silent.closeAllConnections();
    silent.close();
  });

  type Stop = {
    /** Where the run is stopped: SLOW_SIDE, whose slow part writes its pid. */
    side?: 'base' | 'head' | 'checkout' | 'submodule' | 'comparison';
    /** Without a side: as soon as the run has a folder of its own. */
    isAtStart?: boolean;
    /** Or once this was printed, and that many processes run (with a browser open, for screenshots). */
    when?: { printed: RegExp; processes: number };
    signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP' | 'SIGQUIT';
    code: number;
    /** Whether the base is checked out then. */
    isInBase?: boolean;
    isStubborn?: boolean;
    /** Signal the process group, as Ctrl+C in a terminal does, not storydiff alone, as `kill` does. */
    isFromTerminal?: boolean;
    /** Whether the slow stories are captured too, and the stories of the working tree when they are others. */
    isCaptureSlow?: boolean;
    head?: FixtureStory[];
    /** There is no Chromium yet. */
    isDownload?: boolean;
  };
  const stops: Record<string, Stop> = {
    'the start': { isAtStart: true, signal: 'SIGTERM', code: 143 },
    'the build of the base, on SIGINT': { side: 'base', signal: 'SIGINT', code: 130, isInBase: true },
    'the build of the base, on SIGTERM': { side: 'base', signal: 'SIGTERM', code: 143, isInBase: true },
    'the build of the base, on SIGQUIT (Ctrl+\\)': { side: 'base', signal: 'SIGQUIT', code: 131, isInBase: true },
    'the build of the base, when it ignores the signal': { side: 'base', signal: 'SIGTERM', code: 143, isInBase: true, isStubborn: true },
    'the build of the working tree': { side: 'head', signal: 'SIGTERM', code: 143 },
    'the checkout of the base, on Ctrl+C': { side: 'checkout', signal: 'SIGINT', code: 130, isInBase: true, isFromTerminal: true },
    'the checkout of the base, on SIGTERM': { side: 'checkout', signal: 'SIGTERM', code: 143, isInBase: true },
    'the checkout of a submodule of the base, on SIGHUP': { side: 'submodule', signal: 'SIGHUP', code: 129, isInBase: true },
    'the download of Chromium': {
      when: { printed: /Downloading Chromium/, processes: 2 },
      signal: 'SIGTERM',
      code: 143,
      isDownload: true,
    },
    'the screenshots of the working tree': {
      when: { printed: /Taking screenshots of your working tree/, processes: 4 },
      signal: 'SIGTERM',
      code: 143,
      isCaptureSlow: true,
    },
    'the screenshots of the base, on SIGQUIT': {
      when: { printed: /Taking screenshots of [0-9a-f]{7}/, processes: 4 },
      signal: 'SIGQUIT',
      code: 131,
      isInBase: true,
      isCaptureSlow: true,
      head: [BASE[0]],
    },
    'the comparison': { side: 'comparison', signal: 'SIGTERM', code: 143 },
  };
  for (const [title, stop] of Object.entries(stops)) {
    const { side, isAtStart, when, signal, code, isInBase, isStubborn, isFromTerminal, isCaptureSlow, head = committed, isDownload } = stop;
    it(`stops what runs, leaves nothing behind and exits ${code}: ${title}`, async () => {
      const pidFile = path.join(tmp, `slow-${title.replaceAll(/\W+/g, '-')}.pid`);
      fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(head));
      // Two commands: the shell runs the first as a process of its own, which must be stopped too.
      const args = ['HEAD', '--build-command', 'node slow-build.ts && node --version', '--no-open', '--no-cache', '--no-a11y'];
      if (!isCaptureSlow) args.push('--ignore-story-names', 'Slow');
      const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), ...args], {
        cwd: app,
        detached: isFromTerminal, // a process group of its own, to signal
        env: {
          ...process.env,
          NODE_OPTIONS: `--disable-warning=ExperimentalWarning --import=${pathToFileURL(slowDiff).href}`,
          TMPDIR: isolated,
          SLOW_BUILD_PID: pidFile,
          SLOW_SIDE: side ?? '',
          GIT_TEMPLATE_DIR: template,
          STUBBORN: isStubborn ? '1' : '',
          ...(isDownload && {
            PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'no-browsers'),
            PLAYWRIGHT_DOWNLOAD_HOST: `http://127.0.0.1:${(silent.address() as AddressInfo).port}`,
          }),
        },
      });
      let output = '';
      child.stdout.on('data', (c: Buffer) => (output += c));
      child.stderr.on('data', (c: Buffer) => (output += c));
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      /** Whether it has come to the moment to stop it. */
      const isThere = (): boolean => {
        if (isAtStart) return runFolders().length > 0;
        if (when) return when.printed.test(output) && descendants(child.pid!).length >= when.processes;
        return fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '';
      };
      let started: number[] = [];
      try {
        const deadline = Date.now() + 120_000;
        while (!isThere()) {
          if (Date.now() > deadline || child.exitCode !== null) assert.fail(`it never came to that\n${output}`);
          await new Promise((r) => setTimeout(r, isAtStart ? 1 : 50));
        }
        assert.equal(baseCheckouts().length, isInBase ? 1 : 0);
        assert.equal(worktrees(), isInBase ? 2 : 1);

        started = descendants(child.pid!);
        if (side) assert.ok(started.includes(Number(fs.readFileSync(pidFile, 'utf8'))));
        if (isFromTerminal) process.kill(-child.pid!, signal);
        else child.kill(signal); // it must stop what it started itself
        const status = await Promise.race([exited, new Promise((r) => setTimeout(() => r('still running after 30 s'), 30_000).unref())]);
        assert.deepEqual(started.filter(isRunning), [], `what it started is still running\n${output}`);
        assert.equal(status, code, output);
        if (side === 'base' || side === 'head') {
          // Not SIGQUIT, which ends a program before it can clean up (Chromium's temporary profile).
          assert.equal(fs.readFileSync(`${pidFile}.signal`, 'utf8'), signal === 'SIGQUIT' ? 'SIGTERM' : signal);
        }
        assert.ok(output.includes(`stopped (${signal})`), output);
        assert.deepEqual(baseCheckouts(), []);
        assert.equal(worktrees(), 1);
        assert.deepEqual(runFolders(), []);
      } finally {
        // Only now, after the checks: nothing that a failed test left may outlive it.
        for (const pid of started.length ? started : descendants(child.pid!)) if (isRunning(pid)) process.kill(pid, 'SIGKILL');
        child.kill('SIGKILL');
      }
    });
  }
});

describe('a run that cannot go on as planned', { skip: process.platform === 'win32' }, () => {
  const isolated = path.join(tmp, 'broken-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const pidFile = path.join(tmp, 'broken.pid');
  const broken = (name: string, build: string): { repo: string; args: string[] } => {
    const repo = path.join(tmp, name);
    fixtureRepo(repo, repo);
    const script = path.join(tmp, `${name}.sh`);
    fs.writeFileSync(script, build);
    fs.mkdirSync(isolated, { recursive: true });
    fs.rmSync(pidFile, { force: true });
    const args = [
      path.join(root, 'src', 'cli.ts'),
      'HEAD',
      '--build-command',
      `sh ${script}`,
      '--themes',
      'light',
      '--no-a11y',
      '--no-open',
    ];
    return { repo, args };
  };

  it('stops what a failed build left running', () => {
    const { repo, args } = broken('failed-repo', `sleep 61 > /dev/null 2>&1 &\necho $! > ${pidFile}\nexit 1\n`);
    const r = run(process.execPath, args, repo);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const isLeft = isRunning(pid);
    if (isLeft) process.kill(pid, 'SIGKILL');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /storydiff: The Storybook build failed\.\n$/);
    assert.ok(!isLeft);
  });

  it('is undone to the end when a part of that fails', async () => {
    // The base has a build in it, whose place the slow one gives to a file: the earlier index.json cannot be put back.
    const { repo, args } = broken(
      'undone-repo',
      `case "$PWD" in
  *storydiff-base-*) rm -rf storybook-static; touch storybook-static; echo $$ > ${pidFile}; exec sleep 60;;
  *) node build.ts;;
esac
`,
    );
    const git = gitIn(repo);
    fs.mkdirSync(path.join(repo, 'storybook-static'));
    fs.writeFileSync(path.join(repo, 'storybook-static', 'index.json'), '{}');
    git('add', '--force', 'storybook-static');
    git('commit', '-q', '-m', 'a build');
    const child = spawn(process.execPath, args, { cwd: repo, env: { ...process.env, TMPDIR: isolated } });
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c));
    child.stderr.on('data', (c: Buffer) => (output += c));
    const ended = new Promise<number | null>((resolve) => child.on('close', resolve));
    while (!fs.existsSync(pidFile) && child.exitCode === null) await new Promise((r) => setTimeout(r, 50));
    child.kill('SIGTERM');
    assert.equal(await ended, 143, output);
    assert.doesNotMatch(output, /\n +at /);
    assert.deepEqual(
      fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-')),
      [],
    );
    assert.equal(git('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
});

describe('keyboard input', () => {
  it('is not there for a build: reading it ends at once', async () => {
    const repo = path.join(tmp, 'input-repo');
    fixtureRepo(repo, repo);
    // Asks a question, then fails: the rest of the run does not matter here.
    fs.writeFileSync(
      path.join(repo, 'ask.ts'),
      `setTimeout(() => { console.log('waits for an answer'); process.exit(1); }, 5000);
let answer = '';
for await (const chunk of process.stdin) answer += chunk;
console.log('answer: ' + JSON.stringify(answer));
process.exit(1);
`,
    );
    const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), 'HEAD', '--build-command', 'node ask.ts', '--no-open'], {
      cwd: repo,
      env: { ...process.env, NODE_OPTIONS: '--disable-warning=ExperimentalWarning' },
    });
    child.stdin.write('yes\n'); // and left open, as a terminal is
    let output = '';
    child.stdout.on('data', (c: Buffer) => (output += c));
    child.stderr.on('data', (c: Buffer) => (output += c));
    const status = await new Promise((resolve) => child.on('close', resolve));
    assert.match(output, /answer: ""/);
    assert.equal(status, 1, output);
  });
});

describe('npm package', () => {
  it('builds a runnable dist/cli.js', () =>
    withBuildLock(() => {
      ok(run('npm', ['run', 'build'], root));
      const built = fs.readFileSync(path.join(root, 'dist', 'cli.js'), 'utf8');
      assert.ok(built.startsWith('#!/usr/bin/env node'));
      assert.ok(built.includes('./lib.js') && !built.includes('./lib.ts'));
      for (const asset of ['report.html', 'viewer.css', 'viewer.js'])
        assert.ok(fs.existsSync(path.join(root, 'dist', 'viewer', asset)), asset);
      assert.ok(fs.existsSync(path.join(root, 'dist', 'review', 'server.js')), 'review/server.js');
      // The React Native capture, compiled from the action's sources (tsconfig.native.json).
      for (const shared of [
        'actions/react-native/scripts/capture.js',
        'packages/native-core/scripts/simulators.js',
        'packages/native-core/scripts/lib.js',
        'packages/native-core/scripts/same-screen.js',
      ]) {
        assert.ok(fs.existsSync(path.join(root, 'dist', 'native', shared)), shared);
      }
      assert.match(ok(run(process.execPath, [path.join(root, 'dist', 'cli.js'), '--help'], root)).stdout, /Usage: storydiff/);
    }));

  it('stays on 0.x.x', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    assert.match(version, /^0\.\d+\.\d+/);
  });
});
