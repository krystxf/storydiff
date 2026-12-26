import { IconButton, MenuIcon } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { setListOpen } from '../../../stores/viewSwitches.ts';
import { Discussion } from '../../discussion/components/Discussion.tsx';
import { useIsAboveStory } from '../../discussion/hooks/useIsAboveStory.ts';
import { Pager } from './Pager.tsx';
import { StoryFacts } from './StoryFacts.tsx';
import { StoryTitle } from './StoryTitle.tsx';

/** The head of the detail pane: the list button (on a phone), the story's title and facts, the pager, and
 *  under them what was said about the story, when that is not in the sidebar. */
export const StoryHeader = () => {
  const isListOpen = useViewer((state) => state.isListOpen);
  const isAboveStory = useIsAboveStory();
  const handleToggleList = (): void => setListOpen(!isListOpen);
  return (
    <div className="col-span-full row-start-2 min-w-0">
      <header className="detail-head">
        <IconButton
          className="only-narrow"
          id="show-list"
          aria-label="Show the story list"
          aria-expanded={isListOpen}
          onClick={handleToggleList}
        >
          <MenuIcon />
        </IconButton>
        <div className="detail-title">
          <StoryTitle />
          <StoryFacts />
        </div>
        <Pager />
      </header>
      <div className="mx-6 narrow:mx-3">{isAboveStory ? <Discussion /> : null}</div>
    </div>
  );
};
