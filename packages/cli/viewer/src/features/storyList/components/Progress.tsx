import { Button } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatNumber, formatReviewEnd } from '../../../lib/format.ts';
import { focusStoryTree } from '../../../lib/treeFocus.ts';
import { askApproveAll, askSubmit, canSubmit } from '../../../stores/reviewDialogs.ts';
import { formatEverywhere, getProgress, hasUndecided, isReviewOver, type Progress as Counts } from '../../../stores/selectors.ts';
import { clearViewed } from '../../../stores/viewed.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';

const FILE_NOTE = 'Your marks are saved in this browser only. Nobody else sees them, and they do not approve anything.';
const FILE_NOTE_UNSAVED =
  'This browser does not let the page save your marks, so they last until you close it. They do not approve anything.';
const formatReviewNote = (): string =>
  `Decisions are saved on this computer. A decision is for the whole story, ${formatEverywhere()}. When every story is approved the command that opened this report continues. Otherwise press Submit review to send your decisions.`;
const COMMENT_NOTE =
  'Your decisions stay on this page until you post them. A decision is for the whole story, in every theme. Submit review gives you a comment to post on the pull request.';
const WAITING_NOTE = 'Saving… The command that opened this report has not answered yet.';

const formatNote = (state: ViewerState): string => {
  const { review } = state;
  if (!review) return state.canKeepViewed ? FILE_NOTE : FILE_NOTE_UNSAVED;
  if (review.kind === 'comment') return COMMENT_NOTE;
  if (review.error) return review.error;
  if (!review.ended) return review.isWaiting ? WAITING_NOTE : formatReviewNote();
  const { done, rejected, total } = getProgress(state);
  return formatReviewEnd(review.ended, { approved: done, rejected, total, failed: getModel().failedCount });
};

const formatProgress = ({ done, rejected, total, approvedBefore }: Counts, isReview: boolean): string => {
  if (!isReview) return `${formatNumber(done)} of ${formatNumber(total)} viewed`;
  if (!total && approvedBefore) return 'Every story is approved on the pull request';
  const text = `${formatNumber(done + rejected)} of ${formatNumber(total)} decided: ${formatNumber(done)} approved, ${formatNumber(rejected)} rejected`;
  return approvedBefore ? `${text} (${formatNumber(approvedBefore)} more approved on the pull request)` : text;
};

const selectProgress = (state: ViewerState) => ({
  ...getProgress(state),
  note: formatNote(state),
  isReview: !!state.review,
  hasError: !!state.review?.error,
  hasUndecided: hasUndecided(state),
  isOver: isReviewOver(state),
  canSubmit: canSubmit(state),
});

const handleClear = (): void => {
  clearViewed();
  focusStoryTree();
};

const formatWidth = (count: number, total: number): string => `${total ? (count / total) * 100 : 0}%`;

/** Viewed marks (a file) or the review's decisions (storydiff --review): a count, a bar, and a note. */
export const Progress = () => {
  const progress = useViewer(selectProgress);
  const { visual } = getModel();
  const { done, rejected, total, isReview } = progress;
  return (
    <div className="progress" id="progress" hidden={!visual.length}>
      <div className="progress-line">
        <span id="progress-text">{formatProgress(progress, isReview)}</span>
        <button type="button" className="link-button" id="clear-viewed" hidden={!done || isReview} onClick={handleClear}>
          Clear
        </button>
      </div>
      <div className="progress-bar" aria-hidden="true">
        <span id="progress-fill" style={{ width: formatWidth(done, total) }} />
        <span id="progress-fill-rejected" style={{ width: formatWidth(rejected, total) }} />
      </div>
      <p className={progress.hasError ? 'progress-note error' : 'progress-note'} id="progress-note" role="status">
        {progress.note}
      </p>
      <div className="review-actions" id="review-actions" hidden={!isReview}>
        <Button id="approve-all" disabled={!progress.hasUndecided || progress.isOver} onClick={askApproveAll}>
          Approve all
        </Button>
        <Button variant="primary" className="submit-button" id="submit-review" disabled={!progress.canSubmit} onClick={askSubmit}>
          Submit review
        </Button>
      </div>
    </div>
  );
};
