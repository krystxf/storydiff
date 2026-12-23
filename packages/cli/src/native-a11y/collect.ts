/* oxlint-disable typescript/no-unsafe-assignment */
// The host half of the probe: ask the app, over the React Native Storybook channel server that
// capture already runs (STORYBOOK_WS_PORT), for the element tree of the story on screen. The
// channel server relays every message to every other client, so a plain WebSocket client is
// enough: no change to the server, the app's channel or capture's selection flow.

import { REQUEST_EVENT, RESULT_EVENT } from './probe.ts';
import type { NativeTree } from './types.ts';

/** The app did not answer: storydiffA11y is not among its decorators, or it is busy. */
export class ProbeTimeout extends Error {}

export type ProbeClient = {
  /** The tree of the story on screen; rejects when the app does not answer in time. */
  tree(timeoutMs?: number): Promise<NativeTree>;
  close(): void;
};

/** The part of a WebSocket the client uses (tests pass a fake channel). */
type Socket = Pick<WebSocket, 'addEventListener' | 'send' | 'close'>;

export async function connectProbe(wsUrl: string, open: (url: string) => Socket = (url) => new WebSocket(url)): Promise<ProbeClient> {
  const ws = open(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error(`cannot connect to the Storybook channel server at ${wsUrl}`)), { once: true });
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
  let n = 0;
  return {
    tree(timeoutMs = 5000) {
      const requestId = `${Date.now()}-${n++}`;
      return new Promise<NativeTree>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(requestId);
          reject(new ProbeTimeout(`the app did not answer in ${timeoutMs / 1000} s`));
        }, timeoutMs);
        waiting.set(requestId, (reply) => {
          clearTimeout(timer);
          waiting.delete(requestId);
          if (reply.tree) resolve(reply.tree);
          else reject(new Error(reply.error ?? 'empty answer'));
        });
        ws.send(JSON.stringify({ type: REQUEST_EVENT, args: [{ requestId }] }));
      });
    },
    close() {
      ws.close();
    },
  };
}
