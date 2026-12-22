// The stage's view: zoom, position and the swipe's split, applied straight to the DOM. A story moves
// on every pointer move, so the view lives outside React: the stage registers its element here, and
// the toolbar reads the zoom label through subscribe and getSnapshot (useSyncExternalStore).
// NOTE: imperative on purpose; rendering through React on every pointer move would drop frames.
//
// No free roaming: along each axis where the story fits in the pane it stays centred; where it is
// larger (zoomed in), it moves only as far as its edge plus the margin a fitted story keeps
// (lib/zoom.ts).

import {
  EPS,
  MAX_ZOOM,
  clampAxis,
  formatZoom,
  getFitZoom,
  getMinZoom,
  getNextStop,
  getPad,
  getScrollGeometry,
  getThumb,
  isFitOffered,
  zoomAround,
  type Fit,
  type ScrollGeometry,
  type Size,
} from '../lib/zoom.ts';

type ZoomView = { label: string; canZoomIn: boolean; canZoomOut: boolean; isFitOffered: boolean };
export type Axis = 'x' | 'y';
type Point = { x: number; y: number };

const AXES = ['x', 'y'] as const satisfies readonly Axis[];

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

  const getPanes = (): HTMLElement[] => (stage ? [...stage.querySelectorAll<HTMLElement>(':scope > .pane')] : []);
  const getFirstPane = (): HTMLElement | null => getPanes()[0] ?? null;
  const getFit = (): Fit | null => {
    const pane = getFirstPane();
    return pane ? { pane: { w: pane.clientWidth, h: pane.clientHeight }, canvas } : null;
  };

  const clampPosition = (): void => {
    const fit = getFit();
    if (!fit) return;
    const pad = getPad(fit.pane.w);
    const x = clampAxis({ at: at.x, size: canvas.w * zoom, room: fit.pane.w, pad });
    const y = clampAxis({ at: at.y, size: canvas.h * zoom, room: fit.pane.h, pad });
    at = { x: x.at, y: y.at };
    isPannable = x.isPannable || y.isPannable;
  };

  const getGeometry = (pane: HTMLElement, axis: Axis): ScrollGeometry =>
    getScrollGeometry({
      room: axis === 'x' ? pane.clientWidth : pane.clientHeight,
      canvasSize: axis === 'x' ? canvas.w : canvas.h,
      zoom,
      pad: getPad(pane.clientWidth),
    });

  // NOTE: drawn over each pane while the story is zoomed in beyond the pane on an axis. The story still moves
  // by its transform; the thumb stands for where it is within the range the clamp allows.
  const updateScrollbars = (): void => {
    getPanes().forEach((pane) =>
      AXES.forEach((axis) => {
        const bar = pane.querySelector<HTMLElement>(`:scope > .scrollbar.${axis}`);
        const thumb = bar?.firstElementChild as HTMLElement | null;
        if (!bar || !thumb) return;
        const geometry = getGeometry(pane, axis);
        bar.hidden = geometry.range <= 0.5;
        if (bar.hidden) return;
        const { length, offset } = getThumb(geometry, { track: axis === 'x' ? bar.clientWidth : bar.clientHeight, at: at[axis] });
        thumb.style[axis === 'x' ? 'width' : 'height'] = `${length}px`;
        thumb.style.transform = axis === 'x' ? `translateX(${offset}px)` : `translateY(${offset}px)`;
      }),
    );
  };

  /** The swipe shows the new version, and with it the overlays, from the divider on. */
  const applyClip = (): void => {
    if (!stage) return;
    const clip = stage.querySelector('.divider') ? `inset(0 0 0 ${split * canvas.w}px)` : '';
    stage.querySelectorAll<HTMLElement>('.layer-after, .layer-diff, .layer-alt, .layer-focus, .a11y-boxes').forEach((el) => {
      el.style.clipPath = clip;
    });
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
    const isSame = (Object.keys(next) as (keyof ZoomView)[]).every((key) => next[key] === view[key]);
    if (isSame) return;
    view = next;
    viewListeners.forEach((listener) => listener());
  };

  /** The zoom, into the rendered snapshots' frames: what is drawn there at a constant width on screen (the
   *  accessibility outlines, features/a11y/utils/outlines.ts) divides by it. A live story's frame is another
   *  origin, out of reach. */
  const setFrameZoom = (): void => {
    frameZoom = zoom;
    stage?.querySelectorAll<HTMLIFrameElement>('.canvas iframe:not(.live)').forEach((frame) => {
      frame.contentDocument?.documentElement?.style.setProperty('--storydiff-zoom', String(zoom));
    });
  };

  /** Put the view on the DOM: the canvases' transform, the scrollbars, the swipe, the zoom label. */
  const apply = (): void => {
    if (!stage) return;
    clampPosition();
    stage.classList.toggle('pannable', isPannable);
    stage.querySelectorAll<HTMLElement>('.canvas').forEach((el) => {
      // NOTE: on whole pixels; a story on a half pixel gets blurred edges.
      el.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px) scale(${zoom})`;
      el.style.setProperty('--zoom', String(zoom));
    });
    stage.classList.toggle('crisp', zoom >= 3);
    if (zoom !== frameZoom) setFrameZoom();
    updateScrollbars();
    const divider = stage.querySelector<HTMLElement>('.divider');
    if (divider) {
      divider.style.left = `${at.x + split * canvas.w * zoom}px`;
      divider.setAttribute('aria-valuenow', String(Math.round(split * 100)));
    }
    applyClip();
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
    getGeometry,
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
      stage.querySelectorAll<HTMLElement>('.canvas').forEach((el) => {
        el.style.width = `${size.w}px`;
        el.style.height = `${size.h}px`;
      });
      stage.classList.toggle('stacked', isSideBySide && size.w > size.h * 2);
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
