import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { messageOf } from '../src/errors.ts';

describe('errors.ts', () => {
  it('reads the message of an error, and the text of anything else', () => {
    assert.equal(messageOf(new TypeError('no')), 'no');
    assert.equal(messageOf('no'), 'no');
    assert.equal(messageOf(undefined), 'undefined');
  });
});
