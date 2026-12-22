// A lock file with the pid of the run that holds it, so that a run that was killed holds nothing.

import crypto from 'node:crypto';
import fs from 'node:fs';

import { isRunning as pidRuns } from './process-tree.ts';

export type Holder = { pid: number; started?: string };
type LockDeps = {
  /** This run's process id. */
  pid?: number;
  /** Whether a process is running. */
  isRunning?: (pid: number) => boolean;
};

const errorCode = (e: unknown): unknown => (e instanceof Error && 'code' in e ? e.code : undefined);

/** Create the lock file, with its content in it from the start; false when it exists. */
function createLock(file: string, holder: Holder): boolean {
  const written = `${file}.${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(written, JSON.stringify(holder));
  try {
    fs.linkSync(written, file);
    return true;
  } catch (e) {
    if (errorCode(e) === 'EEXIST') return false;
    throw e;
  } finally {
    fs.rmSync(written, { force: true });
  }
}

/** Remove the stale lock that `held` left, but not one that another run made in its place meanwhile. */
function removeStale(file: string, held: Holder | null): void {
  const taken = `${file}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.renameSync(file, taken);
    const now = readLock(taken);
    if (now?.pid !== held?.pid || now?.started !== held?.started) fs.linkSync(taken, file);
  } catch (e) {
    if (errorCode(e) !== 'ENOENT' && errorCode(e) !== 'EEXIST') throw e;
  } finally {
    fs.rmSync(taken, { force: true });
  }
}

/** Who holds a lock file; null when it is gone or unreadable. */
function readLock(file: string): Holder | null {
  try {
    const held: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof held !== 'object' || held === null || !('pid' in held) || typeof held.pid !== 'number') return null;
    return { pid: held.pid, started: 'started' in held && typeof held.started === 'string' ? held.started : undefined };
  } catch {
    return null;
  }
}

/**
 * Take the lock `file`: what releases it (the end of the process does too), or who holds it. The
 * lock of a process that is gone (killed, crashed) is stale and taken over.
 */
export function takeLock(file: string, { pid = process.pid, isRunning = pidRuns }: LockDeps = {}): (() => void) | Holder {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (createLock(file, { pid, started: new Date().toISOString() })) {
      const release = (): void => {
        process.removeListener('exit', release);
        if (readLock(file)?.pid === pid) fs.rmSync(file, { force: true });
      };
      process.on('exit', release);
      return release;
    }
    const held = readLock(file);
    if (held && held.pid !== pid && isRunning(held.pid)) return held;
    removeStale(file, held);
  }
  throw new Error(`${file} keeps coming back.`);
}
