/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The stories of a web Storybook that a run of the CLI cannot capture, end to end, and a Storybook that has none.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { chromium } from 'playwright';

import { BASE, fixtureRepo, gitIn, ok, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-web-sides-');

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
      assert.equal(await list.locator('summary').innerText(), '1 story not captured, so not compared');
      assert.match(
        await list.locator('li').first().innerText(),
        /^UI\/Card › Default\S* \(dark\)\s+Failed with your changes: .*Content Security/,
      );
    } finally {
      await browser.close();
    }
  });

  it('does not fail without --fail-on-changes, and names a lockfile that the base does not have', () => {
    const lockfile = path.join(app, 'yarn.lock');
    fs.writeFileSync(lockfile, '');
    const r = ok(cli('HEAD'));
    fs.rmSync(lockfile);
    assert.ok(r.stdout.includes('· 2 not captured'), r.stdout);
    const report: { changedLockfiles: unknown } = JSON.parse(fs.readFileSync(path.join(app, '.storydiff', 'out', 'report.json'), 'utf8'));
    assert.deepEqual(report.changedLockfiles, ['apps/web/yarn.lock']);
  });

  for (const failure of [{ broken: true }, { throws: 'No theme' }]) {
    it(`is not kept in the cache when it is the base that failed (${Object.keys(failure).join()})`, () => {
      const stories = BASE.map((s) => (s.id === 'card--default' ? { ...s, ...failure } : s));
      fs.writeFileSync(path.join(app, 'stories.json'), JSON.stringify(stories));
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
  }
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

it('a build that fails in a folder without a Storybook says where to run it', () => {
  const repo = path.join(tmp, 'elsewhere');
  fixtureRepo(repo, repo);
  fs.writeFileSync(path.join(repo, 'npx'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = script('cli.ts', ['HEAD', '--no-open'], repo, { PATH: `${repo}:${process.env.PATH}` });
  assert.match(r.stderr, /The Storybook build failed\. There is no \.storybook folder in \S+elsewhere: run storydiff where/);
});

describe('a Storybook without stories', () => {
  const repo = path.join(tmp, 'empty-repo');
  const cli = (...args: string[]): Result =>
    script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--themes', 'light', '--no-a11y', ...args], repo, {
      GITHUB_ACTIONS: 'true',
    });

  before(() => fixtureRepo(repo, repo));

  it('is an error, not a success or a list of removed stories', () => {
    const skipped = cli('--ignore-story-names', 'primary,ghost,variants,default,tiny,on,old');
    assert.equal(skipped.status, 1, skipped.stdout);
    assert.match(skipped.stderr, /--ignore-story-names \(primary,.*\) skips all 7 of them/);

    fs.writeFileSync(path.join(repo, 'stories.json'), '[]');
    const empty = cli();
    assert.equal(empty.status, 1, empty.stdout);
    assert.match(empty.stderr, /No stories found: .*Check the `stories` globs/);
    assert.match(empty.stderr, /^::error title=Storydiff::No stories found: /m);
    assert.match(cli('--bulid-command', 'x').stderr, /^::error title=Storydiff::[^s].*--bulid-command/m);
    assert.doesNotMatch(empty.stdout, /Taking screenshots/);
  });

  it('is only a warning when it is the base', () => {
    gitIn(repo)('commit', '-q', '-am', 'no stories');
    fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(BASE));
    const r = ok(cli('--json'));
    const json: { totals: Record<string, number>; warnings: string[] } = JSON.parse(r.stdout);
    assert.deepEqual(json.totals, { changed: 0, added: 6, removed: 0, unchanged: 0 });
    assert.match(json.warnings.join(), /^[0-9a-f]{7} has no stories: all of yours show as added/);
    assert.match(r.stderr, /^::warning title=Storydiff::[0-9a-f]{7} has no stories: /m);
  });
});
