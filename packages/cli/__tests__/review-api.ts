// What the tests of the review server share: a server on three captures, with its approvals in a
// temporary folder, and a request to it as the page sends one. Not a test file itself.
import path from 'node:path';

import type { ReviewItem } from '../src/review/result.ts';
import { startReview, type ReviewServer } from '../src/review/server.ts';
import { tempDir, untilDone } from './helpers.ts';

export const tmp = tempDir('storydiff-review-api-');
export const start = untilDone();
export const TOKEN = 'a'.repeat(48);
export const items = [
  { look: 'look-1', key: 'button--primary__light', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'light' },
  { look: 'look-2', key: 'button--primary__dark', id: 'button--primary', title: 'UI/Button', name: 'Primary', theme: 'dark' },
  { look: 'look-3', key: 'card--default__light', id: 'card--default', title: 'UI/Card', name: 'Default', theme: 'light' },
] satisfies [ReviewItem, ...ReviewItem[]];

/** The captures of UI/Button › Primary: a decision is on a story, in all its themes. */
export const BUTTON = ['look-1', 'look-2'];

let count = 0;
/** A review server on `items`, its decisions in a file of its own (or the one given). */
export async function serve(
  file = path.join(tmp, `store-${++count}`, 'approvals.json'),
  only: ReviewItem[] = items,
): Promise<ReviewServer & { file: string }> {
  const server = await start(startReview({ html: '<!doctype html><title>review</title>', items: only, token: TOKEN, file }));
  return { ...server, file };
}

/** A request to the API as the page sends it: JSON, with the token. */
export const post = (server: ReviewServer, route: string, body: unknown): Promise<Response> =>
  fetch(new URL(route, server.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-storydiff-token': TOKEN },
    body: JSON.stringify(body),
  });
