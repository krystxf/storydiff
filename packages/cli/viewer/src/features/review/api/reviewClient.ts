/* oxlint-disable typescript/no-unsafe-type-assertion */
// Review mode: the decisions live in the CLI that opened the report (`storydiff --review`, see
// packages/cli/src/review.ts). The page asks for the state once, follows it over server-sent events
// (another tab deciding, the review ending), and posts each decision with the session's token. When
// the events stop, the review has ended only if the CLI does not answer either.

import type { ReviewState } from '@storydiff/report-data';

import { applyReview, getModel, setReviewBackend, viewerStore, type ReviewBackend } from '../../../stores/viewer.ts';

/** The revision of the state on the page; -1 before there is one. */
let revision = -1;

/** Take a state from the server, unless the page has a newer one: an answer can arrive after what came later. */
const applyState = (state: ReviewState): void => {
  if (state.revision < revision) return;
  revision = state.revision;
  const ended = state.ended ?? viewerStore.get().review?.ended ?? null;
  applyReview(
    { rejected: { ...state.rejected }, changedSince: new Set(state.changedSince ?? []), ended, error: '' },
    new Set(state.approved),
  );
};

const formatError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Ask the CLI's server to change something, and apply its answer. Resolves to null, or to why it failed: the old
 *  state stays then. */
const post = async (endpoint: string, body: object = {}): Promise<string | null> => {
  const { review } = getModel().meta;
  if (!review || viewerStore.get().review?.ended) return null;
  try {
    const response = await fetch(`${review.api}${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-storydiff-token': review.token },
      body: JSON.stringify(body),
    });
    const reply = (await response.json().catch(() => ({}))) as ReviewState & { error?: string };
    if (!response.ok) throw new Error(reply.error || `The server answered ${response.status}`);
    applyState(reply);
    return null;
  } catch (error) {
    if (viewerStore.get().review?.ended) return null;
    // NOTE: a TypeError is fetch getting no answer; its own words differ from browser to browser.
    return error instanceof TypeError ? 'The command that opened this report does not answer.' : formatError(error);
  }
};

/** The CLI's server keeps the decisions. */
const cliBackend: ReviewBackend = {
  decide: (looks, decision) =>
    post('/decide', {
      looks,
      decision: decision?.verdict ?? null,
      ...(decision?.verdict === 'rejected' && { reason: decision.reason }),
    }),
  approveAll: () => post('/approve-all'),
  submit: () => post('/submit'),
};

/** How a request for the state went: applied, answered with an error, or no answer (the CLI is gone). */
type LoadResult = 'loaded' | 'refused' | 'unreachable';

/** Ask for the state and apply it; a server that answers with an error says so in the progress line,
 *  unless the state came another way meanwhile. */
const loadState = async (api: string): Promise<LoadResult> => {
  const revisionBefore = revision;
  const isLoaded = (): boolean => revision !== revisionBefore;
  let response: Response;
  try {
    response = await fetch(`${api}/state`, { cache: 'no-store' });
  } catch {
    if (isLoaded()) return 'loaded';
    applyReview({ error: 'Could not reach the command that opened this report.' });
    return 'unreachable';
  }
  const reply = (await response.json().catch(() => null)) as (ReviewState & { error?: string }) | null;
  if (!response.ok || !reply || !Array.isArray(reply.approved)) {
    if (isLoaded()) return 'loaded';
    applyReview({ error: `Could not load the review: ${reply?.error || `the server answered ${response.status}`}` });
    return 'refused';
  }
  applyState(reply);
  return 'loaded';
};

/** The waits before following the state again after the events stopped: longer each time, up to 5 seconds. */
const RETRY_MS = [500, 1000, 2000, 5000] as const;

/** Connect to the review server. Returns a function that disconnects. */
export const startReview = (): (() => void) => {
  const { review } = getModel().meta;
  if (!review) return () => {};
  revision = -1;
  setReviewBackend(cliBackend);
  void loadState(review.api);
  let events: EventSource | null = null;
  let retries = 0;
  let timer = 0;
  let isClosed = false;

  const follow = (): void => {
    const source = new EventSource(`${review.api}/events`);
    events = source;
    source.addEventListener('open', () => {
      retries = 0;
    });
    source.addEventListener('state', (event) => {
      const state = JSON.parse((event as MessageEvent<string>).data) as ReviewState;
      applyState(state);
      if (state.ended) source.close();
    });
    // NOTE: the events can stop for a moment (a sleeping laptop, a dropped connection): the review has ended only
    // when the CLI does not answer either. Otherwise the page follows it again, a little later each time.
    source.addEventListener('error', () => {
      source.close();
      void recover();
    });
  };
  const recover = async (): Promise<void> => {
    const result = await loadState(review.api);
    if (isClosed || viewerStore.get().review?.ended) return;
    if (result === 'unreachable') {
      applyReview({ ended: 'stopped', error: '' });
      return;
    }
    timer = window.setTimeout(follow, RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)]);
  };

  follow();
  return () => {
    isClosed = true;
    clearTimeout(timer);
    events?.close();
  };
};
