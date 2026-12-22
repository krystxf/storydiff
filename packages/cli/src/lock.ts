// A lock that one storydiff run at a time holds, and that a run that was killed does not keep.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { isRunning as pidRuns } from './signals.ts';

export type Holder = { pid: number; started: string; file: string };
type LockDeps = {
  /** This run's process id. */
  pid?: number;
  /** Whether a process is running. */
  isRunning?: (pid: number) => boolean;
};

/** When a lock file was written; undefined when it is gone. One that is empty or cut off has the time of the file. */
function startOf(file: string): string | undefined {
  try {
    const lock: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof lock === 'object' && lock !== null && 'started' in lock && typeof lock.started === 'string' && Date.parse(lock.started))
      return lock.started;
  } catch {
    // not JSON, or gone
  }
  return fs.statSync(file, { throwIfNoEntry: false })?.mtime.toISOString();
}

/** Remove a lock file, when it can be: another user's stays, in a folder where only they may remove it. */
function removeLock(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // it is stale all the same
  }
}

/** `ps` has whole seconds, and works them out from the uptime on Linux. */
const CLOCK_TOLERANCE_MS = 5000;

/**
 * Whether process `pid` started after `time`: then it is not the one that wrote a lock at that time,
 * but another program that has its pid now. False where `ps` cannot tell (Windows, BusyBox).
 */
function startedAfter(pid: number, time: string): boolean {
  if (process.platform === 'win32') return false;
  const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
  const { stdout } = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env });
  return Date.parse(`${stdout?.trim()} UTC`) > Date.parse(time) + CLOCK_TOLERANCE_MS; // NaN is not greater
}

/**
 * Try to take the lock `name` (a path): what releases it (the end of the process does too), or
 * another run that has it. Each run writes a file of its own, `<name>.<pid>.lock`, and only then
 * looks for others: of two that start together at least one sees the other and steps back. Both may,
 * so the caller tries again, after a time that is not the same for both. Throws when the file cannot
 * be written. The file of a run that is gone (killed, crashed) belongs to nobody, so any run removes
 * it when it can, also when another program has its pid by now.
 */
export function takeLock(name: string, { pid = process.pid, isRunning = pidRuns }: LockDeps = {}): (() => void) | Holder {
  const folder = path.dirname(name);
  const prefix = `${path.basename(name)}.`;
  const file = `${name}.${pid}.lock`;
  const release = (): void => {
    process.removeListener('exit', release);
    removeLock(file);
  };
  process.on('exit', release);
  try {
    fs.writeFileSync(file, JSON.stringify({ pid, started: new Date().toISOString() }));
  } catch (e) {
    release();
    throw new Error(`The lock file ${file} cannot be written: ${(e as Error).message}`, { cause: e });
  }
  const others = fs.readdirSync(folder).flatMap((entry) => {
    const other = entry.startsWith(prefix) ? Number(/^(\d+)\.lock$/.exec(entry.slice(prefix.length))?.[1]) : NaN;
    if (Number.isNaN(other) || other === pid) return [];
    const theirs = path.join(folder, entry);
    const started = startOf(theirs);
    return started ? [{ pid: other, started, file: theirs }] : []; // gone meanwhile
  });
  // The oldest first: a run that only tries writes its file anew each time, one that has the lock does not.
  for (const other of others.toSorted((a, b) => Date.parse(a.started) - Date.parse(b.started))) {
    if (isRunning(other.pid) && !startedAfter(other.pid, other.started)) {
      release();
      return other;
    }
    removeLock(other.file);
  }
  return release;
}
