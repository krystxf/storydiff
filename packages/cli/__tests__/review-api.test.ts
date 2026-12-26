/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-type-assertion */
// The review server on its own, without a Storybook or a browser: the headers the page and the API
// are served with, what a request may send, and what it decides. Where the decisions are saved is
// review-approvals.test.ts, and the review in a browser is review.test.ts and review-live.test.ts.
//
//   npm test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as Effect from 'effect/Effect';

import { readApprovals } from '../src/review/approvals.ts';
import { hostOk } from '../src/review/guards.ts';
import { checkPort, startReview } from '../src/review/server.ts';
import { listeningOn } from './helpers.ts';
import { BUTTON, items, post, serve, start, tmp, TOKEN } from './review-api.ts';

describe('review server', () => {
  it('cannot be reached from another computer', async () => {
    assert.deepEqual(await listeningOn(serve), ['127.0.0.1']);
  });

  it('serves the page so that no other page can frame it, and the API as data only', async () => {
    const server = await serve();
    const page = await fetch(server.url);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('content-security-policy') ?? '', /(^|; )frame-ancestors 'none'(;|$)/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cache-control'), 'no-store');
    for (const route of ['api/state', 'api/nope']) {
      const api = await fetch(new URL(route, server.url));
      assert.equal(api.headers.get('x-frame-options'), 'DENY', route);
      assert.equal(api.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'", route);
      assert.equal(api.headers.get('x-content-type-options'), 'nosniff', route);
      assert.equal(api.headers.get('cross-origin-resource-policy'), 'same-origin', route);
    }
    // HEAD (curl -I) answers with the same headers, and no body.
    for (const route of ['', 'api/state', 'api/events']) {
      const head = await fetch(new URL(route, server.url), { method: 'HEAD' });
      assert.equal(head.status, 200, route);
      assert.equal(head.headers.get('x-frame-options'), 'DENY', route);
      assert.equal(await head.text(), '', route);
    }
    assert.equal((await fetch(server.url, { method: 'PUT' })).status, 405);
    const decided = await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' });
    assert.equal(decided.status, 200);
    assert.equal(decided.headers.get('x-frame-options'), 'DENY');
  });
  it('answers 415 to a body that is not JSON, 413 to one too large and 400 to one that does not parse', async () => {
    const server = await serve();
    const url = new URL('api/decide', server.url);
    const send = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, ...headers }, body });
    const decide = JSON.stringify({ looks: BUTTON, decision: 'approved' });
    assert.equal((await send(decide, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await send(decide, { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
    const large = await send(JSON.stringify({ looks: ['look-1'], decision: 'rejected', reason: 'x'.repeat(20_000) }));
    assert.equal(large.status, 413);
    assert.match(((await large.json()) as { error: string }).error, /too large/);
    // Without a length: refused once it has read more than it takes.
    const streamed = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        url,
        { method: 'POST', headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, 'transfer-encoding': 'chunked' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.write('{"reason":"');
      for (let i = 0; i < 20; i++) req.write('x'.repeat(1024));
      req.end('"}');
    });
    assert.equal(streamed, 413);
    assert.equal((await send('{"look": ')).status, 400);
    assert.equal((await send('null')).status, 400);
    assert.equal((await send('["look-1"]')).status, 400);
    const state = (await (await fetch(new URL('api/state', server.url))).json()) as { approved: string[]; rejected: object };
    assert.deepEqual([state.approved, state.rejected], [[], {}], 'nothing was decided');
    assert.equal((await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200, 'still answers');
  });

  it('numbers its states, so that the page can tell an older one', async () => {
    const server = await serve();
    const revision = async (response: Promise<Response>): Promise<number> =>
      ((await (await response).json()) as { revision: number }).revision;
    const now = (): Promise<number> => revision(fetch(new URL('api/state', server.url)));
    const first = await now();
    assert.equal(await now(), first, 'nothing changed');
    const approved = await revision(post(server, 'api/decide', { looks: BUTTON, decision: 'approved' }));
    const withdrawn = await revision(post(server, 'api/decide', { looks: BUTTON, decision: null }));
    assert.ok(first < approved && approved < withdrawn, `${first}, ${approved}, ${withdrawn}`);
    assert.equal(await now(), withdrawn);
    assert.ok((await revision(post(server, 'api/submit', {}))) > withdrawn, 'the end is a change too');
  });

  it('takes a decision on a whole story only, not on some of its themes', async () => {
    const server = await serve();
    for (const decision of ['approved', 'rejected', null]) {
      for (const looks of [['look-1'], ['look-3', 'look-2']]) {
        const refused = await post(server, 'api/decide', { looks, decision, reason: '' });
        assert.equal(refused.status, 400);
        const { error } = (await refused.json()) as { error: string };
        assert.equal(error, 'Decide UI/Button › Primary in all its themes at once (light, dark)');
      }
    }
    assert.equal(
      (await post(server, 'api/decide', { looks: ['look-3'], decision: 'rejected' })).status,
      400,
      'no reason, not even an empty one',
    );
    assert.deepEqual(server.result().undecided, items, 'nothing was decided');
    assert.equal(fs.existsSync(server.file), false);
    // A story with one capture, by itself or with another whole story.
    assert.equal((await post(server, 'api/decide', { looks: ['look-3'], decision: 'rejected', reason: '' })).status, 200);
    assert.equal((await post(server, 'api/decide', { looks: ['look-3', ...BUTTON], decision: 'approved' })).status, 200);
    assert.equal(await Effect.runPromise(server.ended), 'approved');
  });

  it('refuses a decision whose body comes after the review has ended', async () => {
    const server = await serve();
    const body = JSON.stringify({ looks: BUTTON, decision: 'rejected' });
    const req = http.request(new URL('api/decide', server.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN },
    });
    const status = new Promise((resolve, reject) => req.on('response', (res) => resolve(res.resume().statusCode)).on('error', reject));
    await new Promise((resolve) => req.write(body.slice(0, 10), resolve));
    assert.equal((await post(server, 'api/submit', {})).status, 200);
    req.end(body.slice(10));
    assert.equal(await status, 409);
    assert.deepEqual(server.result().rejected, []);
    assert.equal(fs.existsSync(server.file), false);
  });

  it('changes nothing when a decision cannot be saved, says why, and ends once it can be', async () => {
    const server = await serve();
    const dir = path.dirname(server.file);
    fs.mkdirSync(dir, { recursive: true });
    const state = async (): Promise<{ approved: string[]; rejected: Record<string, string>; remaining: number }> =>
      (await (await fetch(new URL('api/state', server.url))).json()) as {
        approved: string[];
        rejected: Record<string, string>;
        remaining: number;
      };
    // The open tabs follow the events: none may say a decision was taken that was not saved.
    const events: string[] = [];
    const stream = await fetch(new URL('api/events', server.url));
    const reader = stream.body!.getReader();
    const follow = async (): Promise<void> => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          events.push(...new TextDecoder().decode(value).split('\n\n').filter(Boolean));
        }
      } catch {
        // cancelled at the end
      }
    };
    void follow();
    await new Promise((r) => setTimeout(r, 50));
    const before = events.length;

    fs.chmodSync(dir, 0o500); // read-only: the approvals cannot be written
    try {
      const refused = await post(server, 'api/decide', { looks: BUTTON, decision: 'approved' });
      assert.equal(refused.status, 500);
      assert.match(((await refused.json()) as { error: string }).error, /^The decision could not be saved: EACCES/);
      assert.equal((await post(server, 'api/approve-all', {})).status, 500);
      assert.equal((await post(server, 'api/decide', { looks: ['look-3'], decision: 'rejected', reason: 'No.' })).status, 500);
      assert.deepEqual(await state(), { ...(await state()), approved: [], rejected: {}, remaining: 3 });
      assert.deepEqual(server.result().approved, []);
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(events.length, before, 'no event for what was not saved');
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    assert.equal(fs.existsSync(server.file), false);

    // The folder can be written again: approving everything ends the review.
    assert.equal((await post(server, 'api/approve-all', {})).status, 200);
    assert.equal(await Effect.runPromise(server.ended), 'approved');
    assert.equal(Object.keys(Effect.runSync(readApprovals(server.file))).length, 3);
    await reader.cancel();
  });
});

describe('two reviews of one repository', () => {
  type Stored = { approved: Record<string, unknown>; lastRejected: { key: string; reason: string }[] };
  const stored = (file: string): Stored => {
    const data: Stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data;
  };

  it('each saves the captures it decided, and keeps what the other saved', async () => {
    const file = path.join(tmp, 'shared', 'approvals.json');
    // A rejection of a run that has ended, and one of a run still going: only the second stays.
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rejection = { title: 'UI/Old', name: 'Gone', theme: 'light', reason: 'old', at: '2026-12-01T10:00:00.000Z' };
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        approved: {},
        lastRejected: [
          { ...rejection, key: 'ended__light', pid: 2 ** 22 + 1, run: 'ended' },
          { ...rejection, key: 'running__light', pid: process.pid, run: 'running' },
          { ...rejection, key: 'card--default__light', pid: process.pid, run: 'running' }, // asked again by this run
        ],
      }),
    );
    const a = await serve(file);
    assert.deepEqual(
      stored(file).lastRejected.map((r) => r.key),
      ['running__light'],
    );
    const b = await serve(file);
    assert.equal((await post(a, 'api/decide', { looks: BUTTON, decision: 'approved' })).status, 200);
    assert.equal((await post(b, 'api/decide', { looks: ['look-3'], decision: 'approved' })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved).sort(), ['look-1', 'look-2', 'look-3'], 'neither overwrote the other');
    assert.equal((await post(a, 'api/decide', { looks: BUTTON, decision: 'rejected', reason: 'From A.' })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), ['look-3']);

    // A third run on the card only: it starts with no rejections of its own, and leaves A's.
    const c = await serve(file, [items[2]]);
    assert.deepEqual(
      stored(file)
        .lastRejected.map((r) => [r.key, r.reason])
        .sort(),
      [
        ['button--primary__dark', 'From A.'],
        ['button--primary__light', 'From A.'],
        ['running__light', 'old'],
      ],
    );
    assert.equal((await post(c, 'api/decide', { looks: ['look-3'], decision: null })).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), [], 'C took the approval back');

    // B rejects what A rejected: the newer decision on that capture stands.
    assert.equal((await post(b, 'api/decide', { looks: BUTTON, decision: 'rejected', reason: 'From B.' })).status, 200);
    assert.deepEqual(
      stored(file)
        .lastRejected.map((r) => [r.key, r.reason])
        .sort(),
      [
        ['button--primary__dark', 'From B.'],
        ['button--primary__light', 'From B.'],
        ['running__light', 'old'],
      ],
    );
    // Approving everything in A saves the captures A had not decided, and nothing else.
    assert.equal((await post(a, 'api/approve-all', {})).status, 200);
    assert.deepEqual(Object.keys(stored(file).approved), ['look-3']);
    assert.deepEqual(
      a.result().rejected.map((r) => r.item.look),
      BUTTON,
      "A's own view is A's",
    );
  });
});

describe('an explicit --port', () => {
  it('can be 80, which a browser leaves out of the address', () => {
    assert.equal(hostOk('127.0.0.1', 80), true);
    assert.equal(hostOk('evil.example', 80), false);
    assert.equal(hostOk('127.0.0.1', 4000), false);
  });

  it('is checked before the work starts: a taken port is refused, saying so, and a free one stays free', async () => {
    const taken = http.createServer();
    await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      await assert.rejects(Effect.runPromise(checkPort(port)), {
        message: `port ${port} is in use: pass another --port, or leave it out to take a free one.`,
      });
      await assert.rejects(start(startReview({ html: '', items, token: TOKEN, file: path.join(tmp, 'port', 'approvals.json'), port })), {
        message: `port ${port} is in use: pass another --port, or leave it out to take a free one.`,
      });
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
    await Effect.runPromise(checkPort(port));
    const server = await start(startReview({ html: '', items, token: TOKEN, file: path.join(tmp, 'port', 'approvals.json'), port }));
    assert.equal(server.url, `http://127.0.0.1:${port}/`, 'the check let the port go');
    await assert.rejects(Effect.runPromise(checkPort(70000)), /is not a port/);
    await assert.rejects(Effect.runPromise(checkPort(1.5)), /is not a port/);
  });
});
