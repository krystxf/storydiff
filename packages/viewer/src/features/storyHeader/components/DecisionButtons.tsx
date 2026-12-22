import { CheckIcon, CrossIcon } from '../../../components/Icons.tsx';
import { Tip } from '../../../components/Tip.tsx';
import { formatThemeList } from '../../../lib/format.ts';
import { getToReview } from '../../../lib/model.ts';
import { useViewer } from '../../../hooks/useViewer.ts';
import {
  askReject,
  getCurrent,
  getModel,
  getStoryState,
  isViewed,
  markViewed,
  withdrawApproval,
  type ViewerState,
} from '../../../stores/viewer.ts';

const selectDecision = (state: ViewerState) => {
  const item = getCurrent(state);
  const isReview = !!state.review;
  const storyState = getStoryState(state, item);
  const themes = isReview && item ? getToReview(getModel(), item).map((v) => v.theme) : [];
  return {
    isReview,
    isOver: !!state.review?.ended,
    // NOTE: only what changed is reviewed. In a review the buttons decide the story, so they are there on a
    // theme it did not change in too.
    isHidden: !item || (isReview ? themes.length === 0 : item.status === 'unchanged'),
    isOn: isReview ? storyState === 'approved' : !!item && isViewed(state, item),
    isRejected: storyState === 'rejected',
    // NOTE: a decision covers every theme the story changed in; the buttons say so when there are several.
    themesNote: themes.length > 1 ? `For the ${formatThemeList(themes)} themes` : undefined,
  };
};

const formatViewedTip = ({ isReview, isOn }: { isReview: boolean; isOn: boolean }): string => {
  if (isReview) return isOn ? 'Approved: Withdraw takes it back' : 'Approve this story';
  return isOn ? 'Mark as not viewed' : 'Mark as viewed';
};
const formatViewedLabel = ({ isReview, isOn }: { isReview: boolean; isOn: boolean }): string => {
  if (!isReview) return 'Viewed';
  return isOn ? 'Approved' : 'Approve';
};
// NOTE: the button goes with the approval: Approve, in its place, takes the focus.
const handleWithdraw = (): void => {
  withdrawApproval();
  document.getElementById('viewed')?.focus();
};
const handleReject = (): void => askReject();

/** Viewed (a file: a note in this browser) or Approve and Reject (a review: decisions for the CLI). */
export const DecisionButtons = () => {
  const decision = useViewer(selectDecision);
  return (
    <>
      <Tip tip={formatViewedTip(decision)} shortcut="viewed" note={decision.isReview ? decision.themesNote : 'Saved in this browser only'}>
        <button
          type="button"
          className="text-button viewed-button"
          id="viewed"
          aria-pressed={decision.isOn}
          hidden={decision.isHidden}
          disabled={decision.isReview && decision.isOver}
          onClick={markViewed}
        >
          <CheckIcon />
          <span>{formatViewedLabel(decision)}</span>
          <kbd aria-hidden="true">V</kbd>
        </button>
      </Tip>
      {decision.isReview && decision.isOn && !decision.isHidden ? (
        <button
          type="button"
          className="text-button viewed-button withdraw-button"
          id="withdraw-approval"
          aria-label="Withdraw approval"
          disabled={decision.isOver}
          onClick={handleWithdraw}
        >
          Withdraw
        </button>
      ) : null}
      <Tip
        tip={decision.isRejected ? 'Edit the reason or withdraw the rejection' : 'Reject this story'}
        shortcut="reject"
        note={decision.themesNote}
      >
        <button
          type="button"
          className="text-button viewed-button reject-button"
          id="reject-story"
          aria-pressed={decision.isRejected}
          hidden={!decision.isReview || decision.isHidden}
          disabled={decision.isOver}
          onClick={handleReject}
        >
          <CrossIcon />
          <span>{decision.isRejected ? 'Rejected' : 'Reject'}</span>
          <kbd aria-hidden="true">R</kbd>
        </button>
      </Tip>
    </>
  );
};
