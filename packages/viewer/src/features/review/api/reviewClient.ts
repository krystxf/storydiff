// Review mode: the decisions live in the CLI that opened the report (`storydiff --review`, see
// packages/cli/src/review.ts). The page asks for the state once, follows it over server-sent events
// (another tab deciding, the review ending), and posts each decision with the session's token.
import type { ReviewState } from '@storydiff/report-data';
import { applyReview, getModel, setReviewSender, viewerStore } from '../../../stores/viewer.ts';

const applyState = (state: ReviewState): void => {
  const ended = state.ended ?? viewerStore.get().review?.ended ?? null;
  applyReview(
    { rejected: { ...state.rejected }, changedSince: new Set(state.changedSince ?? []), ended, error: '' },
    new Set(state.approved),
  );
};

const formatError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Ask the CLI's server to change something. On failure the old state stays and the error is shown. */
const sendDecision = async (endpoint: string, body: object = {}): Promise<void> => {
  const { review } = getModel().meta;
  if (!review || viewerStore.get().review?.ended) return;
  try {
    const response = await fetch(`${review.api}${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-storydiff-token': review.token },
      body: JSON.stringify(body),
    });
    const reply = (await response.json().catch(() => ({}))) as ReviewState & { error?: string };
    if (!response.ok) throw new Error(reply.error || `The server answered ${response.status}`);
    applyState(reply);
  } catch (error) {
    applyReview({ error: viewerStore.get().review?.ended ? '' : `Could not save: ${formatError(error)}` });
  }
};

const loadState = async (api: string): Promise<void> => {
  try {
    const response = await fetch(`${api}/state`);
    applyState((await response.json()) as ReviewState);
  } catch {
    applyReview({ error: 'Could not reach the command that opened this report.' });
  }
};

/** Connect to the review server. Returns a function that disconnects. */
export const startReview = (): (() => void) => {
  const { review } = getModel().meta;
  if (!review) return () => {};
  setReviewSender((endpoint, body) => void sendDecision(endpoint, body));
  void loadState(review.api);
  const events = new EventSource(`${review.api}/events`);
  events.addEventListener('state', (event) => {
    const state = JSON.parse((event as MessageEvent<string>).data) as ReviewState;
    applyState(state);
    if (state.ended) events.close();
  });
  events.addEventListener('error', () => {
    // NOTE: the CLI is gone (finished, stopped or crashed); nothing more can be decided.
    events.close();
    applyReview({ ended: viewerStore.get().review?.ended ?? 'stopped' });
  });
  return () => events.close();
};
