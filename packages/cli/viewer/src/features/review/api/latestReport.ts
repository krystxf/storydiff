// A pull request gets a new report with every push and every review. An open report asks GitHub for the
// newest one and goes there, with the decisions that are not posted yet. It asks without a key, so not
// about a private repository, and says nothing when it fails: the "Latest report" link is always there.

import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import { readLatestBuild } from '../../../../../src/latest-build.ts';
import { isTyping } from '../../../lib/keyEvents.ts';
import { formatDraft, readDraft } from '../../../lib/reviewDraft.ts';
import { isOverlayOpen } from '../../../stores/overlays.ts';
import { hasRejectDraft } from '../../../stores/review.ts';
import { viewerStore } from '../../../stores/viewer.ts';
import { getReviewComments, stopGuard } from './commentReview.ts';

const readComment = Schema.decodeUnknownEffect(Schema.Struct({ body: Schema.String }));
/** GitHub gives the same answer for a minute, and answers 60 questions an hour. */
const PAUSE_MS = 60_000;

const goTo = ({ url, at }: { url: string; at: number }): void => {
  const state = viewerStore.get();
  const { viewed, review, copied } = state;
  const draft = { to: at, approved: [...viewed], rejected: { ...review?.rejected }, messages: { ...review?.messages } };
  // NOTE: what was copied is posted, as for the question before the page is left.
  const isPosted = getReviewComments(state).comments.every((comment) => copied.has(comment));
  const hash = formatDraft(location.hash, isPosted ? { to: at, approved: [], rejected: {}, messages: {} } : draft);
  stopGuard();
  // NOTE: Back can bring this page as it was left, with that question off: load it again.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) location.reload();
  });
  // NOTE: for Back: this report then has the decisions again, the copied ones too, and stays.
  history.replaceState(null, '', formatDraft(location.hash, draft));
  location.assign(`${url}${hash}`);
};

/** Look for a newer report now and whenever the reader comes back to the page, and twice more after each. Returns a function that stops. */
export const startLatestReport = (): (() => void) => {
  const { reviewData } = viewerStore.get();
  if (reviewData.kind !== 'data' || reviewData.data.isPrivate) return () => {};
  const { api, repository, commentId, build } = reviewData.data;
  // NOTE: from the link, which anyone can write: it names one build, and says nothing about later ones.
  const wentTo = readDraft(location.hash)?.to;
  let askedAt = -Infinity;
  let isStopped = false;

  const look = Effect.gen(function* () {
    // NOTE: never under the reader's hands. The next return to the page asks again.
    const isBusy = (): boolean => isStopped || isTyping(document.activeElement) || isOverlayOpen() || hasRejectDraft();
    if (isBusy() || performance.now() - askedAt < PAUSE_MS) return;
    askedAt = performance.now();
    const answer = yield* Effect.tryPromise(async (signal): Promise<unknown> => {
      // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Effect's HTTP client would add 45 kB to every report
      const response = await fetch(`${api}/repos/${repository}/issues/comments/${commentId}`, { signal });
      return response.json();
    });
    const { body } = yield* readComment(answer);
    const latest = readLatestBuild(body, reviewData.data);
    if (!latest || latest.at <= build.at || latest.at === wentTo) return;
    if (isBusy()) askedAt = -Infinity;
    else goTo(latest);
  }).pipe(Effect.ignore); // Offline, over the limit, or no such comment: this report goes on as it is.
  // NOTE: the report with a review that was just posted takes about a minute, and the reader may wait for it here.
  const handleFocus = (): void => void Effect.runFork(Effect.repeat(look, { schedule: Schedule.spaced(PAUSE_MS), times: 2 }));
  handleFocus();
  window.addEventListener('focus', handleFocus);
  return () => {
    isStopped = true;
    window.removeEventListener('focus', handleFocus);
  };
};
