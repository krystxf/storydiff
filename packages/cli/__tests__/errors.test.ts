import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { messageOf, outputOf } from '../src/errors.ts';

describe('errors.ts', () => {
  it('reads the message of an error, and the text of anything else', () => {
    assert.equal(messageOf(new TypeError('no')), 'no');
    assert.equal(messageOf('no'), 'no');
    assert.equal(messageOf(undefined), 'undefined');
  });

  it('reads what a failed command printed, as text or as a buffer', () => {
    for (const encoding of ['utf8', 'buffer'] as const) {
      assert.throws(
        () => execFileSync('sh', ['-c', 'echo out; echo err >&2; exit 1'], { encoding, stdio: 'pipe' }),
        (err) => outputOf(err, 'stdout') === 'out\n' && outputOf(err, 'stderr') === 'err\n',
      );
    }
  });

  it('gives no output for an error that is not from a command', () => {
    for (const err of [new SyntaxError('no'), 'no', null, undefined]) assert.equal(outputOf(err, 'stderr'), '');
  });

  it('is the same file in native-core, which has its own copy', () => {
    const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', file), 'utf8');
    assert.equal(read('native-core/scripts/errors.ts'), read('cli/src/errors.ts'));
  });
});
