// The viewer's state and the report it shows. One store holds what the page shows; the actions in the
// other files of this folder are its only writers. Components read it with useViewer
// (hooks/useViewer.ts), and the keyboard, the command menu and the buttons all call the same actions.
//
// In a file, "viewed" marks are this reader's notes: kept in this browser, sent nowhere, approving
// nothing, and remembered by how a story looks, so a mark carries over to the next report until the
// story changes again. When the CLI opened the report (`storydiff --review`), "viewed" is
// "approved": the CLI's server keeps the decisions (features/review/api/reviewClient.ts), a story
// is decided as a whole in all its themes and on all its devices, and `review` holds the state of that conversation. In a
// report of a pull request the page itself keeps the decisions (features/review/api/commentReview.ts),
// until the reviewer posts them as a comment.

import { createStore } from 'zustand';

import type { LatestBuild } from '../../../src/latest-build.ts';
import { createModel, type Axis, type DiffStatus, type Model } from '../lib/model.ts';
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
  /** The device the reader looks at the stories on; '' for the web. */
  device: string;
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
  /** The newer report, once the page is on its way there. The address then has the decisions, for Back. */
  goingTo: LatestBuild | null;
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
  /** The switch of the toolbar whose menu is open. */
  openSwitch: Axis | null;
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

/** What decides the story list and its rows. */
export type ListState = Pick<ViewerState, 'filter' | 'query' | 'key' | 'theme' | 'device' | 'collapsed' | 'viewed' | 'review'>;

export const createInitialState = (): ViewerState => ({
  filter: 'all',
  search: '',
  query: '',
  key: null,
  theme: '',
  device: '',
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
  goingTo: null,
  reviewData: { kind: 'none' },
  isPaletteOpen: false,
  rejectingKey: null,
  isCommenting: false,
  isSubmitAskOpen: false,
  isApproveAllAskOpen: false,
  isCommentOpen: false,
  copied: new Set(),
  isShortcutsOpen: false,
  openSwitch: null,
  isKeyboardInStory: false,
  hint: '',
  openCount: 0,
  revealCount: 0,
  revealFolder: null,
});

const store = createStore<ViewerState>(createInitialState);
/** The store, with `get` for what reads it outside React (the keyboard, the command menu, the review client). */
export const viewerStore = { ...store, get: store.getState };

let model: Model = createModel({
  meta: { label: '', prLabel: '', prUrl: '', sha: '', generated: '' },
  totals: { changed: 0, added: 0, removed: 0, unchanged: 0 },
  items: [],
  styles: {},
});
export const getModel = (): Model => model;
/** What the reviews on the pull request decided about each capture, by key. */
let posted: ReadonlyMap<string, 'approved' | 'rejected' | 'pending' | 'blocked'> = new Map();
export const getPosted = (): typeof posted => posted;
/** The page opens another report. */
export const setReport = (nextModel: Model, nextPosted: typeof posted): void => {
  model = nextModel;
  posted = nextPosted;
};
