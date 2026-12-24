// The comments that hold the report: how they are marked, found again, kept within GitHub's limit and
// written. Part of the approval path: from npm only effect.

import * as Effect from 'effect/Effect';

import type { GhComment, GitHub } from './github.ts';

export const MARKER = '<!-- storydiff-bot -->';
// Reports over GitHub's comment limit continue in extra comments, each tagged with its part number.
const partMarker = (n: number): string => (n === 1 ? MARKER : `<!-- storydiff-bot part=${n} -->`);
const PART_RE = /^<!-- storydiff-bot part=(\d+) -->/;
// Reports posted before the rename (v2.3.0 and older) are taken over and rewritten in place.
const LEGACY_MARKER = '<!-- visual-regression-bot -->';
const LEGACY_PART_RE = /^<!-- visual-regression-bot part=(\d+) -->/;
/** Which part of the report a comment is (1 = the main comment), or 0 if it is not one. */
const reportPart = (body = ''): number =>
  body.startsWith(MARKER) || body.startsWith(LEGACY_MARKER) ? 1 : Number((body.match(PART_RE) ?? body.match(LEGACY_PART_RE))?.[1] ?? 0);
const COMMENT_LIMIT = 65536 - 1000; // headroom for the part header and footer
export const HEADING = '## 🖼️ Storydiff';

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

/**
 * Split the report into comment-sized parts; blocks are never cut in half. A block too long for any
 * comment (a story with an enormous title) is left out with a note: GitHub would refuse the comment.
 */
export function paginate(
  { head, blocks, footer }: { head: string; blocks: string[]; footer: string },
  limit = COMMENT_LIMIT,
): [string, ...string[]] {
  const parts: string[] = [];
  let cur = head;
  for (const block of blocks) {
    const b =
      block.length <= limit
        ? block
        : `> ⚠️ A story's section is too long for a GitHub comment (${block.length} characters) and is left out.\n\n`;
    if (cur.length + b.length > limit) {
      parts.push(cur);
      cur = '';
    }
    cur += b;
  }
  parts.push(cur + footer);
  const nav = (n: number) => (n < parts.length ? `\n<sub>Continued in the next comment (part ${n + 1}/${parts.length}).</sub>\n` : '');
  const [first = '', ...rest] = parts;
  return [
    first + nav(1),
    ...rest.map((p, idx) => {
      const n = idx + 2;
      return `${partMarker(n)}\n${HEADING} · part ${n}/${parts.length}\n\n${p}${nav(n)}`;
    }),
  ];
}

// Update the report's own comments in place, create missing parts, and delete the rest: parts no
// longer needed, and the other copies of a part, which two overlapping first runs leave.
export const upsert = Effect.fnUntraced(function* (gh: GitHub, parts: string[], own: GhComment[], login: string) {
  let firstUrl: string | undefined;
  const kept = new Set<number>();
  for (const [i, body] of parts.entries()) {
    const n = i + 1;
    const existing = own.find((c) => reportPart(c.body) === n); // the same one for every run
    if (existing) kept.add(existing.id);
    if (existing?.body === body) {
      // Unchanged: leave it, so that no edit event starts another run.
      console.log(`comment ${existing.id} (part ${n}/${parts.length}) is up to date`);
      if (n === 1) firstUrl = existing.html_url;
      continue;
    }
    const c = yield* existing ? gh.editComment(existing.id, body) : gh.createComment(body);
    console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
    if (c.user?.login && !sameLogin(c.user.login, login)) {
      console.log(`::warning::The comment was written as ${c.user.login}, not ${login}: the next run will not find it.`);
    }
    if (n === 1) firstUrl = c.html_url;
  }
  for (const c of own) {
    if (kept.has(c.id)) continue;
    yield* gh.deleteComment(c.id); // another run may have deleted it already
    const n = reportPart(c.body);
    console.log(`deleted ${n > parts.length ? 'stale' : 'duplicate'} comment ${c.id} (part ${n})`);
  }
  return firstUrl;
});
