import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { startProgress } from '../src/progress.ts';

describe('the progress of a capture', () => {
  it('is one line in a terminal, which goes away', () => {
    const written: string[] = [];
    const progress = startProgress(3, { isTTY: true, write: (text) => written.push(text) });
    progress.step();
    progress.step();
    progress.clear();
    assert.deepEqual(written, ['\r  1/3 screenshots', '\r  2/3 screenshots', '\r\u001B[K']);
  });

  it('is a line now and then elsewhere, while there is something new to say', async () => {
    const written: string[] = [];
    const progress = startProgress(2, { write: (text) => written.push(text) }, 20);
    progress.step();
    await sleep(150);
    assert.deepEqual(written, ['  1/2 screenshots\n']);
    progress.step();
    await sleep(60);
    assert.equal(written.length, 1, 'all done: the capture says so itself');
  });
});
