// The accessibility checks of a capture pass (src/native-a11y/story.ts) against a fake app: what they ask,
// and what they say when it does not answer. No simulator needed.

import assert from 'node:assert/strict';
import { before, describe, it, mock } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { Scope } from 'effect/Scope';
import { WebSocketConstructor } from 'effect/socket/Socket';
import * as TestClock from 'effect/testing/TestClock';

import type { Image } from '../src/native-a11y/measure.ts';
import { RESULT_EVENT } from '../src/native-a11y/probe.ts';
import { A11Y_OFF_REASON, nativeA11yRun, PROBE_MISSING_REASON } from '../src/native-a11y/story.ts';
import type { NativeA11yResults, NativeElement, Stretch } from '../src/native-a11y/types.ts';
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
  const withApp = <E>(
    answer: (n: number, request: Partial<Stretch>) => unknown,
    pass: Effect.Effect<void, E, WebSocketConstructor | Scope>,
  ) => {
    let n = 0;
    const socket = Object.assign(new EventTarget(), {
      readyState: 0,
      close() {},
      send(data: unknown) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const { requestId, ...request } = (JSON.parse(String(data)) as { args: [{ requestId: string } & Partial<Stretch>] }).args[0];
        const tree = answer(n++, request);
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
  const nextScreen = Effect.sync((): Image => assert.fail('no other screenshot is needed'));
  const options = { channel: 'http://127.0.0.1:1', platform: 'ios' as const, enabled: true };
  before(() => mock.method(console, 'warn', () => {}));

  it("checks each story, at the scale the app's root view gives the screenshot", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's', window: { width: 100, height: 100 } }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot, nextScreen });
        assert.deepEqual(r.results?.violations[0]?.nodes[0]?.rect, { x: 30, y: 30, width: 150, height: 150 });
        assert.deepEqual({ ...run.status(), ms: undefined }, { checked: true, stories: 1, ms: undefined });
      }),
    ));

  it('checks the elements that fit when another one of the story does not', () =>
    withApp(
      () => ({ ...tree([]), storyId: 's', window: { width: 100, height: 100 }, elements: [{ kind: 'text' }, unnamed] }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        const r = yield* run.check({ storyId: 's', screenshot, nextScreen });
        assert.equal(r.results?.violations[0]?.nodes.length, 1);
      }),
    ));

  it("finds an element below Android's status bar, which the app's coordinates leave out", () =>
    withApp(
      () => ({ ...tree([unnamed]), storyId: 's' }),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun({ ...options, scale: 2, top: 40 });
        const r = yield* run.check({ storyId: 's', screenshot, nextScreen });
        assert.deepEqual(r.results?.violations[0]?.nodes[0]?.rect, { x: 20, y: 60, width: 100, height: 100 });
      }),
    ));

  it('stops after two stories the app did not answer, and says how to add the probe', async () => {
    const asked: number[] = [];
    await withApp(
      (n) => void asked.push(n),
      Effect.gen(function* () {
        const run = yield* nativeA11yRun(options);
        for (const storyId of ['a', 'b', 'c'])
          assert.deepEqual(yield* waitFor(run.check({ storyId, screenshot, nextScreen })), { screenshot });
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
        assert.ok((yield* run.check({ storyId: 'a', screenshot, nextScreen })).results);
        assert.match((yield* waitFor(Effect.flip(run.check({ storyId: 'b', screenshot, nextScreen })))).message, /did not answer/);
        assert.match((yield* waitFor(Effect.flip(run.check({ storyId: 'c', screenshot, nextScreen })))).message, /another story/);
        assert.ok((yield* run.check({ storyId: 'd', screenshot, nextScreen })).results);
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
        result = yield* run.check({ storyId: 's', screenshot, nextScreen });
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
        const r = yield* run.check({ storyId: 'a', screenshot: fill(screen(), [20, 80, 30, 100], RED), nextScreen });
        assert.equal(r.screenshot.height, 116 * SCALE);
        assert.equal(r.results, undefined);
        assert.deepEqual(run.status(), { checked: false, reason: A11Y_OFF_REASON, stories: 0 });
      }),
    ));

  describe('a story that scrolls', () => {
    const WHITE: Rgb = [255, 255, 255];
    /** Of a story as high as `rows` points: each row has its own color, so that one that is missing or there twice shows. */
    const colorOf = (y: number): Rgb => [y % 200, Math.floor(y / 200) * 40, 90];
    /**
     * A screen of 20×300 pt with a bar of 20 pt at the top and at the bottom. The story is a header of
     * 10 pt and a list below, `content` high in a view of the height that it gets.
     */
    const phone = (content: (listHeight: number) => number, isFixed = false) => {
      const state = { height: 0, shift: 0 };
      const viewHeight = () => Math.max(260, state.height);
      const listHeight = () => (isFixed ? 100 : viewHeight() - 10);
      const show = (): Image => {
        const img = canvas(20, 300, WHITE);
        for (let y = 0; y < 300; y++) {
          const row = y - 20 - state.shift;
          if (row >= 0 && row < 10 + Math.min(listHeight(), content(listHeight()))) fill(img, [0, y, 20, y + 1], colorOf(row));
          if (y < 20 || y >= 280) fill(img, [0, y, 20, y + 1], [0, 0, 0]);
        }
        return img;
      };
      const answer = (_: number, request: Partial<Stretch>) => {
        Object.assign(state, request);
        const list = { height: listHeight(), content: content(listHeight()) };
        return { ...tree([unnamed]), storyId: 's', area: { x: 0, y: 20 + state.shift, width: 20, height: viewHeight() }, scroll: list };
      };
      return { state, show, answer };
    };
    const capture = async ({ show, answer }: ReturnType<typeof phone>) => {
      let screens = 0;
      let result: { screenshot: Image; results?: NativeA11yResults } | undefined;
      const next = Effect.sync(() => (screens++, show()));
      await withApp(
        answer,
        Effect.gen(function* () {
          const run = yield* nativeA11yRun({ ...options, scale: SCALE });
          const checking = yield* Effect.forkChild(run.check({ storyId: 's', screenshot: show(), nextScreen: next }));
          yield* TestClock.adjust('1 minute');
          result = yield* Fiber.join(checking);
        }),
      );
      const { width, height, data } = result!.screenshot;
      const colors = Array.from({ length: height / SCALE }, (_, y) => [...data.subarray(y * SCALE * width * 4, y * SCALE * width * 4 + 3)]);
      return { colors, screens, results: result!.results };
    };
    const storyRows = (height: number) => Array.from({ length: height }, (_, y) => colorOf(y));

    it('is one image of all its content, and the app is left as it was', async () => {
      const app = phone(() => 700);
      const { colors, screens, results } = await capture(app);
      assert.deepEqual(colors, storyRows(710));
      assert.equal(screens, 8, 'seven parts of 108 points, and the screen as it was');
      assert.deepEqual(app.state, { height: 0, shift: 0 });
      assert.deepEqual(results?.violations[0]?.nodes[0]?.rect, { x: 30, y: -30, width: 150, height: 150 });
    });

    it('waits for a list that renders more rows once it is higher', async () => {
      const { colors } = await capture(phone((height) => Math.min(700, height + 100)));
      assert.deepEqual(colors, storyRows(710));
    });

    it('ends at the limit when the list has no end', async () => {
      const { colors } = await capture(phone((height) => height + 1000));
      assert.equal(colors.length, Math.floor(20_000 / SCALE));
    });

    it('is as it is on the screen when it scrolls in a box of a fixed height, or not at all', async () => {
      for (const app of [phone(() => 700, true), phone(() => 100)]) {
        const { colors, screens } = await capture(app);
        assert.deepEqual(colors.slice(0, 110), storyRows(110));
        assert.equal(colors.length, 260 - 96);
        assert.equal(screens, 0);
        assert.deepEqual(app.state, { height: 0, shift: 0 });
      }
    });

    it('is as it is on the screen when it is always a little higher than the screen', async () => {
      const app = phone((height) => height + 20);
      const { colors, screens } = await capture(app);
      assert.deepEqual(colors, storyRows(260));
      assert.equal(screens, 0);
      assert.deepEqual(app.state, { height: 0, shift: 0 });
    });
  });
});
