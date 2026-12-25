// The folders storydiff empties: only ever its own, whatever --out names.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Scope from 'effect/Scope';

import {
  checkFolder,
  makeRunFolder as makeScopedFolder,
  makeWorkFolder,
  removeFolder,
  removeOldReviews,
  replaceFolder,
  resetFolder,
} from '../src/work-folder.ts';
import { HEAD, fixtureRepo, gitIn, ok, root, script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-work-folder-');
/** The folder of a run that goes on until the tests end. */
const makeRunFolder = (work: string): string => Effect.runSync(Scope.provide(makeScopedFolder(work), Scope.makeUnsafe()));
/** A folder with these files in it (each with its own name as the content). */
function folder(name: string, files: string[]): string {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const file of files) fs.writeFileSync(path.join(dir, file), file);
  return dir;
}

describe('a folder of --out', () => {
  it('is made, and emptied again on the next run', () => {
    const dir = path.join(tmp, 'new', 'head');
    Effect.runSync(resetFolder(dir));
    fs.writeFileSync(path.join(dir, 'anything.txt'), '');
    Effect.runSync(resetFolder(dir));
    assert.ok(!fs.existsSync(path.join(dir, 'anything.txt')));
    Effect.runSync(removeFolder(dir));
    assert.ok(!fs.existsSync(dir));
    Effect.runSync(removeFolder(dir)); // nothing there is fine
  });

  it('is never emptied when it has files that storydiff did not write', () => {
    for (const files of [['index.html', '404.html'], ['manifest.json'], ['button--primary__light.png', 'notes.md'], ['hero__dark.png']]) {
      const dir = folder(`foreign-${files[0]}`, files);
      for (const change of [checkFolder, removeFolder, resetFolder]) {
        assert.throws(() => Effect.runSync(change(dir)), /has files that storydiff did not write \(.*Pass another --out folder/);
      }
      assert.deepEqual(fs.readdirSync(dir).toSorted(), files.toSorted());
    }
  });

  it('is recognised without a marker when an older version wrote it', () => {
    for (const files of [
      ['button--primary__light.png', 'button--primary__light.snapshot.json', 'manifest.json', 'cache.json'],
      ['button--primary__dark.before.png', 'button--primary__dark.after.snapshot.json', 'report.json', 'storydiff-report.html'],
      ['button--primary__dark.after.webp', 'report.json', 'storydiff-report.html'], // the scripts run by hand
      ['button--primary__high contrast.png', 'manifest.json'], // 0.7.0 took any theme name
    ]) {
      const dir = folder(`old-${files[0]}`, files);
      const story = { id: 'button--primary', theme: 'light' };
      for (const [name, content] of [
        ['manifest.json', [story]],
        ['report.json', { items: [story] }],
      ] as const)
        if (files.includes(name)) fs.writeFileSync(path.join(dir, name), JSON.stringify(content));
      Effect.runSync(resetFolder(dir));
      assert.ok(!fs.existsSync(path.join(dir, files[0] ?? '')));
    }
  });

  it('with only screenshots can be of a run that was killed, and the message says so', () => {
    assert.throws(
      () => Effect.runSync(checkFolder(folder('unfinished', ['button--primary__light.png']))),
      /older version .* was killed: then remove the folder\./,
    );
    assert.throws(
      () => Effect.runSync(checkFolder(folder('someone', ['index.html']))),
      (e: Error) => !e.message.includes('older version'),
    );
  });

  it('cannot be a file', () => {
    folder('files', ['out']);
    assert.throws(() => Effect.runSync(checkFolder(path.join(tmp, 'files', 'out'))), /out is a file, and storydiff needs a folder there/);
  });
});

describe('the folder of one run', () => {
  it('takes the place of the last result, but never of files of the user', () => {
    const work = path.join(tmp, 'work');
    const run = makeRunFolder(work);
    const make = (text: string): string => {
      const dir = path.join(run, 'out');
      Effect.runSync(resetFolder(dir));
      fs.writeFileSync(path.join(dir, 'report.json'), text);
      return dir;
    };
    const out = path.join(work, 'out');
    for (const text of ['first', 'second']) {
      Effect.runSync(replaceFolder(make(text), out));
      assert.equal(fs.readFileSync(path.join(out, 'report.json'), 'utf8'), text);
    }
    const mine = folder('mine', ['index.html']);
    assert.throws(() => Effect.runSync(replaceFolder(make('third'), mine)), /has files that storydiff did not write/);
    assert.deepEqual(fs.readdirSync(mine), ['index.html']);
    assert.deepEqual(fs.readdirSync(run).toSorted(), ['.storydiff-folder', 'out']);
  });

  it('keeps that place when the last result cannot be removed', (t) => {
    const work = path.join(tmp, 'stuck');
    const out = path.join(work, 'out');
    const run = makeRunFolder(work);
    const make = (text: string): string => {
      Effect.runSync(resetFolder(path.join(run, 'out')));
      fs.writeFileSync(path.join(run, 'out', 'report.json'), text);
      return path.join(run, 'out');
    };
    Effect.runSync(replaceFolder(make('first'), out));
    const second = make('second');
    t.mock.method(fs, 'rmSync', (file: string) => {
      throw Object.assign(new Error(`EPERM: operation not permitted, rm '${file}'`), { code: 'EPERM' });
    });
    assert.throws(() => Effect.runSync(replaceFolder(second, out)), /EPERM: operation not permitted, rm '.*\.old-/);
    assert.equal(fs.readFileSync(path.join(out, 'report.json'), 'utf8'), 'second');
  });

  it('leaves a folder of the user beside it alone, whatever its name', () => {
    const work = path.join(tmp, 'work of a simulator');
    const mine = folder('work of a simulator/base.old-1', ['photo.jpg']);
    Effect.runSync(resetFolder(path.join(work, 'base')));
    Effect.runSync(replaceFolder(path.join(work, 'base'), path.join(work, 'run', 'base')));
    assert.deepEqual(fs.readdirSync(mine), ['photo.jpg']);
  });

  it('takes that place also on another volume', (t) => {
    const volume = path.join(tmp, 'volume');
    const run = makeRunFolder(path.join(tmp, 'near'));
    const { renameSync } = fs;
    t.mock.method(fs, 'renameSync', (from: string, to: string) => {
      if (from.startsWith(volume) !== to.startsWith(volume))
        throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
      renameSync(from, to);
    });
    for (const text of ['first', 'second']) {
      const dir = path.join(run, 'base');
      Effect.runSync(resetFolder(dir));
      fs.writeFileSync(path.join(dir, 'manifest.json'), text);
      fs.symlinkSync('manifest.json', path.join(dir, 'link.json'));
      Effect.runSync(replaceFolder(dir, path.join(volume, 'base')));
      assert.equal(fs.readFileSync(path.join(volume, 'base', 'link.json'), 'utf8'), text);
    }
    assert.deepEqual(fs.readdirSync(volume), ['base']);
    assert.deepEqual(fs.readdirSync(run), ['.storydiff-folder']);
  });

  it('takes that place also while other runs do the same', async () => {
    const to = path.join(tmp, 'raced', 'out');
    const code = `
      import * as Effect from ${JSON.stringify(import.meta.resolve('effect/Effect'))};
      import { makeRunFolder, replaceFolder, resetFolder } from ${JSON.stringify(path.join(root, 'src', 'work-folder.ts'))};
      const program = Effect.gen(function* () {
        const run = yield* makeRunFolder(${JSON.stringify(path.dirname(to))});
        for (let n = 0; n < 400; n++) {
          yield* resetFolder(run + '/out');
          yield* replaceFolder(run + '/out', ${JSON.stringify(to)});
        }
      });
      await Effect.runPromise(Effect.scoped(program));`;
    const args = ['--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', code];
    const errors = await Promise.all(
      [1, 2, 3].map(
        () =>
          new Promise<string>((resolve) => {
            const child = spawn(process.execPath, args);
            let output = '';
            child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
            child.on('close', () => resolve(output));
          }),
      ),
    );
    assert.deepEqual(errors, ['', '', '']);
    assert.deepEqual(fs.readdirSync(to), ['.storydiff-folder']);
  });

  it('is not made where a link at .storydiff leads', () => {
    const target = folder('target of .storydiff', ['notes.md']);
    const project = folder('linked project', []);
    fs.symlinkSync(target, path.join(project, '.storydiff'));
    assert.throws(() => makeRunFolder(path.join(project, '.storydiff')), /linked project\/\.storydiff is a symbolic link/);
    assert.deepEqual(fs.readdirSync(target), ['notes.md']);
  });

  it('is removed by the next run when its own was killed', () => {
    const work = path.join(tmp, 'killed');
    const killed = path.join(work, 'run-999999999-00000000');
    const samePid = path.join(work, `run-${process.pid}-00000000`); // as in a new container
    const running = path.join(work, `run-${process.ppid}-00000000`);
    const notOurs = path.join(work, 'run-999999998-00000000');
    for (const dir of [killed, samePid, running]) Effect.runSync(resetFolder(dir));
    fs.mkdirSync(notOurs);
    makeRunFolder(work);
    assert.deepEqual([killed, samePid, running, notOurs].map(fs.existsSync), [false, false, true, true]);
  });
});

describe('what ended runs left', () => {
  it('is removed, and does not stop the run when it cannot be', () => {
    const work = path.join(tmp, 'ended');
    const reviews = [1, 2, 3, 4, 5].map((day) => path.join(work, 'reviews', `2026-01-0${day}T00-00-00-999999999`));
    const killed = path.join(work, 'run-999999999-00000000');
    for (const dir of [...reviews, killed]) Effect.runSync(resetFolder(dir));
    const stuck = [reviews[0] ?? '', killed];
    for (const dir of stuck) fs.chmodSync(dir, 0o500);
    try {
      makeRunFolder(work);
      Effect.runSync(removeOldReviews(work));
      assert.deepEqual(
        [...reviews, killed].map((dir) => fs.existsSync(dir)),
        [true, false, true, true, true, true],
      );
    } finally {
      for (const dir of stuck) fs.chmodSync(dir, 0o700);
    }
  });
});

describe('the .gitignore of a work folder', () => {
  const ignoreIn = (dir: string): string => path.join(dir, '.gitignore');

  it('is written into a folder that storydiff makes, and into any .storydiff', () => {
    for (const dir of [path.join(tmp, 'made', 'report'), folder('older/.storydiff', ['kept'])]) {
      Effect.runSync(makeWorkFolder(dir));
      assert.equal(fs.readFileSync(ignoreIn(dir), 'utf8'), '*\n', dir);
    }
    assert.ok(!fs.existsSync(ignoreIn(path.join(tmp, 'made'))));
  });

  it('is not written into a folder of the user, nor over one that is there', () => {
    const project = folder('project', ['package.json']);
    Effect.runSync(makeWorkFolder(project));
    assert.deepEqual(fs.readdirSync(project), ['package.json']);
    const changed = folder('changed/.storydiff', ['.gitignore']);
    Effect.runSync(makeWorkFolder(changed));
    assert.equal(fs.readFileSync(ignoreIn(changed), 'utf8'), '.gitignore');
  });

  it('that cannot be written says why, and not to pass --out: the cache is not in that folder', () => {
    const locked = path.join(folder('locked main checkout', []), '.storydiff');
    fs.mkdirSync(locked, { mode: 0o555 });
    assert.throws(
      () => Effect.runSync(makeWorkFolder(locked)),
      (e: Error) => e.message.includes('EACCES') && !e.message.includes('--out'),
    );
  });

  it('is not written where a link leads', () => {
    const linked = folder('linked ignore/.storydiff', []);
    const target = path.join(tmp, 'not there');
    fs.symlinkSync(target, ignoreIn(linked));
    Effect.runSync(makeWorkFolder(linked));
    assert.ok(!fs.existsSync(target));
  });

  it('keeps git status clean after a run in a fresh clone that ignores nothing', () => {
    const origin = path.join(tmp, 'origin');
    fixtureRepo(origin, path.join(origin, 'apps', 'web'));
    gitIn(origin)('rm', '-q', '.gitignore');
    gitIn(origin)('commit', '-q', '-m', 'ignore nothing');
    const clone = path.join(tmp, 'clone');
    gitIn(tmp)('clone', '-q', origin, clone);
    // The build of Storybook is the project's own: here it goes elsewhere.
    const build = path.join(tmp, 'clone-build');
    const args = ['HEAD', '--build-command', `node build.ts "${build}"`, '--static-dir', build, '--no-open', '--no-a11y'];
    ok(script('cli.ts', args, path.join(clone, 'apps', 'web')));
    assert.ok(fs.existsSync(path.join(clone, 'apps', 'web', '.storydiff', 'out', 'report.json')));
    assert.equal(gitIn(clone)('status', '--porcelain').stdout, '');
  });
});

describe('runs at once in one repository', () => {
  const RUNS = 3;

  it('all give the right result, and leave one report', async () => {
    const repo = path.join(tmp, 'two');
    fixtureRepo(repo, repo);
    // Like a real build: it empties its folder first, and takes a while. The first one lasts until all
    // the runs are there, so that the others come to theirs in the meantime.
    fs.writeFileSync(
      path.join(repo, 'slow.ts'),
      `import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
fs.rmSync('storybook-static', { recursive: true, force: true });
const runs = () => fs.readdirSync('.storydiff').filter((name) => name.startsWith('run-')).length;
if (fs.existsSync('.storydiff') && !fs.existsSync('all-there')) {
  for (const end = Date.now() + 60_000; runs() < ${RUNS} && Date.now() < end; ) await sleep(50);
  fs.writeFileSync('all-there', '');
}
await sleep(2000);
await import('./build.ts');
`,
    );
    gitIn(repo)('add', 'slow.ts');
    gitIn(repo)('commit', '-q', '-m', 'a slow build');
    fs.writeFileSync(path.join(repo, 'stories.json'), JSON.stringify(HEAD));
    const args = ['HEAD', '--build-command', 'node slow.ts', '--no-open'];
    const runs = Array.from(
      { length: RUNS },
      (_, n) =>
        new Promise<string>((resolve) => {
          const child = spawn(process.execPath, [path.join(root, 'src', 'cli.ts'), ...args, ...(n === 1 ? ['--no-a11y'] : [])], {
            cwd: repo,
          });
          let output = '';
          for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
          child.on('close', (code) => resolve(`exit ${code}\n${output}`));
        }),
    );
    const outputs = await Promise.all(runs);
    const waiting =
      /Another storydiff run \(pid \d+\) is building into \S+storybook-static: waiting for that, 30 minutes at most \(lock file: .+\.lock\)\./;
    assert.equal(outputs.filter((output) => waiting.test(output)).length, RUNS - 1, outputs.join('\n\n'));
    for (const output of outputs) {
      assert.match(output, /^exit 0\n/);
      assert.ok(output.includes('5 changed · 2 added · 2 removed · 5 unchanged'), output);
    }
    const work = path.join(repo, '.storydiff');
    assert.deepEqual(fs.readdirSync(work).toSorted(), ['.gitignore', 'cache', 'head', 'out']);
    // The screenshots of the runs with the same options, and those of the one with --no-a11y.
    assert.equal(fs.readdirSync(path.join(work, 'cache')).length, 2);
  });
});

describe('a place that storydiff cannot use', () => {
  it('stops the run with one line, before the build', () => {
    const repo = path.join(tmp, 'unusable');
    fixtureRepo(repo, repo);
    fs.writeFileSync(path.join(repo, 'taken'), 'mine');
    fs.mkdirSync(path.join(repo, 'locked'), { mode: 0o555 });
    for (const [args, env, message] of [
      [['--out', 'taken'], {}, /taken is a file, and storydiff needs a folder there/],
      [['--out', 'taken/deeper'], {}, /storydiff cannot write to .*taken.*Pass another --out folder/],
      [['--out', 'locked'], {}, /storydiff cannot write to .*EACCES.*Pass another --out folder/],
      [[], { TMPDIR: path.join(tmp, 'no-such-temp') }, /The temp folder .*no-such-temp does not exist/],
    ] as const) {
      const r = script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', ...args], repo, env);
      assert.equal(r.status, 1);
      assert.match(r.stderr, message);
      assert.doesNotMatch(r.stderr, /^ {4}at /m);
      assert.doesNotMatch(r.stdout, /Building Storybook/);
    }
    assert.equal(fs.readFileSync(path.join(repo, 'taken'), 'utf8'), 'mine');
  });
});

describe('storydiff --out .', () => {
  const repo = path.join(tmp, 'repo');
  before(() => fixtureRepo(repo, repo));

  for (const name of ['out', 'head']) {
    it(`stops before the build, and keeps the project's own ${name}/`, () => {
      const file = path.join(repo, name, 'site.html');
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, 'mine');
      const r = script('cli.ts', ['HEAD', '--build-command', 'node build.ts', '--no-open', '--out', '.'], repo);
      assert.equal(r.status, 1, r.stdout);
      assert.match(r.stderr, new RegExp(`${name} has files that storydiff did not write \\(site\\.html\\)`));
      assert.doesNotMatch(r.stdout, /Building Storybook/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'mine');
      fs.rmSync(path.dirname(file), { recursive: true });
    });
  }
});
