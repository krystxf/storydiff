// A lock that one storydiff run at a time holds, and that a run that was killed does not keep.

import fs from 'node:fs';
import path from 'node:path';

import { isRunning as pidRuns } from './signals.ts';

export type Holder = { pid: number; started?: string };
type LockDeps = {
  /** This run's process id. */
  pid?: number;
  /** Whether a process is running. */
  isRunning?: (pid: number) => boolean;
};

/** When the run that has a lock file started; undefined when it cannot be read. */
function startOf(file: string): string | undefined {
  try {
    return (JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Holder>).started;
  } catch {
    return undefined;
  }
}

/**
 * Try to take the lock `name` (a path): what releases it (the end of the process does too), or
 * another run that has it. Each run writes a file of its own, `<name>.<pid>.lock`, and only then
 * looks for others: of two that start together at least one sees the other and steps back. Both may,
 * so the caller tries again, after a time that is not the same for both. The file of a run that is
 * gone (killed, crashed) belongs to nobody, so any run may remove it at any time.
 */
export function takeLock(name: string, { pid = process.pid, isRunning = pidRuns }: LockDeps = {}): (() => void) | Holder {
  const folder = path.dirname(name);
  const prefix = `${path.basename(name)}.`;
  const file = `${name}.${pid}.lock`;
  const release = (): void => {
    process.removeListener('exit', release);
    fs.rmSync(file, { force: true });
  };
  process.on('exit', release);
  fs.writeFileSync(file, JSON.stringify({ pid, started: new Date().toISOString() }));
  for (const entry of fs.readdirSync(folder)) {
    const other = entry.startsWith(prefix) ? Number(/^(\d+)\.lock$/.exec(entry.slice(prefix.length))?.[1]) : NaN;
    if (Number.isNaN(other) || other === pid) continue;
    if (isRunning(other)) {
      release();
      return { pid: other, started: startOf(path.join(folder, entry)) };
    }
    fs.rmSync(path.join(folder, entry), { force: true });
  }
  return release;
}
