// The pointers on the stage: one pans (or drags the divider); two pinch, zooming around their midpoint
// and panning with it; lifting one finger goes on as a pan with the other, from where it is, so nothing
// jumps. A double tap zooms, as a double click does.
// NOTE: a gesture is a little state machine over pointer events.

import type { Point } from '../../../lib/zoom.ts';
import { viewport } from '../../../stores/viewport.ts';
import { getPaneAt, getPaneBoxes, getRelative, isOnDivider, isOnScrollbar } from './hitTest.ts';

/** A pointer that is down: where it is, where and when it went down, and how far it has gone from there. */
type Pointer = Point & { start: Point; time: number; moved: number };
type Drag = { kind: 'pan'; offset: Point } | { kind: 'divider'; divider: HTMLElement } | null;
type Pinch = { distance: number; middle: Point };

/** A tap is a touch that lifts this soon and this close to where it went down, with no other finger on the stage. */
const TAP_MS = 300;
const TAP_PX = 10;
/** The second tap of a double tap comes this soon after the first, and this close to it. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 24;

/** The distance and the middle of the two pointers that are down; null when it is not two. */
const getTwoPointers = (pointers: ReadonlyMap<number, Pointer>): Pinch | null => {
  const [a, b] = pointers.values();
  if (!a || !b || pointers.size > 2) return null;
  return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
};

/** A touch that went down and up in place, quickly: half of a double tap. */
const isTap = (event: PointerEvent, was: Pointer | undefined): was is Pointer =>
  event.type === 'pointerup' &&
  event.pointerType === 'touch' &&
  !!was &&
  was.moved < TAP_PX &&
  performance.now() - was.time < TAP_MS &&
  !isOnDivider(event.target);

const followPinch = (stage: HTMLElement, { from, to }: { from: Pinch; to: Pinch }): void => {
  viewport.zoomTo(viewport.getZoom() * (to.distance / from.distance), getRelative(to.middle, getPaneAt(stage, to.middle)));
  // NOTE: the midpoint's own movement pans.
  viewport.panBy({ x: to.middle.x - from.middle.x, y: to.middle.y - from.middle.y });
};
const followDivider = (stage: HTMLElement, clientX: number): void => {
  const box = getPaneBoxes(stage)[0];
  const canvas = viewport.getCanvas();
  viewport.setSplit((clientX - (box?.left ?? 0) - viewport.getPosition().x) / (canvas.w * viewport.getZoom()));
};

/** The stage's handlers for the pointers and the double click, and whether a pointer is down. */
export const createPointerGestures = (stage: HTMLElement, hasStory: () => boolean) => {
  const pointers = new Map<number, Pointer>();
  let drag: Drag = null;
  let pinch: Pinch | null = null;
  let lastTap: (Point & { time: number }) | null = null;
  /** More than one pointer was down since the last time none was: a pinch, never a tap. */
  let wasMultiTouch = false;
  // NOTE: a touch double tap may be followed by a dblclick of its own.
  let lastToggle = 0;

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
      pinch = getTwoPointers(pointers);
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
    const now = getTwoPointers(pointers);
    if (pinch && now) {
      followPinch(stage, { from: pinch, to: now });
      pinch = now;
    } else if (drag?.kind === 'divider') followDivider(stage, event.clientX);
    else if (drag?.kind === 'pan') viewport.moveTo({ x: event.clientX - drag.offset.x, y: event.clientY - drag.offset.y });
  };

  const handlePointerEnd = (event: PointerEvent): void => {
    const was = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    // NOTE: a double tap, because touch screens send no dblclick.
    const tap = !wasMultiTouch && hasStory() && isTap(event, was) ? was : null;
    if (!pointers.size) {
      stage.classList.remove('touching');
      wasMultiTouch = false;
    }
    if (pinch) {
      // NOTE: go on as a pan with the finger that is left, or as a pinch with the two that are.
      pinch = getTwoPointers(pointers);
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

  const handleDoubleClick = (event: MouseEvent): void => {
    if (!hasStory() || isOnDivider(event.target) || isOnScrollbar(event.target) || performance.now() - lastToggle < 500) return;
    toggleZoomAt({ x: event.clientX, y: event.clientY });
  };

  return { handlePointerDown, handlePointerMove, handlePointerEnd, handleDoubleClick, hasPointers: (): boolean => pointers.size > 0 };
};
