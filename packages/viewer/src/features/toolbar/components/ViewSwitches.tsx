import { A11yIcon, CornersIcon, PlayIcon } from '../../../components/Icons.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { Toggle } from '../../../components/ui/Toggle.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { canGoLive, getCurrent, getModel, isLive, setA11yOpen, setLive, toggleSidebar, type ViewerState } from '../../../stores/viewer.ts';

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
          className="icon-button"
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
          className="icon-button"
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
        <Toggle
          className="icon-button"
          id="focus"
          aria-label={listLabel}
          pressed={switches.isSidebarHidden}
          onPressedChange={toggleSidebar}
        >
          <CornersIcon />
        </Toggle>
      </Tip>
    </>
  );
};
