import { formatStoryCount } from '../../../lib/format.ts';
import type { Model } from '../../../lib/model.ts';
import type { Filter } from '../../../stores/viewer.ts';

type EmptyText = { title: string; text: string };

/** What the stage says when no story is open. */
export const getEmptyText = (
  { browsable, count, failedCount }: Pick<Model, 'browsable' | 'count' | 'failedCount'>,
  filter: Filter,
): EmptyText => {
  if (browsable.length && filter === 'unchanged')
    return {
      title: 'Nothing changed here',
      text: 'Unchanged stories look the same as on the base branch, so there is nothing to compare.',
    };
  if (browsable.length) return { title: 'No story matches', text: 'No story with screenshots matches. Pick another group on the left.' };

  // A story that could not be captured may have changed, so the report does not say that nothing did.
  // It can be the same in one theme and have failed in another, so the ones that are the same are not counted here.
  if (failedCount) {
    const others = count.unchanged ? 'What was compared looks the same as on the base branch. ' : '';
    return {
      title: 'Not everything was compared',
      text: `${others}${formatStoryCount(failedCount)} could not be captured, and may have changed: the list says which.`,
    };
  }
  return {
    title: 'No visual changes',
    text: count.unchanged
      ? `Compared ${formatStoryCount(count.unchanged)} with the base branch: nothing changed.`
      : 'There are no stories in this report.',
  };
};
