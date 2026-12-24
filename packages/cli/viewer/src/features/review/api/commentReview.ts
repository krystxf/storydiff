// Review in a report of a pull request: there is no server, so the page keeps the decisions until the
// reviewer posts them as a comment (../components/CommentDialog.tsx), which the action reads.

import type { ReviewEntry } from '../../../../../src/review-block.ts';
import { getStoryLooks } from '../../../lib/model.ts';
import { applyReview, setReviewBackend, type Decision, type ReviewBackend } from '../../../stores/review.ts';
import { setCommentOpen } from '../../../stores/reviewDialogs.ts';
import { isRejected, isUndecided, isViewed } from '../../../stores/selectors.ts';
import { getModel, viewerStore, type ViewerState } from '../../../stores/viewer.ts';
import { formatComments, getReportLink } from '../utils/reviewComment.ts';

const decideLooks = (looks: readonly string[], decision: Decision): void => {
  const { viewed, review } = viewerStore.get();
  const approved = new Set(viewed);
  const rejected = { ...review?.rejected };
  const messages = { ...review?.messages };
  for (const look of looks) {
    approved.delete(look);
    delete rejected[look];
    if (decision?.verdict === 'approved') approved.add(look);
    if (decision?.verdict !== 'rejected') continue;
    rejected[look] = decision.reason;
    delete messages[look];
  }
  applyReview({ rejected, messages }, approved);
};

const pageBackend: ReviewBackend = {
  decide: async (looks, decision) => {
    decideLooks(looks, decision);
    return null;
  },
  approveAll: async () => {
    const model = getModel();
    const open = model.reviewStories.filter((item) => isUndecided(viewerStore.get(), item));
    decideLooks(
      open.flatMap((item) => getStoryLooks(model, item)),
      { verdict: 'approved' },
    );
    return null;
  },
  submit: async () => {
    setCommentOpen(true);
    return null;
  },
};

const getEntries = (state: ViewerState): ReviewEntry[] =>
  getModel().visual.flatMap((item): ReviewEntry[] => {
    const { key: story, look } = item;
    if (!look) return [];
    const isOut = isRejected(state, item);
    const message = (isOut ? state.review?.rejected : state.review?.messages)?.[look];
    if (!isOut && !isViewed(state, item) && !message) return [];
    const verdict = isOut ? 'rejected' : isViewed(state, item) ? 'approved' : 'comment';
    return [{ story, look, verdict, ...(message && { message }) }];
  });

/** The decisions as the comments to post, and where. */
export const getReviewComments = (state: ViewerState): { comments: string[]; pullRequest: string } => {
  if (state.reviewData.kind !== 'data') return { comments: [], pullRequest: '' };
  const { data } = state.reviewData;
  const pullRequest = `${data.server}/${data.repository}/pull/${data.pullRequest}`;
  const comments = formatComments({ commit: data.commit, entries: getEntries(state), reportLink: getReportLink(data) });
  return { comments, pullRequest };
};

/** The browser asks before it leaves decisions that are in no copied comment. */
const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
  const state = viewerStore.get();
  if (getReviewComments(state).comments.some((comment) => !state.copied.has(comment))) event.preventDefault();
};

/** The decisions go with the reader (latestReport.ts), so there is nothing to ask. */
export const stopGuard = (): void => window.removeEventListener('beforeunload', handleBeforeUnload);

/** Keep the decisions on the page. Returns a function that stops. */
export const startCommentReview = (): (() => void) => {
  setReviewBackend(pageBackend);
  window.addEventListener('beforeunload', handleBeforeUnload);
  return stopGuard;
};
