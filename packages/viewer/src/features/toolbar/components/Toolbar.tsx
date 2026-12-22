import { useViewer } from '../../../hooks/useViewer.ts';
import { CompareModes } from './CompareModes.tsx';
import { DiffControls } from './DiffControls.tsx';
import { ThemeSelect } from './ThemeSelect.tsx';
import { ViewSwitches } from './ViewSwitches.tsx';
import { ZoomControls } from './ZoomControls.tsx';

/** The toolbar over the stage: how to compare, the theme, the diff layers, the zoom, and the view switches. */
export const Toolbar = () => {
  const hasStory = useViewer((state) => !!state.key);
  return (
    <div className="toolbar" id="toolbar" hidden={!hasStory}>
      <CompareModes />
      <div className="toolbar-end">
        <ThemeSelect />
        <DiffControls />
        <ZoomControls />
        <ViewSwitches />
      </div>
    </div>
  );
};
