// What the page shows, worked out from the state and the report. Nothing here changes them.

import { formatFact, formatStoryName } from '../lib/format.ts';
import {
  getIssueCount,
  getStoryId,
  getStoryLooks,
  getStoryStatus,
  getToReview,
  getVisualVariants,
  getWorst,
  hasSnapshots,
  type Item,
} from '../lib/model.ts';
import { getModel, getPosted, viewerStore, type ViewerState } from './viewer.ts';

const { get } = viewerStore;

export const getCurrent = (state: ViewerState = get()): Item | null => (state.key ? (getModel().byKey.get(state.key) ?? null) : null);
const isMatch = (state: ViewerState, item: Item): boolean =>
  !state.query || `${formatStoryName(item)} ${item.theme}`.toLowerCase().includes(state.query);
/** A result's filter shows the stories of that result (their worst theme's), each in a theme with that result. */
const isInFilter = (state: ViewerState, item: Item): boolean =>
  state.filter === 'all'
    ? true
    : state.filter === 'a11y'
      ? getIssueCount(item) > 0
      : item.status === state.filter && getStoryStatus(getModel(), item) === state.filter;
export const isPassing = (state: ViewerState, item: Item): boolean => isInFilter(state, item) && isMatch(state, item);

/** One capture per story that passes the filter and the search: the open one, else the one in the current theme, else the first. */
export const getShown = (state: ViewerState = get()): Item[] => {
  const stories = [...new Set(getModel().browsable.map(getStoryId))];
  return stories.flatMap((story) => {
    const all = getModel().variants.get(story) ?? [];
    const passing = all.filter((v) => isPassing(state, v));
    const [first] = passing;
    if (!first) return [];
    return [all.find((v) => v.key === state.key) ?? passing.find((v) => v.theme === state.theme) ?? first];
  });
};
/** The text-only unchanged stories the list shows under the tree. */
export const getTextOnlyShown = (state: ViewerState): Item[] =>
  state.filter === 'all' || state.filter === 'unchanged'
    ? getModel().textOnly.filter((item) => isMatch(state, item) && isInFilter(state, item))
    : [];

export const isViewed = (state: ViewerState, item: Item): boolean => !!item.look && state.viewed.has(item.look);
export const isRejected = (state: ViewerState, item: Item): boolean =>
  !!state.review && !!item.look && Object.hasOwn(state.review.rejected, item.look);
export const isDecided = (state: ViewerState, item: Item): boolean => isViewed(state, item) || isRejected(state, item);
/** A story's row is viewed (in review: approved) when every capture of it that needs a look is, and rejected when any is. */
export const isStoryViewed = (state: ViewerState, item: Item): boolean => {
  const toReview = getToReview(getModel(), item);
  return toReview.length > 0 && toReview.every((v) => isViewed(state, v));
};
export const isStoryRejected = (state: ViewerState, item: Item): boolean => getToReview(getModel(), item).some((v) => isRejected(state, v));

/** The reviewer's message about a story: the reason it is rejected with, or a comment. Null when there is none. */
export const getMessage = (state: ViewerState, item: Item): string | null => {
  const [look = ''] = getToReview(getModel(), item).flatMap((v) => (v.look && isRejected(state, v) ? [v.look] : []));
  if (look) return state.review?.rejected[look] ?? null;
  // NOTE: one theme alone can have it, when the others changed since it was written.
  const messages = getStoryLooks(getModel(), item).map((other) => state.review?.messages[other]);
  return messages.find(Boolean) ?? null;
};

export type StoryState = 'rejected' | 'approved' | 'open';
/** Review mode: what was decided about a story, in all its themes; 'open' also when a theme changed again after
 *  the story was approved. null: nothing of it changed. */
export const getStoryState = (state: ViewerState, item: Item | null): StoryState | null => {
  if (!item || !getToReview(getModel(), item).length) return null;
  if (isStoryRejected(state, item)) return 'rejected';
  return isStoryViewed(state, item) ? 'approved' : 'open';
};

/** What the reviews on the pull request decided about a story, in all its themes; null while it waits for one. */
export const getPostedState = (item: Item): 'approved' | 'rejected' | null => {
  const states = getToReview(getModel(), item).map(({ key }) => getPosted().get(key));
  if (states.includes('rejected')) return 'rejected';
  return states.length && states.every((s) => s === 'approved') ? 'approved' : null;
};
/** Whether the reviewer is asked about a story: not when they decided it, or when it is approved on the pull request. */
export const isUndecided = (state: ViewerState, item: Item): boolean =>
  getStoryState(state, item) === 'open' && getPostedState(item) !== 'approved';

/** Review mode, an undecided story that was (partly) approved before: which themes are asked about again, and why. */
const formatReopened = (state: ViewerState, item: Item): string => {
  const all = getToReview(getModel(), item);
  const open = all.filter((v) => !isDecided(state, v));
  const hasChanged = open.some((v) => !!v.look && !!state.review?.changedSince.has(v.look));
  if (!open.length || (open.length === all.length && !hasChanged)) return '';
  const themes = getModel().themes.length > 1 ? `${open.map((v) => v.theme).join(' + ')} ` : '';
  return hasChanged ? `${themes}changed since you approved` : `${themes}not approved yet`;
};

/** A row's second line: the themes that need a look (when there are several), then what changed in the shown one. */
export const formatRowSub = (state: ViewerState, item: Item): string => {
  const worst = getWorst(getModel(), item);
  const reopened = state.review && getStoryState(state, item) === 'open' ? formatReopened(state, item) : '';
  if (reopened) return `${reopened} · ${formatFact(worst)}`;
  const visual = getVisualVariants(getModel(), item);
  const themes = getModel().themes.length > 1 && visual.length ? `${visual.map((v) => v.theme).join(' + ')} · ` : '';
  const mark = isStoryViewed(state, item)
    ? state.review
      ? 'Approved · '
      : 'Viewed · '
    : isStoryRejected(state, item)
      ? 'Rejected · '
      : getMessage(state, item)
        ? 'Commented · '
        : '';
  return `${mark}${themes}${formatFact(item.status === 'unchanged' ? worst : item)}`;
};

export type Progress = {
  done: number;
  rejected: number;
  total: number;
  /** Stories approved on the pull request, which the reviewer is not asked about: not in `total`. */
  approvedBefore: number;
};
/** In a review the stories are counted, each with all its themes; in a file, the captures. */
export const getProgress = (state: ViewerState): Progress => {
  if (!state.review)
    return {
      done: getModel().visual.filter((item) => isViewed(state, item)).length,
      rejected: 0,
      total: getModel().visual.length,
      approvedBefore: 0,
    };
  const asked = getModel().reviewStories.filter((item) => getStoryState(state, item) !== 'open' || getPostedState(item) !== 'approved');
  const states = asked.map((item) => getStoryState(state, item));
  return {
    done: states.filter((s) => s === 'approved').length,
    rejected: states.filter((s) => s === 'rejected').length,
    total: states.length,
    approvedBefore: getModel().reviewStories.length - asked.length,
  };
};
/** Review mode: how many stories are undecided, and how many of those the filter or the search hides. */
export const countUndecided = (state: ViewerState): { open: number; hidden: number } => {
  const shown = new Set(getShown(state).map(getStoryId));
  const open = getModel().reviewStories.filter((item) => isUndecided(state, item));
  return { open: open.length, hidden: open.filter((item) => !shown.has(getStoryId(item))).length };
};
export const isReviewOver = (state: ViewerState): boolean => !!state.review?.ended;
export const hasUndecided = (state: ViewerState): boolean =>
  state.review
    ? getModel().reviewStories.some((item) => isUndecided(state, item))
    : getModel().visual.some((item) => !isDecided(state, item));

/** Stories show rendered wherever there is a snapshot; one whose snapshot failed stays on the screenshots. */
const isRendered = (state: ViewerState, item: Item | null): boolean => !!item && hasSnapshots(item, state.mode);
/** A story runs live where it has an id to open it by and a snapshot to size it by (most stories). */
export const canGoLive = (state: ViewerState, item: Item | null): boolean =>
  !!getModel().meta.live && !!item?.id && isRendered(state, item) && (item.status !== 'removed' || !!getModel().meta.live?.base);
export const isLive = (state: ViewerState, item: Item | null): boolean => state.isLiveOn && canGoLive(state, item);
export const hasDiff = (item: Item | null): boolean => item?.status === 'changed' && !!item.images?.diff;
/** The overlays are drawn from the screenshots' diff. A live story is another origin, so this page cannot
 *  measure where its content sits, and it can render differently from its screenshot: no highlight over it. */
export const isDiffShown = (state: ViewerState, item: Item | null): boolean => hasDiff(item) && !isLive(state, item);
