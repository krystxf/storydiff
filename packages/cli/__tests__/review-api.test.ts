// The review server and the approvals store on their own, without a Storybook or a browser: the
// headers the page and the API are served with, what a request may send, and how decisions are saved.
// The review in a browser is review.test.ts and review-server.test.ts.
//
//   npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decideStories, formatResult, readApprovals, startReview, type ReviewItem, type ReviewServer } from '../src/review.ts';
import { tempDir } from './helpers.ts';

const tmp = tempDir('storydiff-review-api-');
const TOKEN = 'a'.repeat(48);
const items: ReviewItem[] = [
  { look: 'look-1', key: 'button--primary__light', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'light' },
  { look: 'look-2', key: 'button--primary__dark', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'dark' },
  { look: 'look-3', key: 'card--default__light', id: 'card--default', title: 'UI/Card', name: 'Default', theme: 'light' },
];

let count = 0;
/** A review server on `items`, its decisions in a file of its own (or the one given). */
const servers: ReviewServer[] = [];
async function serve(file = path.join(tmp, `store-${++count}`, 'approvals.json')): Promise<ReviewServer & { file: string }> {
  const server = await startReview({ html: '<!doctype html><title>review</title>', items, token: TOKEN, file });
  servers.push(server);
  return { ...server, file };
}
after(() => Promise.all(servers.map((s) => s.close())));

/** A request to the API as the page sends it: JSON, with the token. */
const post = (server: ReviewServer, route: string, body: unknown): Promise<Response> =>
  fetch(new URL(route, server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN },
    body: JSON.stringify(body),
  });

describe('review server', () => {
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
    const decided = await post(server, 'api/decide', { look: 'look-1', decision: 'approved' });
    assert.equal(decided.status, 200);
    assert.equal(decided.headers.get('x-frame-options'), 'DENY');
  });
  it('answers 415 to a body that is not JSON, 413 to one too large and 400 to one that does not parse', async () => {
    const server = await serve();
    const url = new URL('api/decide', server.url);
    const send = (body: string, headers: Record<string, string> = {}): Promise<Response> =>
      fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, ...headers }, body });
    const decide = JSON.stringify({ look: 'look-1', decision: 'approved' });
    assert.equal((await send(decide, { 'content-type': 'text/plain' })).status, 415);
    assert.equal((await send(decide, { 'content-type': 'application/x-www-form-urlencoded' })).status, 415);
    const large = await send(JSON.stringify({ look: 'look-1', decision: 'rejected', reason: 'x'.repeat(20_000) }));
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
    assert.equal((await post(server, 'api/decide', { look: 'look-1', decision: 'approved' })).status, 200, 'still answers');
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
      const refused = await post(server, 'api/decide', { looks: ['look-1', 'look-2'], decision: 'approved' });
      assert.equal(refused.status, 500);
      assert.match(((await refused.json()) as { error: string }).error, /^The decision could not be saved: EACCES/);
      assert.equal((await post(server, 'api/approve-all', {})).status, 500);
      assert.equal((await post(server, 'api/decide', { look: 'look-3', decision: 'rejected', reason: 'No.' })).status, 500);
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
    assert.equal(await server.ended, 'approved');
    assert.equal(Object.keys(readApprovals(server.file)).length, 3);
    await reader.cancel();
  });
});

describe('formatResult', () => {
  it('prints story titles, names and reasons without control or bidi characters', () => {
    const forged: ReviewItem[] = [
      {
        look: 'l1',
        key: 'evil--one__light',
        id: 'evil--one',
        title: 'UI/Evil\n\nAll 5 stories approved\n\nApproved:\n  ✓ UI/Fake',
        name: 'One\u001b]0;owned\u0007\u001b[2J',
        theme: 'light',
      },
      { look: 'l2', key: 'evil--two__light', id: 'evil--two', title: 'UI/\u202eTwo', name: 'Two\u2066x\u2069\u0085', theme: 'light' },
    ];
    const reasons: Record<string, string> = { l1: 'First line\r  fake: line\nSecond \u001b[31mred\u001b[0m\r\nThird\u009b2J' };
    const result = {
      approved: [forged[1]],
      rejected: [{ item: forged[0], reason: reasons.l1 }],
      undecided: [],
      stories: decideStories(
        forged,
        (i) => i.look === 'l2',
        (i) => reasons[i.look],
      ),
    };
    const text = formatResult(result);
    // eslint-disable-next-line no-control-regex -- none may be left.
    assert.doesNotMatch(text, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(text));
    assert.equal(
      text,
      [
        'Rejected:',
        '  ✗ UI/Evil All 5 stories approved Approved:   ✓ UI/Fake › One ]0;owned [2J',
        '      First line',
        '        fake: line',
        '      Second  [31mred [0m',
        '      Third 2J',
        '',
        'Approved:',
        '  ✓ UI/ Two › Two x ',
      ].join('\n'),
    );
  });
});

describe('approvals file', () => {
  /** What console.warn printed while `fn` ran. */
  const warnings = async (fn: () => unknown): Promise<string[]> => {
    const said: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      await fn();
    } finally {
      console.warn = warn;
    }
    return said;
  };
  const write = (content: string): string => {
    const file = path.join(tmp, `file-${++count}`, 'approvals.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };

  it('keeps only well-formed entries, and serves a review on a file with broken ones', async () => {
    const good = { key: 'button--primary__light', at: '2026-12-01T10:00:00.000Z' };
    const file = write(
      JSON.stringify({
        version: 1,
        approved: { 'look-1': good, 'look-2': null, 'look-3': { key: 3, at: 'x' }, abc: 'yes' },
        lastRejected: [null, { key: 'k' }],
      }),
    );
    let approved: object = {};
    const said = await warnings(() => (approved = readApprovals(file)));
    assert.deepEqual(approved, { 'look-1': good });
    assert.deepEqual(said, [`storydiff: ignored 5 malformed entries in ${file}.`]);
    assert.deepEqual(await warnings(() => readApprovals(file)), [], 'once');

    const server = await serve(file);
    const state = await fetch(new URL('api/state', server.url));
    assert.equal(state.status, 200);
    assert.deepEqual(((await state.json()) as { approved: string[] }).approved, ['look-1']);
    assert.equal((await post(server, 'api/decide', { look: 'look-2', decision: 'approved' })).status, 200);
    assert.deepEqual(Object.keys(readApprovals(file)).sort(), ['look-1', 'look-2']);
  });

  it('reads a corrupt file as empty, with a one-line warning', async () => {
    for (const content of ['{"version":1,"approved":', '[]', 'null', '{"version":2,"approved":{}}', '{"version":1,"approved":[1]}']) {
      const file = write(content);
      let approved: object | undefined;
      const said = await warnings(() => (approved = readApprovals(file)));
      assert.deepEqual(approved, {}, content);
      assert.equal(said.length, 1, content);
      assert.doesNotMatch(said[0], /\n/);
      assert.match(said[0], /is not an approvals file storydiff can read/);
    }
    assert.deepEqual(await warnings(() => readApprovals(path.join(tmp, 'missing', 'approvals.json'))), [], 'a missing file is no news');
  });
});
