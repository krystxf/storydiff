import { A11yIcon, CornersIcon, PlayIcon, Toggle } from '@storydiff/ui/react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { canGoLive, getCurrent, isLive } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';
import { setA11yOpen, setLive, toggleSidebar } from '../../../stores/viewSwitches.ts';

const selectSwitches = (state: ViewerState) => {
  const item = getCurrent(state);
  return {
    hasItem: !!item,
    canGoLive: canGoLive(state, item),
    isLive: isLive(state, item),
    isA11yOpen: state.isA11yOpen,
    isSidebarHidden: state.isSidebarHidden,
  };
};

/** Live stories (in a review), the accessibility panel, and the story list. */
export const ViewSwitches = () => {
  const switches = useViewer(selectSwitches);
  const hasLive = !!getModel().meta.live;
  const listLabel = switches.isSidebarHidden ? 'Show the story list' : 'Hide the story list';
  return (
    <>
      <Tip
        tip={switches.canGoLive ? 'Interactive stories from your Storybook build' : 'Only a story with a snapshot can be interactive'}
        shortcut="live"
      >
        <Toggle
          id="live-toggle"
          aria-label="Interactive stories"
          hidden={!hasLive || !switches.hasItem}
          disabled={!switches.canGoLive}
          pressed={switches.isLive}
          onPressedChange={() => setLive(!switches.isLive)}
        >
          <PlayIcon />
        </Toggle>
      </Tip>
      <Tip tip={switches.isA11yOpen ? 'Hide accessibility issues' : 'Show accessibility issues'} shortcut="a11y">
        <Toggle
          id="a11y"
          aria-label="Accessibility issues"
          aria-controls="a11y-panel"
          hidden={!switches.hasItem}
          pressed={switches.isA11yOpen}
          onPressedChange={setA11yOpen}
        >
          <A11yIcon />
        </Toggle>
      </Tip>
      <Tip tip={listLabel} shortcut="sidebar">
        <Toggle id="focus" aria-label={listLabel} pressed={switches.isSidebarHidden} onPressedChange={toggleSidebar}>
          <CornersIcon />
        </Toggle>
      </Tip>
    </>
  );
};
