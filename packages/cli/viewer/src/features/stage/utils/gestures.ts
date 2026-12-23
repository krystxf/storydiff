// Drag to move, drag the divider to swipe, pinch or Ctrl-scroll to zoom (Safari pinches on a trackpad
// with gesture events of its own), scroll to move, double click or double tap to zoom, and the arrow
// keys to move a zoomed story that has the focus.
//
// A rendered story lives in an iframe, and an iframe takes the pointer events that land on it, so
// :hover works and text can be selected there, but the stage never sees a drag or a wheel that starts
// on the frame. The rule is simple: the stage moves when the pointer is outside a frame (the pane
// around the story, which is most of a zoomed-out stage), or at any point while the Space bar is held
// (the frames then let every event through).
//
// One pointer pans (or drags the divider); two pinch, zooming around their midpoint and panning with
// it; lifting one finger goes on as a pan with the other, from where it is, so nothing jumps.
// NOTE: imperative DOM listeners: a gesture is a little state machine over pointer events.

import { consumeKey } from '../../../lib/keyEvents.ts';
import { viewport } from '../../../stores/viewport.ts';

type Point = { x: number; y: number };
/** A pointer that is down: where it is, where and when it went down, and how far it has gone from there. */
type Pointer = Point & { start: Point; time: number; moved: number };
type Drag = { kind: 'pan'; offset: Point } | { kind: 'divider'; divider: HTMLElement } | null;
type Pinch = { distance: number; middle: Point } | null;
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
/** A tap is a touch that lifts this soon and this close to where it went down, with no other finger on the stage. */
const TAP_MS = 300;
const TAP_PX = 10;
/** The second tap of a double tap comes this soon after the first, and this close to it. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 24;
const PAN_KEYS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: 1, y: 0 },
  ArrowRight: { x: -1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
};

const getPaneBoxes = (stage: HTMLElement): DOMRect[] =>
  [...stage.querySelectorAll(':scope > .pane')].map((el) => el.getBoundingClientRect());
/** The pane under a point (a captured pointer's target is always the stage), else the first. */
const getPaneAt = (stage: HTMLElement, point: Point): DOMRect | undefined => {
  const boxes = getPaneBoxes(stage);
  return boxes.find((box) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom) ?? boxes[0];
};
const getRelative = (point: Point, box: DOMRect | undefined): Point => ({ x: point.x - (box?.left ?? 0), y: point.y - (box?.top ?? 0) });
const isOnDivider = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest('.divider');
/** The scrollbars handle their own pointer (components/Scrollbar.tsx). */
const isOnScrollbar = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest('.scrollbar');

/** Listen for the stage's gestures. `hasStory` says whether a story is open. Returns a function that stops. */
export const listenToGestures = (stage: HTMLElement, hasStory: () => boolean): (() => void) => {
  const pointers = new Map<number, Pointer>();
  let drag: Drag = null;
  let pinch: Pinch = null;
  let lastTap: (Point & { time: number }) | null = null;
  /** More than one pointer was down since the last time none was: a pinch, never a tap. */
  let wasMultiTouch = false;
  // NOTE: a touch double tap may be followed by a dblclick of its own.
  let lastToggle = 0;

  /** The distance and the middle of the two pointers that are down; null when it is not two. */
  const getTwoPointers = (): Pinch => {
    const [a, b] = pointers.values();
    if (!a || !b || pointers.size > 2) return null;
    return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };
  const startPan = (): void => {
    const [point] = pointers.values();
    if (!point) return;
    const at = viewport.getPosition();
    drag = { kind: 'pan', offset: { x: point.x - at.x, y: point.y - at.y } };
  };
  const endDrag = (): void => {
    if (drag?.kind === 'divider') drag.divider.classList.remove('dragging');
    stage.classList.remove('dragging');
    drag = null;
  };
  const toggleZoomAt = (point: Point): void => {
    lastToggle = performance.now();
    viewport.toggleZoomAt(getRelative(point, getPaneAt(stage, point)));
  };

  const handlePointerDown = (event: PointerEvent): void => {
    if (!hasStory() || event.button !== 0 || isOnScrollbar(event.target)) return;
    if (event.pointerType === 'touch') stage.classList.add('touching');
    const point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, { ...point, start: point, time: performance.now(), moved: 0 });
    stage.setPointerCapture(event.pointerId);
    if (pointers.size > 1) wasMultiTouch = true;
    if (pointers.size === 2) {
      endDrag();
      pinch = getTwoPointers();
      return;
    }
    if (pointers.size > 2) return;
    const divider = event.target instanceof Element ? event.target.closest<HTMLElement>('.divider') : null;
    if (divider) {
      drag = { kind: 'divider', divider };
      divider.classList.add('dragging');
    } else {
      startPan();
      stage.classList.add('dragging');
    }
  };

  const handlePointerMove = (event: PointerEvent): void => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    point.x = event.clientX;
    point.y = event.clientY;
    point.moved = Math.max(point.moved, Math.hypot(point.x - point.start.x, point.y - point.start.y));
    const now = getTwoPointers();
    if (pinch && now) {
      viewport.zoomTo(viewport.getZoom() * (now.distance / pinch.distance), getRelative(now.middle, getPaneAt(stage, now.middle)));
      // NOTE: the midpoint's own movement pans.
      viewport.panBy({ x: now.middle.x - pinch.middle.x, y: now.middle.y - pinch.middle.y });
      pinch = now;
      return;
    }
    if (drag?.kind === 'divider') {
      const box = getPaneBoxes(stage)[0];
      const canvas = viewport.getCanvas();
      viewport.setSplit((event.clientX - (box?.left ?? 0) - viewport.getPosition().x) / (canvas.w * viewport.getZoom()));
    } else if (drag?.kind === 'pan') {
      viewport.moveTo({ x: event.clientX - drag.offset.x, y: event.clientY - drag.offset.y });
    }
  };

  /** A touch that went down and up in place, quickly, alone: half of a double tap. */
  const isTap = (event: PointerEvent, was: Pointer | undefined): was is Pointer =>
    event.type === 'pointerup' &&
    event.pointerType === 'touch' &&
    !!was &&
    !wasMultiTouch &&
    was.moved < TAP_PX &&
    performance.now() - was.time < TAP_MS &&
    hasStory() &&
    !isOnDivider(event.target);

  const handlePointerEnd = (event: PointerEvent): void => {
    const was = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    // NOTE: a double tap, because touch screens send no dblclick.
    const tap = isTap(event, was) ? was : null;
    if (!pointers.size) {
      stage.classList.remove('touching');
      wasMultiTouch = false;
    }
    if (pinch) {
      // NOTE: go on as a pan with the finger that is left, or as a pinch with the two that are.
      pinch = getTwoPointers();
      if (pointers.size === 1) startPan();
      return;
    }
    endDrag();
    if (!tap) {
      if (event.pointerType === 'touch') lastTap = null;
      return;
    }
    const now = performance.now();
    const isDouble = !!lastTap && now - lastTap.time < DOUBLE_TAP_MS && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_TAP_PX;
    lastTap = isDouble ? null : { x: tap.x, y: tap.y, time: now };
    if (isDouble) toggleZoomAt({ x: event.clientX, y: event.clientY });
  };

  // NOTE: the wheel is the page's unless it zooms or moves the story: a story that fits, or one at its edge,
  // lets the page around it scroll (the report embedded in another page, a phone's list).
  const handleWheel = (event: WheelEvent): void => {
    if (!hasStory()) return;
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

  // NOTE: Safari pinches on a trackpad with gesture events of its own (the scale since the pinch began), not
  // with Ctrl and the wheel. iOS sends them for a pinch on the screen too, which the pointers already zoom.
  let gestureFrom: number | null = null;
  const handleGestureStart = (event: Event): void => {
    if (!hasStory() || pointers.size) return;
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

  const handleDoubleClick = (event: MouseEvent): void => {
    if (!hasStory() || isOnDivider(event.target) || isOnScrollbar(event.target) || performance.now() - lastToggle < 500) return;
    toggleZoomAt({ x: event.clientX, y: event.clientY });
  };

  // NOTE: the keyboard way to scroll a zoomed story: the arrows, with the stage focused. A story that fits
  // does not move, and the arrows go on to the page (the next and previous story).
  const handleKeyDown = (event: KeyboardEvent): void => {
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

  const handleAnyPointer = (event: PointerEvent): void => viewport.notePointer(event.pointerType);

  const listening = new AbortController();
  const { signal } = listening;
  stage.addEventListener('pointerdown', handlePointerDown, { signal });
  stage.addEventListener('pointermove', handlePointerMove, { signal });
  stage.addEventListener('pointerup', handlePointerEnd, { signal });
  stage.addEventListener('pointercancel', handlePointerEnd, { signal });
  stage.addEventListener('dblclick', handleDoubleClick, { signal });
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
