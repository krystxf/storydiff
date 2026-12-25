// The host half of the probe: ask the app, over the React Native Storybook channel server that
// capture already runs (STORYBOOK_WS_PORT), for the element tree of the story on screen. The
// channel server relays every message to every other client, so a plain WebSocket client is
// enough: no change to the server, the app's channel or capture's selection flow.

import crypto from 'node:crypto';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { WebSocketConstructor } from 'effect/socket/Socket';

import { attempt, Failure } from '../runtime.ts';
import { REQUEST_EVENT, RESULT_EVENT } from './probe.ts';
import type { NativeElement, NativeTree, Stretch } from './types.ts';

const optional = {
  string: Schema.optionalKey(Schema.String),
  number: Schema.optionalKey(Schema.Finite),
  boolean: Schema.optionalKey(Schema.Boolean),
  strings: Schema.optionalKey(Schema.mutable(Schema.Array(Schema.String))),
};
const frameSchema = Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite });
const elementFields = {
  id: Schema.String,
  hostType: Schema.String,
  path: Schema.String,
  testID: optional.string,
  frame: frameSchema,
  hidden: optional.boolean,
  insideAccessible: optional.boolean,
  disabled: optional.boolean,
  opacity: optional.number,
  nativeID: optional.string,
};
const controlFields = {
  ...elementFields,
  accessible: optional.boolean,
  label: optional.string,
  name: Schema.String,
  nativeChildren: optional.strings,
  role: optional.string,
  hint: optional.string,
  state: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  hitSlop: Schema.optionalKey(
    Schema.Struct({ top: optional.number, left: optional.number, bottom: optional.number, right: optional.number }),
  ),
};
/** The schemas of types.ts are here: the app's bundle uses it, so it imports nothing. */
const elementSchema: Schema.ConstraintDecoder<NativeElement> = Schema.Union([
  Schema.Struct({
    ...elementFields,
    kind: Schema.Literal('text'),
    text: Schema.String,
    color: optional.string,
    fontSize: optional.number,
    fontWeight: optional.string,
    backgroundColor: optional.string,
    mixedColors: optional.boolean,
  }),
  Schema.Struct({ ...controlFields, kind: Schema.Literal('touchable') }),
  Schema.Struct({ ...controlFields, kind: Schema.Literal('input'), placeholder: optional.string, labelledBy: optional.strings }),
  Schema.Struct({ ...controlFields, kind: Schema.Literal('image') }),
]);
const treeSchema = Schema.Struct({
  source: Schema.Literal('rn-fiber-probe'),
  platform: Schema.String,
  storyId: Schema.String,
  window: Schema.optionalKey(Schema.Struct({ width: Schema.Finite, height: Schema.Finite })),
  area: Schema.optionalKey(frameSchema),
  scroll: Schema.optionalKey(Schema.Struct({ height: Schema.Finite, content: Schema.Finite })),
  elements: Schema.Array(Schema.Unknown),
});
/** Each element on its own: one that does not fit is left out, and the others are still checked. */
const treeOf = (answer: unknown): NativeTree => {
  const tree = Schema.decodeUnknownSync(treeSchema)(answer);
  const elements = tree.elements.flatMap((element) => Option.toArray(Schema.decodeUnknownOption(elementSchema)(element)));
  const left = tree.elements.length - elements.length;
  if (left) console.warn(`  ! ${tree.storyId}: ${left} of ${tree.elements.length} elements not checked for accessibility: unknown shape`);
  return { ...tree, elements };
};
const replySchema = Schema.Struct({ requestId: Schema.String, tree: Schema.optionalKey(Schema.Unknown), error: optional.string });
/** The message with the answer, as the channel sends it: the event and its arguments. */
const resultSchema = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal(RESULT_EVENT), args: Schema.TupleWithRest(Schema.Tuple([replySchema]), [Schema.Unknown]) }),
);

/** The app did not answer: storydiffA11y is not among its decorators, or it is busy. */
export class ProbeTimeout extends Data.TaggedError('ProbeTimeout')<{ readonly message: string }> {}

export type ProbeClient = {
  /** The tree of the story on screen, laid out as `stretch` says; fails when the app does not answer in time. */
  tree(stretch?: Stretch, timeoutMs?: number): Effect.Effect<NativeTree, ProbeTimeout | Failure>;
};

/** A connection to the app, closed with the scope. */
export const connectProbe = Effect.fnUntraced(function* (wsUrl: string) {
  const open = yield* WebSocketConstructor;
  const ws = yield* Effect.acquireRelease(
    attempt(() => open(wsUrl)),
    (socket) => Effect.sync(() => socket.close()),
  );
  yield* Effect.callback<void, Failure>((resume) => {
    const message = `cannot connect to the Storybook channel server at ${wsUrl}`;
    ws.addEventListener('open', () => resume(Effect.void), { once: true });
    ws.addEventListener('error', () => resume(Effect.fail(new Failure({ message }))), { once: true });
  });
  const waiting = new Map<string, (reply: typeof replySchema.Type) => void>();
  ws.addEventListener('message', (ev) => {
    const result = Schema.decodeOption(resultSchema)(String(ev.data)); // none: the channel has other messages too
    if (Option.isNone(result)) return;
    const [reply] = result.value.args;
    waiting.get(reply.requestId)?.(reply);
  });
  const tree: ProbeClient['tree'] = (stretch, timeoutMs = 4000) =>
    Effect.suspend(() => {
      const requestId = crypto.randomUUID();
      return Effect.callback<NativeTree, Failure>((resume) => {
        waiting.set(requestId, (reply) =>
          resume(
            reply.tree
              ? Effect.mapError(
                  attempt(() => treeOf(reply.tree)),
                  ({ message, cause }) => new Failure({ message: `the answer of the app: ${message}`, cause }),
                )
              : Effect.fail(new Failure({ message: reply.error ?? 'empty answer' })),
          ),
        );
        ws.send(JSON.stringify({ type: REQUEST_EVENT, args: [{ requestId, ...stretch }] }));
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeoutMs,
          orElse: () => Effect.fail(new ProbeTimeout({ message: `the app did not answer in ${timeoutMs / 1000} s` })),
        }),
        Effect.ensuring(Effect.sync(() => waiting.delete(requestId))),
      );
    });
  return { tree };
});
