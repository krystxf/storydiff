// The accessibility checks of a capture pass (src/native-a11y/story.ts) against a fake app: what they ask,
// and what they say when it does not answer. No simulator needed.

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { Scope } from 'effect/Scope';
import { WebSocketConstructor } from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import { RESULT_EVENT } from '../src/native-a11y/probe.ts';
import { A11Y_OFF_REASON, nativeA11yRun, PROBE_MISSING_REASON } from '../src/native-a11y/story.ts';
import type { NativeElement } from '../src/native-a11y/types.ts';
import { canvas, SCALE, tree } from './native-a11y-helpers.ts';

describe('native-a11y: a capture pass', () => {
  const screenshot = canvas(100, 100, [255, 255, 255]);
  const unnamed: NativeElement = {
    id: 'u',
    hostType: 'RCTView',
    path: 'Story > RCTView',
    accessible: true,
    kind: 'touchable',
    name: '',
    frame: { x: 10, y: 10, width: 50, height: 50 },
  };
  /** A fake app: answers each request with the tree `answer` gives, or not at all. */
  const withApp = <E>(answer: (n: number) => unknown, pass: Effect.Effect<void, E, WebSocketConstructor | Scope>) => {
    let n = 0;
    const socket = Object.assign(new EventTarget(), {
      readyState: 0,
      close() {},
      send(data: unknown) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { requestId } = (JSON.parse(String(data)) as { args: [{ requestId: string }] }).args[0];
        const tree = answer(n++);
        const message = JSON.stringify({ type: RESULT_EVENT, args: [{ requestId, tree }] });
        if (tree) socket.dispatchEvent(new MessageEvent('message', { data: message }));
      },
    });
    const open = () => {
      queueMicrotask(() => socket.dispatchEvent(new Event('open')));
      return socket;
    };
    return pass.pipe(
      Effect.provideService(WebSocketConstructor, open),
      Effect.scoped,
      Effect.provide(TestClock.layer()),
      Effect.runPromise,
    );
  };
  /** What a check gives, once the app had the time to answer. */
  const waitFor = Effect.fnUntraced(function* <A, E, R>(check: Effect.Effect<A, E, R>) {
    const checking = yield* Effect.forkChild(check);
    yield* TestClock.adjust('5 seconds');
    return yield* Fiber.join(checking);
  });
  const options = { channel: 'http://127.0.0.1:1', platform: 'ios' as const, enabled: true };
  before(() => mock.method(console, 'warn', () => {}));

  it("checks each story, at the scale the app's root view gives the screenshot", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's', window: { width: 100, height: 100 } }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.deepEqual(r!.violations[0]?.nodes[0]?.rect, { x: 30, y: 30, width: 150, height: 150 });
        assert.deepEqual({ ...run.status(), ms: undefined }, { checked: true, stories: 1, ms: undefined });
      }),
    ));

  it('checks the elements that fit when another one of the story does not', () =>
    withApp(
      () => ({ ...tree([]), storyId: 's', window: { width: 100, height: 100 }, elements: [{ kind: 'text' }, unnamed] }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.equal(r?.violations[0]?.nodes.length, 1);
      }),
    ));

  it("finds an element below Android's status bar, which the app's coordinates leave out", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: 2, top: 40 });
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.deepEqual(r!.violations[0]?.nodes[0]?.rect, { x: 20, y: 60, width: 100, height: 100 });
      }),
    ));

  it('stops after two stories the app did not answer, and says how to add the probe', async () => {
    const asked: number[] = [];
    await withApp(
      (n) => void asked.push(n),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        for (const storyId of ['a', 'b', 'c']) assert.equal(yield* waitFor(run.check({ storyId, screenshot })), undefined);
        assert.deepEqual(run.status(), { checked: false, reason: PROBE_MISSING_REASON, stories: 0 });
      }),
    );
    assert.equal(asked.length, 2, 'no third wait');
  });

  it('skips a story the app answered for with another one, and goes on', () =>
    withApp(
      (n) => ({ ...tree([unnamed]), storyId: n < 2 ? 'old' : 'b' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: SCALE });
        assert.equal(yield* waitFor(run.check({ storyId: 'a', screenshot })), undefined);
        assert.ok(yield* run.check({ storyId: 'b', screenshot }));
        assert.equal(run.status().stories, 1);
      }),
    ));

  it('does nothing when turned off', () =>
    withApp(
      () => assert.fail('asked'),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, enabled: false });
        assert.equal(yield* run.check({ storyId: 'a', screenshot }), undefined);
        assert.deepEqual(run.status(), { checked: false, reason: A11Y_OFF_REASON, stories: 0 });
      }),
    ));
});
