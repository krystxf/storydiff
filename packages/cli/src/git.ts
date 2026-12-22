// Git, as storydiff calls it.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

/** What a git command that only reads printed, or null when it failed. */
export function git(args: string[], cwd = process.cwd()): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 30 });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Runs a git command that can take long (a checkout with its hooks, a clone, a fetch): whether it worked, and what it said. */
export type RunGit = (args: string[], cwd: string) => Promise<{ ok: boolean; said: string }>;

/**
 * RunGit without blocking the event loop, so that a signal can stop it: `onStart` gets the process,
 * which leads a process group of its own (not on Windows), with the hooks and helpers git runs.
 */
export function runGit(args: string[], cwd: string, onStart?: (child: ChildProcess) => void): ReturnType<RunGit> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
    let said = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
    child.once('error', (e) => resolve({ ok: false, said: e.message }));
    child.once('close', (code) => resolve({ ok: code === 0, said: said.trim() }));
    onStart?.(child);
  });
}
