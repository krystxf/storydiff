// The comments that hold the report: how they are marked, found again and kept within GitHub's limit.

import * as Schema from 'effect/Schema';

import type { Flavor } from './platforms.ts';

/** A comment as GitHub's API gives it. One that lacks what decides about an approval is refused. */
export const ghCommentSchema = Schema.Struct({
  id: Schema.Finite,
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  html_url: Schema.String,
  /** When the comment was last written (created or edited), or hidden, by GitHub's clock. */
  updated_at: Schema.String,
  /** Why the comment is hidden, when it is: whatever is there hides it. */
  minimized: Schema.optionalKey(Schema.Unknown),
  user: Schema.optionalKey(Schema.NullOr(Schema.Struct({ type: Schema.String, login: Schema.String }))),
});
export type GhComment = typeof ghCommentSchema.Type;

/** The markers that tag the report's comments: part 1 is MARKER, later parts carry their number. */
export type Markers = {
  marker: string;
  partMarker(n: number): string;
  partRe: RegExp;
};

export function markers(flavor: Flavor): Markers {
  const marker = `<!-- ${flavor.id}-bot -->`;
  return {
    marker,
    // Reports over GitHub's comment limit continue in extra comments, each tagged with its part number.
    partMarker: (n) => (n === 1 ? marker : `<!-- ${flavor.id}-bot part=${n} -->`),
    partRe: new RegExp(`^<!-- ${flavor.id}-bot part=(\\d+) -->`),
  };
}

/** Which part of the report a comment is (1 = the main comment), or 0 if it is not one. */
export const reportPart = (body: string | null | undefined, m: Markers): number =>
  body?.startsWith(m.marker) ? 1 : Number(body?.match(m.partRe)?.[1] ?? 0);

/** Logins are case-insensitive. */
const sameLogin = (a = '', b = ''): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * The report's own comments: tagged with a marker AND written by `login`, the account of the token
 * (anyone can post a comment that starts with the marker). Part 1 first.
 */
export function reportComments(comments: GhComment[], m: Markers, login: string): GhComment[] {
  return comments
    .filter((c) => reportPart(c.body, m) > 0 && sameLogin(c.user?.login, login))
    .sort((a, b) => reportPart(a.body, m) - reportPart(b.body, m));
}

/** GitHub's comment limit, with headroom for the part header and footer. */
const COMMENT_LIMIT = 65536 - 1000;

/** What a part of the report holds: its blocks, after the head (part 1) and before the footer (the last). */
export type Content = { head: string; blocks: string[]; footer: string };

/**
 * Split the report into comment-sized parts; blocks are never cut in half. A block too long for any
 * comment (a story with an enormous title) is left out with a note: GitHub would refuse the comment.
 */
export function paginate({ head, blocks, footer }: Content, opts: { m: Markers; heading: string; limit?: number }): [string, ...string[]] {
  const limit = opts.limit ?? COMMENT_LIMIT;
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
      return `${opts.m.partMarker(n)}\n${opts.heading} · part ${n}/${parts.length}\n\n${p}${nav(n)}`;
    }),
  ];
}
