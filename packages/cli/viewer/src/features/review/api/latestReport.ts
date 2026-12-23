// A pull request gets a new report with every push and every review. An open report asks GitHub for the
// newest one and goes there, with the decisions that are not posted yet. It asks without a key, so not
// about a private repository, and says nothing when it fails: the "Latest report" link is always there.

import * as z from 'zod';

import { readLatestBuild } from '../../../../../src/latest-build.ts';
import { isTyping } from '../../../lib/keyEvents.ts';
import { formatDraft, readDraft } from '../../../lib/reviewDraft.ts';
import { isOverlayOpen, viewerStore } from '../../../stores/viewer.ts';
import { stopGuard } from './commentReview.ts';

const commentSchema = z.object({ body: z.string() });
/** GitHub gives the same answer for a minute, and answers 60 questions an hour. */
const PAUSE_MS = 60_000;

const goTo = ({ url, at }: { url: string; at: number }): void => {
  const { viewed, review } = viewerStore.get();
  const draft = { to: at, approved: [...viewed], rejected: { ...review?.rejected }, messages: { ...review?.messages } };
  const hash = formatDraft(location.hash, review ? draft : { to: at, approved: [], rejected: {}, messages: {} });
  stopGuard();
  // NOTE: for Back: this report then has the decisions again, and stays.
  history.replaceState(null, '', hash);
  location.assign(`${url}${hash}`);
};

/** Look for a newer report now, and whenever the reader comes back to the page. Returns a function that stops. */
export const startLatestReport = (): (() => void) => {
  const { reviewData } = viewerStore.get();
  if (reviewData.kind !== 'data' || reviewData.data.isPrivate) return () => {};
  const { api, repository, commentId, build } = reviewData.data;
  const newest = Math.max(build.at, readDraft(location.hash)?.to ?? 0);
  let askedAt = -Infinity;
  let isStopped = false;

  const look = async (): Promise<void> => {
    // NOTE: never under the reader's hands. The next return to the page asks again.
    const isBusy = (): boolean => isStopped || isTyping(document.activeElement) || isOverlayOpen();
    if (isBusy() || performance.now() - askedAt < PAUSE_MS) return;
    askedAt = performance.now();
    try {
      const response = await fetch(`${api}/repos/${repository}/issues/comments/${commentId}`);
      const latest = readLatestBuild(commentSchema.parse(await response.json()).body, reviewData.data);
      if (!latest || latest.at <= newest) return;
      if (isBusy()) askedAt = -Infinity;
      else goTo(latest);
    } catch {
      // Offline, over the limit, or no such comment: this report goes on as it is.
    }
  };
  const handleFocus = (): void => void look();
  handleFocus();
  window.addEventListener('focus', handleFocus);
  return () => {
    isStopped = true;
    window.removeEventListener('focus', handleFocus);
  };
};
