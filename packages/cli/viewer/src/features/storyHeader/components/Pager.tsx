import { ChevronLeftIcon, ChevronRightIcon, IconButton } from '@storydiff/ui/react';

import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { stepStory } from '../../../stores/navigation.ts';
import { getShown } from '../../../stores/selectors.ts';
import type { ViewerState } from '../../../stores/viewer.ts';
import { DecisionButtons } from './DecisionButtons.tsx';

const selectPosition = (state: ViewerState) => {
  const shown = getShown(state);
  return { at: shown.findIndex((item) => item.key === state.key), total: shown.length };
};
const handlePrevious = (): void => stepStory(-1);
const handleNext = (): void => stepStory(1);

/** The decision buttons, where the story is in the list, and the previous and next buttons. A button at the end of the
 *  list is aria-disabled: a disabled one would drop the focus, to the page, as the last press got there. */
export const Pager = () => {
  const { at, total } = useViewer(selectPosition);
  return (
    <div className="pager">
      <DecisionButtons />
      <span className="position" id="position">
        {at < 0 ? '' : `${at + 1} of ${total}`}
      </span>
      <Tip tip="Previous story" shortcut="prev">
        <IconButton id="prev" aria-label="Previous story" aria-disabled={at <= 0 ? 'true' : undefined} onClick={handlePrevious}>
          <ChevronLeftIcon />
        </IconButton>
      </Tip>
      <Tip tip="Next story" shortcut="next">
        <IconButton id="next" aria-label="Next story" aria-disabled={at < 0 || at >= total - 1 ? 'true' : undefined} onClick={handleNext}>
          <ChevronRightIcon />
        </IconButton>
      </Tip>
    </div>
  );
};
