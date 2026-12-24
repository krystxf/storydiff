// The hidden record that the report comment carries: what each changed story looks like, and since
// when a report comment shows it. An approval counts only from then on (see approvals.ts).

import { createHash } from 'node:crypto';

import type { CheckedItem } from './report-check.ts';
import type { GhComment } from './report-comments.ts';

/**
 * A look in the hidden record: what a story looks like, and since when a report comment shows it
 * (milliseconds), unknown until a report comment has carried it once.
 */
type Seen = { look: string; since?: number };
/** The hidden record: the look of each changed story, by a hash of the story's key. */
export type Looks = Map<string, Seen>;

export const storyHash = (key: string): string => createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
const LOOK = /^[0-9a-f]{16}$/;
/** Whether the report says what a changed story looks like (reports of older versions do not). */
export const hasLook = (i: CheckedItem): i is CheckedItem & { look: string } => typeof i.look === 'string' && LOOK.test(i.look);
// Lines of the record: `<!-- storydiff-looks 1 <story>:<look>:<since> … -->`, where since is in
// seconds, base 36, or `-` for "when this comment was last written". Only a whole line counts:
// nothing from the report can start a line of the comment.
const LOOKS_LINE = /^<!-- storydiff-looks 1 ([-0-9a-z: ]*) -->$/gm;
const LOOKS_ENTRY = /^([0-9a-f]{12}):([0-9a-f]{16}):([0-9a-z]{1,9}|-)$/;
/**
 * Characters of record per line: about as many as fit in a comment. The looks of up to 1,600 stories
 * are then in one comment, written in one go. With more, a write that fails between two such
 * comments can lose some looks: their stories need approval again.
 */
const LOOKS_CHUNK = 60000;

/**
 * The record that the report's own comments (reportComments()) carry. Two first runs that overlap
 * each post the report, so a story can be recorded twice: with the same look it keeps the later
 * time, so an approval in between does not count; with two looks it is left out, and starts over.
 */
export function readLooks(own: GhComment[]): Looks {
  const looks: Looks = new Map();
  const unclear = new Set<string>();
  for (const c of own) {
    const written = Date.parse(c.updated_at);
    for (const [, entries = ''] of (c.body ?? '').matchAll(LOOKS_LINE)) {
      for (const entry of entries.split(' ')) {
        const [, story, look, time] = LOOKS_ENTRY.exec(entry) ?? [];
        if (!story || !look || !time) continue;
        const since = time === '-' ? written : parseInt(time, 36) * 1000;
        if (!Number.isFinite(since)) continue;
        const seen = looks.get(story);
        if (seen && seen.look !== look) unclear.add(story);
        looks.set(story, { look, since: Math.max(since, seen?.since ?? 0) });
      }
    }
  }
  for (const story of unclear) looks.delete(story);
  return looks;
}

/**
 * Whether a comment records a look as shown since the comment was written (`-`). A report has that
 * for a look to start over: a comment that says so already must be posted again, for a new time.
 */
export const startsLooks = (body: string): boolean =>
  [...body.matchAll(LOOKS_LINE)].some(([, entries = '']) => entries.split(' ').some((entry) => entry.endsWith(':-')));

/**
 * A part with the record as it is written before the other parts: each look without a time yet is
 * one that no story has, of the same length. A write that fails after it then keeps the times on
 * record, and gives no new look a time while its story may not be shown yet. The time of such a
 * look is 0, not `-`, so that a second try finds the part up to date and does not post it again.
 */
export const withoutNewLooks = (body: string): string =>
  body.replace(LOOKS_LINE, (line) => line.replace(/:[0-9a-f]{16}:-(?= )/g, `:${'0'.repeat(16)}:0`));

/**
 * The record for this report: each changed story with its look, which keeps the time it was
 * first shown when it is the look on record, and has none yet when it is new.
 */
export function nextLooks(prev: Looks, items: CheckedItem[]): Looks {
  const next: Looks = new Map();
  for (const i of items) {
    if (i.status !== 'changed' || !hasLook(i)) continue;
    const story = storyHash(i.key);
    const seen = prev.get(story);
    next.set(story, { look: i.look, since: seen && seen.look === i.look ? seen.since : undefined });
  }
  return next;
}

/** The record as blocks for the comment: hidden lines of at most LOOKS_CHUNK characters. */
export function looksBlocks(looks: Looks, chunk = LOOKS_CHUNK): string[] {
  const lines: string[][] = [];
  let line: string[] | undefined;
  let size = 0;
  for (const [story, { look, since }] of looks) {
    const entry = `${story}:${look}:${since === undefined ? '-' : Math.floor(since / 1000).toString(36)}`;
    if (!line || size + entry.length + 1 > chunk) {
      line = [];
      lines.push(line);
      size = 0;
    }
    line.push(entry);
    size += entry.length + 1;
  }
  return lines.map((entries) => `<!-- storydiff-looks 1 ${entries.join(' ')} -->\n`);
}
