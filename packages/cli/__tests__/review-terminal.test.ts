// Which terminal app is brought back to the front once the review is over.
//
//   pnpm --filter storydiff-cli test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { terminalApp } from '../src/review/terminal.ts';

describe('terminal focus', () => {
  it('maps TERM_PROGRAM to the app to activate', () => {
    assert.equal(terminalApp('Apple_Terminal'), 'Terminal');
    assert.equal(terminalApp('iTerm.app'), 'iTerm');
    assert.equal(terminalApp('ghostty'), 'Ghostty');
    assert.equal(terminalApp('WezTerm'), 'WezTerm');
    assert.equal(terminalApp('vscode'), 'Visual Studio Code');
    assert.equal(terminalApp('WarpTerminal'), 'Warp');
    assert.equal(terminalApp('tmux', 'iTerm2'), 'iTerm');
    assert.equal(terminalApp('tmux'), undefined);
    assert.equal(terminalApp('toString'), undefined);
    assert.equal(terminalApp(undefined), undefined);
  });
});
