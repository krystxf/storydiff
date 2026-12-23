/* oxlint-disable typescript/no-unsafe-type-assertion */
// The stage's touch gestures, driven with pointer events on a stand-in for the stage: which touches
// make a double tap (that zooms) and which do not (pans, pinches, three fingers).

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { listenToGestures } from '../src/features/stage/utils/gestures.ts';
import { viewport } from '../src/stores/viewport.ts';

// NOTE: gestures.ts tells elements apart with instanceof Element (when an event comes); Node has no DOM.
(globalThis as { Element?: unknown }).Element ??= class {};

const BOX = { left: 0, top: 0, right: 1000, bottom: 600, width: 1000, height: 600 };

/** The stage with one pane, as much of it as the gestures and the viewport use. */
class FakeStage extends EventTarget {
  readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    toggle: (name: string, isOn: unknown) => (isOn ? this.classes.add(name) : this.classes.delete(name)),
    contains: (name: string) => this.classes.has(name),
  };
  readonly ownerDocument = new EventTarget();
  readonly pane = { clientWidth: BOX.width, clientHeight: BOX.height, getBoundingClientRect: () => BOX, querySelector: () => null };
  querySelectorAll(selector: string): unknown[] {
    return selector === ':scope > .pane' ? [this.pane] : [];
  }
  querySelector(): null {
    return null;
  }
  setPointerCapture(): void {}
}

type Touch = { id: number; x: number; y: number };

describe('stage gestures', () => {
  let stage: FakeStage;
  let stop: () => void;
  let clock: number;
  let toggles: ReturnType<typeof mock.method>;

  const send = (type: string, { id, x, y }: Touch): void => {
    const event = Object.assign(new Event(type), { pointerId: id, pointerType: 'touch', button: 0, clientX: x, clientY: y });
    stage.dispatchEvent(event);
  };
  const wait = (ms: number): void => {
    clock += ms;
  };
  /** A finger down, along a path, and up, `ms` later. */
  const stroke = (id: number, path: readonly [[number, number], ...[number, number][]], ms = 50): void => {
    const [[x0, y0], ...rest] = path;
    send('pointerdown', { id, x: x0, y: y0 });
    rest.forEach(([x, y]) => {
      wait(ms / Math.max(rest.length, 1));
      send('pointermove', { id, x, y });
    });
    if (!rest.length) wait(ms);
    const [x, y] = rest.at(-1) ?? [x0, y0];
    send('pointerup', { id, x, y });
  };
  const tap = (x: number, y: number, id = 1): void => stroke(id, [[x, y]]);

  beforeEach(() => {
    clock = 1000;
    mock.method(performance, 'now', () => clock);
    stage = new FakeStage();
    // NOTE: the one cast: the stand-in has only the part of an element that is used.
    const element = stage as unknown as HTMLElement;
    viewport.setStage(element, { isSide: false });
    viewport.setCanvas({ w: 400, h: 300 });
    toggles = mock.method(viewport, 'toggleZoomAt', () => {});
    stop = listenToGestures(element, () => true);
  });
  afterEach(() => {
    stop();
    mock.restoreAll();
  });

  it('zooms on a double tap', () => {
    tap(100, 100);
    wait(120);
    tap(103, 102);
    assert.equal(toggles.mock.callCount(), 1);
  });

  it('takes two taps far apart, or slow, for two single taps', () => {
    tap(100, 100);
    wait(120);
    tap(300, 100);
    wait(400);
    tap(302, 100);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count two quick pans that end near the same spot', () => {
    stroke(1, [
      [100, 100],
      [160, 100],
      [200, 100],
    ]);
    wait(80);
    stroke(2, [
      [150, 100],
      [180, 100],
      [201, 100],
    ]);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count a pan that comes back to where it started', () => {
    stroke(1, [
      [100, 100],
      [180, 100],
      [100, 100],
    ]);
    wait(80);
    tap(100, 100);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count a long press', () => {
    stroke(1, [[100, 100]], 600);
    wait(50);
    tap(100, 100);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count a pinch followed by a tap', () => {
    send('pointerdown', { id: 1, x: 170, y: 300 });
    send('pointerdown', { id: 2, x: 220, y: 300 });
    wait(30);
    send('pointermove', { id: 1, x: 150, y: 300 });
    send('pointermove', { id: 2, x: 240, y: 300 });
    send('pointerup', { id: 1, x: 150, y: 300 });
    wait(20);
    send('pointerup', { id: 2, x: 240, y: 300 });
    wait(80);
    tap(240, 300, 3);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count two fingers set down and lifted in place', () => {
    send('pointerdown', { id: 1, x: 170, y: 300 });
    send('pointerdown', { id: 2, x: 220, y: 300 });
    wait(40);
    send('pointerup', { id: 1, x: 170, y: 300 });
    send('pointerup', { id: 2, x: 220, y: 300 });
    wait(80);
    tap(220, 300, 3);
    assert.equal(toggles.mock.callCount(), 0);
  });

  it('does not count three fingers', () => {
    // NOTE: close together, as fingers are: each is within a double tap's reach of the others.
    send('pointerdown', { id: 1, x: 100, y: 300 });
    send('pointerdown', { id: 2, x: 115, y: 300 });
    send('pointerdown', { id: 3, x: 130, y: 300 });
    wait(40);
    send('pointerup', { id: 1, x: 100, y: 300 });
    send('pointerup', { id: 2, x: 115, y: 300 });
    send('pointerup', { id: 3, x: 130, y: 300 });
    assert.equal(toggles.mock.callCount(), 0);
    assert.equal(stage.classes.has('touching'), false);
  });

  it('does not zoom while a third finger is down', () => {
    viewport.showActualSize();
    send('pointerdown', { id: 1, x: 170, y: 300 });
    send('pointerdown', { id: 2, x: 220, y: 300 });
    send('pointerdown', { id: 3, x: 500, y: 300 });
    send('pointermove', { id: 1, x: 100, y: 300 });
    assert.equal(viewport.getZoom(), 1);
    for (const id of [1, 2, 3]) send('pointerup', { id, x: 170, y: 300 });
  });

  it('counts a double tap right after a pinch has ended', () => {
    send('pointerdown', { id: 1, x: 170, y: 300 });
    send('pointerdown', { id: 2, x: 220, y: 300 });
    send('pointerup', { id: 1, x: 170, y: 300 });
    send('pointerup', { id: 2, x: 220, y: 300 });
    wait(50);
    tap(400, 300, 3);
    wait(100);
    tap(401, 300, 4);
    assert.equal(toggles.mock.callCount(), 1);
  });

  it("zooms with Safari's pinch on a trackpad, and leaves a pinch on the screen to the pointers", () => {
    viewport.showActualSize();
    const gesture = (type: string, scale: number): Event => {
      const event = Object.assign(new Event(type, { cancelable: true }), { scale, clientX: 200, clientY: 150 });
      stage.dispatchEvent(event);
      return event;
    };
    assert.equal(gesture('gesturestart', 1).defaultPrevented, true); // not the page's zoom
    gesture('gesturechange', 1.5);
    gesture('gesturechange', 2);
    gesture('gestureend', 2);
    assert.equal(viewport.getZoom(), 2);
    // iOS sends gesture events for two fingers on the screen as well.
    send('pointerdown', { id: 1, x: 170, y: 300 });
    send('pointerdown', { id: 2, x: 220, y: 300 });
    gesture('gesturestart', 1);
    gesture('gesturechange', 0.5);
    assert.equal(viewport.getZoom(), 2);
    send('pointerup', { id: 1, x: 170, y: 300 });
    send('pointerup', { id: 2, x: 220, y: 300 });
  });
});
