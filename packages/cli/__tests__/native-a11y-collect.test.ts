/* oxlint-disable typescript/no-unsafe-argument */
// The host half of the probe (src/native-a11y/collect.ts) against a fake Storybook channel: request
// ids, answers matched to their request, timeouts, and answers that come too late.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';
import { WebSocketConstructor } from 'effect/socket/Socket';

import { connectProbe, ProbeTimeout } from '../src/native-a11y/collect.ts';
import { REQUEST_EVENT, RESULT_EVENT } from '../src/native-a11y/probe.ts';
import type { NativeElement, NativeTree } from '../src/native-a11y/types.ts';

/** A fake channel server connection: records what is sent, and delivers what the "app" answers. */
class FakeChannel extends EventTarget {
  readyState = 0;
  sent: { type: string; args: [{ requestId: string }] }[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  /** The id of the request sent as number `n`. */
  idOf(n: number): string {
    return this.sent[n]?.args[0].requestId ?? assert.fail(`no request ${n}`);
  }
  /** The app answers a request (or sends anything else over the channel). */
  deliver(message: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: typeof message === 'string' ? message : JSON.stringify(message) }));
  }
  answer(requestId: string, body: { tree?: NativeTree; error?: string }) {
    this.deliver({ type: RESULT_EVENT, args: [{ requestId, ...body }] });
  }
}

/** An element with every field of its type: the schema drops one that it does not have. */
type Full<Kind extends NativeElement['kind']> = Required<Extract<NativeElement, { kind: Kind }>>;

const treeFor = (storyId: string): NativeTree => ({ source: 'rn-fiber-probe', platform: 'ios', storyId, elements: [] });

/** Connect to a fake channel that opens, or fails to. */
async function connect(opening: 'open' | 'error' = 'open') {
  const channel = new FakeChannel();
  const urls: string[] = [];
  const scope = Scope.makeUnsafe();
  const probe = await connectProbe('ws://127.0.0.1:7007').pipe(
    Effect.provideService(WebSocketConstructor, (url) => {
      urls.push(url);
      queueMicrotask(() => channel.dispatchEvent(new Event(opening)));
      return channel;
    }),
    Scope.provide(scope),
    Effect.runPromise,
  );
  const client = {
    tree: (timeoutMs: number) => Effect.runPromise(probe.tree(undefined, timeoutMs)),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
  return { channel, urls, client };
}

describe('native-a11y: asking the app over the channel', () => {
  it('sends a request with an id of its own and resolves with the answer to it', async () => {
    const { channel, urls, client } = await connect();
    assert.deepEqual(urls, ['ws://127.0.0.1:7007']);
    const first = client.tree(1000);
    const second = client.tree(1000);
    assert.deepEqual(
      channel.sent.map((m) => m.type),
      [REQUEST_EVENT, REQUEST_EVENT],
    );
    const [a, b] = [channel.idOf(0), channel.idOf(1)];
    assert.notEqual(a, b, 'every request has its own id');
    // Answered out of order, each goes to its own request.
    channel.answer(b, { tree: treeFor('second') });
    channel.answer(a, { tree: treeFor('first') });
    assert.equal((await first).storyId, 'first');
    assert.equal((await second).storyId, 'second');
  });

  it('ignores other messages: other events, answers without or with an unknown id, and noise', async () => {
    const { channel, client } = await connect();
    const asked = client.tree(1000);
    const id = channel.idOf(0);
    channel.deliver('not json');
    channel.deliver({ type: 'setCurrentStory', args: [{ storyId: 'x' }] });
    channel.deliver({ type: RESULT_EVENT, args: [{ tree: treeFor('no id') }] });
    channel.answer('someone-else', { tree: treeFor('other') });
    channel.answer(id, { tree: treeFor('mine') });
    assert.equal((await asked).storyId, 'mine');
  });

  it("rejects with the app's error, or with an empty answer", async () => {
    const { channel, client } = await connect();
    const failed = client.tree(1000);
    channel.answer(channel.idOf(0), { error: 'no story is mounted' });
    await assert.rejects(failed, (e: Error) => !(e instanceof ProbeTimeout) && e.message === 'no story is mounted');
    const empty = client.tree(1000);
    channel.answer(channel.idOf(1), {});
    await assert.rejects(empty, /empty answer/);
  });

  it('takes every field of every kind of element', async () => {
    const { channel, client } = await connect();
    const base = {
      id: 'e0',
      hostType: 'RCTView',
      path: 'Story > RCTView',
      testID: 'save',
      frame: { x: 0, y: 0, width: 10, height: 10 },
      hidden: true,
      insideAccessible: true,
      disabled: true,
      opacity: 0.5,
      nativeID: 'save',
    };
    const control = {
      ...base,
      accessible: true,
      label: 'Save',
      name: 'Save',
      nativeChildren: ['SymbolView'],
      role: 'button',
      hint: 'Saves',
      state: { disabled: true },
      hitSlop: { top: 4, left: 3, bottom: 2, right: 1 },
    };
    const text: Full<'text'> = {
      ...base,
      kind: 'text',
      text: 'Save',
      color: '#000',
      fontSize: 14,
      fontWeight: '700',
      backgroundColor: '#fff',
      mixedColors: true,
    };
    const touchable: Full<'touchable'> = { ...control, kind: 'touchable' };
    const input: Full<'input'> = { ...control, kind: 'input', placeholder: 'Name', labelledBy: ['label'] };
    const image: Full<'image'> = { ...control, kind: 'image' };
    const elements = [text, touchable, input, image];
    const asked = client.tree(1000);
    channel.answer(channel.idOf(0), { tree: { ...treeFor('all'), window: { width: 400, height: 800 }, elements } });
    assert.deepEqual((await asked).elements, elements);
  });

  it('leaves out an element that does not fit, says so, and keeps the others', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const { channel, client } = await connect();
    const good = {
      id: 'e1',
      hostType: 'RCTText',
      path: 'Story > RCTText',
      kind: 'text',
      text: 'Save',
      frame: { x: 0, y: 0, width: 9, height: 9 },
    };
    const asked = client.tree(1000);
    const tree = { ...treeFor('mixed'), elements: [{ kind: 'text' }, good] };
    channel.deliver({ type: RESULT_EVENT, args: [{ requestId: channel.idOf(0), tree }] });
    assert.deepEqual((await asked).elements, [good]);
    assert.match(String(warn.mock.calls[0]?.arguments[0]), /mixed: 1 of 2 elements not checked/);
  });

  it('says what is wrong with an answer that is no tree', async () => {
    const { channel, client } = await connect();
    const wrong = client.tree(1000);
    channel.deliver({ type: RESULT_EVENT, args: [{ requestId: channel.idOf(0), tree: { ...treeFor('old'), elements: 'none' } }] });
    await assert.rejects(wrong, /the answer of the app: Expected array.*\n {2}at \["elements"\]/);
  });

  it('times out with ProbeTimeout, and drops an answer that comes too late', async () => {
    const { channel, client } = await connect();
    const late = client.tree(20);
    await assert.rejects(late, (e: Error) => e instanceof ProbeTimeout && /did not answer in 0\.02 s/.test(e.message));
    const next = client.tree(1000);
    // The late answer to the first request must not be taken for the second's.
    channel.answer(channel.idOf(0), { tree: treeFor('late') });
    channel.answer(channel.idOf(1), { tree: treeFor('on time') });
    assert.equal((await next).storyId, 'on time');
  });

  it('says where it could not connect, and closes the socket when done', async () => {
    await assert.rejects(connect('error'), /cannot connect to the Storybook channel server at ws:\/\/127\.0\.0\.1:7007/);
    const { channel, client } = await connect();
    await client.close();
    assert.equal(channel.closed, true);
  });
});
