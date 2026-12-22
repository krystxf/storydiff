// ---- bringing the terminal back to the front once the review is over (macOS, best effort) ----

import { spawnSync } from 'node:child_process';

const TERMINAL_APPS: Record<string, string> = {
  Apple_Terminal: 'Terminal',
  'iTerm.app': 'iTerm',
  ghostty: 'Ghostty',
  WezTerm: 'WezTerm',
  vscode: 'Visual Studio Code',
  WarpTerminal: 'Warp',
};

/** The app to activate for a TERM_PROGRAM (and LC_TERMINAL, which iTerm sets through tmux and ssh). */
export function terminalApp(termProgram?: string, lcTerminal?: string): string | undefined {
  if (termProgram && Object.hasOwn(TERMINAL_APPS, termProgram)) return TERMINAL_APPS[termProgram];
  if (lcTerminal === 'iTerm2') return 'iTerm';
  return undefined;
}

/** Activate the terminal that started the command. Every failure is ignored. */
export function focusTerminal(opts: { json: boolean; disabled: boolean }): void {
  try {
    if (process.platform !== 'darwin' || opts.disabled || process.env.STORYDIFF_NO_FOCUS === '1') return;
    if (!process.stdout.isTTY || (opts.json && !process.stdin.isTTY)) return;
    let program = process.env.TERM_PROGRAM;
    if (program === 'tmux') {
      const r = spawnSync('tmux', ['show-environment', 'TERM_PROGRAM'], { encoding: 'utf8', timeout: 2000 });
      program = r.status === 0 ? r.stdout.trim().replace(/^TERM_PROGRAM=/, '') : undefined;
    }
    const app = terminalApp(program, process.env.LC_TERMINAL);
    if (app) spawnSync('osascript', ['-e', `tell application "${app}" to activate`], { stdio: 'ignore', timeout: 2000 });
  } catch {
    // best effort
  }
}
