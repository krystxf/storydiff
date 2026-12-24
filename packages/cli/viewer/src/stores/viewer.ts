// The viewer's state and what changes it. One store holds what the page shows; the actions here are
// its only writers. Components read it with useViewer (hooks/useViewer.ts), and the keyboard, the
// command menu and the buttons all call the same actions.
//
// In a file, "viewed" marks are this reader's notes: kept in this browser, sent nowhere, approving
// nothing, and remembered by how a story looks, so a mark carries over to the next report until the
// story changes again. When the CLI opened the report (`storydiff --review`), "viewed" is
// "approved": the CLI's server keeps the decisions (features/review/api/reviewClient.ts), a story
// is decided as a whole in all its themes, and `review` holds the state of that conversation. In a
// report of a pull request the page itself keeps the decisions (features/review/api/commentReview.ts),
// until the reviewer posts them as a comment.

import { createStore } from 'zustand';

import { formatFact, formatStoryName } from '../lib/format.ts';
import {
  createModel,
  getIssueCount,
  getStoryId,
  getStoryLooks,
  getStoryStatus,
  getToReview,
  getVisualVariants,
  getWorst,
  hasSnapshots,
  type DiffStatus,
  type Item,
  type Model,
} from '../lib/model.ts';
import type { ReviewDataResult } from '../lib/reviewData.ts';
import type { ReviewDraft } from '../lib/reviewDraft.ts';

export type Filter = 'all' | 'a11y' | DiffStatus;
export type CompareMode = '2up' | '1up' | 'swipe' | 'overlay';
export type Mode = CompareMode | 'single';
type ReviewEnd = 'approved' | 'submitted' | 'stopped';

/** A decision that could not be saved: what did not happen, why, and how to try it again. */
type SaveFailure = { what: string; error: string; retry: () => void };

export type ReviewView = {
  /** Where the decisions go: to the CLI that opened the report, or into a comment on the pull request. */
  kind: 'cli' | 'comment';
  /** The reasons of the rejected captures, by look. */
  rejected: Readonly<Record<string, string>>;
  /** What the reviewer says about captures that are not rejected, by look (in a comment only). */
  messages: Readonly<Record<string, string>>;
  /** Captures approved before at other pixels: their story changed since it was approved. */
  changedSince: ReadonlySet<string>;
  ended: ReviewEnd | null;
  /** The state could not be loaded. */
  error: string;
  failure: SaveFailure | null;
  /** A decision was sent, and the answer takes longer than it should. */
  isWaiting: boolean;
};

export type ViewerState = {
  filter: Filter;
  /** The search field as typed. */
  search: string;
  /** What the search matches: the field trimmed and in lower case. */
  query: string;
  key: string | null;
  theme: string;
  /** The mode on screen: a story with nothing to compare shows alone. */
  mode: Mode;
  /** The compare mode chosen: the next changed story opens in it. */
  compareMode: CompareMode;
  opacity: number;
  isA11yOpen: boolean;
  /** The changed pixels in green over the new version. */
  isDiffOn: boolean;
  /** Dim all but the changed areas. */
  isFocusDiffOn: boolean;
  /** Blink the highlight. */
  isFlashOn: boolean;
  /** Stories served by the CLI (--review) run for real. */
  isLiveOn: boolean;
  isSidebarHidden: boolean;
  /** On a phone: the list drawer is open. */
  isListOpen: boolean;
  isShowingBefore: boolean;
  collapsed: ReadonlySet<string>;
  /** Viewed looks (in a review: approved). */
  viewed: ReadonlySet<string>;
  /** The browser lets the page save the marks. */
  canKeepViewed: boolean;
  review: ReviewView | null;
  /** The decisions that came with the link, until the reader drops them. Anyone can write a link. */
  carried: ReviewDraft | null;
  /** What was said and decided on the pull request, when the action wrote it into the report. */
  reviewData: ReviewDataResult;
  isPaletteOpen: boolean;
  /** The key of the story being rejected or commented on: the dialog for a message is open. */
  rejectingKey: string | null;
  /** The message in the dialog is a comment, and rejects nothing. */
  isCommenting: boolean;
  isSubmitAskOpen: boolean;
  isApproveAllAskOpen: boolean;
  /** The comment to post is on the page. */
  isCommentOpen: boolean;
  /** The comments the reviewer has copied. */
  copied: ReadonlySet<string>;
  isShortcutsOpen: boolean;
  isThemeMenuOpen: boolean;
  /** A live story has the focus: the page's shortcuts do not reach the page. */
  isKeyboardInStory: boolean;
  /** Why the last key or button did nothing; empty most of the time. */
  hint: string;
  /** Bumped when a story opens: the stage plays its settle animation. */
  openCount: number;
  /** Bumped when the list should scroll to the current row. */
  revealCount: number;
  /** A folder of the crumbs to scroll the list to. */
  revealFolder: { path: readonly string[]; count: number } | null;
};

export const createInitialState = (): ViewerState => ({
  filter: 'all',
  search: '',
  query: '',
  key: null,
  theme: '',
  mode: '2up',
  compareMode: '2up',
  opacity: 50,
  isA11yOpen: false,
  isDiffOn: true,
  isFocusDiffOn: false,
  isFlashOn: false,
  isLiveOn: false,
  isSidebarHidden: false,
  isListOpen: false,
  isShowingBefore: false,
  collapsed: new Set(),
  viewed: new Set(),
  canKeepViewed: true,
  review: null,
  carried: null,
  reviewData: { kind: 'none' },
  isPaletteOpen: false,
  rejectingKey: null,
  isCommenting: false,
  isSubmitAskOpen: false,
  isApproveAllAskOpen: false,
  isCommentOpen: false,
  copied: new Set(),
  isShortcutsOpen: false,
  isThemeMenuOpen: false,
  isKeyboardInStory: false,
  hint: '',
  openCount: 0,
  revealCount: 0,
  revealFolder: null,
});

const store = createStore<ViewerState>(createInitialState);
const { getState: get } = store;
/** The store, with `get` for what reads it outside React (the keyboard, the command menu, the review client). */
export const viewerStore = { ...store, get };

let model: Model = createModel({
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '', scale: 2 },
  totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
  items: [],
  styles: {},
});
export const getModel = (): Model => model;
/** What the reviews on the pull request decided about each capture, by key. */
let posted: ReadonlyMap<string, 'approved' | 'rejected' | 'pending' | 'blocked'> = new Map();
/** The page opens another report. */
export const setReport = (nextModel: Model, nextPosted: typeof posted): void => {
  model = nextModel;
  posted = nextPosted;
};

// ---- what is on screen -----------------------------------------------------------------------

export const getCurrent = (state: ViewerState = get()): Item | null => (state.key ? (model.byKey.get(state.key) ?? null) : null);
const isMatch = (state: ViewerState, item: Item): boolean =>
  !state.query || `${formatStoryName(item)} ${item.theme}`.toLowerCase().includes(state.query);
/** A result's filter shows the stories of that result (their worst theme's), each in a theme with that result. */
const isInFilter = (state: ViewerState, item: Item): boolean =>
  state.filter === 'all'
    ? true
    : state.filter === 'a11y'
      ? getIssueCount(item) > 0
      : item.status === state.filter && getStoryStatus(model, item) === state.filter;
export const isPassing = (state: ViewerState, item: Item): boolean => isInFilter(state, item) && isMatch(state, item);

/** One capture per story that passes the filter and the search: the open one, else the one in the current theme, else the first. */
export const getShown = (state: ViewerState = get()): Item[] => {
  const stories = [...new Set(model.browsable.map(getStoryId))];
  return stories.flatMap((story) => {
    const all = model.variants.get(story) ?? [];
    const passing = all.filter((v) => isPassing(state, v));
    const [first] = passing;
    if (!first) return [];
    return [all.find((v) => v.key === state.key) ?? passing.find((v) => v.theme === state.theme) ?? first];
  });
};
/** The text-only unchanged stories the list shows under the tree. */
export const getTextOnlyShown = (state: ViewerState): Item[] =>
  state.filter === 'all' || state.filter === 'unchanged'
    ? model.textOnly.filter((item) => isMatch(state, item) && isInFilter(state, item))
    : [];

export const isViewed = (state: ViewerState, item: Item): boolean => !!item.look && state.viewed.has(item.look);
export const isRejected = (state: ViewerState, item: Item): boolean =>
  !!state.review && !!item.look && Object.hasOwn(state.review.rejected, item.look);
export const isDecided = (state: ViewerState, item: Item): boolean => isViewed(state, item) || isRejected(state, item);
/** A story's row is viewed (in review: approved) when every capture of it that needs a look is, and rejected when any is. */
export const isStoryViewed = (state: ViewerState, item: Item): boolean => {
  const toReview = getToReview(model, item);
  return toReview.length > 0 && toReview.every((v) => isViewed(state, v));
};
export const isStoryRejected = (state: ViewerState, item: Item): boolean => getToReview(model, item).some((v) => isRejected(state, v));

/** The reviewer's message about a story: the reason it is rejected with, or a comment. Null when there is none. */
export const getMessage = (state: ViewerState, item: Item): string | null => {
  const [look = ''] = getToReview(model, item).flatMap((v) => (v.look && isRejected(state, v) ? [v.look] : []));
  if (look) return state.review?.rejected[look] ?? null;
  // NOTE: one theme alone can have it, when the others changed since it was written.
  const messages = getStoryLooks(model, item).map((other) => state.review?.messages[other]);
  return messages.find(Boolean) ?? null;
};

export type StoryState = 'rejected' | 'approved' | 'open';
/** Review mode: what was decided about a story, in all its themes; 'open' also when a theme changed again after
 *  the story was approved. null: nothing of it changed. */
export const getStoryState = (state: ViewerState, item: Item | null): StoryState | null => {
  if (!item || !getToReview(model, item).length) return null;
  if (isStoryRejected(state, item)) return 'rejected';
  return isStoryViewed(state, item) ? 'approved' : 'open';
};

/** What the reviews on the pull request decided about a story, in all its themes; null while it waits for one. */
export const getPostedState = (item: Item): 'approved' | 'rejected' | null => {
  const states = getToReview(model, item).map(({ key }) => posted.get(key));
  if (states.includes('rejected')) return 'rejected';
  return states.length && states.every((s) => s === 'approved') ? 'approved' : null;
};
/** Whether the reviewer is asked about a story: not when they decided it, or when it is approved on the pull request. */
export const isUndecided = (state: ViewerState, item: Item): boolean =>
  getStoryState(state, item) === 'open' && getPostedState(item) !== 'approved';

/** Review mode, an undecided story that was (partly) approved before: which themes are asked about again, and why. */
const formatReopened = (state: ViewerState, item: Item): string => {
  const all = getToReview(model, item);
  const open = all.filter((v) => !isDecided(state, v));
  const hasChanged = open.some((v) => !!v.look && !!state.review?.changedSince.has(v.look));
  if (!open.length || (open.length === all.length && !hasChanged)) return '';
  const themes = model.themes.length > 1 ? `${open.map((v) => v.theme).join(' + ')} ` : '';
  return hasChanged ? `${themes}changed since you approved` : `${themes}not approved yet`;
};

/** A row's second line: the themes that need a look (when there are several), then what changed in the shown one. */
export const formatRowSub = (state: ViewerState, item: Item): string => {
  const worst = getWorst(model, item);
  const reopened = state.review && getStoryState(state, item) === 'open' ? formatReopened(state, item) : '';
  if (reopened) return `${reopened} · ${formatFact(worst)}`;
  const visual = getVisualVariants(model, item);
  const themes = model.themes.length > 1 && visual.length ? `${visual.map((v) => v.theme).join(' + ')} · ` : '';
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
      done: model.visual.filter((item) => isViewed(state, item)).length,
      rejected: 0,
      total: model.visual.length,
      approvedBefore: 0,
    };
  const asked = model.reviewStories.filter((item) => getStoryState(state, item) !== 'open' || getPostedState(item) !== 'approved');
  const states = asked.map((item) => getStoryState(state, item));
  return {
    done: states.filter((s) => s === 'approved').length,
    rejected: states.filter((s) => s === 'rejected').length,
    total: states.length,
    approvedBefore: model.reviewStories.length - asked.length,
  };
};
/** Review mode: how many stories are undecided, and how many of those the filter or the search hides. */
export const countUndecided = (state: ViewerState): { open: number; hidden: number } => {
  const shown = new Set(getShown(state).map(getStoryId));
  const open = model.reviewStories.filter((item) => isUndecided(state, item));
  return { open: open.length, hidden: open.filter((item) => !shown.has(getStoryId(item))).length };
};
export const isReviewOver = (state: ViewerState): boolean => !!state.review?.ended;
export const hasUndecided = (state: ViewerState): boolean =>
  state.review ? model.reviewStories.some((item) => isUndecided(state, item)) : model.visual.some((item) => !isDecided(state, item));

/** Stories show rendered wherever there is a snapshot; one whose snapshot failed stays on the screenshots. */
const isRendered = (state: ViewerState, item: Item | null): boolean => !!item && hasSnapshots(item, state.mode);
/** A story runs live where it has an id to open it by and a snapshot to size it by (most stories). */
export const canGoLive = (state: ViewerState, item: Item | null): boolean =>
  !!model.meta.live && !!item?.id && isRendered(state, item) && (item.status !== 'removed' || !!model.meta.live.base);
export const isLive = (state: ViewerState, item: Item | null): boolean => state.isLiveOn && canGoLive(state, item);
export const hasDiff = (item: Item | null): boolean => item?.status === 'changed' && !!item.images?.diff;
/** The overlays are drawn from the screenshots' diff. A live story is another origin, so this page cannot
 *  measure where its content sits, and it can render differently from its screenshot: no highlight over it. */
export const isDiffShown = (state: ViewerState, item: Item | null): boolean => hasDiff(item) && !isLive(state, item);
