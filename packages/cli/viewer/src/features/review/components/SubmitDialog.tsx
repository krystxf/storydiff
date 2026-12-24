// Submit with stories still undecided: the reviewer is asked first.

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatStoryCount } from '../../../lib/format.ts';
import { closeSubmitAsk, submitReview } from '../../../stores/reviewDialogs.ts';
import { getProgress } from '../../../stores/selectors.ts';
import type { ViewerState } from '../../../stores/viewer.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const selectSubmit = (state: ViewerState) => {
  const { done, rejected, total } = getProgress(state);
  return { isOpen: state.isSubmitAskOpen, open: total - done - rejected };
};

const formatQuestion = (open: number): string =>
  `${formatStoryCount(open)} ${open === 1 ? 'is' : 'are'} not reviewed yet. ${open === 1 ? 'It' : 'They'} will be reported as not reviewed.`;

export const SubmitDialog = () => {
  const { isOpen, open } = useViewer(selectSubmit);
  return (
    <ConfirmDialog
      id="submit"
      isOpen={isOpen}
      title="Submit review?"
      text={formatQuestion(open)}
      yes="Submit"
      no="Keep reviewing"
      onYes={submitReview}
      onNo={closeSubmitAsk}
      returnTo="submit-review"
    />
  );
};
