import { Wordmark } from '@storydiff/ui/react';

import { getModel, viewerStore } from '../../../stores/viewer.ts';
import { getReportLink } from '../../review/utils/reviewComment.ts';

/** The wordmark and what the report is of: the pull request, the label, the commit and when. */
export const Brand = () => {
  const { meta } = getModel();
  const { reviewData } = viewerStore.get();
  return (
    <header className="brand">
      <Wordmark />
      <p className="meta" id="meta">
        {meta.prUrl ? (
          <span>
            <a href={meta.prUrl}>{meta.prLabel}</a>
          </span>
        ) : null}
        {meta.label ? <span>{meta.label}</span> : null}
        {meta.sha ? <span>{meta.sha}</span> : null}
        <span>{meta.generated}</span>
        {reviewData.kind === 'data' ? (
          <span>
            <a id="latest-report" href={getReportLink(reviewData.data)}>
              Latest report
            </a>
          </span>
        ) : null}
      </p>
    </header>
  );
};
