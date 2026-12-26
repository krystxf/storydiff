// The stage's elements, as the viewport (stores/viewport.ts) measures and paints them: the panes, the
// canvas in each with the story's layers, the scrollbars over them and the swipe's divider.

import { getPad, getScrollGeometry, getThumb, type Axis, type Fit, type Point, type ScrollGeometry, type Size } from './zoom.ts';

const AXES = ['x', 'y'] as const satisfies readonly Axis[];

/** The page in a frame; null when it cannot be read. */
export const getFrameDocument = (frame: HTMLIFrameElement): Document | null => {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
};

const getPanes = (stage: HTMLElement): HTMLElement[] => [...stage.querySelectorAll<HTMLElement>(':scope > .pane')];

/** The first pane with the canvas in it (every pane has the same size), or null when no story is open. */
export const measureFit = (stage: HTMLElement, canvas: Size): Fit | null => {
  const pane = getPanes(stage)[0];
  return pane ? { pane: { w: pane.clientWidth, h: pane.clientHeight }, canvas } : null;
};

export const measurePane = (pane: HTMLElement, { axis, canvas, zoom }: { axis: Axis; canvas: Size; zoom: number }): ScrollGeometry =>
  getScrollGeometry({
    room: axis === 'x' ? pane.clientWidth : pane.clientHeight,
    canvasSize: axis === 'x' ? canvas.w : canvas.h,
    zoom,
    pad: getPad(pane.clientWidth),
  });

/** Give the canvases their size; side by side, wide stories stack one above the other. */
export const sizeCanvases = (stage: HTMLElement, { size, isSideBySide }: { size: Size; isSideBySide: boolean }): void => {
  stage.querySelectorAll<HTMLElement>('.canvas').forEach((el) => {
    el.style.width = `${size.w}px`;
    el.style.height = `${size.h}px`;
  });
  stage.classList.toggle('stacked', isSideBySide && size.w > size.h * 2);
};

/** Move and scale the canvases, with the story's layers in them. */
export const paintCanvases = (stage: HTMLElement, { at, zoom, isPannable }: { at: Point; zoom: number; isPannable: boolean }): void => {
  stage.classList.toggle('pannable', isPannable);
  stage.querySelectorAll<HTMLElement>('.canvas').forEach((el) => {
    // NOTE: on whole pixels; a story on a half pixel gets blurred edges.
    el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) scale(${zoom})`;
    el.style.setProperty('--zoom', String(zoom));
  });
  stage.classList.toggle('crisp', zoom >= 3);
};

/** The zoom, into the rendered snapshots' frames: what is drawn there at a constant width on screen (the
 *  accessibility outlines, features/a11y/utils/outlines.ts) divides by it. A live story's frame is another
 *  origin, out of reach. */
export const paintFrameZoom = (stage: HTMLElement, zoom: number): void => {
  stage.querySelectorAll<HTMLIFrameElement>('.canvas iframe:not(.live)').forEach((frame) => {
    frame.contentDocument?.documentElement?.style.setProperty('--storydiff-zoom', String(zoom));
  });
};

// NOTE: drawn over each pane while the story is zoomed in beyond the pane on an axis. The story still moves
// by its transform; the thumb stands for where it is within the range the clamp allows.
export const paintScrollbars = (stage: HTMLElement, { at, zoom, canvas }: { at: Point; zoom: number; canvas: Size }): void => {
  getPanes(stage).forEach((pane) =>
    AXES.forEach((axis) => {
      const bar = pane.querySelector<HTMLElement>(`:scope > .scrollbar.${axis}`);
      const thumb = bar?.firstElementChild;
      if (!bar || !(thumb instanceof HTMLElement)) return;
      const geometry = measurePane(pane, { axis, canvas, zoom });
      bar.hidden = geometry.range <= 0.5;
      if (bar.hidden) return;
      const { length, offset } = getThumb(geometry, { track: axis === 'x' ? bar.clientWidth : bar.clientHeight, at: at[axis] });
      thumb.style[axis === 'x' ? 'width' : 'height'] = `${length}px`;
      thumb.style.transform = axis === 'x' ? `translateX(${offset}px)` : `translateY(${offset}px)`;
    }),
  );
};

type Swipe = { at: Point; zoom: number; canvas: Size; split: number };

/** The swipe's divider, at `split` of the canvas: the new version, and with it the overlays, shows from there on. */
export const paintSwipe = (stage: HTMLElement, { at, zoom, canvas, split }: Swipe): void => {
  const divider = stage.querySelector<HTMLElement>('.divider');
  if (divider) {
    divider.style.left = `${at.x + split * canvas.w * zoom}px`;
    divider.setAttribute('aria-valuenow', String(Math.round(split * 100)));
  }
  stage.querySelectorAll<HTMLElement>('.layer-after, .layer-diff, .layer-alt, .layer-focus, .a11y-boxes').forEach((el) => {
    // NOTE: a live story's frame starts to the left of the canvas.
    el.style.clipPath = divider ? `inset(0 0 0 ${split * canvas.w - el.offsetLeft}px)` : '';
  });
};
