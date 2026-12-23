/* oxlint-disable typescript/no-unsafe-type-assertion */
// The lock that one run at a time holds: in the temp folder, a file per run.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { lockFolder } from '../src/folder-lock.ts';
import { identityOf, takeLock, type Holder } from '../src/lock.ts';
import { tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-lock-');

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
    const release = takeLock(name);
    assert.ok(typeof release === 'function', JSON.stringify(release));
    assert.ok(!fs.existsSync(file));
    release();
  });

  it('is kept while its pid is there when it does not say more', () => {
    // As of a run that is about to write it, or was killed then.
    const name = path.join(tmp, 'unreadable');
    for (const text of ['', '{"sta', '{"started":5,"identity":5}', '{"started":"soon"}', '[]', 'null']) {
      const file = leave(name);
      fs.writeFileSync(file, text);
      const holder = takeLock(name) as Holder;
      assert.equal(holder.pid, other.pid, text);
      assert.ok(Date.parse(holder.started), text);
    }
  });

  it('is kept by a run that is there', () => {
    const name = path.join(tmp, 'held');
    const file = leave(name);
    assert.deepEqual(takeLock(name), { pid: other.pid, started: (JSON.parse(fs.readFileSync(file, 'utf8')) as Holder).started, file });
    assert.deepEqual(
      fs.readdirSync(tmp).filter((f) => f.startsWith('held')),
      [path.basename(file)],
    );
  });

  it('is kept when the clock was set in the meantime', { skip: process.platform === 'win32' }, () => {
    assert.ok(identityOf(other.pid!));
    const name = path.join(tmp, 'clock');
    leave(name, identityOf(other.pid!), YESTERDAY); // a time from before the process started
    assert.equal((takeLock(name) as Holder).pid, other.pid);
  });

  it('names the run that has it, not one that only waits too', () => {
    const name = path.join(tmp, 'busy');
    const isRunning = (): boolean => true;
    // Whatever their order in the folder. The pids are of no process, so nothing is known of them.
    for (const [holder, waiting] of [
      [999_999_997, 999_999_998],
      [999_999_998, 999_999_997],
    ] as const) {
      const write = (pid: number, ago: number): void =>
        fs.writeFileSync(`${name}.${pid}.lock`, JSON.stringify({ started: new Date(Date.now() - ago).toISOString() }));
      write(holder, 60_000);
      write(waiting, 0);
      assert.equal((takeLock(name, { isRunning }) as Holder).pid, holder);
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
    const release = takeLock(name);
    assert.ok(typeof release === 'function');
    release();
  });

  it('that cannot be written is an error that names the file, and leaves nothing', (t) => {
    const name = path.join(tmp, 'full');
    const listeners = process.listenerCount('exit');
    t.mock.method(fs, 'writeFileSync', (file: string) => {
      fs.closeSync(fs.openSync(file, 'w'));
      throw new Error('ENOSPC: no space left on device, write');
    });
    assert.throws(() => takeLock(name), /The lock file .*full\.\d+\.lock cannot be written: ENOSPC/);
    assert.equal(process.listenerCount('exit'), listeners);
    // The same when the file is another user's, who had this pid before, and so cannot be removed either.
    const rmSync = t.mock.method(fs, 'rmSync', () => {
      throw new Error('EPERM');
    });
    assert.throws(() => takeLock(name), /cannot be written: ENOSPC/);
    rmSync.mock.restore();
    fs.rmSync(`${name}.${process.pid}.lock`);
    assert.deepEqual(
      fs.readdirSync(tmp).filter((f) => f.startsWith('full')),
      [],
    );
  });

  it('is waited for only so long, and the error names its file', async (t) => {
    t.mock.method(os, 'tmpdir', () => tmp);
    const doing = 'is building there';
    const release = await lockFolder(path.join(tmp, 'static'), { doing, onWait: () => assert.fail('nobody has it') });
    const mine = fs.readdirSync(tmp).find((f) => f.startsWith('storydiff-folder-'))!;
    release();
    const file = leave(path.join(tmp, mine.replace(`.${process.pid}.lock`, '')));
    const waited: Holder[] = [];
    await assert.rejects(
      lockFolder(path.join(tmp, 'static'), { doing, onWait: (holder) => waited.push(holder), minutes: 0.02 }),
      (e: Error) => {
        assert.ok(e.message.includes(`(pid ${other.pid}) that is building there.`) && e.message.includes(file), e.message);
        return true;
      },
    );
    assert.deepEqual(
      waited.map((holder) => holder.file),
      [file],
    );

    // Two that start together can both step back once: nobody builds, so there is nothing to say.
    setTimeout(() => fs.rmSync(file), 150);
    (await lockFolder(path.join(tmp, 'static'), { doing, onWait: () => assert.fail('said that it waits') }))();
  });

  it('is not said to be held by a run that only tries to have it', async (t) => {
    const doing = 'is building there';
    t.mock.method(os, 'tmpdir', () => tmp);
    const release = await lockFolder(path.join(tmp, 'tried'), { doing, onWait: () => assert.fail('nobody has it') });
    const mine = fs.readdirSync(tmp).find((f) => f.startsWith('storydiff-folder-') && f.endsWith(`.${process.pid}.lock`))!;
    release();
    const name = path.join(tmp, mine.replace(`.${process.pid}.lock`, ''));
    const identity = identityOf(other.pid!);
    // Each try writes the file anew, with a new time.
    leave(name, identity);
    const tries = setInterval(() => leave(name, identity), 10);
    setTimeout(() => {
      clearInterval(tries);
      fs.rmSync(`${name}.${other.pid}.lock`);
    }, 1200);
    (await lockFolder(path.join(tmp, 'tried'), { doing, onWait: () => assert.fail('named a run that only tries') }))();
  });
});
