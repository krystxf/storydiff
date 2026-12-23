// How the scripts read their options: an option without its value stops with the usage line, and an
// empty value (an unset input of the action) stays empty.

import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { script, tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-script-args-');

/** The script fails, and says this. */
function refuses(name: string, args: string[], message: RegExp): void {
  const r = script(name, args, tmp);
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, message);
}

describe('the options of the scripts', () => {
  it('diff.ts: an option without its value stops with the usage line', () => {
    refuses('diff.ts', ['--base', '--head', 'x', '--out', 'y'], /Usage: diff\.ts --base <dir>/);
  });
  it('capture.ts: an option without its value stops with the usage line', () => {
    refuses('capture.ts', ['--static', '--out', 'x'], /Usage: capture\.ts --static <dir>/);
  });
  it('capture.ts: an option it does not know stops with the usage line', () => {
    refuses('capture.ts', ['--static', 'x', '--out', 'y', '--theme', 'dark'], /--theme'[\s\S]*Usage: capture\.ts/);
  });
  it('capture.ts: an empty list of themes is refused, not taken as a theme called "true"', () => {
    const args = ['--static', path.join(tmp, 'none'), '--out', 'out', '--themes', ''];
    refuses('capture.ts', args, /^capture\.ts: themes needs at least one theme name$/m);
  });
});
