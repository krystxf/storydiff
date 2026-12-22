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
import { before, describe, it } from 'node:test';

import { chromium } from 'playwright';

import { cacheDamage } from '../src/base-cache.ts';
import { readJson, type Report } from '../src/lib.ts';
import { processTree } from '../src/process-tree.ts';
import {
  BASE,
  HEAD,
  fixtureRepo,
  gitIn,
  ok,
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
    assert.ok(!reused(ok(cli('main'))));
    assert.ok(reused(ok(cli('main'))));
    // A cache without its cache.json (one from an older version, or a copy that was interrupted) is not used.
    const cache = path.join(app, '.storydiff', 'cache');
    const dir = fs.readdirSync(cache).find((d) => fs.existsSync(path.join(cache, d, 'cache.json')))!;
    const { inputs } = readJson<{ inputs: Record<string, unknown> }>(path.join(cache, dir, 'cache.json'));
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
      'storydiff',
      'playwright',
    ]);
    assert.equal(inputs.folder, 'apps/web/');
    fs.rmSync(path.join(cache, dir, 'cache.json'));
    const r = ok(cli('main'));
    assert.ok(!reused(r));
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    assert.ok(!fs.readdirSync(cache).some((d) => d.endsWith('.partial')));
  });

  it('takes the base screenshots again when the cached ones are damaged', () => {
    const cache = path.join(app, '.storydiff', 'cache');
    const dir = path.join(
      cache,
      fs.readdirSync(cache).find((d) => fs.existsSync(path.join(cache, d, 'cache.json')))!,
    );
    const png = fs.readdirSync(dir).find((f) => f.endsWith('.png'))!;
    fs.truncateSync(path.join(dir, png), 100);
    const r = ok(cli('main'));
    assert.equal(r.stderr.split(`are damaged (${png} is missing or cut short): taking them again.`).length, 2, r.stderr);
    assert.ok(r.stdout.includes(SUMMARY), r.stdout);
    assert.equal(cacheDamage(dir), null);
    fs.writeFileSync(path.join(dir, 'manifest.json'), '[{"id"');
    assert.equal(cacheDamage(dir), 'manifest.json cannot be read');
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
    } = JSON.parse(lines[0]);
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
    for (const which of ['before', 'after', 'diff']) assert.ok(fs.existsSync(primary.images[which]!), which);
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
    const stories = BASE.map((s) => (s.id === 'card--default' ? { ...s, broken: true } : s));
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories, null, 2));
  });

  it('is reported as not captured, not as removed, and fails --fail-on-changes', () => {
    const r = cli('HEAD', '--fail-on-changes', '--json');
    assert.equal(r.status, 1, r.stderr);
    assert.ok(r.stderr.includes('0 changed · 0 added · 0 removed · 10 unchanged · 2 not captured'), r.stderr);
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
        /^UI\/Card › Default \(dark\)\s+Failed with your changes: .*Content Security/,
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
    assert.match(warning, /^apps\/new\/ does not exist at \w{7}, so there is nothing to compare with: every story shows as added\.$/);
  });

  it('shows every story as added, in a folder that had none', () => {
    const repo = path.join(tmp, 'new-storybook');
    fixtureRepo(repo, repo);
    fs.mkdirSync(path.join(repo, '.storybook'));
    fs.writeFileSync(path.join(repo, '.storybook', 'main.ts'), '');
    // .gitignore names storybook-static, which is no Storybook.
    assert.match(added(repo, repo)[0], /^There is no Storybook at \w{7}/);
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
  const git = gitIn(repo);
  /** Stories whose comparison takes some seconds, together. */
  const tall = (color: string): FixtureStory[] =>
    Array.from({ length: 8 }, (_, n) => ({ ...BASE[0], id: `tall--${n}`, name: `Tall ${n}`, width: 1280, height: 6000, color }));
  const baseCheckouts = (): string[] => fs.readdirSync(isolated).filter((d) => d.startsWith('storydiff-base-'));
  const worktrees = (): number => git('worktree', 'list').stdout.trim().split('\n').length;

  let committed: FixtureStory[];

  before(() => {
    fixtureRepo(repo, app);
    // On the side that SLOW_SIDE names, says that it runs and waits until it is stopped; builds the other one.
    fs.writeFileSync(
      path.join(app, 'slow-build.ts'),
      `import { execFileSync } from 'node:child_process';
const side = process.cwd().includes('storydiff-base-') ? 'base' : 'head';
if (side === process.env.SLOW_SIDE) {
  console.log('the slow build runs');
  setInterval(() => {}, 1000);
} else execFileSync(process.execPath, ['build.ts'], { stdio: 'inherit' });
`,
    );
    const hook = path.join(repo, '.git', 'hooks', 'post-checkout');
    fs.writeFileSync(hook, '#!/bin/sh\nif [ "$SLOW_SIDE" = hook ]; then sleep 40; fi\n', { mode: 0o755 });
    // Capturing the slow ones takes some seconds: long enough to be stopped.
    const slow = Array.from({ length: 12 }, (_, n) => ({ ...BASE[0], id: `slow--${n}`, name: `Slow ${n}`, polls: true }));
    committed = [BASE[0], ...slow, ...tall('#ff0000')];
    fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(committed));
    git('add', '-A');
    git('commit', '-q', '-m', 'a slow build');
    fs.mkdirSync(isolated);
  });

  // The signal goes to storydiff alone, as `kill` does: it must stop what it started itself.
  // It is sent when `sign` was printed and that many processes run. `slow` is the side whose build hangs
  // ('hook': the checkout), `ignored` the stories that are not captured, and `isDownload` that there is no Chromium yet.
  type Moment = { during: string; sign: RegExp; processes: number; slow?: string; ignored?: string; checkouts?: number; signal?: 'SIGINT' };
  const MOMENTS: (Moment & { head?: FixtureStory[]; isDownload?: boolean })[] = [
    { during: 'the build of the working tree', sign: /the slow build runs/, processes: 2, slow: 'head' },
    { during: 'the download of Chromium', sign: /Downloading Chromium/, processes: 2, isDownload: true },
    { during: 'the screenshots of the working tree', sign: /Taking screenshots of your working tree/, processes: 4, ignored: 'Tall' },
    { during: 'the checkout of the base', sign: /into a temporary worktree/, processes: 3, slow: 'hook', checkouts: 1 },
    { during: 'the build of the base', sign: /the slow build runs/, processes: 2, slow: 'base', checkouts: 1, signal: 'SIGINT' },
    { during: 'the build of the base', sign: /the slow build runs/, processes: 2, slow: 'base', checkouts: 1 },
    {
      during: 'the screenshots of the base',
      sign: /Taking screenshots of [0-9a-f]{7}/,
      processes: 4,
      ignored: 'Tall',
      head: [BASE[0]],
      checkouts: 1,
    },
    { during: 'the comparison', sign: /Comparing/, processes: 1, ignored: 'Slow', head: [BASE[0], ...tall('#00ff00')] },
  ];
  for (const { during, sign, processes, slow, ignored = 'Slow,Tall', head, isDownload, checkouts = 0, signal = 'SIGTERM' } of MOMENTS) {
    const code = signal === 'SIGINT' ? 130 : 143;
    it(`leaves nothing behind on ${signal} during ${during}, and exits ${code}`, async (t) => {
      // `&& true` keeps the shell between storydiff and the build, as a script of package.json does.
      const args = ['HEAD', '--build-command', 'node slow-build.ts && true', '--no-open', '--no-cache'];
      args.push('--ignore-story-names', ignored, '--no-a11y');
      fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(head ?? committed));
      // A download that never answers.
      const server = http.createServer(() => {});
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => {
        server.closeAllConnections();
        server.close();
      });
      const noChromium = {
        PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'no-browsers'),
        PLAYWRIGHT_DOWNLOAD_HOST: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      };
      const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), ...args], {
        cwd: app,
        env: {
          ...process.env,
          NODE_OPTIONS: '--disable-warning=ExperimentalWarning',
          TMPDIR: isolated,
          SLOW_SIDE: slow,
          ...(isDownload && noChromium),
        },
      });
      let output = '';
      child.stdout.on('data', (c: Buffer) => (output += c));
      child.stderr.on('data', (c: Buffer) => (output += c));
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      let started: number[] = [];
      /** Whether it has come to the moment to stop it: with a browser open, when it takes screenshots. */
      const isThere = (): boolean => {
        if (!sign.test(output)) return false;
        started = processTree(child.pid!).slice(1);
        return started.length >= processes;
      };
      const deadline = Date.now() + 120_000;
      while (!isThere()) {
        if (Date.now() > deadline || child.exitCode !== null) {
          child.kill('SIGKILL');
          assert.fail(`never came to ${during}\n${output}`);
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(baseCheckouts().length, checkouts);

      const sent = Date.now();
      child.kill(signal);
      const status = await exited;
      assert.ok(Date.now() - sent < 15_000, `took ${Date.now() - sent} ms to stop`);
      const isAlive = (pid: number): boolean => {
        try {
          return process.kill(pid, 0);
        } catch {
          return false;
        }
      };
      const left = started.filter(isAlive);
      for (const pid of left) process.kill(pid, 'SIGKILL');
      assert.deepEqual(left, [], 'still running');
      assert.equal(status, code, output);
      assert.ok(output.includes(`stopped (${signal})`), output);
      assert.deepEqual(baseCheckouts(), []);
      assert.equal(worktrees(), 1);
      assert.deepEqual(
        fs.readdirSync(path.join(app, '.storydiff')).filter((d) => d.startsWith('run-')),
        [],
      );
    });
  }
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
      assert.ok(fs.existsSync(path.join(root, 'dist', 'review.js')), 'review.js');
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
