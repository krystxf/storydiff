// The stage's zoom and position maths, without the DOM: Node tests it.
//
// The zoom stops are Fit (only when the story is larger than the pane at 100%), 100%, 200% and
// 400%; nothing is zoomed out further than Fit, or than 100% where the story fits. A story never
// roams freely: along an axis where it fits it stays centred, and where it is larger it moves only
// as far as its edge plus a margin.
const MAX_ZOOM = 4;
export const EPS = 0.002;

export type Axis = 'x' | 'y';
export type Point = { x: number; y: number };
export type Size = { w: number; h: number };
/** A pane and the story's canvas in it, at 100%. */
export type Fit = { pane: Size; canvas: Size };
export type ScrollGeometry = { pad: number; room: number; size: number; range: number };

/** The margin a fitted story keeps from the pane's edges, and that a zoomed one can be moved past its edge. */
export const getPad = (paneWidth: number): number => Math.min(40, paneWidth * 0.06);

/** The zoom at which the whole story fits the pane with its margin; 1 when it already does at 100%. */
export const getFitZoom = ({ pane, canvas }: Fit): number => {
  const pad = getPad(pane.w);
  return Math.min(Math.max(Math.min((pane.w - pad * 2) / canvas.w, (pane.h - pad * 2) / canvas.h, 1), 0.02), 1);
};
/** The Fit stop exists: the story is larger than the pane at 100%. */
export const isFitOffered = (fit: Fit): boolean => getFitZoom(fit) < 1 - EPS;
const getMinZoom = (fit: Fit): number => (isFitOffered(fit) ? getFitZoom(fit) : 1);
/** The zoom, kept between the first stop and the last. */
export const clampZoom = (fit: Fit, zoom: number): number => Math.min(Math.max(zoom, getMinZoom(fit)), MAX_ZOOM);
export const getStops = (fit: Fit): number[] => [...(isFitOffered(fit) ? [getFitZoom(fit)] : []), 1, 2, MAX_ZOOM];

/** The next stop up (direction > 0) or down from `zoom`, or null at the end. */
export const getNextStop = (fit: Fit, { zoom, direction }: { zoom: number; direction: number }): number | null => {
  const stops = getStops(fit);
  const next = direction > 0 ? stops.find((v) => v > zoom + EPS) : [...stops].reverse().find((v) => v < zoom - EPS);
  return next ?? null;
};

/** Where a story of `size` (already zoomed) sits along an axis of `room`, asked to be at `at`. */
export const clampAxis = ({
  at,
  size,
  room,
  pad,
}: {
  at: number;
  size: number;
  room: number;
  pad: number;
}): { at: number; isPannable: boolean } =>
  size + pad * 2 <= room + 0.5
    ? { at: (room - size) / 2, isPannable: false }
    : { at: Math.min(Math.max(at, room - size - pad), pad), isPannable: true };

/** Where the story sits in its pane, asked to be at `at`, and whether it can move from there. */
export const clampPosition = ({ pane, canvas }: Fit, { at, zoom }: { at: Point; zoom: number }): { at: Point; isPannable: boolean } => {
  const pad = getPad(pane.w);
  const x = clampAxis({ at: at.x, size: canvas.w * zoom, room: pane.w, pad });
  const y = clampAxis({ at: at.y, size: canvas.h * zoom, room: pane.h, pad });
  return { at: { x: x.at, y: y.at }, isPannable: x.isPannable || y.isPannable };
};

/** The position that keeps the point `around` of the pane where it is while the zoom goes from `from` to `to`. */
export const zoomAround = ({ at, from, to, around }: { at: Point; from: number; to: number; around: Point }): Point => ({
  x: around.x - ((around.x - at.x) * to) / from,
  y: around.y - ((around.y - at.y) * to) / from,
});

/** How far the story can move along an axis of a pane: its size and both margins, less the room. */
export const getScrollGeometry = ({
  room,
  canvasSize,
  zoom,
  pad,
}: {
  room: number;
  canvasSize: number;
  zoom: number;
  pad: number;
}): ScrollGeometry => {
  const size = canvasSize * zoom;
  return { pad, room, size, range: size + pad * 2 - room };
};

/** A scrollbar's thumb: its length and offset along a track, for a story at `at`. */
export const getThumb = (geometry: ScrollGeometry, { track, at }: { track: number; at: number }): { length: number; offset: number } => {
  const length = Math.min(track, Math.max(28, (track * geometry.room) / (geometry.size + geometry.pad * 2)));
  const t = Math.min(Math.max((geometry.pad - at) / geometry.range, 0), 1);
  return { length, offset: t * (track - length) };
};

/** The zoom as the toolbar says it: "Fit" at the Fit stop, else a percentage. */
export const formatZoom = (fit: Fit, zoom: number): string => {
  const isAtFit = isFitOffered(fit) && Math.abs(zoom - getFitZoom(fit)) < 0.005;
  return isAtFit ? 'Fit' : `${Math.round(zoom * 100)}%`;
};

/** The zoom as the toolbar shows it, and which of its steps there are. */
export type ZoomView = { label: string; canZoomIn: boolean; canZoomOut: boolean; isFitOffered: boolean };
export const getZoomView = (fit: Fit, zoom: number): ZoomView => ({
  label: formatZoom(fit, zoom),
  canZoomOut: zoom > getMinZoom(fit) + EPS,
  canZoomIn: zoom < MAX_ZOOM - EPS,
  isFitOffered: isFitOffered(fit),
});

/** How the story is shown, and what of it stays when the pane changes its size. */
export type View = {
  zoom: number;
  at: Point;
  /** Follow the base view when the window changes. */
  isFollowingBase: boolean;
  /** The zoom is the Fit stop (or a story opened at it): it goes to Fit when the pane gets too small. */
  isAtFit: boolean;
};

/** Show the whole story, scaled down. */
export const getFitView = (fit: Fit): View => {
  const { pane, canvas } = fit;
  const zoom = getFitZoom(fit);
  const at = { x: (pane.w - canvas.w * zoom) / 2, y: (pane.h - canvas.h * zoom) / 2 };
  return { zoom, at, isFollowingBase: true, isAtFit: true };
};

/** Actual size, asked for: it stays at 100% when the pane gets smaller. */
export const ACTUAL_SIZE: View = {
  zoom: 1,
  // NOTE: clamped to centred where it fits, at its margin where it does not.
  at: { x: Infinity, y: Infinity },
  isFollowingBase: true,
  isAtFit: false,
};

/** The view a story opens in, and the one the window's size changes keep: Fit when the story is larger than
 *  its pane at 100% (it would show a cropped corner), else 100%. */
export const getBaseView = (fit: Fit | null, isAtFit: boolean): View =>
  isAtFit && fit && isFitOffered(fit) ? getFitView(fit) : { ...ACTUAL_SIZE, isAtFit };

/** The view zoomed to `next`, keeping a point of the pane where it is (the middle by default). */
export const getZoomedView = (view: View, fit: Fit, { next, around }: { next: number; around?: Point }): View => {
  const zoom = clampZoom(fit, next);
  const at = zoomAround({ at: view.at, from: view.zoom, to: zoom, around: around ?? { x: fit.pane.w / 2, y: fit.pane.h / 2 } });
  return { zoom, at, isFollowingBase: false, isAtFit: isFitOffered(fit) && Math.abs(zoom - getFitZoom(fit)) < EPS };
};
