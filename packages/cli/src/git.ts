// Git, as storydiff calls it.

import { spawnSync } from 'node:child_process';

/** What a git command that only reads printed, or null when it failed. */
export function git(args: string[], cwd = process.cwd()): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 30 });
  return r.status === 0 ? r.stdout.trim() : null;
}
