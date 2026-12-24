// Where the stories are compared: one pane (1 up, Swipe, Overlay, a single story) or two (2 up), each
// with the story's layers on a canvas. The view (zoom, position, the swipe's split) is the viewport's
// (stores/viewport.ts); the classes it and this component set on the stage drive
// app/styles/stage.css (swap: motion.css).

import { useEffect, useLayoutEffect, useRef } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { getScale, getSingleWhich, hasSnapshots, type Item, type Which } from '../../../lib/model.ts';
import { getCurrent, isDiffShown, isLive } from '../../../stores/selectors.ts';
import { getModel, type Mode, type ViewerState } from '../../../stores/viewer.ts';
import { viewport } from '../../../stores/viewport.ts';
import { A11yBoxes } from '../../a11y/components/A11yBoxes.tsx';
import { listenToGestures } from '../utils/gestures.ts';
import { listenToLiveKeyboard, syncLiveKeyboard } from '../utils/liveKeyboard.ts';
import { getCanvasSize, getLiveUrl, getSrcdoc } from '../utils/snapshot.ts';
import { DiffLayers } from './DiffLayers.tsx';
import { StageEmpty } from './StageEmpty.tsx';
import { StagePane } from './StagePane.tsx';
import { StoryLayer, type LayerName } from './StoryLayer.tsx';
import { SwipeDivider } from './SwipeDivider.tsx';

const selectStage = (state: ViewerState) => {
  const item = getCurrent(state);
  const isShown = isDiffShown(state, item) && state.mode !== 'single';
  return {
    item,
    mode: state.mode,
    isLive: isLive(state, item),
    isRendered: !!item && hasSnapshots(item, state.mode),
    opacity: state.opacity,
    openCount: state.openCount,
    isShowingBefore: state.isShowingBefore,
    isDiffOn: isShown && state.isDiffOn,
    isFocusOn: isShown && state.isFocusDiffOn,
    isFlashOn: isShown && state.isDiffOn && state.isFlashOn,
  };
};
type StageView = ReturnType<typeof selectStage>;

const hasStory = (): boolean => !!getCurrent();

type LayerProps = { view: StageView; name: LayerName; which: Which };

/** A layer of the open story: rendered where it has the snapshots, live when asked to, else its screenshot. */
const Layer = ({ view, name, which }: LayerProps) => {
  const { item, isRendered, isLive: isLiveOn, mode, opacity } = view;
  if (!item) return null;
  const { meta, styles } = getModel();
  const snapshot = isRendered ? item.snapshots?.[which] : undefined;
  const liveUrl = snapshot && isLiveOn ? getLiveUrl(item, { which: name, live: meta.live }) : null;
  return (
    <StoryLayer
      item={item}
      name={name}
      shot={item.images?.[which]}
      snapshot={snapshot}
      liveUrl={liveUrl}
      srcDoc={snapshot ? getSrcdoc(snapshot, styles) : undefined}
      opacity={name === 'after' && mode === 'overlay' ? opacity / 100 : undefined}
    />
  );
};

type PanesProps = { view: StageView; item: Item };

const Panes = ({ view, item }: PanesProps) => {
  // NOTE: the outlines of React Native issues go over the version they were found in (a changed story's new one).
  const diff = (
    <>
      <DiffLayers item={item} isDiffOn={view.isDiffOn} isFocusOn={view.isFocusOn} isFlashOn={view.isFlashOn} />
      <A11yBoxes item={item} />
    </>
  );
  const both = (
    <>
      <Layer view={view} name="before" which="before" />
      <Layer view={view} name="after" which="after" />
      {diff}
    </>
  );
  switch (view.mode) {
    case '2up':
      return (
        <>
          <StagePane>
            <Layer view={view} name="before" which="before" />
          </StagePane>
          <StagePane>
            <Layer view={view} name="after" which="after" />
            {diff}
          </StagePane>
        </>
      );
    case 'swipe':
      return <StagePane over={<SwipeDivider />}>{both}</StagePane>;
    case '1up':
    case 'overlay':
      // NOTE: in 1 up both versions are there, so that holding B can show the old one; only the new one is visible.
      return <StagePane>{both}</StagePane>;
    case 'single':
      return (
        <StagePane>
          <Layer view={view} name="only" which={getSingleWhich(item)} />
          <A11yBoxes item={item} />
        </StagePane>
      );
  }
};

const MODE_CLASSES: Readonly<Record<Mode, string>> = { '2up': 'side', '1up': 'one', swipe: '', overlay: '', single: '' };

export const Stage = () => {
  const stageRef = useRef<HTMLDivElement>(null);
  const view = useViewer(selectStage);
  const { item, mode, isRendered } = view;
  // NOTE: the panes are made anew for another story, mode or live state, as their frames must load again.
  const panesKey = item ? `${item.key}|${mode}|${view.isLive}` : '';

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (!item) {
      stage.className = 'stage stage-empty';
      viewport.setStage(stage, { isSide: false });
      return;
    }
    // NOTE: only these classes are set here; the viewport owns pannable, crisp, stacked and the drag states.
    stage.classList.remove('stage-empty');
    stage.classList.toggle('side', MODE_CLASSES[mode] === 'side');
    stage.classList.toggle('one', MODE_CLASSES[mode] === 'one');
    stage.classList.toggle('rendered', isRendered);
    stage.classList.remove('stacked');
    viewport.setStage(stage, { isSide: mode === '2up' });
    viewport.setCanvas(getCanvasSize(item, { scale: getScale(getModel(), item), isRendered }));
  }, [panesKey]); // oxlint-disable-line react/exhaustive-deps

  // NOTE: a frame that goes takes its focus along, and no event says so.
  useEffect(syncLiveKeyboard, [panesKey]);
  useEffect(() => listenToLiveKeyboard(), []);

  // NOTE: a story that opens settles in.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage || !item) return;
    stage.classList.add('swap');
    const handleEnd = (): void => stage.classList.remove('swap');
    stage.addEventListener('animationend', handleEnd, { once: true });
    return () => stage.removeEventListener('animationend', handleEnd);
  }, [view.openCount]); // oxlint-disable-line react/exhaustive-deps

  useLayoutEffect(() => {
    stageRef.current?.classList.toggle('flashing', view.isFlashOn);
  }, [view.isFlashOn]);

  useLayoutEffect(() => {
    stageRef.current?.classList.toggle('showing-before', view.isShowingBefore);
  }, [view.isShowingBefore]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(() => viewport.handleResize());
    observer.observe(stage);
    const stopGestures = listenToGestures(stage, hasStory);
    return () => {
      observer.disconnect();
      stopGestures();
    };
  }, []);

  return (
    <div
      className="stage"
      id="stage"
      ref={stageRef}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a tab stop, so that the arrow keys scroll the zoomed screenshot.
      tabIndex={0}
      role="region"
      aria-label="Screenshot. Drag to move, pinch or Ctrl-scroll to zoom, arrow keys to scroll when zoomed in."
    >
      {item ? <Panes key={panesKey} view={view} item={item} /> : <StageEmpty />}
    </div>
  );
};
