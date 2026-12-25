// The comment that holds the report: how it is marked, found again and written. Part of the approval path:
// from npm only effect.

import * as Effect from 'effect/Effect';

import type { GhComment, GitHub } from './github.ts';

export const MARKER = '<!-- storydiff-bot -->';
// Up to v2 a long report continued in more comments, each tagged with its part number. They are deleted.
const PART_RE = /^<!-- storydiff-bot part=(\d+) -->/;
// Reports posted before the rename (v2.3.0 and older) are taken over and rewritten in place.
const LEGACY_MARKER = '<!-- visual-regression-bot -->';
const LEGACY_PART_RE = /^<!-- visual-regression-bot part=(\d+) -->/;
/** Which part of the report a comment is (1 = the main comment), or 0 if it is not one. */
const reportPart = (body = ''): number =>
  body.startsWith(MARKER) || body.startsWith(LEGACY_MARKER) ? 1 : Number((body.match(PART_RE) ?? body.match(LEGACY_PART_RE))?.[1] ?? 0);

/** Images that the comment links: apps/github-pages/public/assets. NOTE: old comments go on using these addresses. */
export const ASSETS = 'https://krystxf.github.io/storydiff/assets';
export const HEADING =
  `## <picture><source media="(prefers-color-scheme: dark)" srcset="${ASSETS}/wordmark-dark.svg">` +
  `<img src="${ASSETS}/wordmark.svg" height="28" alt="Storydiff"></picture>`;

/** Logins are case-insensitive. */
const sameLogin = (a = '', b = ''): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The report's own comments: tagged with a marker AND written by `login`, the account of the token
 * (anyone can post a comment that starts with the marker). Part 1 first.
 */
export function reportComments(comments: GhComment[], login: string): GhComment[] {
  return comments
    .filter((c) => reportPart(c.body) > 0 && sameLogin(c.user?.login, login))
    .sort((a, b) => reportPart(a.body) - reportPart(b.body));
}

// Update the report's comment in place, or create it, and delete the rest: the parts of an older version, and
// the copy that two overlapping first runs leave.
export const upsert = Effect.fnUntraced(function* (gh: GitHub, body: string, own: GhComment[], login: string) {
  const existing = own.find((c) => reportPart(c.body) === 1); // the same one for every run
  let written = existing;
  // Unchanged: leave it, so that no edit event starts another run.
  if (existing?.body === body) console.log(`comment ${existing.id} is up to date`);
  else {
    written = yield* existing ? gh.editComment(existing.id, body) : gh.createComment(body);
    console.log(`${existing ? 'updated' : 'created'} comment ${written.id}`);
    if (written.user?.login && !sameLogin(written.user.login, login)) {
      console.log(`::warning::The comment was written as ${written.user.login}, not ${login}: the next run will not find it.`);
    }
  }
  for (const c of own) {
    if (c.id === existing?.id) continue;
    yield* gh.deleteComment(c.id); // another run may have deleted it already
    console.log(`deleted an older report comment, ${c.id}`);
  }
  return written?.html_url;
});
