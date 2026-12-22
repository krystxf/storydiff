import { useEffect } from 'react';

import { Shape } from '../../../components/Shape.tsx';
import { useViewer } from '../../../hooks/useViewer.ts';
import { formatReviewEnd } from '../../../lib/format.ts';
import { getProgress, type ViewerState } from '../../../stores/viewer.ts';

const selectEnd = (state: ViewerState): string => {
  const { done, rejected, total } = getProgress(state);
  return state.review?.ended ? formatReviewEnd(state.review.ended, { approved: done, rejected, total }) : '';
};

/** The review is over: the page gives way to a plain end screen with nothing to press. */
export const ReviewEnd = () => {
  const result = useViewer(selectEnd);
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
        <h1>storydiff</h1>
        <p className="review-end-result" id="review-end-result">
          {result}
        </p>
        <p>You can close this tab and go back to your terminal.</p>
      </div>
    </main>
  );
};
