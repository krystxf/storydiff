import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it, type TestContext } from 'node:test';

import { checkOutSubmodules, emptySubmodules } from '../src/submodules.ts';
import { gitIn, ok, run, runEffect, tempDir } from './helpers.ts';

const tmp = tempDir('submodules');
const repo = path.join(tmp, 'app');
let base: string;

function commitFile(dir: string, name: string, text: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const git = gitIn(dir);
  if (!fs.existsSync(path.join(dir, '.git'))) git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, name), text);
  git('add', name);
  git('commit', '-q', '-m', text);
  return git('rev-parse', 'HEAD').stdout.trim();
}
const addSubmodule = (to: string, from: string, at: string): void => {
  gitIn(to)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', from, at);
  gitIn(to)('commit', '-q', '-m', `add ${at}`);
};
/** Git refuses submodules that are folders on this disk, unless told. */
function allowFolders(t: TestContext): void {
  const allow = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' };
  Object.assign(process.env, allow);
  t.after(() => Object.keys(allow).forEach((name) => delete process.env[name]));
}
/** A checkout of the base, as storydiff makes it. */
function checkOut(name: string): string {
  const tree = path.join(tmp, name);
  gitIn(repo)('worktree', 'add', '--quiet', '--detach', tree, base);
  return tree;
}

// app has the submodule "libs/the ui", which has the submodule "icons"; the branch moves the first on.
before(() => {
  commitFile(path.join(tmp, 'icons'), 'icon.txt', 'icon');
  commitFile(path.join(tmp, 'ui'), 'button.txt', 'old');
  addSubmodule(path.join(tmp, 'ui'), '../icons', 'icons');
  commitFile(repo, 'app.txt', 'app');
  addSubmodule(repo, path.join(tmp, 'ui'), 'libs/the ui');
  base = gitIn(repo)('rev-parse', 'HEAD').stdout.trim();
  const ui = path.join(repo, 'libs', 'the ui');
  gitIn(ui)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init');
  commitFile(ui, 'button.txt', 'new');
  gitIn(repo)('commit', '-q', '-am', 'move the ui on');
});

describe('the submodules of the base', () => {
  it('are at the commits the base names, and those of the working tree stay as they are', async () => {
    const tree = checkOut('tree');
    assert.deepEqual(await runEffect(checkOutSubmodules({ repo, tree, sha: base })), {
      filled: ['libs/the ui', 'libs/the ui/icons'],
      missing: [],
    });
    const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8');
    assert.equal(read(tree, 'libs/the ui/button.txt'), 'old');
    assert.equal(read(tree, 'libs/the ui/icons/icon.txt'), 'icon');
    // --base-install "git submodule update --init", which was the way around this, still works.
    gitIn(tree)('submodule', 'update', '--init');
    assert.equal(read(tree, 'libs/the ui/button.txt'), 'old');

    fs.rmSync(tree, { recursive: true });
    gitIn(repo)('worktree', 'prune');
    assert.equal(read(repo, 'libs/the ui/button.txt'), 'new');
    assert.equal(gitIn(repo)('status', '--porcelain').stdout, '');
    assert.equal(gitIn(path.join(repo, 'libs', 'the ui'))('status', '--porcelain').stdout, '');
  });

  it('are fetched when the branch removed them, and leave the configuration of the repository alone', async (t) => {
    allowFolders(t);
    const work = path.join(tmp, 'removed');
    ok(run('git', ['clone', '-q', repo, work], tmp));
    const git = gitIn(work);
    git('remote', 'set-url', 'origin', path.join(tmp, 'app'));
    git('checkout', '-q', '-B', 'main', base);
    // Once by its full address, and once by one that counts from the repository's own.
    for (const url of [path.join(tmp, 'ui'), '../ui']) {
      git('config', '--file', '.gitmodules', 'submodule.libs/the ui.url', url);
      git('commit', '-q', '--allow-empty', '-am', `from ${url}`);
      const sha = git('rev-parse', 'HEAD').stdout.trim();
      git('rm', '-q', '--cached', 'libs/the ui');
      const config = fs.readFileSync(path.join(work, '.git', 'config'), 'utf8');
      const tree = path.join(tmp, `removed-tree-${url.length}`);
      git('worktree', 'add', '--quiet', '--detach', tree, sha);
      const { filled } = await runEffect(checkOutSubmodules({ repo: work, tree, sha }));
      assert.deepEqual(filled, ['libs/the ui', 'libs/the ui/icons']);
      assert.equal(fs.readFileSync(path.join(tree, 'libs/the ui/button.txt'), 'utf8'), 'old');
      assert.equal(fs.readFileSync(path.join(work, '.git', 'config'), 'utf8'), config);
      git('reset', '-q');
    }
  });

  it('are fetched from where a relative address leads on the server, for one inside another that was copied', async (t) => {
    allowFolders(t);
    const work = path.join(tmp, 'without-icons');
    ok(run('git', ['clone', '-q', repo, work], tmp));
    gitIn(work)('checkout', '-q', '-B', 'main', base);
    gitIn(work)('submodule', '--quiet', 'update', '--init');
    const ui = path.join(work, 'libs', 'the ui');
    gitIn(ui)('rm', '-q', 'icons');
    gitIn(ui)('commit', '-q', '-m', 'remove the icons');
    const tree = path.join(tmp, 'without-icons-tree');
    gitIn(work)('worktree', 'add', '--quiet', '--detach', tree, base);
    assert.deepEqual(await runEffect(checkOutSubmodules({ repo: work, tree, sha: base })), {
      filled: ['libs/the ui', 'libs/the ui/icons'],
      missing: [],
    });
    assert.equal(fs.readFileSync(path.join(tree, 'libs/the ui/icons/icon.txt'), 'utf8'), 'icon');
  });

  it('stay empty when they are empty in the working tree, and when they cannot be had', async () => {
    const ui = path.join(repo, 'libs', 'the ui');
    assert.deepEqual(await runEffect(emptySubmodules(repo)), []);
    gitIn(ui)('submodule', '--quiet', 'deinit', '--force', 'icons');
    assert.deepEqual(await runEffect(emptySubmodules(repo)), ['libs/the ui/icons']);
    gitIn(repo)('submodule', '--quiet', 'deinit', '--force', 'libs/the ui');
    assert.deepEqual(fs.readdirSync(ui), []);
    assert.deepEqual(await runEffect(emptySubmodules(repo)), ['libs/the ui']);
    assert.deepEqual(await runEffect(checkOutSubmodules({ repo, tree: checkOut('empty'), sha: base })), { filled: [], missing: [] });
    // The branch removed the submodule, and where it came from is gone.
    gitIn(repo)('rm', '-q', '--cached', 'libs/the ui');
    fs.rmSync(path.join(repo, '.git', 'modules'), { recursive: true });
    fs.renameSync(path.join(tmp, 'ui'), path.join(tmp, 'gone'));
    const { filled, missing } = await runEffect(checkOutSubmodules({ repo, tree: checkOut('missing'), sha: base }));
    assert.deepEqual([filled, missing.map(({ at }) => at)], [[], ['libs/the ui']]);
    assert.match(missing[0]?.reason ?? '', /fatal: /);
  });
});
