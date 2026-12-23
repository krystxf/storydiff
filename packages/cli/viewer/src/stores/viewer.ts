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
  STATUSES,
  countStoriesOf,
  createModel,
  getFolders,
  getIssueCount,
  getStoryId,
  getStoryLooks,
  getStoryStatus,
  getToReview,
  getVariants,
  getVisualVariants,
  getWorst,
  hasSnapshots,
  type DiffStatus,
  type Item,
  type Model,
  type ReportData,
} from '../lib/model.ts';
import type { ReviewDataResult } from '../lib/reviewData.ts';
import { getPlainHash, keepLooks, readDraft, type ReviewDraft } from '../lib/reviewDraft.ts';
import type { ShortcutId } from '../lib/shortcuts.ts';
import { getStored, getStoredKey, getStoredSet, setStored, updateStoredSet } from '../lib/storage.ts';
import { clearA11yFocus } from './a11yFocus.ts';
import { viewport } from './viewport.ts';

export type Filter = 'all' | 'a11y' | DiffStatus;
export type CompareMode = '2up' | '1up' | 'swipe' | 'overlay';
export type Mode = CompareMode | 'single';
type ReviewEnd = 'approved' | 'submitted' | 'stopped';

export const MODES = [
  { id: '2up', label: '2 up', tip: 'Before and after side by side', shortcut: 'mode2up' },
  { id: '1up', label: '1 up', tip: 'Only the new version', shortcut: 'mode1up' },
  { id: 'swipe', label: 'Swipe', tip: 'Swipe between before and after', shortcut: 'modeSwipe' },
  { id: 'overlay', label: 'Overlay', tip: 'Overlay after on before', shortcut: 'modeOverlay' },
] as const satisfies readonly { id: CompareMode; label: string; tip: string; shortcut: ShortcutId }[];
/** Modes of older reports' links. */
const OLD_MODES: Readonly<Record<string, CompareMode>> = { side: '2up', diff: '2up' };
const isCompareMode = (value: string): value is CompareMode => MODES.some((m) => m.id === value);
const isFilter = (value: string): value is Filter => value === 'all' || value === 'a11y' || (STATUSES as readonly string[]).includes(value);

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
  isCopied: boolean;
  /** Why the last key or button did nothing; empty most of the time. */
  hint: string;
  /** Bumped when a story opens: the stage plays its settle animation. */
  openCount: number;
  /** Bumped when the list should scroll to the current row. */
  revealCount: number;
  /** A folder of the crumbs to scroll the list to. */
  revealFolder: { path: readonly string[]; count: number } | null;
};

const createInitialState = (): ViewerState => ({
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
  isCopied: false,
  hint: '',
  openCount: 0,
  revealCount: 0,
  revealFolder: null,
});

const store = createStore<ViewerState>(createInitialState);
const { getState: get, setState: set } = store;
/** The store, with `get` for what reads it outside React (the keyboard, the command menu, the review client). */
export const viewerStore = { ...store, get };

let model: Model = createModel({
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '', approvals: false, scale: 2 },
  totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
  items: [],
  styles: {},
});
export const getModel = (): Model => model;
/** What the reviews on the pull request decided about each capture, by key. */
let posted: ReadonlyMap<string, 'approved' | 'rejected' | 'pending' | 'blocked'> = new Map();

const getFolderPaths = (path: readonly string[]): string[] => path.map((_, n) => path.slice(0, n + 1).join('/'));

/** A short, stable name for a text (FNV-1a). */
const hashText = (text: string): string => {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return hash.toString(36);
};
/** What the reports of one Storybook share, whatever they changed: its repository (from the pull request's
 *  link), or else its top-level folders. */
const getReportName = (report: Model): string => {
  const repo = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\//.exec(report.meta.prUrl)?.[1];
  if (repo) return repo;
  const tops = new Set([...report.browsable, ...report.textOnly].map((item) => getFolders(item.title)[0] ?? ''));
  return hashText([...tops].sort().join('\n'));
};
/** The collapsed folders are kept per Storybook (every report opened from disk shares the page's storage). */
let collapsedKey = 'collapsed';
const KEPT_COLLAPSED = 500;
const readCollapsed = (): Set<string> => {
  if (getStored(collapsedKey) !== null) return getStoredSet(collapsedKey);
  // NOTE: reports before this kept one list for all: this one takes its own folders from it.
  const own = new Set(model.browsable.flatMap((item) => getFolderPaths(getFolders(item.title))));
  return new Set([...getStoredSet('collapsed')].filter((path) => own.has(path)));
};

/** The link's story and mode, as written in it, without the decisions it may carry (lib/reviewDraft.ts). A link cut short (#story%) is read as it is. */
const decodeHash = (hash: string): string => {
  const text = getPlainHash(hash).replace(/^#/, '');
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** A review opened with no link: what was decided in an earlier run is not known yet, only with the first state. */
let isStarting = false;

/** Read the report and the reader's saved settings, and open the story in the link (or the first). */
export const initViewer = (data: ReportData, reviewData: ReviewDataResult, hash: string): void => {
  // NOTE: added and removed stories never hold up a pull request, so only the changed ones are decided there.
  const isComment = !data.meta.review && reviewData.kind === 'data' && data.items.some((item) => item.status === 'changed' && item.look);
  model = createModel(data, isComment ? ['changed'] : undefined);
  posted = new Map(reviewData.kind === 'data' ? reviewData.data.decision.stories.map(({ key, state }) => [key, state]) : []);
  collapsedKey = `collapsed:${getReportName(model)}`;
  const isReview = isComment || !!model.meta.review;
  const carried = isComment ? readDraft(hash) : null;
  const draft = carried && keepLooks(carried, new Set(model.reviewStories.flatMap((item) => getStoryLooks(model, item))));
  set({
    ...createInitialState(),
    carried: draft,
    reviewData,
    theme: getStored('theme') || model.themes[0] || '',
    isA11yOpen: getStored('a11y') === '1',
    isDiffOn: getStored('diff') !== '0',
    isLiveOn: !!model.meta.live && getStored('live') !== '0',
    collapsed: readCollapsed(),
    viewed: isReview ? new Set(draft?.approved) : getStoredSet('viewed'),
    review: isReview
      ? {
          kind: isComment ? 'comment' : 'cli',
          rejected: draft?.rejected ?? {},
          messages: draft?.messages ?? {},
          changedSince: new Set(),
          ended: null,
          error: '',
          failure: null,
          isWaiting: false,
        }
      : null,
  });
  const link = readLink(hash);
  // NOTE: with no link, the first story, in the theme the reader last looked at when it has one.
  const first = model.browsable[0];
  const start = link.item ?? (first && getVariants(model, first).find((v) => v.theme === get().theme)) ?? first;
  if (start?.status === 'changed' && link.mode) set({ compareMode: link.mode });
  // NOTE: the old Differences view.
  if (link.isOldDiff) set({ isDiffOn: true });
  openCapture(start?.key ?? null);
  isStarting = !!model.meta.review && !link.item;
  if (isComment && !link.item && hasUndecided(get())) openFirstUndecided();
};

/** What a link asks for: its story, and the compare mode when it says one. */
const readLink = (hash: string): { item: Item | null; mode: CompareMode | null; isOldDiff: boolean } => {
  const [key = '', asked = ''] = decodeHash(hash).split(':');
  const mode = OLD_MODES[asked] ?? asked;
  return { item: model.byKey.get(key) ?? null, mode: isCompareMode(mode) ? mode : null, isOldDiff: asked === 'diff' };
};

/** A link pasted into the open report (the hash changed): open its story, in its mode, unless it is open already.
 *  A story the filters hide shows them all again. */
export const followLink = (hash: string): void => {
  const { item, mode } = readLink(hash);
  if (!item) return;
  if (item.key !== get().key) {
    if (!getShown().some((shown) => shown.key === item.key)) resetFilters();
    openCapture(item.key);
  }
  if (item.status === 'changed') setMode(mode ?? '2up');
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
const isPassing = (state: ViewerState, item: Item): boolean => isInFilter(state, item) && isMatch(state, item);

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
const isDecided = (state: ViewerState, item: Item): boolean => isViewed(state, item) || isRejected(state, item);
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

// ---- opening stories -----------------------------------------------------------------------------

const setCollapsedPaths = (paths: readonly string[], isCollapsedNow: boolean): void => {
  const { list } = updateStoredSet(collapsedKey, {
    fallback: get().collapsed,
    keep: KEPT_COLLAPSED,
    update: (collapsed) => {
      // NOTE: newest last, so that the oldest drop off the front.
      paths.forEach((path) => collapsed.delete(path));
      if (isCollapsedNow) paths.forEach((path) => collapsed.add(path));
    },
  });
  set({ collapsed: list });
};

/** Show a capture. The view goes back to its base (Fit or 100%) and the accessibility outlines start over. */
const showCapture = (key: string | null): void => {
  isStarting = false;
  set({ hint: '' });
  const state = get();
  const item = key ? (model.byKey.get(key) ?? null) : null;
  const mode: Mode = item && item.status !== 'changed' ? 'single' : state.compareMode;
  viewport.resetToBase();
  clearA11yFocus();
  const theme = item && item.theme !== state.theme ? item.theme : state.theme;
  if (theme !== state.theme) setStored('theme', theme);
  set({ key, mode, theme, isListOpen: false, openCount: state.openCount + 1 });
};

/** While a search is on: the story open when it began, and the last one it opened itself (as the open one left
 *  the matches). Cleared, the search goes back to the first, unless the reader chose another one meanwhile. */
let searchFrom: { key: string | null; opened: string | null } | null = null;

/** Open a capture chosen in the list: its row is already in view. Chosen in a search, it stays open after it. */
export const selectFromList = (key: string): void => {
  if (searchFrom) searchFrom.opened = null;
  showCapture(key);
};

/** Scroll a capture's row into view, opening its sections first. (A search shows every section: they stay as
 *  they are until it is cleared.) */
const revealCapture = (key: string | null): void => {
  const item = key ? model.byKey.get(key) : undefined;
  const closed = item && !get().query ? getFolderPaths(getFolders(item.title)).filter((path) => get().collapsed.has(path)) : [];
  if (closed.length) setCollapsedPaths(closed, false);
  set({ revealCount: get().revealCount + 1 });
};

/** Open a capture from elsewhere (J and K, the command menu, a link): its section opens and its row scrolls into view. */
const openCapture = (key: string | null): void => {
  showCapture(key);
  revealCapture(key);
};

export const stepStory = (by: number): void => {
  const shown = getShown();
  const next = shown[shown.findIndex((item) => item.key === get().key) + by];
  if (next) openCapture(next.key);
};

export const setFilter = (filter: Filter): void => {
  set({ filter });
  const shown = getShown();
  if (!shown.some((item) => item.key === get().key)) openCapture(shown[0]?.key ?? null);
};
export const setFilterByName = (name: string): void => setFilter(isFilter(name) ? name : 'all');
export const setSearch = (text: string): void => {
  const query = text.trim().toLowerCase();
  const { key: keyBefore, query: queryBefore } = get();
  if (query && !queryBefore) searchFrom = { key: keyBefore, opened: keyBefore };
  set({ search: text, query });
  if (query) {
    setFilter(get().filter);
    if (searchFrom && get().key !== keyBefore) searchFrom.opened = get().key;
    return;
  }
  const back = searchFrom && (!keyBefore || keyBefore === searchFrom.opened) ? searchFrom.key : keyBefore;
  searchFrom = null;
  if (!back || !getShown().some((item) => item.key === back)) setFilter(get().filter);
  else if (back === keyBefore) revealCapture(back);
  else openCapture(back);
};
export const resetFilters = (): void => {
  searchFrom = null;
  set({ search: '', query: '' });
  setFilter('all');
};
/** Open a story from the command menu, showing every story first when the filters hide it. */
export const openStory = (key: string): void => {
  if (!getShown().some((item) => item.key === key)) resetFilters();
  openCapture(key);
};

export const setMode = (mode: CompareMode): void => {
  // NOTE: the mode already shown keeps its view (the panes stay; going back to the base view waits for none).
  if (getCurrent()?.status !== 'changed' || mode === get().mode) return;
  viewport.resetToBase();
  set({ mode, compareMode: mode, ...(MODES_WITH_BEFORE.includes(mode) ? {} : { isShowingBefore: false }) });
};

/** Show the open story in another theme. */
export const setTheme = (theme: string): void => {
  const item = getCurrent();
  const next = item ? getVariants(model, item).find((v) => v.theme === theme) : undefined;
  if (next && next.key !== item?.key) showCapture(next.key);
};
/** Show the open story in its next theme. */
export const showNextTheme = (): void => {
  const item = getCurrent();
  if (!item) return;
  const all = getVariants(model, item);
  const next = all[(all.indexOf(item) + 1) % all.length];
  if (next) setTheme(next.theme);
};

export const isCollapsed = (state: ViewerState, path: string): boolean => !state.query && state.collapsed.has(path);
// NOTE: a search shows every section open: a section toggled then would change nothing to see, and be kept.
export const toggleGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], !get().collapsed.has(path));
};
export const expandGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], false);
};
export const collapseGroup = (path: string): void => {
  if (!get().query) setCollapsedPaths([path], true);
};

/** Scroll the list to the first story filed under a folder path (the crumbs of the title). */
export const revealFolder = (path: readonly string[]): void => {
  const closed = getFolderPaths(path).filter((p) => get().collapsed.has(p));
  if (closed.length) setCollapsedPaths(closed, false);
  const isInside = (item: Item): boolean => {
    const own = getFolders(item.title);
    return path.every((name, n) => own[n] === name);
  };
  // NOTE: the folder can be filtered out; then every story shows again.
  if (!getShown().some(isInside)) resetFilters();
  if (!getShown().some(isInside)) return;
  set({ isListOpen: true, revealFolder: { path, count: (get().revealFolder?.count ?? 0) + 1 } });
};

// ---- marks and decisions --------------------------------------------------------------------------

/** Change the viewed marks; newest last, so that old reports' marks drop off the front. */
const updateViewed = (update: (viewed: Set<string>) => void): void => {
  const { list, isSaved } = updateStoredSet('viewed', { fallback: get().viewed, keep: 3000, update });
  set({ viewed: list, canKeepViewed: isSaved });
};

/** Another tab changed what this one shows from storage: the viewed marks (in a file) or the collapsed sections. */
export const syncFromStorage = (event: StorageEvent): void => {
  const key = getStoredKey(event);
  if (key === 'viewed' && !get().review) set({ viewed: getStoredSet('viewed') });
  if (key === collapsedKey) set({ collapsed: getStoredSet(collapsedKey) });
};

/** What a reviewer decided about a story; null takes the decision back. */
export type Decision = { verdict: 'approved' } | { verdict: 'rejected'; reason: string } | null;
/** Who keeps the decisions. Each call applies the state that follows from it (applyReview()), and resolves to why
 *  it failed, or to null. */
export type ReviewBackend = {
  /** Decide a story, by the looks of its captures. */
  decide: (looks: readonly string[], decision: Decision) => Promise<string | null>;
  /** Approve every story that is undecided. */
  approveAll: () => Promise<string | null>;
  submit: () => Promise<string | null>;
};
let backend: ReviewBackend | null = null;
export const setReviewBackend = (next: ReviewBackend): void => {
  backend = next;
};
export const applyReview = (patch: Partial<ReviewView>, viewed?: ReadonlySet<string>): void => {
  const review = get().review;
  if (review) set({ review: { ...review, ...patch }, ...(viewed ? { viewed } : {}) });
  if (!viewed) return;
  if (isStarting) {
    isStarting = false;
    openFirstUndecided();
  }
  moveOnWhenSaved();
};

/** Take back the decisions that came with the link, but none the reader changed since. */
export const dropCarried = (): void => {
  const { carried, review, viewed } = get();
  if (!carried || !review) return;
  const approved = new Set(carried.approved);
  const without = (now: ReviewView['messages'], came: ReviewView['messages']): Record<string, string> =>
    Object.fromEntries(Object.entries(now).filter(([look, text]) => came[look] !== text));
  set({
    carried: null,
    viewed: new Set([...viewed].filter((look) => !approved.has(look))),
    review: { ...review, rejected: without(review.rejected, carried.rejected), messages: without(review.messages, carried.messages) },
  });
};

/** The story just decided on this page. The next one opens once the CLI's state has the decision, not before: when
 *  it cannot be saved, the page stays on the story. */
let deciding: { item: Item; wanted: StoryState } | null = null;
const moveOnWhenSaved = (): void => {
  if (!deciding || getStoryState(get(), deciding.item) !== deciding.wanted) return;
  const { item } = deciding;
  deciding = null;
  rejectDrafts.delete(getStoryId(item));
  if (isOpenStory(item)) goToNextUndecided();
};

type ReviewRequest = {
  send: (backend: ReviewBackend) => Promise<string | null>;
  /** What has not happened when it fails, for the reviewer. */
  what: string;
  /** The page moves on from `item` once it is `wanted`. */
  moveOn?: { item: Item; wanted: StoryState };
};
/** The CLI is on this computer and answers in a few milliseconds: only a wait longer than this is shown. */
const WAIT_MS = 400;
let unanswered = 0;
const requestReview = async (request: ReviewRequest): Promise<void> => {
  deciding = request.moveOn ?? null;
  unanswered += 1;
  const timer = setTimeout(() => applyReview({ isWaiting: true }), WAIT_MS);
  const error = backend ? await request.send(backend) : null;
  clearTimeout(timer);
  unanswered -= 1;
  if (!unanswered) applyReview({ isWaiting: false });
  // NOTE: the last failure stays on the page until something is saved, or fails in its place.
  if (error === null) return applyReview({ failure: null });
  deciding = null;
  applyReview({ failure: { what: request.what, error, retry: () => void requestReview(request) } });
};

const HINT_MS = 5000;
let hintTimer: ReturnType<typeof setTimeout> | undefined;
const showHint = (hint: string): void => {
  clearTimeout(hintTimer);
  set({ hint });
  hintTimer = setTimeout(() => set({ hint: '' }), HINT_MS);
};

const isOpenStory = (item: Item): boolean => {
  const open = getCurrent();
  return !!open && getStoryId(item) === getStoryId(open);
};

/** Approve a story in all its themes (in a review) or mark a capture as viewed (in a file), or take that back. */
const setViewed = (item: Item | null, isOn: boolean): void => {
  if (!item) return;
  if (get().review) {
    const looks = getStoryLooks(model, item);
    if (!looks.length) return;
    void requestReview({
      send: ({ decide }) => decide(looks, isOn ? { verdict: 'approved' } : null),
      what: isOn ? `${formatStoryName(item)} was not approved` : `The approval of ${formatStoryName(item)} was not withdrawn`,
      ...(isOn && { moveOn: { item, wanted: 'approved' } }),
    });
    return;
  }
  const { look } = item;
  if (!look) return;
  updateViewed((viewed) => {
    viewed.delete(look);
    if (isOn) viewed.add(look);
  });
};
/** V: approve the open story (in a review); mark the capture on screen, or take the mark off (in a file).
 *  NOTE: an approval is a decision: pressed once too often, or on a story approved in an earlier run, V leaves it. */
export const markViewed = (): void => {
  const state = get();
  const item = getCurrent();
  if (!state.review) setViewed(item, !(item && isViewed(state, item)));
  else if (getStoryState(state, item) !== 'approved') setViewed(item, true);
  else showHint('This story is approved already. Press N for the next undecided story, or Withdraw to take the approval back.');
};
export const withdrawApproval = (): void => {
  if (getStoryState(get(), getCurrent()) === 'approved') setViewed(getCurrent(), false);
};
export const clearViewed = (): void => {
  updateViewed((viewed) => model.visual.forEach((item) => item.look && viewed.delete(item.look)));
};

const sortByTheme = (items: readonly Item[]): Item[] =>
  [...items].sort((a, b) => model.themes.indexOf(a.theme) - model.themes.indexOf(b.theme));
/** The items after `at`, wrapping around to the ones before it. */
const rotateAfter = <T>(items: readonly T[], at: number): T[] => [...items.slice(at + 1), ...items.slice(0, Math.max(at, 0))];

/** Go to the next capture not viewed yet (in a file) or story not decided yet (in a review), wrapping around. */
export const goToNextUnviewed = (): void => (get().review ? goToNextUndecided() : goToNextUnviewedCapture());

/** A file: the next capture not viewed yet, in the list's order and each story's themes in order. */
const goToNextUnviewedCapture = (): void => {
  const state = get();
  const item = getCurrent();
  const isOpen = (v: Item): boolean => v.status !== 'unchanged' && !isDecided(state, v) && v !== item && isPassing(state, v);
  const all = getShown().flatMap((story) => sortByTheme(getVariants(model, story)));
  const next = rotateAfter(all, item ? all.indexOf(item) : -1).find(isOpen);
  if (next) return openCapture(next.key);
  showNothingOpen({
    isCurrentOpen: !!item && item.status !== 'unchanged' && !isDecided(state, item),
    hidden: countStoriesOf(model.visual.filter((v) => !isDecided(state, v) && !isPassing(state, v))),
  });
};

/** Why N stays: no story but the open one (`isCurrentOpen`) and those the filter hides (`hidden`) is left. */
const showNothingOpen = ({ isCurrentOpen, hidden }: { isCurrentOpen: boolean; hidden: number }): void => {
  const { review } = get();
  if (review?.ended) return;
  const [done, open] = review ? ['decided', 'undecided'] : ['viewed', 'unviewed'];
  const every = isCurrentOpen ? 'Every other story' : 'Every story';
  if (hidden)
    showHint(`${every} shown here is ${done}. The filter hides ${hidden === 1 ? `one ${open} story` : `${hidden} ${open} stories`}.`);
  else showHint(`${every} is ${done}.${review && !isCurrentOpen ? ' Press Submit review to send your decisions.' : ''}`);
};

/** Review mode: the next story in the list's order that still needs a decision, after the open one. It opens in a
 *  theme that needs the decision, the current theme when that is one. */
const goToNextUndecided = (): void => {
  const item = getCurrent();
  const shown = getShown();
  openUndecided(rotateAfter(shown, item ? shown.findIndex((i) => getStoryId(i) === getStoryId(item)) : -1));
};
/** The review starts on the first story that needs a decision: the ones before it were approved in an earlier run. */
const openFirstUndecided = (): void => {
  const state = get();
  const item = getCurrent(state);
  if (!item || !isUndecided(state, item)) openUndecided(getShown());
};
const openUndecided = (order: readonly Item[]): void => {
  const state = get();
  const next = order.find((i) => isUndecided(state, i));
  const current = getCurrent(state);
  if (!next) return showNothingOpen({ isCurrentOpen: !!current && isUndecided(state, current), hidden: countUndecided(state).hidden });
  const open = getToReview(model, next).filter((v) => !isDecided(state, v));
  const pick = open.find((v) => v.theme === state.theme) ?? sortByTheme(open)[0] ?? next;
  openCapture(pick.key);
};

/** Open the reject dialog: a reason (optional), then the story is rejected in all its themes and the next one opens. */
export const askReject = (item: Item | null = getCurrent()): void => {
  const state = get();
  if (!state.review || state.review.ended || !item || !getStoryLooks(model, item).length) return;
  set({ rejectingKey: item.key, isCommenting: false, isPaletteOpen: false });
};
/** Open the dialog for a comment on the story, which decides nothing. A rejected story has its reason instead. */
export const askComment = (item: Item | null = getCurrent()): void => {
  const state = get();
  askReject(item);
  set({ isCommenting: state.review?.kind === 'comment' && getStoryState(state, item) !== 'rejected' });
};
export const getRejecting = (state: ViewerState): Item | null =>
  state.rejectingKey ? (model.byKey.get(state.rejectingKey) ?? null) : null;
/** Reasons typed and not sent, by story: closing the dialog (Esc, by habit) keeps them until the story is decided. */
const rejectDrafts = new Map<string, string>();
export const getRejectDraft = (item: Item): string | undefined => rejectDrafts.get(getStoryId(item));
/** A reason is typed and not sent, in a dialog that may be closed. */
export const hasRejectDraft = (): boolean => [...rejectDrafts.values()].some((reason) => reason.trim());
export const keepRejectDraft = (item: Item, reason: string): void => void rejectDrafts.set(getStoryId(item), reason);
export const closeReject = (): void => set({ rejectingKey: null });
export const submitReject = (reason: string): void => {
  const item = getRejecting(get());
  closeReject();
  if (!item) return;
  // NOTE: the reason is kept on each of the story's captures.
  void requestReview({
    send: ({ decide }) => decide(getStoryLooks(model, item), { verdict: 'rejected', reason: reason.trim() }),
    what: `${formatStoryName(item)} was not rejected`,
    moveOn: { item, wanted: 'rejected' },
  });
};
/** Say something about a story without a verdict of its own; an empty text takes it back. */
export const submitComment = (text: string): void => {
  const state = get();
  const item = getRejecting(state);
  closeReject();
  if (!item || !state.review) return;
  rejectDrafts.delete(getStoryId(item));
  const messages = { ...state.review.messages };
  for (const look of getStoryLooks(model, item)) {
    if (text.trim()) messages[look] = text.trim();
    else delete messages[look];
  }
  applyReview({ messages });
};
export const withdrawReject = (): void => {
  const item = getRejecting(get());
  closeReject();
  if (!item) return;
  rejectDrafts.delete(getStoryId(item));
  void requestReview({
    send: ({ decide }) => decide(getStoryLooks(model, item), null),
    what: `The rejection of ${formatStoryName(item)} was not withdrawn`,
  });
};
/** Whether there is something to submit: the CLI takes a review without decisions, a comment needs one. */
export const canSubmit = (state: ViewerState): boolean => {
  const { done, rejected } = getProgress(state);
  return (
    !!state.review &&
    !state.review.ended &&
    (state.review.kind === 'cli' || done + rejected + Object.keys(state.review.messages).length > 0)
  );
};
/** Send the decisions. With stories still undecided the reviewer is asked first, when there is no going back. */
export const askSubmit = (): void => {
  const state = get();
  if (state.review?.kind === 'comment') {
    set({ isPaletteOpen: false });
    if (canSubmit(state)) submitReview();
    else showHint('Approve, reject or comment on a story first: there is nothing to submit yet.');
    return;
  }
  if (!canSubmit(state)) return;
  if (hasUndecided(state)) set({ isSubmitAskOpen: true, isPaletteOpen: false });
  else submitReview();
};
export const closeSubmitAsk = (): void => set({ isSubmitAskOpen: false });
export const submitReview = (): void => {
  closeSubmitAsk();
  void requestReview({ send: ({ submit }) => submit(), what: 'The review was not submitted' });
};
/** Approve what is undecided, the stories that the filter or the search hides too: the reviewer is asked first. */
export const askApproveAll = (): void => {
  const state = get();
  if (state.review && !state.review.ended && hasUndecided(state)) set({ isApproveAllAskOpen: true, isPaletteOpen: false });
};
export const setCommentOpen = (isOpen: boolean): void => set({ isCommentOpen: isOpen });
/** Says whether the comment is copied: the browser can refuse it. */
export const copyComment = async (comment: string): Promise<boolean> => {
  const isCopied = await copyText(comment);
  if (isCopied) set({ copied: new Set([...get().copied, comment]) });
  return isCopied;
};
export const closeApproveAllAsk = (): void => set({ isApproveAllAskOpen: false });
export const approveAll = (): void => {
  closeApproveAllAsk();
  void requestReview({
    send: async (to) => {
      const error = await to.approveAll();
      if (error === null) rejectDrafts.clear();
      return error;
    },
    what: 'The stories were not approved',
  });
};

// ---- compare and view -------------------------------------------------------------------------------

export const setDiff = (isOn: boolean): void => {
  if (!isDiffShown(get(), getCurrent())) return;
  setStored('diff', isOn ? '1' : '0');
  // NOTE: no highlight, nothing to blink.
  set({ isDiffOn: isOn, ...(isOn ? {} : { isFlashOn: false }) });
};
export const setFocusDiff = (isOn: boolean): void => {
  if (isDiffShown(get(), getCurrent())) set({ isFocusDiffOn: isOn });
};
export const setFlash = (isOn: boolean): void => {
  if (!isDiffShown(get(), getCurrent())) return;
  if (isOn && !get().isDiffOn) setDiff(true);
  set({ isFlashOn: isOn });
};
export const setA11yOpen = (isOn: boolean): void => {
  setStored('a11y', isOn ? '1' : '0');
  clearA11yFocus();
  set({ isA11yOpen: isOn });
};
export const setLive = (isOn: boolean): void => {
  if (!model.meta.live) return;
  setStored('live', isOn ? '1' : '0');
  set({ isLiveOn: isOn });
};
export const toggleSidebar = (): void => set({ isSidebarHidden: !get().isSidebarHidden });
export const setListOpen = (isOpen: boolean): void => set({ isListOpen: isOpen });
/** Bring the story list on screen: back in its column, or as the drawer on a phone. */
export const showList = (): void => set({ isSidebarHidden: false, isListOpen: true });
/** The modes that show the old version while B is held (2 up shows it beside the new one already). */
const MODES_WITH_BEFORE: readonly Mode[] = ['1up', 'swipe', 'overlay'];
export const hasBeforeToShow = (state: ViewerState): boolean => !!getCurrent(state) && MODES_WITH_BEFORE.includes(state.mode);
/** B held, or the button under the stage: the old version in place of the new one. */
export const showBefore = (): void => {
  if (hasBeforeToShow(get())) set({ isShowingBefore: true });
};
export const hideBefore = (): void => set({ isShowingBefore: false });
export const setOpacity = (opacity: number): void => set({ opacity });

// ---- dialogs and menus ------------------------------------------------------------------------------

export const togglePalette = (): void => {
  const state = get();
  if (!isReviewOver(state)) set({ isPaletteOpen: !state.isPaletteOpen });
};
export const setPaletteOpen = (isOpen: boolean): void => set({ isPaletteOpen: isOpen });
export const setShortcutsOpen = (isOpen: boolean): void => set({ isShortcutsOpen: isOpen, ...(isOpen ? { isPaletteOpen: false } : {}) });
export const setThemeMenuOpen = (isOpen: boolean): void => set({ isThemeMenuOpen: isOpen });
export const setKeyboardInStory = (isInStory: boolean): void => set({ isKeyboardInStory: isInStory });
/** A dialog or menu has the keyboard: the page's own shortcuts wait. */
export const isOverlayOpen = (state: ViewerState = get()): boolean =>
  state.isPaletteOpen ||
  !!state.rejectingKey ||
  state.isSubmitAskOpen ||
  state.isApproveAllAskOpen ||
  state.isCommentOpen ||
  state.isShortcutsOpen ||
  state.isThemeMenuOpen;

// ---- the seed color ----------------------------------------------------------------------------------

export const SEEDS = [
  { label: 'Violet', hue: 275 },
  { label: 'Ocean', hue: 235 },
  { label: 'Forest', hue: 150 },
  { label: 'Sunset', hue: 45 },
  { label: 'Rose', hue: 355 },
] as const satisfies readonly { label: string; hue: number }[];

/** Color the page from a seed hue; the browser's own bar follows the accent. */
export const applySeed = (hue: string | number): void => {
  document.documentElement.style.setProperty('--hue', String(hue));
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    meta.content = meta.media.includes('dark') ? `oklch(30% 0.07 ${hue})` : `oklch(88% 0.05 ${hue})`;
  });
};
export const setSeed = (hue: number): void => {
  applySeed(hue);
  setStored('hue', String(hue));
};

// ---- the approval comment (a report for a pull request) --------------------------------------------

export const formatApproval = (item: Item): string => `approve changes ${formatStoryName(item)}`;

const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // NOTE: a page opened from disk may have no clipboard API. The event needs no focus, which a dialog keeps.
    const handleCopy = (event: ClipboardEvent): void => {
      event.clipboardData?.setData('text/plain', text);
      event.preventDefault();
    };
    document.addEventListener('copy', handleCopy);
    const isCopied = document.execCommand('copy');
    document.removeEventListener('copy', handleCopy);
    return isCopied;
  }
};

let copiedTimer = 0;
export const copyApproval = async (): Promise<void> => {
  const item = getCurrent();
  if (!item) return;
  if (!(await copyText(formatApproval(item)))) return showHint('The browser did not copy it: select the line and copy it by hand.');
  clearTimeout(copiedTimer);
  set({ isCopied: true });
  copiedTimer = window.setTimeout(() => set({ isCopied: false }), 1600);
};
