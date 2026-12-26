/* oxlint-disable typescript/no-unsafe-type-assertion */
// The lock that one run at a time holds: in the temp folder, a file per run.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as TestClock from 'effect/testing/TestClock';

import { lockOut } from '../src/folder-lock.ts';
import { identityOf, takeLock, type Holder } from '../src/lock.ts';
import { tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-lock-');

/** Take a lock that can be had, and let go of it. */
const take = (name: string): void => Effect.runSync(Effect.scoped(takeLock(name)));
/** The run that has a lock, for one that tries to take it too. */
const holderOf = (name: string): Holder => {
  const { pid, started, file } = Effect.runSync(Effect.flip(Effect.scoped(takeLock(name)))) as Holder & Error;
  return { pid, started, file };
};

describe('a lock', () => {
  /** A process that is no storydiff run. */
  let other: ChildProcess;
  before(() => {
    other = spawn(process.execPath, ['--eval', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  });
  after(() => other.kill('SIGKILL'));
  /** The lock file that a run with the pid of `other` left, or has when it is the process it was then. */
  const leave = (name: string, identity = identityOf(other.pid!), started = new Date()): string => {
    const file = `${name}.${other.pid}.lock`;
    fs.writeFileSync(file, JSON.stringify({ started: started.toISOString(), identity }));
    return file;
  };
  const YESTERDAY = new Date(Date.now() - 24 * 60 * 60_000);

  it('is taken over from a run that is gone, whose pid another program has now', { skip: process.platform === 'win32' }, () => {
    const name = path.join(tmp, 'reused');
    const file = leave(name, 'another process');
    take(name);
    assert.ok(!fs.existsSync(file));
  });

  it('is kept while its pid is there when it does not say more', () => {
    // As of a run that is about to write it, or was killed then.
    const name = path.join(tmp, 'unreadable');
    for (const text of ['', '{"sta', '{"started":5,"identity":5}', '{"started":"soon"}', '[]', 'null']) {
      const file = leave(name);
      fs.writeFileSync(file, text);
      const holder = holderOf(name);
      assert.equal(holder.pid, other.pid, text);
      assert.ok(Date.parse(holder.started), text);
    }
  });

  it('is kept by a run that is there', () => {
    const name = path.join(tmp, 'held');
    const file = leave(name);
    assert.deepEqual(holderOf(name), { pid: other.pid, started: (JSON.parse(fs.readFileSync(file, 'utf8')) as Holder).started, file });
    assert.deepEqual(
      fs.readdirSync(tmp).filter((f) => f.startsWith('held')),
      [path.basename(file)],
    );
  });

  it('is kept when the clock was set in the meantime', { skip: process.platform === 'win32' }, () => {
    assert.ok(identityOf(other.pid!));
    const name = path.join(tmp, 'clock');
    leave(name, identityOf(other.pid!), YESTERDAY); // a time from before the process started
    assert.equal(holderOf(name).pid, other.pid);
  });

  it('names the run that has it, not one that only waits too', (t) => {
    const name = path.join(tmp, 'busy');
    t.mock.method(process, 'kill', () => true);
    // Whatever their order in the folder. The pids are of no process, so nothing is known of them.
    for (const [holder, waiting] of [
      [999_999_997, 999_999_998],
      [999_999_998, 999_999_997],
    ] as const) {
      const write = (pid: number, ago: number): void =>
        fs.writeFileSync(`${name}.${pid}.lock`, JSON.stringify({ started: new Date(Date.now() - ago).toISOString() }));
      write(holder, 60_000);
      write(waiting, 0);
      assert.equal(holderOf(name).pid, holder);
    }
  });

  it('is had also when the file of a run that is gone cannot be removed', (t) => {
    // As in a /tmp that only lets the owner of a file remove it.
    const name = path.join(tmp, 'sticky');
    const file = leave(name, 'another process');
    fs.writeFileSync(`${name}.999999999.lock`, '{}');
    const { rmSync } = fs;
    t.mock.method(fs, 'rmSync', (target: string, options?: fs.RmOptions) => {
      if (target === file || target.includes('.999999999.')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      rmSync(target, options);
    });
    take(name);
  });

  it('that cannot be written is an error that names the file, and leaves nothing', (t) => {
    const name = path.join(tmp, 'full');
    const listeners = process.listenerCount('exit');
    t.mock.method(fs, 'writeFileSync', (file: string) => {
      fs.closeSync(fs.openSync(file, 'w'));
      throw new Error('ENOSPC: no space left on device, write');
    });
    assert.throws(() => take(name), /The lock file .*full\.\d+\.lock cannot be written: ENOSPC/);
    assert.equal(process.listenerCount('exit'), listeners);
    // The same when the file is another user's, who had this pid before, and so cannot be removed either.
    const rmSync = t.mock.method(fs, 'rmSync', () => {
      throw new Error('EPERM');
    });
    assert.throws(() => take(name), /cannot be written: ENOSPC/);
    rmSync.mock.restore();
    fs.rmSync(`${name}.${process.pid}.lock`);
    assert.deepEqual(
      fs.readdirSync(tmp).filter((f) => f.startsWith('full')),
      [],
    );
  });

  /** The name of the lock for `folder`, whose files are in `tmp`. */
  const lockName = (folder: string): string => {
    const before = new Set(fs.readdirSync(tmp));
    const mine = lockOut(folder, '').pipe(
      Effect.andThen(Effect.sync(() => fs.readdirSync(tmp).find((f) => f.startsWith('storydiff-folder-') && !before.has(f))!)),
    );
    return path.join(tmp, Effect.runSync(Effect.scoped(mine)).replace(`.${process.pid}.lock`, ''));
  };
  const run = <A, E>(program: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(Effect.provide(program, TestClock.layer()));

  it('is waited for only so long, and the error names its file', async (t) => {
    t.mock.method(os, 'tmpdir', () => tmp);
    const folder = path.join(tmp, 'static');
    const doing = 'is building there';
    const file = leave(lockName(folder));
    fs.writeFileSync(file, JSON.stringify({ started: new Date().toISOString() })); // without a process to ask for at every look
    const said = t.mock.method(console, 'log', () => {});
    await run(
      Effect.gen(function* () {
        const lock = lockOut(folder, doing);
        const waiting = yield* Effect.forkChild(Effect.flip(Effect.scoped(lock)));
        yield* TestClock.adjust('29 minutes');
        assert.equal(waiting.pollUnsafe(), undefined, 'it still waits');
        yield* TestClock.adjust('2 minutes');
        const { message } = yield* Fiber.join(waiting);
        assert.ok(message.includes(`(pid ${other.pid}) that is building there.`) && message.includes(file), message);
      }),
    );
    assert.deepEqual(
      said.mock.calls.map((call) => call.arguments),
      [[`Another storydiff run (pid ${other.pid}) ${doing}: waiting for that, 30 minutes at most (lock file: ${file}).`]],
    );

    // Two that start together can both step back once: nobody builds, so there is nothing to say.
    await run(
      Effect.gen(function* () {
        const lock = lockOut(folder, doing);
        const waiting = yield* Effect.forkChild(Effect.scoped(lock));
        yield* TestClock.adjust('150 millis');
        fs.rmSync(file);
        yield* TestClock.adjust('150 millis');
        yield* Fiber.join(waiting);
      }),
    );
    assert.equal(said.mock.callCount(), 1, 'nothing more is said');
  });

  it('is not said to be held by a run that only tries to have it', async (t) => {
    t.mock.method(os, 'tmpdir', () => tmp);
    const folder = path.join(tmp, 'tried');
    const name = lockName(folder);
    const identity = identityOf(other.pid!);
    const said = t.mock.method(console, 'log', () => {});
    await run(
      Effect.gen(function* () {
        const lock = lockOut(folder, 'is building there');
        // Each try writes the file anew, with a new time.
        const write = (tries: number): string => leave(name, identity, new Date(Date.now() + tries));
        write(0);
        const waiting = yield* Effect.forkChild(Effect.scoped(lock));
        for (let tries = 1; tries <= 60; tries++) {
          write(tries);
          yield* TestClock.adjust('20 millis');
        }
        fs.rmSync(`${name}.${other.pid}.lock`);
        yield* TestClock.adjust('150 millis');
        yield* Fiber.join(waiting);
      }),
    );
    assert.equal(said.mock.callCount(), 0, 'no run that only tries is named');
  });
});
