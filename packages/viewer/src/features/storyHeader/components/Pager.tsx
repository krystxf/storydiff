import { ChevronLeftIcon, ChevronRightIcon } from '../../../components/Icons.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { getShown, stepStory, type ViewerState } from '../../../stores/viewer.ts';
import { DecisionButtons } from './DecisionButtons.tsx';

const selectPosition = (state: ViewerState) => {
  const shown = getShown(state);
  return { at: shown.findIndex((item) => item.key === state.key), total: shown.length };
};
const handlePrevious = (): void => stepStory(-1);
const handleNext = (): void => stepStory(1);

/** The decision buttons, where the story is in the list, and the previous and next buttons. */
export const Pager = () => {
  const { at, total } = useViewer(selectPosition);
  return (
    <div className="pager">
      <DecisionButtons />
      <span className="position" id="position">
        {at < 0 ? '' : `${at + 1} of ${total}`}
      </span>
      <Tip tip="Previous story" shortcut="prev">
        <button type="button" className="icon-button" id="prev" aria-label="Previous story" disabled={at <= 0} onClick={handlePrevious}>
          <ChevronLeftIcon />
        </button>
      </Tip>
      <Tip tip="Next story" shortcut="next">
        <button
          type="button"
          className="icon-button"
          id="next"
          aria-label="Next story"
          disabled={at < 0 || at >= total - 1}
          onClick={handleNext}
        >
          <ChevronRightIcon />
        </button>
      </Tip>
    </div>
  );
};
