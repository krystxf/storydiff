/* oxlint-disable typescript/no-unsafe-type-assertion */
// The commit that a run of the CLI compares with, end to end: when it cannot be had, and when the Storybook is newer.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { fixtureRepo, gitIn, ok, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-no-base-');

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

  it('is told so when git cannot read the base, instead of that the base has nothing', () => {
    // As in a partial clone that is offline: a tree is not here, or the content of a file.
    for (const missing of ['apps', 'apps/web', 'apps/web/package.json']) {
      const repo = path.join(tmp, `unreadable-${path.basename(missing)}`);
      const app = path.join(repo, 'apps', 'web');
      fixtureRepo(repo, app);
      fs.writeFileSync(path.join(app, 'package.json'), '{}');
      gitIn(repo)('add', '-A');
      gitIn(repo)('commit', '-q', '-m', 'a package');
      if (missing.endsWith('.json')) fs.mkdirSync(path.join(app, '.storybook')); // looked for at the base too
      const object = gitIn(repo)('rev-parse', `HEAD:${missing}`).stdout.trim();
      fs.rmSync(path.join(repo, '.git', 'objects', object.slice(0, 2), object.slice(2)));
      assert.match(cli(app, 'HEAD').stderr, /Git cannot read the files of \w{7}\./, missing);
    }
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
