// The review server and the approvals store on their own, without a Storybook or a browser: the
// headers the page and the API are served with, what a request may send, and how decisions are saved.
// The review in a browser is review.test.ts and review-server.test.ts.
//
//   npm test
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { startReview, type ReviewItem, type ReviewServer } from '../src/review.ts';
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

const post = (server: ReviewServer, route: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(new URL(route, server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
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
});
