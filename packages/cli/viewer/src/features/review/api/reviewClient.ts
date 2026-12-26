// Review mode: the decisions live in the CLI that opened the report (`storydiff --review`, see
// packages/cli/src/review/server.ts). The page asks for the state once, follows it over server-sent events
// (another tab deciding, the review ending), and posts each decision with the session's token. When
// the events stop, the review has ended only if the CLI does not answer either.

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schedule from 'effect/Schedule';
import * as Schema from 'effect/Schema';

import { reviewStateSchema, type DecideRequest, type ReviewState } from '../../../../../src/report-data.ts';
import { applyReview, setReviewBackend, type ReviewBackend } from '../../../stores/review.ts';
import { getModel, viewerStore } from '../../../stores/viewer.ts';

/** The revision of the state on the page; -1 before there is one. */
let revision = -1;

/** Take a state from the server, unless the page has a newer one: an answer can arrive after what came later. */
const applyState = (state: ReviewState): void => {
  if (state.revision < revision) return;
  revision = state.revision;
  const ended = state.ended ?? viewerStore.get().review?.ended ?? null;
  applyReview({ rejected: { ...state.rejected }, changedSince: new Set(state.changedSince), ended, error: '' }, new Set(state.approved));
};

const hasEnded = (): boolean => !!viewerStore.get().review?.ended;

/** The server does not answer: the CLI is gone. */
class Unreachable extends Data.TaggedError('Unreachable') {}
/** The server answered with an error, or with something that is no state. */
class Refused extends Data.TaggedError('Refused')<{ readonly reason: string | undefined; readonly status: number }> {}

const decodeState = Schema.decodeUnknownOption(reviewStateSchema);
const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

/** Ask the server for something, and apply the state it answers with. */
const ask = (url: string, init: RequestInit): Effect.Effect<void, Unreachable | Refused> =>
  Effect.tryPromise({
    try: async (signal) => {
      // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Effect's HTTP client would add 45 kB to every report
      const response = await fetch(url, { ...init, signal });
      const reply: unknown = await response.json().catch(() => null);
      return { response, reply };
    },
    catch: () => new Unreachable(),
  }).pipe(
    Effect.flatMap(({ response: { ok, status }, reply }) => {
      const state = decodeState(reply);
      if (ok && Option.isSome(state)) return Effect.sync(() => applyState(state.value));
      return new Refused({ reason: Option.getOrUndefined(decodeRefusal(reply))?.error, status });
    }),
  );

/** Ask the CLI's server to change something. Resolves to null, or to why it failed: the old state stays then. */
const post = (endpoint: string, body: object = {}): Promise<string | null> => {
  const { review } = getModel().meta;
  if (!review || hasEnded()) return Promise.resolve(null);
  return ask(`${review.api}${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-storydiff-token': review.token },
    body: JSON.stringify(body),
  }).pipe(
    Effect.match({
      onSuccess: () => null,
      onFailure: (error) => {
        if (hasEnded()) return null;
        if (error._tag === 'Unreachable') return 'The command that opened this report does not answer.';
        return error.reason || `The server answered ${error.status}`;
      },
    }),
    Effect.runPromise,
  );
};

/** The CLI's server keeps the decisions. */
const cliBackend: ReviewBackend = {
  decide: (looks, decision) =>
    post(
      '/decide',
      (decision?.verdict === 'rejected'
        ? { looks, decision: 'rejected', reason: decision.reason }
        : { looks, decision: decision?.verdict ?? null }) satisfies DecideRequest,
    ),
  approveAll: () => post('/approve-all'),
  submit: () => post('/submit'),
};

/** Ask for the state. A failure is said in the progress line, unless the state came another way meanwhile. */
const load = (api: string): Effect.Effect<void, Unreachable> =>
  Effect.suspend(() => {
    if (hasEnded()) return Effect.void; // with the answer to a decision, between two tries: the server is gone
    const revisionBefore = revision;
    const say = (error: string) => Effect.sync(() => applyReview({ error }));
    return ask(`${api}/state`, { cache: 'no-store' }).pipe(
      Effect.catchIf(
        () => revision !== revisionBefore,
        () => Effect.void,
      ),
      Effect.tapErrorTag('Unreachable', () => say('Could not reach the command that opened this report.')),
      Effect.catchTag('Refused', ({ reason, status }) => say(`Could not load the review: ${reason || `the server answered ${status}`}`)),
    );
  });

/** Apply each state that the server sends, until the events stop or the review has ended. */
const listen = (api: string, onOpen: () => void): Effect.Effect<void> =>
  Effect.callback((resume) => {
    const source = new EventSource(`${api}/events`);
    source.addEventListener('open', onOpen);
    source.addEventListener('state', (event: MessageEvent<string>) => {
      applyState(Schema.decodeSync(Schema.fromJsonString(reviewStateSchema))(event.data));
      if (!hasEnded()) return;
      source.close();
      resume(Effect.void);
    });
    source.addEventListener('error', () => {
      source.close();
      resume(Effect.void);
    });
    return Effect.sync(() => source.close());
  });

/** The waits before following the state again after the events stopped: longer each time, then always 5 seconds. */
const RETRY_MS = [500, 1000, 2000];

// NOTE: the events can stop for a moment (a sleeping laptop, a dropped connection), and what is asked in that moment
// fails too: the review has ended only when the CLI does not answer for 3 seconds either. Otherwise the page follows
// it again, a little later each time.
const follow = Effect.fnUntraced(
  function* (api: string) {
    for (let retries = 0; ; retries++) {
      yield* listen(api, () => {
        retries = 0;
      });
      if (hasEnded()) return;
      yield* Effect.retry(load(api), { schedule: Schedule.spaced('1 second'), times: 3 });
      if (hasEnded()) return;
      yield* Effect.sleep(RETRY_MS[retries] ?? 5000);
    }
  },
  Effect.catchTag('Unreachable', () => Effect.sync(() => applyReview({ ended: 'stopped', error: '' }))),
);

/** Take the state, and every change of it, until the review has ended. */
export const followReview = (api: string): Effect.Effect<void> =>
  Effect.all([Effect.ignore(load(api)), follow(api)], { concurrency: 'unbounded', discard: true });

/** Connect to the review server. Returns a function that disconnects. */
export const startReview = (): (() => void) => {
  const { review } = getModel().meta;
  if (!review) return () => {};
  revision = -1;
  setReviewBackend(cliBackend);
  const connection = Effect.runFork(followReview(review.api));
  return () => connection.interruptUnsafe();
};
