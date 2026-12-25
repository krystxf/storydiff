// A pull request gets a new report with every push and every review. An open report asks GitHub for the
// newest one and goes there, with the decisions that are not posted yet. It asks without a key, so not
// about a private repository, and says nothing when it fails: the "Latest report" link is always there.

import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { readLatestBuild, type LatestBuild } from '../../../../../src/latest-build.ts';
import { isTyping } from '../../../lib/keyEvents.ts';
import { formatDraft, readDraft } from '../../../lib/reviewDraft.ts';
import { isOverlayOpen } from '../../../stores/overlays.ts';
import { hasRejectDraft } from '../../../stores/review.ts';
import { viewerStore } from '../../../stores/viewer.ts';
import { getReviewComments } from './commentReview.ts';

const readComment = Schema.decodeUnknownEffect(Schema.Struct({ body: Schema.String }));
/** GitHub gives the same answer for a minute, and answers 60 questions an hour. */
const PAUSE_MS = 60_000;
/** Someone who did nothing for this long waits, or is away. */
const WORK_MS = 10_000;
/** What a reader does. A press can begin before the newer report loads: then only its click comes in the load. */
const USES = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'click'];

const goTo = ({ url, at }: LatestBuild, posted: ReadonlySet<string>): void => {
  const state = viewerStore.get();
  const { viewed, review } = state;
  const draft = { to: at, approved: [...viewed], rejected: { ...review?.rejected }, messages: { ...review?.messages } };
  const isPosted = getReviewComments(state).comments.every((comment) => posted.has(comment));
  const hash = formatDraft(location.hash, isPosted ? { to: at, approved: [], rejected: {}, messages: {} } : draft);
  viewerStore.setState({ isLeaving: true });
  // NOTE: for Back: this report then has the decisions again, the copied ones too, and stays.
  history.replaceState(null, '', formatDraft(location.hash, draft));
  location.assign(`${url}${hash}`);
};

/** Look for a newer report now, and whenever the reader comes back to the page. Returns a function that stops. */
export const startLatestReport = (): (() => void) => {
  const { reviewData } = viewerStore.get();
  if (reviewData.kind !== 'data' || reviewData.data.isPrivate) return () => {};
  const { api, repository, commentId, build } = reviewData.data;
  // NOTE: from the link, which anyone can write: it names one build, and says nothing about later ones.
  let wentTo = readDraft(location.hash)?.to;
  let askedAt = -Infinity;
  /** Questions left to ask since the reader came: the report with a review that was just posted takes about a minute,
   *  and they may wait for it here. */
  let left = 0;
  let usedAt = -Infinity;
  let isAway = true;
  /** What was copied before the reader last left the page. Who copies and stays has posted nothing yet. */
  let posted = viewerStore.get().copied;
  const listening = new AbortController();
  const { signal } = listening;

  const askAgain = (): void => {
    askedAt = -Infinity;
    left += 1;
  };
  const look = Effect.fnUntraced(
    function* (isReturn: boolean) {
      // NOTE: never under the reader's hands. The next look asks again.
      const isBusy = (): boolean =>
        isTyping(document.activeElement) || isOverlayOpen() || hasRejectDraft() || (!isReturn && performance.now() - usedAt < WORK_MS);
      // NOTE: a hidden page leaves the question to the moment the reader returns: it can be asked once a minute.
      if (!left || document.hidden || isBusy() || performance.now() - askedAt < PAUSE_MS) return;
      askedAt = performance.now();
      left -= 1;
      const answer = yield* Effect.tryPromise(async (): Promise<unknown> => {
        // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Effect's HTTP client would add 45 kB to every report
        const response = await fetch(`${api}/repos/${repository}/issues/comments/${commentId}`, { signal });
        return response.json();
      });
      const { body } = yield* readComment(answer);
      const latest = readLatestBuild(body, reviewData.data);
      if (!latest || latest.at <= build.at || latest.at === wentTo) return;
      if (isBusy()) askAgain();
      else goTo(latest, posted);
    },
    (look) => Effect.ignore(look),
  ); // Offline, over the limit, or no such comment: this report goes on as it is.
  const handleFocus = (): void => {
    left = 3;
    Effect.runFork(look(isAway), { signal });
  };
  // NOTE: the window loses the focus to a story too, which is a frame in it: that reader is still here.
  const handleBlur = (): void => {
    isAway = !document.hasFocus();
    if (isAway) posted = viewerStore.get().copied;
  };
  // NOTE: Back can bring this page as it was left, with its decisions. It gives no focus.
  const handlePageShow = ({ persisted }: PageTransitionEvent): void => {
    if (!persisted) return;
    wentTo = readDraft(location.hash)?.to ?? wentTo; // Back from there: the reader wants this one
    posted = viewerStore.get().copied;
    viewerStore.setState({ isLeaving: false });
    handleFocus();
  };
  const handleUse = ({ type }: Event): void => {
    usedAt = performance.now();
    if (type === 'pointermove' || !viewerStore.get().isLeaving) return;
    // NOTE: what the reader does while the newer report loads would be missing there, and the next key would be a
    // shortcut there. A later look goes there, with everything.
    window.stop();
    viewerStore.setState({ isLeaving: false });
    askAgain();
  };
  handleFocus();
  Effect.runFork(Effect.forever(Effect.delay(look(false), WORK_MS)), { signal });
  window.addEventListener('focus', handleFocus, { signal });
  window.addEventListener('blur', handleBlur, { signal });
  window.addEventListener('pageshow', handlePageShow, { signal });
  for (const use of USES) window.addEventListener(use, handleUse, { signal, capture: true, passive: true });
  return () => listening.abort();
};
