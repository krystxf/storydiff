// Git, as storydiff calls it.

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { Socket } from 'node:net';

/** What a git command that only reads printed, or null when it failed. */
export function git(args: string[], cwd = process.cwd()): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 2 ** 30 });
  return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : null; // a path can begin or end with a space
}

/**
 * The root of the repository's main checkout, from any of its worktrees (`checkout` is the root of
 * one). `checkout` itself when there is none: a bare repository, or a git folder kept elsewhere
 * (`--separate-git-dir`) that does not say what it belongs to.
 */
export function mainCheckout(checkout: string): string {
  // Git lists the main one first: for a submodule by its git folder, which knows its checkout.
  const list = ['worktree', 'list', '--porcelain'];
  // Before git 2.36 there is no -z, and a path with a newline in it is cut.
  const first = /^worktree ([^\0]+)/.exec(git([...list, '-z'], checkout) ?? git(list, checkout)?.replaceAll('\n', '\0') ?? '')?.[1];
  return (first && git(['rev-parse', '--show-toplevel'], first)) || checkout;
}

/** Runs a git command that can take long (a checkout with its hooks, a clone, a fetch): whether it worked, and what it said. */
export type RunGit = (args: string[], cwd: string) => Promise<{ ok: boolean; said: string }>;

/** Git's last words can come this long after its end. */
const LAST_WORDS_MS = 250;

/**
 * RunGit without blocking the event loop, so that a signal can stop it: `onStart` gets the process,
 * which leads a process group of its own (not on Windows), with the hooks and helpers git runs.
 * What a hook leaves running is not waited for, though it holds git's output open.
 */
export function runGit(args: string[], cwd: string, onStart?: (child: ChildProcess) => void): ReturnType<RunGit> {
  return new Promise((resolve) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32' });
    let said = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
    child.once('error', (e) => resolve({ ok: false, said: e.message }));
    const ended = (code: number | null): void => resolve({ ok: code === 0, said: said.trim() });
    child.once('close', ended);
    child.once('exit', (code) => {
      setTimeout(ended, LAST_WORDS_MS, code);
      if (child.stderr instanceof Socket) child.stderr.unref();
    });
    onStart?.(child);
  });
}
