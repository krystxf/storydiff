/* oxlint-disable typescript/no-unsafe-type-assertion */
// Following a review (src/features/review/api/reviewClient.ts): the page asks for the state and follows
// the events at the same time, and either can come first. Node has no EventSource, so the test plays it.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as TestClock from 'effect/testing/TestClock';

import type { ReviewState } from '../../src/report-data.ts';
import { followReview, startReview } from '../src/features/review/api/reviewClient.ts';
import { initViewer } from '../src/stores/report.ts';
import { applyReview } from '../src/stores/review.ts';
import { approveAll } from '../src/stores/reviewDialogs.ts';
import { viewerStore } from '../src/stores/viewer.ts';

const { fetch, EventSource } = globalThis;
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
/** A state of the server: each story approved is a change. */
const state = (approved: string[]): ReviewState => ({
  revision: approved.length,
  approved,
  rejected: {},
  changedSince: [],
  total: 1,
  remaining: 1,
  ended: null,
});

const openReview = (): void =>
  initViewer(
    {
      meta: {
        label: '',
        prLabel: '',
        prUrl: '',
        sha: '',
        generated: '',
        review: { api: '/api', token: 'token' },
      },
      totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
      styles: {},
      items: [],
    },
    { kind: 'none' },
    '',
  );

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
    openReview();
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

describe('events that stop', () => {
  let failing = 0; // how many requests fail from now on
  let sources: EventTarget[] = [];
  beforeEach(() => {
    failing = 0;
    sources = [];
    globalThis.fetch = () => (failing-- > 0 ? Promise.reject(new TypeError('gone')) : Promise.resolve(Response.json(state([]))));
    globalThis.EventSource = class extends EventTarget {
      constructor() {
        super();
        sources.push(this);
      }
      close(): void {}
    } as unknown as typeof EventSource;
    openReview();
  });
  afterEach(() => void Object.assign(globalThis, { fetch, EventSource }));

  it('are followed again, later each time, until the command does not answer for a while either', async () => {
    await Effect.gen(function* () {
      const following = yield* Effect.forkChild(followReview('/api'));
      /** The events stop. How long the page waits before it follows them again, in seconds. */
      const waited = Effect.gen(function* () {
        const { length } = sources;
        sources.at(-1)!.dispatchEvent(new Event('error'));
        yield* Effect.promise(flush);
        for (let half = 1; ; half++) {
          yield* TestClock.adjust('500 millis');
          if (sources.length > length) return half / 2;
        }
      });
      yield* Effect.yieldNow;
      assert.deepEqual(yield* Effect.all([waited, waited, waited, waited, waited]), [0.5, 1, 2, 5, 5]);
      sources.at(-1)!.dispatchEvent(new Event('open'));
      assert.equal(yield* waited, 0.5, 'after they came again');
      assert.equal(viewerStore.get().review?.ended, null);

      /** The events stop, and so many requests fail. The page asks for 3 seconds before it gives up. */
      const fail = Effect.fnUntraced(function* (times: number) {
        failing = times;
        sources.at(-1)!.dispatchEvent(new Event('error'));
        for (let n = 0; n < 3; n++) {
          yield* Effect.promise(flush);
          assert.equal(viewerStore.get().review?.ended, null);
          yield* TestClock.adjust('1 second');
        }
        yield* Effect.promise(flush);
      });
      const { length } = sources;
      yield* fail(3);
      yield* TestClock.adjust('5 seconds');
      assert.equal(sources.length, length + 1, 'the fourth is answered');

      yield* fail(4);
      yield* Fiber.join(following);
      assert.equal(viewerStore.get().review?.ended, 'stopped');
      assert.equal(viewerStore.get().review?.error, '');
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  });

  it('leave a review as it ended while the page was asking again', async () => {
    await Effect.gen(function* () {
      const following = yield* Effect.forkChild(followReview('/api'));
      yield* Effect.promise(flush);
      failing = 9;
      sources.at(-1)!.dispatchEvent(new Event('error'));
      yield* Effect.promise(flush);
      applyReview({ ended: 'submitted', error: '' }); // the answer to Submit
      yield* TestClock.adjust('1 second');
      yield* Fiber.join(following);
      assert.equal(viewerStore.get().review?.ended, 'submitted');
      assert.equal(viewerStore.get().review?.error, '');
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  });
});
