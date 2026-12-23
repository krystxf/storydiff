import { formatNumber } from '../../../lib/format.ts';
import type { Model } from '../../../lib/model.ts';
import type { Filter } from '../../../stores/viewer.ts';

type EmptyText = { title: string; text: string };

/** What the stage says when no story is open. */
export const getEmptyText = (
  { browsable, unchanged, errors }: Pick<Model, 'browsable' | 'unchanged' | 'errors'>,
  filter: Filter,
): EmptyText => {
  if (browsable.length && filter === 'unchanged')
    return {
      title: 'Nothing changed here',
      text: 'Unchanged stories look the same as on the base branch, so there is nothing to compare.',
    };
  if (browsable.length) return { title: 'No story matches', text: 'No story with screenshots matches. Pick another group on the left.' };

  // A story that could not be captured may have changed, so the report does not say that nothing did.
  if (errors.length) {
    const others = unchanged.length ? `The other ${formatNumber(unchanged.length)} stories look the same as on the base branch. ` : '';
    return {
      title: 'Not everything was compared',
      text: `${others}${formatNumber(errors.length)} could not be captured, and may have changed: the list names them.`,
    };
  }
  return {
    title: 'No visual changes',
    text: unchanged.length
      ? `All ${formatNumber(unchanged.length)} stories look the same as on the base branch.`
      : 'There are no stories in this report.',
  };
};
