// The stage's view: zoom, position and the swipe's split, applied straight to the DOM (lib/stageDom.ts).
// A story moves on every pointer move, so the view lives outside React: the stage registers its element
// here, and the toolbar reads the zoom label through subscribe and getSnapshot (useSyncExternalStore).
// NOTE: imperative on purpose; rendering through React on every pointer move would drop frames.
//
// No free roaming: along each axis where the story fits in the pane it stays centred; where it is
// larger (zoomed in), it moves only as far as its edge plus the margin a fitted story keeps
// (lib/zoom.ts).

import { shallow } from 'zustand/vanilla/shallow';

import { measureFit, measurePane, paintCanvases, paintFrameZoom, paintScrollbars, paintSwipe, sizeCanvases } from '../lib/stageDom.ts';
import {
  ACTUAL_SIZE,
  EPS,
  clampPosition,
  clampZoom,
  getBaseView,
  getFitView,
  getFitZoom,
  getNextStop,
  getZoomView,
  getZoomedView,
  isFitOffered,
  type Axis,
  type Fit,
  type Point,
  type ScrollGeometry,
  type Size,
  type View,
  type ZoomView,
} from '../lib/zoom.ts';

const createViewport = () => {
  let view: View = { zoom: 1, at: { x: 0, y: 0 }, isFollowingBase: true, isAtFit: false };
  let split = 0.5;
  let isPannable = false;
  let canvas: Size = { w: 1, h: 1 };
  let stage: HTMLElement | null = null;
  /** Side by side: wide stories stack one above the other. */
  let isSideBySide = false;
  let zoomView: ZoomView = { label: '100%', canZoomIn: true, canZoomOut: false, isFitOffered: false };
  /** The zoom the rendered frames were last told. */
  let frameZoom = 0;
  const viewListeners = new Set<() => void>();
  const canvasListeners = new Set<() => void>();
  const frameListeners = new Set<() => void>();

  const getFit = (): Fit | null => (stage ? measureFit(stage, canvas) : null);

  const updateZoomView = (): void => {
    const fit = getFit();
    if (!fit) return;
    const next = getZoomView(fit, view.zoom);
    if (shallow(next, zoomView)) return;
    zoomView = next;
    viewListeners.forEach((listener) => listener());
  };

  const setFrameZoom = (): void => {
    frameZoom = view.zoom;
    if (stage) paintFrameZoom(stage, view.zoom);
  };

  /** Put the view on the DOM: the canvases' transform, the scrollbars, the swipe, the zoom label. */
  const apply = (): void => {
    if (!stage) return;
    const fit = getFit();
    if (fit) {
      const clamped = clampPosition(fit, view);
      view = { ...view, at: clamped.at };
      isPannable = clamped.isPannable;
    }
    const { at, zoom } = view;
    paintCanvases(stage, { at, zoom, isPannable });
    if (zoom !== frameZoom) setFrameZoom();
    paintScrollbars(stage, { at, zoom, canvas });
    paintSwipe(stage, { at, zoom, canvas, split });
    updateZoomView();
  };

  const show = (next: View): void => {
    view = next;
    apply();
  };
  const fitView = (): void => {
    const fit = getFit();
    if (fit) show(getFitView(fit));
  };
  const zoomTo = (next: number, around?: Point): void => {
    const fit = getFit();
    if (fit) show(getZoomedView(view, fit, { next, around }));
  };
  const moveTo = (at: Point): void => show({ ...view, at, isFollowingBase: false });

  return {
    subscribe: (listener: () => void): (() => void) => {
      viewListeners.add(listener);
      return () => viewListeners.delete(listener);
    },
    getSnapshot: (): ZoomView => zoomView,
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
    getZoom: (): number => view.zoom,
    getPosition: (): Point => view.at,
    getSplit: (): number => split,
    isPannable: (): boolean => isPannable,
    getGeometry: (pane: HTMLElement, axis: Axis): ScrollGeometry => measurePane(pane, { axis, canvas, zoom: view.zoom }),
    fitView,
    /** A story or mode opened: open at its base view (Fit or 100%). */
    resetToBase: (): void => {
      view = { ...view, isFollowingBase: true, isAtFit: true };
    },
    showActualSize: (): void => show(ACTUAL_SIZE),
    /** The next zoom stop up (direction > 0) or down. */
    stepZoom: (direction: number): void => {
      const fit = getFit();
      const next = fit ? getNextStop(fit, { zoom: view.zoom, direction }) : null;
      if (next == null || !fit) return;
      if (direction < 0 && isFitOffered(fit) && next === getFitZoom(fit)) fitView();
      else zoomTo(next);
    },
    zoomTo,
    /** Between 100% and 200% around a point: back to actual size when zoomed in, else in to 2x. */
    toggleZoomAt: (around: Point): void => {
      if (view.zoom > 1 + EPS) show(ACTUAL_SIZE);
      else zoomTo(2, around);
    },
    /** Move by (dx, dy) screen pixels, as far as the edges allow. */
    panBy: ({ x, y }: Point): void => moveTo({ x: view.at.x + x, y: view.at.y + y }),
    moveTo,
    setSplit: (next: number): void => {
      split = Math.min(Math.max(next, 0), 1);
      apply();
    },
    /** The window or the pane changed: keep the stop, or refit. */
    handleResize: (): void => {
      const fit = getFit();
      if (view.isFollowingBase || view.isAtFit) show(getBaseView(fit, view.isAtFit));
      else if (fit) show({ ...view, zoom: clampZoom(fit, view.zoom) });
    },
    /** The canvas has a new size (a new story, or a frame that turned out bigger): keep the fit or the zoom. */
    setCanvas: (size: Size): void => {
      canvas = size;
      if (!stage) return;
      sizeCanvases(stage, { size, isSideBySide });
      canvasListeners.forEach((listener) => listener());
      if (view.isFollowingBase) show(getBaseView(getFit(), view.isAtFit));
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
