// What is under a point of the stage: the pane, the swipe's divider, a scrollbar.

import type { Point } from '../../../lib/zoom.ts';

export const getPaneBoxes = (stage: HTMLElement): DOMRect[] =>
  [...stage.querySelectorAll(':scope > .pane')].map((el) => el.getBoundingClientRect());
/** The pane under a point (a captured pointer's target is always the stage), else the first. */
export const getPaneAt = (stage: HTMLElement, point: Point): DOMRect | undefined => {
  const boxes = getPaneBoxes(stage);
  return boxes.find((box) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom) ?? boxes[0];
};
export const getRelative = (point: Point, box: DOMRect | undefined): Point => ({
  x: point.x - (box?.left ?? 0),
  y: point.y - (box?.top ?? 0),
});
export const isOnDivider = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest('.divider');
/** The scrollbars handle their own pointer (components/Scrollbar.tsx). */
export const isOnScrollbar = (target: EventTarget | null): boolean => target instanceof Element && !!target.closest('.scrollbar');
