// The review: who keeps the decisions, how one is sent there, and what the page does with the answer. Also the
// reasons that are typed and not sent yet.

import { getStoryId, type Item } from '../lib/model.ts';
import { goToNextUndecided, openFirstWhenStarting } from './navigation.ts';
import { getCurrent, getStoryState, type StoryState } from './selectors.ts';
import { viewerStore, type ReviewView } from './viewer.ts';

const { get, setState: set } = viewerStore;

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
  openFirstWhenStarting();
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
export const requestReview = async (request: ReviewRequest): Promise<void> => {
  deciding = request.moveOn ?? null;
  unanswered += 1;
  const timer = setTimeout(() => applyReview({ isWaiting: true }), WAIT_MS);
  const error = backend ? await request.send(backend) : null;
  clearTimeout(timer);
  unanswered -= 1;
  if (!unanswered) applyReview({ isWaiting: false });
  // NOTE: the last failure stays on the page until something is saved, or fails in its place.
  if (error === null) return applyReview({ failure: null });
  if (deciding === request.moveOn) deciding = null; // else the reader decided another story meanwhile
  applyReview({ failure: { what: request.what, error, retry: () => void requestReview(request) } });
};

const isOpenStory = (item: Item): boolean => {
  const open = getCurrent();
  return !!open && getStoryId(item) === getStoryId(open);
};

/** Reasons typed and not sent, by story: closing the dialog (Esc, by habit) keeps them until the story is decided. */
export const rejectDrafts = new Map<string, string>();
export const getRejectDraft = (item: Item): string | undefined => rejectDrafts.get(getStoryId(item));
/** A reason is typed and not sent, in a dialog that may be closed. */
export const hasRejectDraft = (): boolean => [...rejectDrafts.values()].some((reason) => reason.trim());
export const keepRejectDraft = (item: Item, reason: string): void => void rejectDrafts.set(getStoryId(item), reason);
