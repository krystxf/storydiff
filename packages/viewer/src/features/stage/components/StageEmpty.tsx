import { Shape } from '../../../components/Shape.tsx';
import { formatNumber, formatStoryCount } from '../../../lib/format.ts';
import { useViewer } from '../../../hooks/useViewer.ts';
import { getModel } from '../../../stores/viewer.ts';

/** What the stage says when no story is open. */
export const StageEmpty = () => {
  const filter = useViewer((state) => state.filter);
  const { browsable, items, unchanged, failedCount } = getModel();
  const hasStories = browsable.length > 0;
  const isUnchangedFilter = filter === 'unchanged';
  const title = !hasStories ? 'No visual changes' : isUnchangedFilter ? 'Nothing changed here' : 'No story matches';
  const text = !hasStories
    ? `All ${formatNumber(unchanged.length)} stories look the same as on the base branch.`
    : isUnchangedFilter
      ? 'Unchanged stories look the same as on the base branch, so there is nothing to compare.'
      : 'No story with screenshots matches. Pick another group on the left.';
  if (!hasStories && failedCount > 0) {
    const rest = items.length ? ' Every other story looks the same as on the base branch.' : '';
    return (
      <>
        <Shape />
        <strong>Nothing to compare</strong>
        <span>{`${formatStoryCount(failedCount)} could not be captured.${rest}`}</span>
      </>
    );
  }
  return (
    <>
      <Shape />
      <strong>{title}</strong>
      <span>{text}</span>
    </>
  );
};
