import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { messageOf } from '../src/errors.ts';

describe('errors.ts', () => {
  it('reads the message of an error, and the text of anything else', () => {
    assert.equal(messageOf(new TypeError('no')), 'no');
    assert.equal(messageOf('no'), 'no');
    assert.equal(messageOf(undefined), 'undefined');
  });

  it('is the same file in native-core, which has its own copy', () => {
    const read = (file: string): string => fs.readFileSync(path.join(import.meta.dirname, '../..', file), 'utf8');
    assert.equal(read('native-core/scripts/errors.ts'), read('cli/src/errors.ts'));
  });
});
