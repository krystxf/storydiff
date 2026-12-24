/* oxlint-disable typescript/no-unsafe-type-assertion */
// The checkout of the base, end to end: its submodules, and the hooks that run in it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BASE, fixtureRepo, gitIn, ok, script, tempDir, type Result } from './helpers.ts';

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
