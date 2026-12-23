/* oxlint-disable typescript/no-unsafe-type-assertion */
// A lock that one storydiff run at a time holds, and that a run that was killed does not keep.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';

import { isRunning } from './processes.ts';
import { attempt } from './runtime.ts';

export type Holder = { pid: number; started: string; file: string };
/** Another run has the lock. */
export class LockHeld extends Data.TaggedError('LockHeld')<Holder> {}

/** What tells process `pid` from an earlier or later one with that pid; undefined where nothing does (Windows). */
export function identityOf(pid: number): string | undefined {
  if (process.platform === 'win32') return undefined;
  try {
    // Linux counts from the boot, so setting the clock changes nothing. The name before the last ")" can hold anything.
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${ticks}`;
  } catch {
    // macOS keeps the time at which a process started. The same text for whoever asks, in any language and time zone.
    const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' };
    return spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env }).stdout?.trim() || undefined;
  }
}

let ownIdentity: string | undefined;

/** What a lock file says; undefined when it is gone. One that is empty or cut off has the time of the file. */
function readLock(file: string): { started: string; identity?: string } | undefined {
  try {
    const lock: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof lock === 'object' && lock !== null && 'started' in lock && typeof lock.started === 'string' && Date.parse(lock.started)) {
      return { started: lock.started, identity: 'identity' in lock && typeof lock.identity === 'string' ? lock.identity : undefined };
    }
  } catch {
    // not JSON, or gone
  }
  const written = fs.statSync(file, { throwIfNoEntry: false })?.mtime.toISOString();
  return written ? { started: written } : undefined;
}

/** Remove a lock file, when it can be: another user's stays, in a folder where only they may remove it. */
function removeLock(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // it is stale all the same
  }
}

/** Write this run's lock file and look for others: the run that has the lock already, else undefined. */
function claim(name: string, file: string): Holder | undefined {
  const folder = path.dirname(name);
  const prefix = `${path.basename(name)}.`;
  try {
    fs.writeFileSync(file, JSON.stringify({ started: new Date().toISOString(), identity: (ownIdentity ??= identityOf(process.pid)) }));
  } catch (e) {
    removeLock(file);
    throw new Error(`The lock file ${file} cannot be written: ${(e as Error).message}`, { cause: e });
  }
  const others = fs.readdirSync(folder).flatMap((entry) => {
    const other = entry.startsWith(prefix) ? Number(/^(\d+)\.lock$/.exec(entry.slice(prefix.length))?.[1]) : NaN;
    if (Number.isNaN(other) || other === process.pid) return [];
    const theirs = path.join(folder, entry);
    const lock = readLock(theirs);
    return lock ? [{ pid: other, file: theirs, ...lock }] : [];
  });
  // The oldest first: a run that only tries writes its file anew each time, one that has the lock does not.
  for (const other of others.toSorted((a, b) => Date.parse(a.started) - Date.parse(b.started))) {
    const isSame = (): boolean => !other.identity || other.identity === (identityOf(other.pid) ?? other.identity);
    if (isRunning(other.pid) && isSame()) {
      removeLock(file);
      return { pid: other.pid, started: other.started, file: other.file };
    }
    removeLock(other.file);
  }
  return undefined;
}

/**
 * Take the lock `name` (a path) until the scope closes; fails with LockHeld when another run has it.
 * Each run writes a file of its own, `<name>.<pid>.lock`, and only then looks for others: of two that
 * start together at least one sees the other and steps back. Both may, so the caller tries again,
 * after a time that is not the same for both. The file of a run that is gone (killed, crashed) belongs
 * to nobody, so any run removes it when it can, also when another program has its pid by now.
 */
export const takeLock = Effect.fnUntraced(function* (name: string) {
  const file = `${name}.${process.pid}.lock`;
  yield* Effect.acquireRelease(
    // One step: nothing else of this run can come between the file and the look for others.
    Effect.flatMap(
      attempt(() => claim(name, file)),
      (holder) => (holder ? new LockHeld(holder) : Effect.void),
    ),
    () => Effect.sync(() => removeLock(file)),
  );
});
