// How the scripts read their options: an option without its value stops with the usage line.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runScript, tempDir } from './helpers.ts';

test('diff.ts: an option without its value stops with the usage line', () => {
  const res = runScript('diff.ts', ['--captures', '--out', 'out'], {}, tempDir());
  assert.equal(res.code, 1, res.stderr);
  assert.match(res.stderr, /Usage: diff\.ts --captures <dir> --out <dir>/);
});
