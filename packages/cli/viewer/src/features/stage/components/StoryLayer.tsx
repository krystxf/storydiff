// One version of the story on the stage: its screenshot, its rendered snapshot (a sandboxed frame that
// runs nothing), or the live story from the review server's Storybook (another origin).

import type { Shot } from '@storydiff/report-data';
import { useEffect, useRef, type CSSProperties, type SyntheticEvent } from 'react';

import { getScale, type Item, type SnapshotRef } from '../../../lib/model.ts';
import { getModel } from '../../../stores/viewer.ts';
import { viewport } from '../../../stores/viewport.ts';
import { listenInFrame } from '../utils/frameEvents.ts';
import { getBackground, getCanvasSize, getSnapshotSize, growToStory, readSnapshot } from '../utils/snapshot.ts';

export type LayerName = 'before' | 'after' | 'only';

type Props = {
  item: Item;
  name: LayerName;
  shot?: Shot;
  snapshot?: SnapshotRef;
  liveUrl?: string | null;
  /** Overlay: how much of the new version shows. */
  opacity?: number;
};

const getSizeStyle = (size: { w: number; h: number }, opacity?: number): CSSProperties => ({
  width: `${size.w}px`,
  height: `${size.h}px`,
  opacity,
});

/** The canvas grows to the largest layer of the view, a frame that turned out bigger included. */
const resizeCanvas = (item: Item): void => viewport.setCanvas(getCanvasSize(item, { scale: getScale(getModel(), item), isRendered: true }));
/** The pane takes the background of the version it shows: in 1 up, Swipe and Overlay both are in one pane, and
 *  the new one's is the pane's (whichever frame loads last). */
const setPaneBackground = (frame: HTMLElement, { name, background }: { name: LayerName; background: string }): void => {
  const pane = frame.closest<HTMLElement>('.pane');
  if (name === 'before' && pane?.querySelector('.layer-after')) return;
  pane?.style.setProperty('--story-bg', background);
};
const setFrameSize = (frame: HTMLIFrameElement, snapshot: SnapshotRef): void => {
  const size = getSnapshotSize(snapshot);
  frame.style.width = `${size.w}px`;
  frame.style.height = `${size.h}px`;
};

/** The story runs in its own origin (another port), so it cannot reach this page or the review API. Nor can
 *  this page reach into it: the frame is sized and lends the pane its background from the story's snapshot. */
const LiveFrame = ({ item, name, snapshot, liveUrl, opacity }: Props & { snapshot: SnapshotRef; liveUrl: string }) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    return readSnapshot(snapshot, {
      styles: getModel().styles,
      onRead: (background) => {
        if (!frame.isConnected) return;
        setPaneBackground(frame, { name, background });
        setFrameSize(frame, snapshot);
        resizeCanvas(item);
      },
    });
  }, [item, name, snapshot]);
  return (
    <iframe
      ref={frameRef}
      className={`layer-${name} live`}
      // oxlint-disable-next-line react/iframe-missing-sandbox -- a live story needs both, and it is on another origin than this page.
      sandbox="allow-scripts allow-same-origin allow-forms"
      scrolling="no"
      src={liveUrl}
      loading="lazy"
      title={name === 'before' ? 'Interactive story, before' : 'Interactive story'}
      style={getSizeStyle(getSnapshotSize(snapshot), opacity)}
    />
  );
};

/** sandbox="allow-same-origin" and no allow-scripts: nothing in the frame can run (no script, no event handler),
 *  and it sends no forms. The same-origin permission only lets the page read the frame's document, to measure
 *  how big the story is and to stop its links (utils/frameEvents.ts); without scripts the frame cannot use it
 *  to escape its sandbox. */
const SnapshotFrame = ({ item, name, snapshot, srcDoc, opacity }: Props & { snapshot: SnapshotRef; srcDoc: string }) => {
  const handleLoad = async (event: SyntheticEvent<HTMLIFrameElement>): Promise<void> => {
    const frame = event.currentTarget;
    const grow = (): void => {
      if (!growToStory(frame, snapshot) || !frame.isConnected) return;
      setFrameSize(frame, snapshot);
      resizeCanvas(item);
    };
    const background = getBackground(frame);
    if (background) setPaneBackground(frame, { name, background });
    listenInFrame(frame);
    grow();
    viewport.notifyFrameLoad();
    // NOTE: web fonts (data URIs) can change the layout a moment after the load event.
    await frame.contentDocument?.fonts?.ready;
    grow();
  };
  return (
    // oxlint-disable-next-line jsx-a11y/iframe-has-title -- hidden from assistive tech: the stage's label describes the screenshot.
    <iframe
      className={`layer-${name}`}
      sandbox="allow-same-origin"
      scrolling="no"
      srcDoc={srcDoc}
      loading="lazy"
      tabIndex={-1}
      aria-hidden="true"
      style={getSizeStyle(getSnapshotSize(snapshot), opacity)}
      onLoad={(event) => void handleLoad(event)}
    />
  );
};

export const StoryLayer = (props: Props & { srcDoc?: string }) => {
  const { item, name, shot, snapshot, liveUrl, srcDoc, opacity } = props;
  const scale = getScale(getModel(), item);
  if (snapshot && liveUrl) return <LiveFrame {...props} snapshot={snapshot} liveUrl={liveUrl} />;
  if (snapshot && srcDoc != null) return <SnapshotFrame {...props} snapshot={snapshot} srcDoc={srcDoc} />;
  if (!shot) return null;
  return (
    <img
      className={`layer-${name}`}
      src={shot.src}
      alt=""
      draggable={false}
      style={getSizeStyle({ w: shot.w / scale, h: shot.h / scale }, opacity)}
    />
  );
};
