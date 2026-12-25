// Rendered snapshots: the page a snapshot is shown as (srcdoc), its size (what capture recorded, or
// larger once its frame was measured), the page background it lends its pane, and the hidden copy a
// live frame is sized by.

import { getSingleWhich, type Item, type Model, type SnapshotRef, type Which } from '../../../lib/model.ts';
import type { Size } from '../../../lib/zoom.ts';

const escapeAttribute = (value: unknown): string => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const formatAttributes = (attributes: Readonly<Record<string, string>> | undefined): string =>
  Object.entries(attributes ?? {})
    .filter(([name]) => /^[^\s"'<>/=]+$/.test(name))
    .map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`)
    .join('');

/** The pages of the snapshots on the stage, made once rather than on every render (each is a copy of all the
 *  story's CSS and HTML). Only the latest few are kept: the open story's two, and a live story's copies. */
const KEPT_SRCDOCS = 4;
const srcdocs = new Map<SnapshotRef, string>();
/** What a snapshot may load: its own inline CSS, and the images, fonts and media it shows. Capture inlines them
 *  as data URIs; one it could not fetch keeps its address, and still shows as it did on the page. Nothing else:
 *  no frames, no objects, no forms sent, and no other base for its links. */
const CSP =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ` +
  `img-src data: blob: https: http:; font-src data: https: http:; media-src data: blob: https: http:; form-action 'none'; base-uri 'none'">`;
const keepSrcdoc = (snapshot: SnapshotRef, page: string): string => {
  srcdocs.delete(snapshot);
  srcdocs.set(snapshot, page);
  [...srcdocs.keys()].slice(0, -KEPT_SRCDOCS).forEach((key) => srcdocs.delete(key));
  return page;
};

/** The page a snapshot is shown as: its HTML and the CSS blocks it uses, with no script in it. */
export const getSrcdoc = (snapshot: SnapshotRef, styles: Model['styles']): string => {
  const known = srcdocs.get(snapshot);
  if (known != null) return keepSrcdoc(snapshot, known);
  const css = snapshot.css.map((id) => (styles[id] ?? '').replace(/<\/style/gi, '<\\/style')).join('\n');
  // NOTE: the page is moved so that the frame starts where the screenshot does. Fixed elements are placed in an
  // element that is moved, so it is as large as the window was. An older snapshot does not say where it starts:
  // at the story's root, so the body's own margin and padding (Storybook's "padded" layout) stay out.
  const { page: at } = snapshot;
  const place = at
    ? `html{max-width:${at.w}px!important;min-height:${at.h}px!important;max-height:${at.h}px!important;transform:translate(${-at.x}px,${-at.y}px)!important}`
    : 'html,body{margin:0!important;padding:0!important}';
  // No scrollbars: the frame is sized to the whole story. Only the root element
  // is hidden; a hidden body would clip what sticks out of it, such as an absolutely positioned child.
  const page =
    `<!doctype html><html${formatAttributes(snapshot.htmlAttrs)}><head><meta charset="utf-8">${CSP}<style>${css}</style>` +
    `<style>${place}html{overflow:hidden!important}body{overflow:visible!important}</style></head><body${formatAttributes(snapshot.bodyAttrs)}>${snapshot.html}</body></html>`;
  return keepSrcdoc(snapshot, page);
};

const measuredSizes = new WeakMap<SnapshotRef, Size>();
/** The size of a snapshot's story: what capture recorded, or larger once its frame was measured. */
const getSnapshotSize = (snapshot: SnapshotRef): Size => measuredSizes.get(snapshot) ?? snapshot;

/** A frame is as large as the window of the capture, for the story's media queries and vh, and cut to the story.
 *  The page of a live story cannot be moved in its frame, as getSrcdoc() does: there the frame is. And its window is
 *  only as high as has the story in the middle: a dialog that someone opens is there, and could not be seen elsewhere. */
export const getFrameStyle = (
  snapshot: SnapshotRef,
  { isLive = false, size: { w, h } = getSnapshotSize(snapshot) }: { isLive?: boolean; size?: Size } = {},
) => {
  const { page } = snapshot;
  const { x, y } = (isLive && page) || { x: 0, y: 0 };
  const height = page?.h ?? 0;
  const isLower = isLive && 2 * y + h < height;
  return {
    left: `${-x}px`,
    top: `${-y}px`,
    width: `${Math.max(page?.w ?? 0, x + w)}px`,
    height: `${Math.max(isLower ? 2 * y + h : height, y + h)}px`,
    // NOTE: not the clip-path, which is the swipe's. In a lower window, what vh moves down is further up: not cut there.
    clip: `rect(${isLower ? 0 : y}px, ${x + w}px, ${y + h}px, ${x}px)`,
  };
};

/** The size of the canvas: the largest layer of the view, screenshots included. */
export const getCanvasSize = (item: Item, { scale, isRendered }: { scale: number; isRendered: boolean }): Size => {
  const shots = [item.images?.before, item.images?.after, item.images?.diff]
    .filter((shot) => !!shot)
    .map((shot) => ({ w: shot.w / scale, h: shot.h / scale }));
  const snapshots = isRendered ? [item.snapshots?.before, item.snapshots?.after].filter((snapshot) => !!snapshot).map(getSnapshotSize) : [];
  const sizes = [...shots, ...snapshots];
  return { w: Math.max(1, ...sizes.map((size) => size.w)), h: Math.max(1, ...sizes.map((size) => size.h)) };
};

const getFrameDocument = (frame: HTMLIFrameElement): Document | null => {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
};

const isClear = (color: string): boolean => !color || color === 'transparent' || color === 'rgba(0, 0, 0, 0)';
/** The page background a frame's story is on (white when it sets none); null when the frame cannot be read. */
export const getBackground = (frame: HTMLIFrameElement): string | null => {
  const doc = getFrameDocument(frame);
  if (!doc?.body) return null;
  return [doc.body, doc.documentElement].map((el) => getComputedStyle(el).backgroundColor).find((color) => !isClear(color)) ?? '#fff';
};

/** Measure a snapshot's story as its frame shows it, and keep the size of the whole of it (never less than capture
 *  recorded). It is measured with the frame at the captured size: a story as tall as its viewport (min-height:
 *  100vh) and a little more would otherwise grow each time it was measured. The frame keeps its size; true
 *  when the size changed. */
export const growToStory = (frame: HTMLIFrameElement, snapshot: SnapshotRef): boolean => {
  const doc = getFrameDocument(frame);
  if (!doc?.documentElement || !doc.body) return false;
  const known = getSnapshotSize(snapshot);
  const { width, height, clip } = frame.style;
  // NOTE: no paint in between: the frame is measured and put back in one go.
  Object.assign(frame.style, getFrameStyle(snapshot, { size: snapshot }));
  const box = doc.getElementById('storybook-root')?.getBoundingClientRect();
  // NOTE: a snapshot that is placed has the rest of its page around the story.
  const pages = snapshot.page ? [] : [doc.documentElement, doc.body];
  const w = Math.ceil(Math.max(snapshot.w, box?.right ?? 0, ...pages.map((el) => el.scrollWidth)));
  const h = Math.ceil(Math.max(snapshot.h, box?.bottom ?? 0, ...pages.map((el) => el.scrollHeight)));
  Object.assign(frame.style, { width, height, clip });
  if (w === known.w && h === known.h) return false;
  measuredSizes.set(snapshot, { w, h });
  return true;
};

const snapshotBackgrounds = new WeakMap<SnapshotRef, string>();
/** What a live frame takes from the story's snapshot, read once from a hidden copy of it: the page background
 *  for its pane (white when there is none), and the snapshot's size, grown to the whole story. Returns a
 *  function that cancels the callback. */
export const readSnapshot = (
  snapshot: SnapshotRef,
  { styles, onRead }: { styles: Model['styles']; onRead: (background: string) => void },
): (() => void) => {
  const known = snapshotBackgrounds.get(snapshot);
  if (known) {
    onRead(known);
    return () => {};
  }
  let isCancelled = false;
  const size = getSnapshotSize(snapshot);
  const probe = document.createElement('iframe');
  probe.className = 'snapshot-probe';
  // NOTE: no scripts, as on the stage: the copy is only read.
  probe.sandbox.value = 'allow-same-origin';
  probe.tabIndex = -1;
  probe.setAttribute('aria-hidden', 'true');
  Object.assign(probe.style, { width: `${size.w}px`, height: `${size.h}px` });
  probe.addEventListener('load', () => {
    const background = getBackground(probe) ?? '#fff';
    snapshotBackgrounds.set(snapshot, background);
    growToStory(probe, snapshot);
    probe.remove();
    if (!isCancelled) onRead(background);
  });
  probe.srcdoc = getSrcdoc(snapshot, styles);
  document.body.append(probe);
  return () => {
    isCancelled = true;
  };
};

/** Where the CLI serves a layer's story when it runs live, or null. The frame is another origin than this page. */
export const getLiveUrl = (item: Item, { which, live }: { which: Which | 'only'; live: Model['meta']['live'] }): string | null => {
  if (!live || !item.id) return null;
  const version = which === 'only' ? getSingleWhich(item) : which;
  const root = version === 'before' ? live.base : live.head;
  // NOTE: the URL capture.ts opens a story with.
  return root ? `${root}/iframe.html?id=${encodeURIComponent(item.id)}&viewMode=story&globals=theme:${item.theme}` : null;
};
