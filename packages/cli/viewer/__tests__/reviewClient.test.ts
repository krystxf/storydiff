/* oxlint-disable typescript/no-unsafe-type-assertion */
// Following a review (src/features/review/api/reviewClient.ts): the page asks for the state and follows
// the events at the same time, and either can come first. Node has no EventSource, so the test plays it.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { startReview } from '../src/features/review/api/reviewClient.ts';
import { approveAll, initViewer, viewerStore } from '../src/stores/viewer.ts';

const { fetch, EventSource } = globalThis;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
/** A state of the server: each story approved is a change. */
const state = (approved: string[]): object => ({ revision: approved.length, approved, rejected: {}, changedSince: [], ended: null });

describe('following a review', () => {
  let answer: (status: number, body: object) => void;
  let sendState: (body: object) => void;
  let stop: () => void;
  beforeEach(() => {
    globalThis.fetch = () => new Promise((resolve) => (answer = (status, body) => resolve(Response.json(body, { status }))));
    globalThis.EventSource = class extends EventTarget {
      constructor() {
        super();
        sendState = (body) => void this.dispatchEvent(new MessageEvent('state', { data: JSON.stringify(body) }));
      }
      close(): void {}
    } as unknown as typeof EventSource;
    initViewer(
      {
        meta: {
          label: '',
          prLabel: '',
          prUrl: '',
          sha: '',
          generated: '',
          approvals: false,
          scale: 2,
          review: { api: '/api', token: 'token' },
        },
        totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
        styles: {},
        items: [],
      },
      { kind: 'none' },
      '',
    );
    stop = startReview();
  });
  afterEach(() => {
    stop();
    Object.assign(globalThis, { fetch, EventSource });
  });
  const error = (): string | undefined => viewerStore.get().review?.error;

  it('says why the state could not be loaded, until the events bring it', async () => {
    answer(500, { error: 'not readable' });
    await flush();
    assert.equal(error(), 'Could not load the review: not readable');
    sendState(state([]));
    assert.equal(error(), '');
  });

  it('does not report a failure that comes after the events brought the state', async () => {
    sendState(state([]));
    answer(500, { error: 'not readable' });
    await flush();
    assert.equal(error(), '');
  });

  it('keeps the state of the events when an older answer comes after it', async () => {
    sendState(state(['newer']));
    answer(200, state([]));
    await flush();
    assert.deepEqual([...viewerStore.get().viewed], ['newer']);
  });

  it('keeps the state that a decision brought when an older answer comes after it', async () => {
    const answerLoad = answer; // of the request made as the page opened
    approveAll();
    answer(200, state(['decided']));
    await flush();
    answerLoad(200, state([]));
    await flush();
    assert.deepEqual([...viewerStore.get().viewed], ['decided']);
  });

  it('keeps a newer state when the answer to an earlier decision comes after it', async () => {
    approveAll();
    const answerFirst = answer;
    approveAll();
    sendState(state(['one', 'two']));
    answerFirst(200, state(['one']));
    await flush();
    assert.deepEqual([...viewerStore.get().viewed], ['one', 'two']);
    answer(200, state(['one', 'two', 'three']));
    await flush();
    assert.deepEqual([...viewerStore.get().viewed], ['one', 'two', 'three'], 'the answer to the last one is news');
  });
});
