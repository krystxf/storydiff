// The dialogs of a review: reject or comment on a story, submit the review, approve what is left.

import { formatStoryName } from '../lib/format.ts';
import { getStoryId, getStoryLooks, type Item } from '../lib/model.ts';
import { showHint } from './hint.ts';
import { applyReview, rejectDrafts, requestReview } from './review.ts';
import { getCurrent, getProgress, getStoryState, hasUndecided } from './selectors.ts';
import { getModel, viewerStore, type ViewerState } from './viewer.ts';

const { get, setState: set } = viewerStore;

/** Open the reject dialog: a reason (optional), then the story is rejected in all its themes and the next one opens. */
export const askReject = (item: Item | null = getCurrent()): void => {
  const state = get();
  if (!state.review || state.review.ended || !item || !getStoryLooks(getModel(), item).length) return;
  set({ rejectingKey: item.key, isCommenting: false, isPaletteOpen: false });
};
/** Open the dialog for a comment on the story, which decides nothing. A rejected story has its reason instead. */
export const askComment = (item: Item | null = getCurrent()): void => {
  const state = get();
  askReject(item);
  set({ isCommenting: state.review?.kind === 'comment' && getStoryState(state, item) !== 'rejected' });
};
export const getRejecting = (state: ViewerState): Item | null =>
  state.rejectingKey ? (getModel().byKey.get(state.rejectingKey) ?? null) : null;

export const closeReject = (): void => set({ rejectingKey: null });
export const submitReject = (reason: string): void => {
  const item = getRejecting(get());
  closeReject();
  if (!item) return;
  // NOTE: the reason is kept on each of the story's captures.
  void requestReview({
    send: ({ decide }) => decide(getStoryLooks(getModel(), item), { verdict: 'rejected', reason: reason.trim() }),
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
  for (const look of getStoryLooks(getModel(), item)) {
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
    send: ({ decide }) => decide(getStoryLooks(getModel(), item), null),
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
