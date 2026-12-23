// The stage's view: zoom, position and the swipe's split, applied straight to the DOM. A story moves
// on every pointer move, so the view lives outside React: the stage registers its element here, and
// the toolbar reads the zoom label through subscribe and getSnapshot (useSyncExternalStore).
// NOTE: imperative on purpose; rendering through React on every pointer move would drop frames.
//
// No free roaming: along each axis where the story fits in the pane it stays centred; where it is
// larger (zoomed in), it moves only as far as its edge plus the margin a fitted story keeps
// (lib/zoom.ts).

import { shallow } from 'zustand/vanilla/shallow';

import { measureFit, measurePane, paintCanvases, paintFrameZoom, paintScrollbars, paintSwipe, sizeCanvases } from '../lib/stageDom.ts';
import {
  EPS,
  MAX_ZOOM,
  clampAxis,
  formatZoom,
  getFitZoom,
  getMinZoom,
  getNextStop,
  getPad,
  isFitOffered,
  zoomAround,
  type Axis,
  type Fit,
  type Point,
  type ScrollGeometry,
  type Size,
} from '../lib/zoom.ts';

type ZoomView = { label: string; canZoomIn: boolean; canZoomOut: boolean; isFitOffered: boolean };

const createViewport = () => {
  let zoom = 1;
  let at: Point = { x: 0, y: 0 };
  /** Follow the base view when the window changes. */
  let isFollowingBase = true;
  /** The zoom is the Fit stop (or a story opened at it): it goes to Fit when the pane gets too small. */
  let isAtFit = false;
  let split = 0.5;
  let isPannable = false;
  let canvas: Size = { w: 1, h: 1 };
  let stage: HTMLElement | null = null;
  /** Side by side: wide stories stack one above the other. */
  let isSideBySide = false;
  let view: ZoomView = { label: '100%', canZoomIn: true, canZoomOut: false, isFitOffered: false };
  /** The zoom the rendered frames were last told. */
  let frameZoom = 0;
  const viewListeners = new Set<() => void>();
  const canvasListeners = new Set<() => void>();
  const frameListeners = new Set<() => void>();

  const getFit = (): Fit | null => (stage ? measureFit(stage, canvas) : null);

  const clampPosition = (): void => {
    const fit = getFit();
    if (!fit) return;
    const pad = getPad(fit.pane.w);
    const x = clampAxis({ at: at.x, size: canvas.w * zoom, room: fit.pane.w, pad });
    const y = clampAxis({ at: at.y, size: canvas.h * zoom, room: fit.pane.h, pad });
    at = { x: x.at, y: y.at };
    isPannable = x.isPannable || y.isPannable;
  };

  const updateView = (): void => {
    const fit = getFit();
    if (!fit) return;
    const next: ZoomView = {
      label: formatZoom(fit, zoom),
      canZoomOut: zoom > getMinZoom(fit) + EPS,
      canZoomIn: zoom < MAX_ZOOM - EPS,
      isFitOffered: isFitOffered(fit),
    };
    if (shallow(next, view)) return;
    view = next;
    viewListeners.forEach((listener) => listener());
  };

  const setFrameZoom = (): void => {
    frameZoom = zoom;
    if (stage) paintFrameZoom(stage, zoom);
  };

  /** Put the view on the DOM: the canvases' transform, the scrollbars, the swipe, the zoom label. */
  const apply = (): void => {
    if (!stage) return;
    clampPosition();
    paintCanvases(stage, { at, zoom, isPannable });
    if (zoom !== frameZoom) setFrameZoom();
    paintScrollbars(stage, { at, zoom, canvas });
    paintSwipe(stage, { at, zoom, canvas, split });
    updateView();
  };

  /** Show the whole story, scaled down. */
  const fitView = (): void => {
    const fit = getFit();
    if (!fit) return;
    zoom = getFitZoom(fit);
    at = { x: (fit.pane.w - canvas.w * zoom) / 2, y: (fit.pane.h - canvas.h * zoom) / 2 };
    isFollowingBase = true;
    isAtFit = true;
    apply();
  };
  const actualSize = (): void => {
    zoom = 1;
    // NOTE: clamped to centred where it fits, at its margin where it does not.
    at = { x: Infinity, y: Infinity };
    isFollowingBase = true;
    apply();
  };
  /** The view a story opens in, and the one the window's size changes keep: Fit when the story is larger than
   *  its pane at 100% (it would show a cropped corner), else 100%. */
  const showBase = (): void => {
    const fit = getFit();
    if (isAtFit && fit && isFitOffered(fit)) fitView();
    else actualSize();
  };

  /** Zoom to `next`, keeping a point of the pane where it is (the middle by default). */
  const zoomTo = (next: number, around?: Point): void => {
    const fit = getFit();
    if (!fit) return;
    const to = Math.min(Math.max(next, getMinZoom(fit)), MAX_ZOOM);
    at = zoomAround({ at, from: zoom, to, around: around ?? { x: fit.pane.w / 2, y: fit.pane.h / 2 } });
    zoom = to;
    isFollowingBase = false;
    isAtFit = isFitOffered(fit) && Math.abs(to - getFitZoom(fit)) < EPS;
    apply();
  };

  return {
    subscribe: (listener: () => void): (() => void) => {
      viewListeners.add(listener);
      return () => viewListeners.delete(listener);
    },
    getSnapshot: (): ZoomView => view,
    /** Called when the canvas is resized (the Focus layer repaints for it). */
    onCanvasResize: (listener: () => void): (() => void) => {
      canvasListeners.add(listener);
      return () => canvasListeners.delete(listener);
    },
    /** Called when a story's frame has loaded (the accessibility outlines paint into it). */
    onFrameLoad: (listener: () => void): (() => void) => {
      frameListeners.add(listener);
      return () => frameListeners.delete(listener);
    },
    notifyFrameLoad: (): void => {
      setFrameZoom();
      frameListeners.forEach((listener) => listener());
    },

    setStage: (element: HTMLElement | null, { isSide }: { isSide: boolean }): void => {
      stage = element;
      isSideBySide = isSide;
    },
    getStage: (): HTMLElement | null => stage,
    getZoom: (): number => zoom,
    getPosition: (): Point => at,
    getSplit: (): number => split,
    isPannable: (): boolean => isPannable,
    getGeometry: (pane: HTMLElement, axis: Axis): ScrollGeometry => measurePane(pane, { axis, canvas, zoom }),
    fitView,
    /** A story or mode opened: open at its base view (Fit or 100%). */
    resetToBase: (): void => {
      isFollowingBase = true;
      isAtFit = true;
    },
    /** Actual size, asked for: it stays at 100% when the pane gets smaller. */
    showActualSize: (): void => {
      actualSize();
      isAtFit = false;
    },
    /** The next zoom stop up (direction > 0) or down. */
    stepZoom: (direction: number): void => {
      const fit = getFit();
      const next = fit ? getNextStop(fit, { zoom, direction }) : null;
      if (next == null || !fit) return;
      if (direction < 0 && isFitOffered(fit) && next === getFitZoom(fit)) fitView();
      else zoomTo(next);
    },
    zoomTo,
    /** Between 100% and 200% around a point: back to actual size when zoomed in, else in to 2x. */
    toggleZoomAt: (around: Point): void => {
      if (zoom > 1 + EPS) {
        actualSize();
        isAtFit = false;
      } else zoomTo(2, around);
    },
    /** Move by (dx, dy) screen pixels, as far as the edges allow. */
    panBy: ({ x, y }: Point): void => {
      at = { x: at.x + x, y: at.y + y };
      isFollowingBase = false;
      apply();
    },
    moveTo: (point: Point): void => {
      at = point;
      isFollowingBase = false;
      apply();
    },
    setSplit: (next: number): void => {
      split = Math.min(Math.max(next, 0), 1);
      apply();
    },
    /** The window or the pane changed: keep the stop, or refit. */
    handleResize: (): void => {
      const fit = getFit();
      if (isFollowingBase || isAtFit) showBase();
      else if (fit) {
        zoom = Math.min(Math.max(zoom, getMinZoom(fit)), MAX_ZOOM);
        apply();
      }
    },
    /** The canvas has a new size (a new story, or a frame that turned out bigger): keep the fit or the zoom. */
    setCanvas: (size: Size): void => {
      canvas = size;
      if (!stage) return;
      sizeCanvases(stage, { size, isSideBySide });
      canvasListeners.forEach((listener) => listener());
      if (isFollowingBase) showBase();
      else apply();
    },
    getCanvas: (): Size => canvas,
    /** Put the view on the DOM again: a layer came or went (the swipe clips the new ones). */
    refresh: apply,
    /** Space held: the frames let the pointer through, so a rendered story can be dragged. */
    setSpaceHeld: (isHeld: boolean): void => {
      stage?.classList.toggle('panning', isHeld);
    },
    /** The pointer last used, anywhere on the page: while it is a finger, the frames let it through to the
     *  stage (a touch screen with a fine pointer too, such as a laptop's, has no hover to keep). */
    notePointer: (pointerType: string): void => {
      const isTouch = pointerType === 'touch';
      if (stage && stage.classList.contains('touch-input') !== isTouch) stage.classList.toggle('touch-input', isTouch);
    },
    isRendered: (): boolean => !!stage?.classList.contains('rendered'),
  };
};

export const viewport = createViewport();
