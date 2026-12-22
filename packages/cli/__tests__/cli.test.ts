// The storydiff CLI end to end, on a git repository with the fixture Storybook (base on main,
// the changes uncommitted on a feature branch), and the npm package it is published as.
//
//   npm test        (needs Chromium: npx playwright install chromium)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import type { Report } from '../src/lib.ts';
import { BASE, HEAD, fixtureRepo, gitIn, ok, root, run, script, tempDir, withBuildLock, type Result } from './helpers.ts';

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
