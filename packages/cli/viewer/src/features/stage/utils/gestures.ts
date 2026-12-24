// Drag to move, drag the divider to swipe, pinch or Ctrl-scroll to zoom (Safari pinches on a trackpad
// with gesture events of its own), scroll to move, double click or double tap to zoom, and the arrow
// keys to move a zoomed story that has the focus.
//
// A rendered story lives in an iframe, and an iframe takes the pointer events that land on it, so
// :hover works and text can be selected there, but the stage never sees a drag or a wheel that starts
// on the frame. The rule is simple: the stage moves when the pointer is outside a frame (the pane
// around the story, which is most of a zoomed-out stage), or at any point while the Space bar is held
// (the frames then let every event through).
// NOTE: imperative DOM listeners. The pointers (pan, divider, pinch, taps) are pointerGestures.ts.

import { consumeKey } from '../../../lib/keyEvents.ts';
import type { Point } from '../../../lib/zoom.ts';
import { viewport } from '../../../stores/viewport.ts';
import { getPaneAt, getPaneBoxes, getRelative } from './hitTest.ts';
import { createPointerGestures } from './pointerGestures.ts';

/** Safari's GestureEvent, which the DOM's types do not have. */
type SafariGestureEvent = Event & { scale: number; clientX: number; clientY: number };
declare global {
  interface HTMLElementEventMap {
    gesturestart: SafariGestureEvent;
    gesturechange: SafariGestureEvent;
    gestureend: SafariGestureEvent;
  }
}

/** Px a press of an arrow key moves a zoomed story; with Shift, most of a pane. */
const KEY_STEP = 40;
const PAGE_SHARE = 0.9;
const PAN_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: 1, y: 0 },
  ArrowRight: { x: -1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
};

// NOTE: the wheel is the page's unless it zooms or moves the story: a story that fits, or one at its edge,
// lets the page around it scroll (the report embedded in another page, a phone's list).
const zoomOrMoveByWheel = (stage: HTMLElement, event: WheelEvent): void => {
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    const pane = event.target instanceof Element ? event.target.closest('.pane') : null;
    const box = pane?.getBoundingClientRect() ?? getPaneBoxes(stage)[0];
    viewport.zoomTo(viewport.getZoom() * Math.exp(-event.deltaY * 0.01), getRelative({ x: event.clientX, y: event.clientY }, box));
  } else if (viewport.isPannable()) {
    const from = viewport.getPosition();
    viewport.panBy({ x: -event.deltaX, y: -event.deltaY });
    const to = viewport.getPosition();
    if (to.x !== from.x || to.y !== from.y) event.preventDefault();
  }
};

// NOTE: the keyboard way to scroll a zoomed story: the arrows, with the stage focused. A story that fits
// does not move, and the arrows go on to the page (the next and previous story).
const moveByKey = (stage: HTMLElement, event: KeyboardEvent): void => {
  const direction = PAN_KEYS[event.key];
  if (event.target !== stage || !direction || event.altKey || event.ctrlKey || event.metaKey) return;
  const pane = stage.querySelector<HTMLElement>(':scope > .pane');
  // NOTE: only along an axis the story can move on; the other arrows go on to the page.
  if (!pane || viewport.getGeometry(pane, direction.x ? 'x' : 'y').range <= 0.5) return;
  const box = pane.getBoundingClientRect();
  const step = {
    x: event.shiftKey ? (box?.width ?? 0) * PAGE_SHARE : KEY_STEP,
    y: event.shiftKey ? (box?.height ?? 0) * PAGE_SHARE : KEY_STEP,
  };
  event.preventDefault();
  consumeKey(event);
  viewport.panBy({ x: direction.x * step.x, y: direction.y * step.y });
};

/** Listen for the stage's gestures. `hasStory` says whether a story is open. Returns a function that stops. */
export const listenToGestures = (stage: HTMLElement, hasStory: () => boolean): (() => void) => {
  const pointers = createPointerGestures(stage, hasStory);

  // NOTE: Safari pinches on a trackpad with gesture events of its own (the scale since the pinch began), not
  // with Ctrl and the wheel. iOS sends them for a pinch on the screen too, which the pointers already zoom.
  let gestureFrom: number | null = null;
  const handleGestureStart = (event: Event): void => {
    if (!hasStory() || pointers.hasPointers()) return;
    event.preventDefault();
    gestureFrom = viewport.getZoom();
  };
  const handleGestureChange = (event: SafariGestureEvent): void => {
    if (gestureFrom == null) return;
    event.preventDefault();
    const { scale, clientX, clientY } = event;
    const point = { x: clientX, y: clientY };
    viewport.zoomTo(gestureFrom * scale, getRelative(point, getPaneAt(stage, point)));
  };
  const handleGestureEnd = (event: Event): void => {
    if (gestureFrom == null) return;
    event.preventDefault();
    gestureFrom = null;
  };

  const handleWheel = (event: WheelEvent): void => {
    if (hasStory()) zoomOrMoveByWheel(stage, event);
  };
  const handleKeyDown = (event: KeyboardEvent): void => moveByKey(stage, event);
  const handleAnyPointer = (event: PointerEvent): void => viewport.notePointer(event.pointerType);

  const listening = new AbortController();
  const { signal } = listening;
  stage.addEventListener('pointerdown', pointers.handlePointerDown, { signal });
  stage.addEventListener('pointermove', pointers.handlePointerMove, { signal });
  stage.addEventListener('pointerup', pointers.handlePointerEnd, { signal });
  stage.addEventListener('pointercancel', pointers.handlePointerEnd, { signal });
  stage.addEventListener('dblclick', pointers.handleDoubleClick, { signal });
  stage.addEventListener('keydown', handleKeyDown, { signal });
  stage.addEventListener('gesturestart', handleGestureStart, { signal });
  stage.addEventListener('gesturechange', handleGestureChange, { signal });
  stage.addEventListener('gestureend', handleGestureEnd, { signal });
  stage.addEventListener('wheel', handleWheel, { signal, passive: false });
  // NOTE: on the whole page, before anything handles it: which pointer is in use.
  const doc = stage.ownerDocument;
  doc.addEventListener('pointerdown', handleAnyPointer, { signal, capture: true });
  doc.addEventListener('pointermove', handleAnyPointer, { signal, capture: true });
  return () => listening.abort();
};
