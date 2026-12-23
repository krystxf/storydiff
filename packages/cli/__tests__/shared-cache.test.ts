// The cache of base screenshots, which all the worktrees of a repository share: on real repositories.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import * as Effect from 'effect/Effect';

import { checkCache, clearCache, trimCache } from '../src/base-cache.ts';
import { mainCheckout } from '../src/git.ts';
import { BASE, HEAD, fixtureRepo, gitIn, ok, root, runEffect, script, tempDir } from './helpers.ts';

const tmp = fs.realpathSync(tempDir('storydiff-shared-cache-')); // git resolves links
const inTmp = (...parts: string[]): string => path.join(tmp, ...parts);
const REUSED = /Reusing the cached screenshots/;
const ARGS = ['HEAD', '--build-command', 'node build.ts', '--no-open', '--no-a11y', '--themes', 'light'];

/** A repository with one empty commit. */
function emptyRepo(name: string, ...initArgs: string[]): string {
  const repo = inTmp(name);
  gitIn(tmp)('init', '-q', ...initArgs, repo);
  gitIn(repo)('commit', '-q', '--allow-empty', '-m', 'base');
  return repo;
}
/** A linked worktree of `repo` next to it. */
function worktreeOf(repo: string, name: string): string {
  gitIn(repo)('worktree', 'add', '-q', '--detach', inTmp(name));
  return inTmp(name);
}

/** A cache with folders of 100 bytes, each last used an hour after the one before it. */
function cacheWith(name: string, entries: string[]): string {
  const cache = inTmp(name);
  entries.forEach((entry, hour) => {
    const dir = path.join(cache, entry);
    fs.mkdirSync(path.join(dir, 'storybook'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.storydiff-folder'), '');
    fs.writeFileSync(path.join(dir, 'a.png'), 'x'.repeat(40));
    fs.writeFileSync(path.join(dir, 'storybook', 'index.html'), 'x'.repeat(60));
    const used = new Date(2026, 0, 1, hour);
    fs.utimesSync(dir, used, used);
  });
  return cache;
}

describe('the main checkout', () => {
  it('is found from a linked worktree, also in a folder with spaces', async () => {
    const repo = emptyRepo('a repo of mine');
    assert.equal(await runEffect(mainCheckout(repo)), repo);
    assert.equal(await runEffect(mainCheckout(worktreeOf(repo, 'a worktree'))), repo);
  });

  it('is found by its whole name, not that of a repository next to it', { skip: process.platform === 'win32' }, async () => {
    for (const [name, other] of [
      ['ends with a space ', 'ends with a space'],
      ['has a\nnewline', 'has a'],
    ] as const) {
      emptyRepo(other);
      const repo = emptyRepo(name);
      assert.equal(await runEffect(mainCheckout(repo)), repo);
      assert.equal(await runEffect(mainCheckout(worktreeOf(repo, `${other}, a worktree`))), repo);
    }
  });

  it('is not the one that GIT_COMMON_DIR names', () => {
    const [repo, other] = [emptyRepo('here'), emptyRepo('there')];
    const env = { GIT_DIR: path.join(repo, '.git'), GIT_COMMON_DIR: path.join(other, '.git') };
    assert.ok(ok(script('cli.ts', ['--clear-cache'], repo, env)).stdout.includes(path.join(repo, '.storydiff', 'cache')));
  });

  it('is the checkout of the submodule for a worktree of a submodule', async () => {
    const outer = emptyRepo('outer');
    gitIn(outer)('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', emptyRepo('library'), 'libs/ui');
    const submodule = path.join(outer, 'libs', 'ui');
    assert.equal(await runEffect(mainCheckout(submodule)), submodule);
    assert.equal(await runEffect(mainCheckout(worktreeOf(submodule, 'library-worktree'))), submodule);
  });

  it('is the worktree itself where there is none', async () => {
    const repo = emptyRepo('source');
    gitIn(tmp)('clone', '-q', '--bare', repo, 'bare.git');
    gitIn(tmp)('clone', '-q', '--bare', repo, 'project/.git');
    const apart = emptyRepo('apart', '--separate-git-dir', inTmp('apart-git'));
    const moved = emptyRepo('moved');
    const ofMoved = worktreeOf(moved, 'of-moved');
    fs.renameSync(path.join(moved, '.git'), inTmp('moved-git'));
    fs.writeFileSync(path.join(ofMoved, '.git'), `gitdir: ${inTmp('moved-git', 'worktrees', 'of-moved')}\n`);
    for (const checkout of [
      worktreeOf(inTmp('bare.git'), 'of-bare'),
      worktreeOf(inTmp('project', '.git'), 'of-hidden-bare'),
      apart,
      worktreeOf(apart, 'of-apart'),
      ofMoved,
    ])
      assert.equal(await runEffect(mainCheckout(checkout)), checkout);
  });
});

describe('the cache of a repository', () => {
  const repo = inTmp('my repo');
  const web = path.join('apps', 'web');
  const cache = path.join(repo, '.storydiff', 'cache');
  let worktree: string;
  before(() => {
    fixtureRepo(repo, path.join(repo, web));
    fs.cpSync(path.join(repo, web), path.join(repo, 'apps', 'admin'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.gitignore'), 'storybook-static/\n');
    gitIn(repo)('add', '-A');
    gitIn(repo)('commit', '-q', '-m', 'two Storybooks');
    worktree = worktreeOf(repo, 'my worktree');
    assert.doesNotMatch(ok(script('cli.ts', ARGS, path.join(repo, web))).stdout, REUSED);
  });

  it('is in the root of the main checkout', () => {
    assert.equal(fs.readdirSync(cache).length, 1);
    assert.deepEqual(fs.readdirSync(path.join(repo, web, '.storydiff')).toSorted(), ['.gitignore', 'head', 'out']);
  });

  it('is used in a linked worktree, also from a git hook, and the report stays there', () => {
    fs.writeFileSync(path.join(worktree, web, 'stories.json'), JSON.stringify(HEAD));
    const reportOfMain = path.join(repo, web, '.storydiff', 'out', 'report.json');
    const before = fs.readFileSync(reportOfMain, 'utf8');
    const env = { GIT_DIR: path.join(repo, '.git', 'worktrees', 'my worktree'), GIT_WORK_TREE: worktree };
    const r = ok(script('cli.ts', ARGS, path.join(worktree, web), env));
    assert.match(r.stdout, REUSED);
    assert.match(r.stdout, /\n[1-9]\d* changed/);
    assert.ok(fs.existsSync(path.join(worktree, web, '.storydiff', 'out', 'report.json')));
    assert.equal(fs.readFileSync(reportOfMain, 'utf8'), before);
    assert.ok(!fs.existsSync(path.join(worktree, '.storydiff')));
    gitIn(worktree)('checkout', '-q', '.');
    for (const checkout of [repo, worktree]) assert.equal(gitIn(checkout)('status', '--porcelain').stdout, '');
  });

  it('stays where it is when --out names another folder', () => {
    const out = inTmp('elsewhere');
    assert.match(ok(script('cli.ts', [...ARGS, '--out', out], path.join(repo, web))).stdout, REUSED);
    assert.deepEqual(fs.readdirSync(out).toSorted(), ['.gitignore', 'head', 'out']);
  });

  it('tells two Storybooks of the repository apart', () => {
    const admin = path.join(worktree, 'apps', 'admin');
    assert.doesNotMatch(ok(script('cli.ts', ARGS, admin)).stdout, REUSED);
    assert.match(ok(script('cli.ts', ARGS, admin)).stdout, REUSED);
    assert.equal(fs.readdirSync(cache).length, 2);
  });

  it('keeps to --cache-limit, and is emptied by --clear-cache, from any worktree', () => {
    assert.match(ok(script('cli.ts', [...ARGS, '--cache-limit', '0'], path.join(worktree, web))).stdout, REUSED);
    assert.equal(fs.readdirSync(cache).length, 1);
    fs.writeFileSync(path.join(cache, fs.readdirSync(cache)[0] ?? '', 'large'), Buffer.alloc(1_500_000));
    const cleared = ok(script('cli.ts', ['--clear-cache'], worktree)).stdout;
    assert.ok(/: 1\.5 MB freed/.test(cleared) && cleared.includes(cache), cleared);
    assert.deepEqual(fs.readdirSync(cache), []);
    assert.match(ok(script('cli.ts', ['--clear-cache'], worktree)).stdout, /: 0\.0 MB freed/);
  });

  it('that cannot be written to does not fail the run', () => {
    const own = inTmp('unwritable');
    fixtureRepo(own, own);
    fs.mkdirSync(path.join(own, '.storydiff'));
    fs.writeFileSync(path.join(own, '.storydiff', 'cache'), '');
    assert.match(ok(script('cli.ts', ARGS, own)).stderr, /The screenshots of \w{7} are not kept for the next run: /);
  });
});

describe('what storydiff did not make in the cache', () => {
  /** Someone's folder outside the repository, with a file in it and in a folder of it. */
  function outside(name: string): string {
    const dir = inTmp(name);
    fs.mkdirSync(path.join(dir, 'photos'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'photos', 'cat.jpg'), 'mine');
    fs.writeFileSync(path.join(dir, 'notes.md'), 'mine');
    return dir;
  }
  const namesIn = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).toSorted();
  const UNTOUCHED = ['notes.md', 'photos', path.join('photos', 'cat.jpg')];

  for (const [linked, at] of [
    ['.storydiff', '.storydiff'],
    ['.storydiff/cache', path.join('.storydiff', 'cache')],
  ] as const) {
    it(`is safe when a commit has a link at ${linked}: a run and --clear-cache stop`, () => {
      const repo = inTmp(`linked ${path.basename(at)}`);
      fixtureRepo(repo, repo);
      const target = outside(`target of ${path.basename(at)}`);
      fs.mkdirSync(path.dirname(path.join(repo, at)), { recursive: true });
      fs.symlinkSync(target, path.join(repo, at));
      gitIn(repo)('add', '-f', at);
      gitIn(repo)('commit', '-q', '-m', 'a link');
      for (const args of [[...ARGS, '--cache-limit', '0'], ['--clear-cache'], [...ARGS, '--out', inTmp('out of linked')]]) {
        const r = script('cli.ts', args, repo);
        assert.equal(r.status, 1, r.stdout);
        assert.ok(r.stderr.includes(`${path.join(repo, at)} is a symbolic link`), r.stderr);
        assert.doesNotMatch(r.stdout, /Building Storybook/);
      }
      assert.deepEqual(namesIn(target), UNTOUCHED);
    });
  }

  it('is safe when a link takes the place of the folder after the first look', (t) => {
    const main = inTmp('swapped');
    fs.mkdirSync(main);
    fs.symlinkSync(outside('target of swapped'), path.join(main, '.storydiff'));
    fs.mkdirSync(inTmp('target of swapped', 'cache'));
    t.mock.method(fs, 'lstatSync', () => fs.statSync(main), { times: 2 });
    assert.throws(() => Effect.runSync(checkCache(path.join(main, '.storydiff', 'cache'))), /leads out of/);
  });

  it('is safe when a link takes the place of a folder that is about to be removed', (t) => {
    const cache = cacheWith('swapped entry', ['a']);
    const target = outside('target of a swapped entry');
    const { renameSync } = fs;
    t.mock.method(fs, 'renameSync', (from: string, to: string) => {
      fs.rmSync(from, { recursive: true });
      fs.symlinkSync(target, from);
      renameSync(from, to);
    });
    assert.throws(() => Effect.runSync(clearCache(cache)), /is a symbolic link/);
    assert.deepEqual(namesIn(target), UNTOUCHED);
  });

  it('stays, whether a commit has it or a link leads to it, and is named', () => {
    const repo = inTmp('foreign');
    fixtureRepo(repo, repo);
    const cache = path.join(repo, '.storydiff', 'cache');
    fs.mkdirSync(path.join(cache, 'design'), { recursive: true });
    fs.writeFileSync(path.join(cache, 'design', 'button.png'), 'mine');
    const target = outside('target of an entry');
    fs.writeFileSync(path.join(target, '.storydiff-folder'), ''); // even a folder of storydiff's elsewhere
    fs.symlinkSync(target, path.join(cache, 'elsewhere'));
    gitIn(repo)('add', '-f', '.storydiff');
    gitIn(repo)('commit', '-q', '-m', 'files in the cache');
    const named = /Left in .*cache, as this version of storydiff did not make them: design, elsewhere/;
    const ran = ok(script('cli.ts', [...ARGS, '--cache-limit', '0'], repo));
    assert.match(ran.stdout, named);
    assert.equal(fs.readdirSync(cache).length, 3);
    const cleared = ok(script('cli.ts', ['--clear-cache'], repo));
    assert.match(cleared.stdout, named);
    assert.deepEqual(fs.readdirSync(cache).toSorted(), ['design', 'elsewhere']);
    assert.equal(fs.readFileSync(path.join(cache, 'design', 'button.png'), 'utf8'), 'mine');
    assert.deepEqual(namesIn(target), ['.storydiff-folder', ...UNTOUCHED]);
    assert.equal(gitIn(repo)('status', '--porcelain').stdout, '');
  });

  it('is not used, and stays, where the screenshots of this run would be', () => {
    const repo = inTmp('linked entry');
    fixtureRepo(repo, repo);
    ok(script('cli.ts', ARGS, repo));
    const cache = path.join(repo, '.storydiff', 'cache');
    const entry = path.join(cache, fs.readdirSync(cache)[0] ?? assert.fail('the cache is empty'));
    const target = inTmp('target of the entry');
    fs.renameSync(entry, target);
    fs.symlinkSync(target, entry);
    const before = fs.statSync(target).mtimeMs;
    const r = ok(script('cli.ts', ARGS, repo));
    assert.doesNotMatch(r.stdout, REUSED);
    assert.match(r.stderr, /are not kept for the next run: .* is a symbolic link/);
    assert.ok(fs.lstatSync(entry).isSymbolicLink());
    assert.equal(fs.statSync(target).mtimeMs, before);
  });
});

describe('the cache of a repository at the root of the disk', () => {
  it('is in that repository', (t) => {
    const cache = cacheWith('root of the disk/.storydiff/cache', ['a']);
    const { realpathSync } = fs;
    t.mock.method(fs, 'realpathSync', (file: string) => realpathSync(file).replace(inTmp('root of the disk'), '') || path.sep);
    assert.doesNotThrow(() => Effect.runSync(checkCache(cache)));
  });
});

describe('a cache that cannot be used', () => {
  it('for the output of a run, which it would remove, stops the run', () => {
    const own = emptyRepo('out in the cache');
    for (const out of ['.storydiff/cache', '.storydiff/cache/..report']) {
      const r = script('cli.ts', [...ARGS, '--out', out], own);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, /--out .* is in the cache of base screenshots .*Pass another folder\./);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
    assert.ok(!fs.existsSync(path.join(own, '.storydiff')));
  });

  it('because a folder in it cannot be read fails --clear-cache, which names the folder', () => {
    const own = emptyRepo('unreadable');
    const files = path.join(own, '.storydiff', 'cache', 'entry', 'storybook');
    fs.mkdirSync(files, { recursive: true });
    fs.writeFileSync(path.join(path.dirname(files), '.storydiff-folder'), '');
    for (const dir of [files, path.dirname(files)]) {
      fs.chmodSync(dir, 0);
      const r = script('cli.ts', ['--clear-cache'], own);
      fs.chmodSync(dir, 0o755);
      assert.equal(r.status, 1, r.stdout);
      assert.ok(r.stderr.includes('Cannot clear the cache: EACCES') && r.stderr.includes(dir), r.stderr);
      assert.equal(r.stdout, '');
    }
  });
});

describe('the size of the cache', () => {
  it('is kept by removing what was not used for the longest time', () => {
    const cache = cacheWith('trimmed', ['a', 'b', 'c', 'd']);
    assert.equal(Effect.runSync(trimCache(cache, { used: path.join(cache, 'a'), maxBytes: 400 })).freed, 0);
    assert.equal(Effect.runSync(trimCache(cache, { used: path.join(cache, 'b'), maxBytes: 399 })).freed, 100);
    assert.deepEqual(fs.readdirSync(cache).toSorted(), ['a', 'b', 'd']);
    assert.equal(Effect.runSync(trimCache(cache, { used: path.join(cache, 'not kept'), maxBytes: 200 })).freed, 100);
    assert.deepEqual(fs.readdirSync(cache).toSorted(), ['a', 'b']);
  });

  it('does not count what was removed', () => {
    const cache = cacheWith('one large', ['small', 'large', 'own']);
    fs.writeFileSync(path.join(cache, 'large', 'b.png'), 'x'.repeat(500));
    const used = new Date(2026, 0, 1, 1); // the write is no use
    fs.utimesSync(path.join(cache, 'large'), used, used);
    assert.equal(Effect.runSync(trimCache(cache, { used: path.join(cache, 'own'), maxBytes: 200 })).freed, 600);
    assert.deepEqual(fs.readdirSync(cache).toSorted(), ['own', 'small']);
  });

  it('may be more for the screenshots of this run alone', () => {
    const cache = cacheWith('small', ['a', 'b']);
    assert.equal(Effect.runSync(trimCache(cache, { used: path.join(cache, 'a'), maxBytes: 10 })).freed, 100);
    assert.deepEqual(fs.readdirSync(cache), ['a']);
  });

  it('does not count the files that a link leads to', () => {
    const cache = cacheWith('with a link', ['a']);
    fs.mkdirSync(inTmp('assets'));
    fs.writeFileSync(inTmp('assets', 'video.mp4'), 'x'.repeat(5000));
    fs.symlinkSync(inTmp('assets'), path.join(cache, 'a', 'storybook', 'assets'));
    assert.equal(Effect.runSync(clearCache(cache)).freed, 100);
    assert.deepEqual(fs.readdirSync(inTmp('assets')), ['video.mp4']);
  });

  it('is what clearing it frees', () => {
    const cache = cacheWith('cleared', ['a', 'b']);
    assert.equal(Effect.runSync(clearCache(cache)).freed, 200);
    assert.deepEqual(fs.readdirSync(cache), []);
    assert.equal(Effect.runSync(clearCache(inTmp('no cache'))).freed, 0);
  });
});

describe('another run', () => {
  it('can remove a folder of the cache first', (t) => {
    const cache = cacheWith('raced', ['a', 'b']);
    const { renameSync } = fs;
    t.mock.method(fs, 'renameSync', (from: string, to: string) => {
      fs.rmSync(from, { recursive: true });
      renameSync(from, to);
    });
    Effect.runSync(clearCache(cache));
    assert.deepEqual(fs.readdirSync(cache), []);
  });

  it('is not waited for when the lock cannot be had', () => {
    const repo = inTmp('no-lock');
    fixtureRepo(repo, repo);
    // The first lock is of the build, which cannot go on without it. The second is of the cache.
    const preload = inTmp('no-second-lock.mjs');
    fs.writeFileSync(
      preload,
      `import fs from 'node:fs';
const { writeFileSync } = fs;
const locks = new Set();
fs.writeFileSync = (file, ...rest) => {
  if (String(file).includes('storydiff-folder-') && locks.add(file).size > 1) throw new Error('ENOSPC: no space left on device');
  return writeFileSync(file, ...rest);
};`,
    );
    const r = ok(script('cli.ts', ARGS, repo, { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }));
    assert.match(r.stderr, /! The lock file .* cannot be written: ENOSPC.*\nGoing on without waiting\./);
    assert.match(r.stdout, /\n0 changed · 0 added · 0 removed · 6 unchanged/);
  });
});

describe('a variable that the build reads', () => {
  it('in one worktree does not hide a change in another', async () => {
    const repo = inTmp('colored');
    fixtureRepo(repo, repo);
    const [button, ...others] = BASE;
    fs.writeFileSync(
      path.join(repo, 'colored.ts'),
      `import fs from 'node:fs';
const [button, ...others] = JSON.parse(fs.readFileSync('stories.json', 'utf8'));
const color = process.env.STORYBOOK_COLOR ?? button.color;
const committed = fs.readFileSync('stories.json');
fs.writeFileSync('stories.json', JSON.stringify([{ ...button, color }, ...others]));
await import('./build.ts');
fs.writeFileSync('stories.json', committed);
`,
    );
    gitIn(repo)('add', 'colored.ts');
    gitIn(repo)('commit', '-q', '-m', 'a build that reads a variable');
    const args = [...ARGS, '--build-command', 'node colored.ts'];
    const GREEN = '#00ff00';
    ok(script('cli.ts', args, repo, { STORYBOOK_COLOR: GREEN })); // keeps a base with a green button
    const other = worktreeOf(repo, 'colored worktree');
    fs.writeFileSync(path.join(other, 'stories.json'), JSON.stringify([{ ...button, color: GREEN }, ...others]));
    assert.match(ok(script('cli.ts', args, other)).stdout, /\n1 changed · 0 added · 0 removed · 5 unchanged/);
  });
});

describe('runs at once in two worktrees', () => {
  it('take the screenshots of the base once: the second waits for them', async () => {
    const repo = inTmp('at-once');
    fixtureRepo(repo, repo);
    // The build of the base says that it began, and lasts until the test lets it end.
    const [builds, letGo] = [inTmp('base-builds'), inTmp('let-go')];
    fs.writeFileSync(
      path.join(repo, 'watched.ts'),
      `import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
if (process.cwd().includes('storydiff-base-')) {
  fs.appendFileSync(${JSON.stringify(builds)}, 'x');
  // Or until the other run builds it too, which is the failure this looks for.
  while (!fs.existsSync(${JSON.stringify(letGo)}) && fs.readFileSync(${JSON.stringify(builds)}, 'utf8') === 'x') await sleep(50);
}
await import('./build.ts');
`,
    );
    gitIn(repo)('add', 'watched.ts');
    gitIn(repo)('commit', '-q', '-m', 'a watched build');
    const args = [path.join(root, 'src', 'cli.ts'), ...ARGS, '--build-command', 'node watched.ts'];
    const runs = [repo, worktreeOf(repo, 'at-once-worktree')].map(
      (cwd) =>
        new Promise<string>((resolve) => {
          const child = spawn(process.execPath, args, { cwd });
          let output = '';
          const read = (chunk: Buffer): void => {
            output += chunk.toString();
            if (/Another storydiff run \(pid \d+\) is taking the screenshots of \w{7}: waiting/.test(output)) fs.writeFileSync(letGo, '');
          };
          child.stdout.on('data', read);
          child.stderr.on('data', read);
          child.on('close', (code) => {
            fs.writeFileSync(letGo, ''); // one that failed must not leave the other waiting
            resolve(`exit ${code}\n${output}`);
          });
        }),
    );
    const outputs = await Promise.all(runs);
    for (const output of outputs) assert.match(output, /^exit 0\n[^]*\n0 changed · 0 added · 0 removed · 6 unchanged/);
    assert.equal(outputs.filter((output) => REUSED.test(output)).length, 1, outputs.join('\n\n'));
    assert.equal(fs.readFileSync(builds, 'utf8'), 'x');
  });
});
