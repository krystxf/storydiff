import { Shape, Wordmark } from '@storydiff/ui/react';
import { useEffect } from 'react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatReviewEnd } from '../../../lib/format.ts';
import { getProgress } from '../../../stores/selectors.ts';
import { getModel, type ViewerState } from '../../../stores/viewer.ts';

const selectEnd = (state: ViewerState): string => {
  const { done, rejected, total } = getProgress(state);
  return state.review?.ended
    ? formatReviewEnd(state.review.ended, { approved: done, rejected, total, failed: getModel().failedCount })
    : '';
};

/** The review is over: the page gives way to a plain end screen with nothing to press. */
export const ReviewEnd = () => {
  const result = useViewer(selectEnd);
  // A story once, whatever failed in it: the reasons were in the page, and are in the terminal.
  const failed = [...new Map(getModel().errors.map((error) => [error.id, `${error.title} › ${error.name}`]))];
  useEffect(() => {
    document.title = 'Storydiff review finished';
    try {
      // NOTE: browsers only let a script close a window a script opened; the screen stays when it does nothing.
      window.close();
    } catch {
      // NOTE: nothing to do; the end screen says what to do next.
    }
  }, []);
  return (
    <main className="review-end" id="review-end">
      <div className="review-end-card">
        <Shape />
        <Wordmark />
        <p className="review-end-result" id="review-end-result">
          {result}
        </p>
        {failed.length ? (
          <ul className="review-end-errors" id="review-end-errors" aria-label="Could not be captured">
            {failed.map(([id, name]) => (
              <li key={id}>{name}</li>
            ))}
          </ul>
        ) : null}
        <p>You can close this tab and go back to your terminal.</p>
      </div>
    </main>
  );
};
