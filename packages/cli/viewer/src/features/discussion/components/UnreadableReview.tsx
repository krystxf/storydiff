import { WarningIcon } from '@storydiff/ui/react';

import { getModel, viewerStore } from '../../../stores/viewer.ts';

/** Over the open story: the review is there, but a newer storydiff wrote it, in a form this page does not know. */
export const UnreadableReview = () => {
  if (viewerStore.get().reviewData.kind !== 'unreadable') return null;
  const { meta } = getModel();
  return (
    <section className="notice" id="unreadable-review" aria-label="The review cannot be shown">
      <WarningIcon />
      <p>
        This report cannot show the review of its pull request. Push to the pull request to get a new report, or read the review{' '}
        {meta.prUrl ? <a href={meta.prUrl}>on the pull request</a> : 'on the pull request'}.
      </p>
    </section>
  );
};
