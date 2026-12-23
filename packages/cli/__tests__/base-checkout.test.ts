/* oxlint-disable typescript/no-unsafe-type-assertion */
// The checkout of the base, end to end: its submodules, and the hooks that run in it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { BASE, fixtureRepo, gitIn, ok, root, run, script, tempDir, type Result } from './helpers.ts';

const tmp = tempDir('storydiff-checkout-');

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

describe('the worktrees of the repository', () => {
  const repo = path.join(tmp, 'worktrees');
  const temp = path.join(tmp, 'worktrees-tmp'); // the CLI's os.tmpdir(), where the base checkout goes
  const git = gitIn(repo);
  const worktrees = (): string[] =>
    [...git('worktree', 'list', '--porcelain').stdout.matchAll(/^worktree (.*)$/gm)].map(([, at = '']) => path.basename(at)).toSorted();
  const cli = (build: string): Result =>
    script('cli.ts', ['HEAD', '--build-command', build, '--no-open', '--no-a11y', '--themes', 'light'], repo, { TMPDIR: temp });
  /** Kills storydiff, whose shell this runs in, at the build of the base. */
  const KILLED = 'case "$PWD" in *storydiff-base-*) kill -9 $PPID;; *) node build.ts;; esac';

  before(() => {
    fixtureRepo(repo, repo);
    fs.mkdirSync(temp);
  });

  it('stay when their folder is not there right now, with what is staged in them', () => {
    const [disk, away] = [path.join(tmp, 'on-a-disk'), path.join(tmp, 'unplugged')];
    git('worktree', 'add', '--quiet', '--detach', disk);
    fs.writeFileSync(path.join(disk, 'staged.txt'), '');
    gitIn(disk)('add', 'staged.txt');
    fs.renameSync(disk, away);
    ok(cli('node build.ts'));
    fs.renameSync(away, disk);
    assert.equal(gitIn(disk)('status', '--short').stdout, 'A  staged.txt\n');
    git('worktree', 'remove', '--force', disk);
  });

  it('are without the base checkout of a run that was killed after the next run, whether its folder is there or not', () => {
    for (const isEmptied of [false, true]) {
      assert.equal(cli(KILLED).status, null);
      assert.equal(worktrees().length, 2);
      if (isEmptied) fs.rmSync(temp, { recursive: true });
      fs.mkdirSync(temp, { recursive: true });
      assert.match(ok(cli('node build.ts')).stdout, /Reusing the cached screenshots/, 'nor does it need a base');
      assert.deepEqual(worktrees(), ['worktrees']);
      assert.deepEqual(
        fs.readdirSync(temp).filter((d) => d.startsWith('storydiff-base-')),
        [],
      );
    }
  });

  it('are without one of a run that had the same pid, as in a new container', () => {
    // The shell adds it with its own pid, which storydiff then has.
    const add = 'git worktree add --quiet --detach "$TMPDIR/storydiff-base-$$-aB3dE6" && exec "$@"';
    const args = [
      path.join(root, 'src', 'cli.ts'),
      'HEAD',
      '--build-command',
      'node build.ts',
      '--no-open',
      '--no-a11y',
      '--themes',
      'light',
    ];
    ok(run('sh', ['-c', add, 'sh', process.execPath, ...args], repo, { TMPDIR: temp }));
    assert.deepEqual(worktrees(), ['worktrees']);
  });

  it('keep the base checkout of a run that may still go on', () => {
    const add = (name: string, isThere: boolean, folder = temp): string => {
      git('worktree', 'add', '--quiet', '--detach', path.join(folder, name));
      if (!isThere) fs.rmSync(path.join(folder, name), { recursive: true });
      return name;
    };
    const running = add(`storydiff-base-${process.pid}-aB3dE6`, true);
    // An older version has no pid in the name.
    const older = add('storydiff-base-aB3dE6', true);
    add('storydiff-base-commit', false);
    // Not in the temp folder: worktrees of the user's. No process has the number of the second one.
    const own = [add('storydiff-base-branch', false, tmp), add('storydiff-base-99999999-before', true, tmp)];
    ok(cli('node build.ts'));
    assert.deepEqual(worktrees(), [running, older, ...own, 'worktrees'].toSorted());
  });
});
