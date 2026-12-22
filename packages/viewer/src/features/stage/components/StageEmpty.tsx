import { Shape } from '@storydiff/ui/react';

import { useViewer } from '../../../hooks/useViewer.ts';
import { formatNumber } from '../../../lib/format.ts';
import { getModel } from '../../../stores/viewer.ts';

/** What the stage says when no story is open. */
export const StageEmpty = () => {
  const filter = useViewer((state) => state.filter);
  const { browsable, unchanged, errors } = getModel();
  const hasStories = browsable.length > 0;
  const isUnchangedFilter = filter === 'unchanged';
  // NOTE: a story that could not be captured may have changed, so the report does not say that nothing did.
  const uncaptured = errors.length
    ? ` ${formatNumber(errors.length)} could not be captured, and may have changed: the list names them.`
    : '';
  const title =
    !hasStories && errors.length
      ? 'Not everything was compared'
      : !hasStories
        ? 'No visual changes'
        : isUnchangedFilter
          ? 'Nothing changed here'
          : 'No story matches';
  const text = !hasStories
    ? unchanged.length
      ? `${errors.length ? 'The other' : 'All'} ${formatNumber(unchanged.length)} stories look the same as on the base branch.${uncaptured}`
      : uncaptured.trim() || 'There are no stories in this report.'
    : isUnchangedFilter
      ? 'Unchanged stories look the same as on the base branch, so there is nothing to compare.'
      : 'No story with screenshots matches. Pick another group on the left.';
  return (
    <>
      <Shape />
      <strong>{title}</strong>
      <span>{text}</span>
    </>
  );
};
