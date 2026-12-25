// The story list: the wordmark and the report's facts, the tally (the summary and the filter), the
// search, the viewed marks or the review's progress, the reviewers, the tree of stories, and what was said about
// the open one. On a phone it is a drawer, inert while it is closed so that Tab does not wander into it.

import { NARROW_QUERY, useMediaQuery } from '../../../hooks/useMediaQuery.ts';
import { useViewer } from '../../../hooks/useViewer.ts';
import { Discussion } from '../../discussion/components/Discussion.tsx';
import { Reviewers } from '../../discussion/components/Reviewers.tsx';
import { useIsAboveStory } from '../../discussion/hooks/useIsAboveStory.ts';
import { Brand } from './Brand.tsx';
import { Progress } from './Progress.tsx';
import { Search } from './Search.tsx';
import { StoryTree } from './StoryTree.tsx';
import { Tally } from './Tally.tsx';

export const Sidebar = () => {
  const isListOpen = useViewer((state) => state.isListOpen);
  const isNarrow = useMediaQuery(NARROW_QUERY);
  const isAboveStory = useIsAboveStory();
  return (
    <aside className="sidebar" aria-label="Stories" inert={isNarrow && !isListOpen}>
      <Brand />
      <Tally />
      <Search />
      <Progress />
      <Reviewers />
      <StoryTree />
      {isAboveStory ? null : <Discussion />}
    </aside>
  );
};
