import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as TestClock from 'effect/testing/TestClock';

import { startProgress } from '../src/progress.ts';
import { runEffect } from './helpers.ts';

describe('the progress of a capture', () => {
  it('is one line in a terminal, which goes away', async () => {
    const written: string[] = [];
    const progress = await runEffect(startProgress(3, { isTTY: true, write: (text) => written.push(text) }));
    progress.step();
    progress.step();
    progress.clear();
    assert.deepEqual(written, ['\r  1/3 screenshots', '\r  2/3 screenshots', '\r\u001B[K']);
  });

  it('is a line now and then elsewhere, while there is something new to say', () => {
    const written: string[] = [];
    const capture = Effect.gen(function* () {
      const progress = yield* startProgress(2, { write: (text) => written.push(text) });
      progress.step();
      yield* TestClock.adjust('1 minute');
      assert.deepEqual(written, ['  1/2 screenshots\n']);
      progress.step();
      yield* TestClock.adjust('1 minute');
      assert.equal(written.length, 1, 'all done: the capture says so itself');
    });
    return runEffect(Effect.provide(capture, TestClock.layer()));
  });
});
