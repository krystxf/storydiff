import { MenuIcon } from '../../../components/Icons.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { setListOpen } from '../../../stores/viewer.ts';
import { Pager } from './Pager.tsx';
import { StoryFacts } from './StoryFacts.tsx';
import { StoryTitle } from './StoryTitle.tsx';

/** The head of the detail pane: the list button (on a phone), the story's title and facts, and the pager. */
export const StoryHeader = () => {
  const isListOpen = useViewer((state) => state.isListOpen);
  const handleToggleList = (): void => setListOpen(!isListOpen);
  return (
    <header className="detail-head">
      <button
        type="button"
        className="icon-button only-narrow"
        id="show-list"
        aria-label="Show the story list"
        aria-expanded={isListOpen}
        onClick={handleToggleList}
      >
        <MenuIcon />
      </button>
      <div className="detail-title">
        <StoryTitle />
        <StoryFacts />
      </div>
      <Pager />
    </header>
  );
};
