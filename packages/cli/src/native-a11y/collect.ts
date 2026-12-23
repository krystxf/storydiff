/* oxlint-disable typescript/no-unsafe-assignment */
// The host half of the probe: ask the app, over the React Native Storybook channel server that
// capture already runs (STORYBOOK_WS_PORT), for the element tree of the story on screen. The
// channel server relays every message to every other client, so a plain WebSocket client is
// enough: no change to the server, the app's channel or capture's selection flow.

import crypto from 'node:crypto';

import * as Data from 'effect/Data';
import * as Effect from 'effect/Effect';
import { WebSocketConstructor } from 'effect/socket/Socket';

import { attempt, Failure } from '../runtime.ts';
import { REQUEST_EVENT, RESULT_EVENT } from './probe.ts';
import type { NativeTree } from './types.ts';

/** The app did not answer: storydiffA11y is not among its decorators, or it is busy. */
export class ProbeTimeout extends Data.TaggedError('ProbeTimeout')<{ readonly message: string }> {}

export type ProbeClient = {
  /** The tree of the story on screen; fails when the app does not answer in time. */
  tree(timeoutMs?: number): Effect.Effect<NativeTree, ProbeTimeout | Failure>;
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
  const waiting = new Map<string, (msg: { tree?: NativeTree; error?: string }) => void>();
  ws.addEventListener('message', (ev) => {
    let msg: { type?: string; args?: unknown[] };
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }
    if (msg.type !== RESULT_EVENT) return;
    const reply = (msg.args?.[0] ?? {}) as { requestId?: string; tree?: NativeTree; error?: string };
    if (reply.requestId) waiting.get(reply.requestId)?.(reply);
  });
  const tree: ProbeClient['tree'] = (timeoutMs = 4000) =>
    Effect.suspend(() => {
      const requestId = crypto.randomUUID();
      return Effect.callback<NativeTree, Failure>((resume) => {
        waiting.set(requestId, (reply) =>
          resume(reply.tree ? Effect.succeed(reply.tree) : Effect.fail(new Failure({ message: reply.error ?? 'empty answer' }))),
        );
        ws.send(JSON.stringify({ type: REQUEST_EVENT, args: [{ requestId }] }));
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
