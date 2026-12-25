// The accessibility checks of a capture pass (src/native-a11y/story.ts) against a fake app: what they ask,
// and what they say when it does not answer. No simulator needed.

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

import type * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { Scope } from 'effect/Scope';
import { WebSocketConstructor } from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import type { Image } from '../src/native-a11y/measure.ts';
import { RESULT_EVENT } from '../src/native-a11y/probe.ts';
import { A11Y_OFF_REASON, nativeA11yRun, PROBE_MISSING_REASON } from '../src/native-a11y/story.ts';
import type { NativeA11yResults, NativeElement } from '../src/native-a11y/types.ts';
import { canvas, ids, SCALE, set, text, tree, type Rgb } from './native-a11y-helpers.ts';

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
  const waitFor = Effect.fnUntraced(function* <A, E, R>(check: Effect.Effect<A, E, R>, time: Duration.Input = '5 seconds') {
    const checking = yield* Effect.forkChild(check);
    yield* TestClock.adjust(time);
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
        assert.deepEqual(r.results?.violations[0]?.nodes[0]?.rect, { x: 30, y: 30, width: 150, height: 150 });
        assert.deepEqual({ ...run.status(), ms: undefined }, { checked: true, stories: 1, ms: undefined });
      }),
    ));

  it('checks the elements that fit when another one of the story does not', () =>
    withApp(
      () => ({ ...tree([]), storyId: 's', window: { width: 100, height: 100 }, elements: [{ kind: 'text' }, unnamed] }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.equal(r.results?.violations[0]?.nodes.length, 1);
      }),
    ));

  it("finds an element below Android's status bar, which the app's coordinates leave out", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: 2, top: 40 });
        const r = yield* run.check({ storyId: 's', screenshot });
        assert.deepEqual(r.results?.violations[0]?.nodes[0]?.rect, { x: 20, y: 60, width: 100, height: 100 });
      }),
    ));

  it('stops after two stories the app did not answer, and says how to add the probe', async () => {
    const asked: number[] = [];
    await withApp(
      (n) => void asked.push(n),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        for (const storyId of ['a', 'b', 'c']) assert.deepEqual(yield* waitFor(run.check({ storyId, screenshot })), { screenshot });
        assert.deepEqual(run.status(), { checked: false, reason: PROBE_MISSING_REASON, stories: 0 });
      }),
    );
    assert.equal(asked.length, 2, 'no third wait');
  });

  it('fails a story that the app does not answer for in time once it answered: the whole screen would show as a change', () =>
    withApp(
      (n) => n !== 1 && { ...tree([unnamed]), storyId: ['a', '', 'old', 'old'][n] ?? 'd' },
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: SCALE });
        assert.ok((yield* run.check({ storyId: 'a', screenshot })).results);
        assert.match(
          (yield* waitFor(Effect.flip(run.check({ storyId: 'b', screenshot })), '20 seconds')).message,
          /did not answer in 20 s/,
          'more time than before it answered',
        );
        assert.match((yield* waitFor(Effect.flip(run.check({ storyId: 'c', screenshot })))).message, /another story/);
        assert.ok((yield* run.check({ storyId: 'd', screenshot })).results);
        assert.equal(run.status().stories, 2);
      }),
    ));

  /** A screen of 100×200 pt whose safe area starts at 10 and ends at 190. */
  const area = { x: 0, y: 10, width: 100, height: 180 };
  const fill = (img: Image, [left, top, right, bottom]: [number, number, number, number], color: Rgb) => {
    for (let y = top * SCALE; y < bottom * SCALE; y++) for (let x = left * SCALE; x < right * SCALE; x++) set(img, x, y, color);
    return img;
  };
  const screen = () => {
    const img = canvas(100, 200, [255, 255, 255]);
    fill(img, [40, 2, 60, 8], [0, 0, 0]); // the clock
    fill(img, [40, 194, 60, 196], [0, 0, 0]); // the home indicator
    return fill(img, [0, 180, 7, 200], [0, 0, 0]); // a round corner
  };
  /** What a check makes of a screenshot of a story whose app answers with `answer`. */
  const checkScreen = async (screenshot: Image, answer: object, wanted: object = { scale: SCALE }) => {
    let result: { screenshot: Image; results?: NativeA11yResults } | undefined;
    await withApp(
      () => ({ ...tree([]), storyId: 's', area, ...answer }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, ...wanted });
        result = yield* run.check({ storyId: 's', screenshot });
      }),
    );
    return result!;
  };
  const RED: Rgb = [200, 0, 0];

  it('cuts the screenshot to what the story draws and a margin, and finds its elements there', async () => {
    const button = { ...unnamed, frame: { x: 20, y: 85, width: 50, height: 10 } };
    const r = await checkScreen(fill(screen(), [20, 80, 30, 100], RED), { elements: [button] });
    assert.deepEqual([r.screenshot.width, r.screenshot.height], [100 * SCALE, (38 + 20 + 58) * SCALE]);
    const at = (38 * SCALE * r.screenshot.width + 20 * SCALE) * 4;
    assert.deepEqual([...r.screenshot.data.subarray(at, at + 3)], RED, 'the story is right below the margin');
    assert.deepEqual(r.results?.violations[0]?.nodes[0]?.rect, { x: 60, y: 43 * SCALE, width: 150, height: 30 });
  });

  it('cuts at the same row when the story starts a little higher, so that the rest does not move in the diff', async () => {
    for (const top of [80, 79, 75]) {
      const r = await checkScreen(fill(screen(), [20, top, 30, 100], RED), {});
      assert.equal(r.screenshot.height, 116 * SCALE);
    }
  });

  it('still finds a text that cannot be seen in the part that is cut off', async () => {
    const hidden = text({ color: '#ffffff', frame: { x: 10, y: 150, width: 60, height: 20 } });
    const r = await checkScreen(fill(screen(), [20, 20, 30, 40], RED), { elements: [hidden] });
    assert.deepEqual(ids(r.results!.violations), ['native-text-contrast:1']);
    assert.ok(r.screenshot.height < 140 * SCALE);
  });

  it('does not cut the top of a story that starts close to it, nor anything into the bars of the system', async () => {
    const r = await checkScreen(fill(screen(), [20, 30, 30, 170], RED), {});
    assert.equal(r.screenshot.height, 180 * SCALE);
  });

  it('keeps the whole safe area of a story that draws nothing', async () => {
    assert.equal((await checkScreen(screen(), {})).screenshot.height, 180 * SCALE);
  });

  it('keeps the whole screen when the app does not say where the story is', async () => {
    const screenshot = screen();
    assert.equal((await checkScreen(screenshot, { area: undefined })).screenshot, screenshot);
  });

  it('keeps to whole pixels at a scale that is not a whole number', async () => {
    // 300×600 pixels: a dark story from row 30 to row 590, and white around it.
    const dark = fill(fill(canvas(100, 200, [255, 255, 255]), [0, 10, 100, 196], [0, 0, 0]), [20, 80, 30, 100], RED);
    const points = (pixels: number) => pixels / 2.625;
    const answer = { window: { width: points(300), height: points(570) }, area: { x: 0, y: 0, width: points(300), height: points(558) } };
    const r = await checkScreen(dark, answer, { top: 30 });
    const cut = Math.round(32 * 2.625);
    assert.equal(r.screenshot.height, 558 - cut - 2 * cut);
    assert.equal(r.screenshot.data.length, r.screenshot.width * r.screenshot.height * 4);
  });

  it('cuts the screenshot but checks nothing when turned off', () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 'a', area }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: SCALE, enabled: false });
        const r = yield* run.check({ storyId: 'a', screenshot: fill(screen(), [20, 80, 30, 100], RED) });
        assert.equal(r.screenshot.height, 116 * SCALE);
        assert.equal(r.results, undefined);
        assert.deepEqual(run.status(), { checked: false, reason: A11Y_OFF_REASON, stories: 0 });
      }),
    ));
});
