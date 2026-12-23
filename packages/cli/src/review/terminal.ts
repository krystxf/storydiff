// ---- bringing the terminal back to the front once the review is over (macOS, best effort) ----

import * as Effect from 'effect/Effect';

import { output } from '../runtime.ts';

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
export const focusTerminal = Effect.fnUntraced(function* (opts: { json: boolean; disabled: boolean }) {
  if (process.platform !== 'darwin' || opts.disabled || process.env.STORYDIFF_NO_FOCUS === '1') return;
  if (!process.stdout.isTTY || (opts.json && !process.stdin.isTTY)) return;
  let program = process.env.TERM_PROGRAM;
  if (program === 'tmux') {
    const shown = output('tmux', ['show-environment', 'TERM_PROGRAM']).pipe(Effect.timeout('2 seconds'));
    program = (yield* Effect.orElseSucceed(shown, () => '')).trim().replace(/^TERM_PROGRAM=/, '');
  }
  const app = terminalApp(program, process.env.LC_TERMINAL);
  if (app) yield* output('osascript', ['-e', `tell application "${app}" to activate`]).pipe(Effect.timeout('2 seconds'), Effect.ignore);
});
