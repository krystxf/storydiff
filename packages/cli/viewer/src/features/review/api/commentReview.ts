// Review in a report of a pull request: there is no server, so the page keeps the decisions until the
// reviewer posts them as a comment (../components/CommentDialog.tsx), which the action reads.

import type { ReviewEntry } from '../../../../../src/review-block.ts';
import { getStoryLooks } from '../../../lib/model.ts';
import {
  applyReview,
  getModel,
  getStoryState,
  isRejected,
  isViewed,
  setCommentOpen,
  setReviewBackend,
  viewerStore,
  type Decision,
  type ReviewBackend,
  type ViewerState,
} from '../../../stores/viewer.ts';
import { formatComments } from '../utils/reviewComment.ts';

const decideLooks = (looks: readonly string[], decision: Decision): void => {
  const { viewed, review } = viewerStore.get();
  const approved = new Set(viewed);
  const rejected = { ...review?.rejected };
  for (const look of looks) {
    approved.delete(look);
    delete rejected[look];
    if (decision?.verdict === 'approved') approved.add(look);
    if (decision?.verdict === 'rejected') rejected[look] = decision.reason;
  }
  applyReview({ rejected }, approved);
};

const pageBackend: ReviewBackend = {
  decide: async (looks, decision) => {
    decideLooks(looks, decision);
    return null;
  },
  approveAll: async () => {
    const model = getModel();
    const open = model.reviewStories.filter((item) => getStoryState(viewerStore.get(), item) === 'open');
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
    if (isRejected(state, item)) {
      const message = state.review?.rejected[look];
      return [{ story, look, verdict: 'rejected', ...(message && { message }) }];
    }
    return isViewed(state, item) ? [{ story, look, verdict: 'approved' }] : [];
  });

/** The decisions as the comments to post, and where. */
export const getReviewComments = (state: ViewerState): { comments: string[]; pullRequest: string } => {
  if (state.reviewData.kind !== 'data') return { comments: [], pullRequest: '' };
  const { server, repository, pullRequest: number, commit, commentId } = state.reviewData.data;
  const pullRequest = `${server}/${repository}/pull/${number}`;
  const comments = formatComments({ commit, entries: getEntries(state), reportLink: `${pullRequest}#issuecomment-${commentId}` });
  return { comments, pullRequest };
};

/** The browser asks before it leaves decisions that are in no copied comment. */
const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
  const state = viewerStore.get();
  if (getReviewComments(state).comments.some((comment) => !state.copied.has(comment))) event.preventDefault();
};

/** Keep the decisions on the page. Returns a function that stops. */
export const startCommentReview = (): (() => void) => {
  setReviewBackend(pageBackend);
  window.addEventListener('beforeunload', handleBeforeUnload);
  return () => window.removeEventListener('beforeunload', handleBeforeUnload);
};
