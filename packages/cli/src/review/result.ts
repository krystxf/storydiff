// What the reviewer decided, story by story, and that as text for the terminal.

import { stripVTControlCharacters } from 'node:util';

import * as Schema from 'effect/Schema';

import type { CaptureError } from '../report-data.ts';

/** One capture to review: a story in one theme, by what it looks like (`look`). */
const reviewItemSchema = Schema.Struct({
  look: Schema.String,
  key: Schema.String,
  title: Schema.String,
  name: Schema.String,
  theme: Schema.String,
  /** The Storybook id of the story (a review.json from before 0.4 has none: it is read from the key). */
  id: Schema.optionalKey(Schema.String),
});
export type ReviewItem = typeof reviewItemSchema.Type;
/** review.json, which html-report.ts writes. */
export const reviewListSchema = Schema.Struct({ items: Schema.Array(reviewItemSchema) });

/** A story to decide: every capture of it that changed (one per theme). It is decided as a whole. */
export type StoryReview = {
  id: string;
  title: string;
  name: string;
  /** The themes it changed in, in the order of the captures. */
  themes: string[];
  items: ReviewItem[];
};
export type StoryResults = {
  /** Every changed capture of the story is approved (at the pixels it has now). */
  approved: StoryReview[];
  /** A capture of the story is rejected. The reason is the story's (each of its captures keeps a copy). */
  rejected: (StoryReview & { reason: string })[];
  /** Neither: never decided, or a theme changed again after the story was approved. */
  undecided: StoryReview[];
};
export type ReviewResult = {
  /** Per capture, as approvals are stored. */
  approved: ReviewItem[];
  rejected: { item: ReviewItem; reason: string }[];
  undecided: ReviewItem[];
  /** Per story: what the reviewer decides, and what is counted. */
  stories: StoryResults;
};

/** The story a capture belongs to: its Storybook id. */
const storyId = (i: ReviewItem): string => i.id || (i.key.endsWith(`__${i.theme}`) ? i.key.slice(0, -(i.theme.length + 2)) : i.key);

/** The captures grouped by story, in the order the stories first appear. */
export function groupStories(items: readonly ReviewItem[]): StoryReview[] {
  const stories = new Map<string, StoryReview>();
  for (const i of items) {
    const id = storyId(i);
    const story = stories.get(id) ?? { id, title: i.title, name: i.name, themes: [], items: [] };
    story.items.push(i);
    if (!story.themes.includes(i.theme)) story.themes.push(i.theme);
    stories.set(id, story);
  }
  return [...stories.values()];
}

/** Each story's decision from its captures': rejected when one is rejected, approved when all are approved. */
export function decideStories(
  items: readonly ReviewItem[],
  approved: (i: ReviewItem) => boolean,
  reason: (i: ReviewItem) => string | undefined,
): StoryResults {
  const out: StoryResults = { approved: [], rejected: [], undecided: [] };
  for (const story of groupStories(items)) {
    const reasons = story.items.map(reason).filter((r): r is string => r !== undefined);
    if (reasons.length) out.rejected.push({ ...story, reason: reasons.find((r) => r.trim()) ?? '' });
    else if (story.items.every(approved)) out.approved.push(story);
    else out.undecided.push(story);
  }
  return out;
}

/**
 * Text from the branch (story titles, names and errors) or the page (reasons) made safe for a terminal: escape
 * sequences (a colour, a window title) are left out; other control characters (C0, C1: a line break, a carriage
 * return, a lone ESC) and the bidirectional overrides and isolates (U+202A-202E, U+2066-2069), which reorder what
 * is shown, become one space. Otherwise a story named "x\n\nAll 5 stories approved" would print a block that never happened.
 */
// oxlint-disable-next-line no-control-regex -- matching control characters is the point.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;
export const printable = (text: string): string => stripVTControlCharacters(text).replace(UNSAFE, ' ');

/** "UI/Card › Default", with the story's themes in brackets when the run has several: "UI/Card › Default (dark, light)". */
const label = (s: Pick<StoryReview, 'title' | 'name' | 'themes'>, shouldNameThemes: boolean): string =>
  printable(`${s.title} › ${s.name}${shouldNameThemes ? ` (${s.themes.join(', ')})` : ''}`);
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The result as text for a terminal, a git hook and the AI agent that reads its output: the rejected
 *  stories with their reasons, what was not reviewed, and what was approved, each story once. Empty sections
 *  are left out. `shouldNameThemes`: name the themes (the run captured more than one); by default when the captures have several. */
export function formatResult(r: ReviewResult, shouldNameThemes?: boolean): string {
  const all = [...r.approved, ...r.rejected.map((x) => x.item), ...r.undecided];
  const areThemesNamed = shouldNameThemes ?? new Set(all.map((i) => i.theme)).size > 1;
  const s = r.stories;
  const sections: string[] = [];
  if (s.rejected.length) {
    const lines = s.rejected.map((story) => {
      // The reason's own line breaks stay lines of their own, each indented under the story.
      const text = (story.reason.trim() || '(no reason given)').split(/\r\n|\r|\n/).map((l) => `      ${printable(l)}`);
      return `  ✗ ${label(story, areThemesNamed)}\n${text.join('\n')}`;
    });
    sections.push(`Rejected:\n${lines.join('\n')}`);
  }
  if (s.undecided.length) sections.push(`Not reviewed:\n${s.undecided.map((x) => `  ? ${label(x, areThemesNamed)}`).join('\n')}`);
  if (s.approved.length) sections.push(`Approved:\n${s.approved.map((x) => `  ✓ ${label(x, areThemesNamed)}`).join('\n')}`);
  return sections.join('\n\n');
}

/** "dark", or "iPhone 17 dark" for a capture on a device. */
export const captureName = ({ device, theme }: Pick<CaptureError, 'device' | 'theme'>): string => (device ? `${device} ${theme}` : theme);

/** The failures, as the page lists them: a story once for each reason, with the captures that failed for that reason. */
function groupErrors(errors: readonly CaptureError[]): (Pick<CaptureError, 'title' | 'name' | 'error'> & { themes: string[] })[] {
  const failures = new Map<string, ReturnType<typeof groupErrors>[number]>();
  for (const e of errors) {
    const { id, title, name, side, error } = e;
    const key = [id, side, error].join('\0');
    const known = failures.get(key);
    if (known) known.themes.push(captureName(e));
    else failures.set(key, { title, name, error, themes: [captureName(e)] });
  }
  return [...failures.values()];
}

/** The section of the printed result that names the stories that could not be captured, with the first line of why. */
export function formatErrors(errors: readonly CaptureError[], shouldNameThemes: boolean): string {
  const shouldName = shouldNameThemes || errors.some((e) => e.device);
  const lines = groupErrors(errors).map((s) => `  ! ${label(s, shouldName)}\n      ${printable(s.error.split('\n')[0] ?? '')}`);
  return lines.length ? `Could not be captured:\n${lines.join('\n')}` : '';
}

/** "3 of 7 stories decided (2 approved, 1 rejected, 4 not reviewed)": the last part only when something is not reviewed. */
export function summary(r: ReviewResult): string {
  const s = r.stories;
  const total = s.approved.length + s.rejected.length + s.undecided.length;
  const counts = `${s.approved.length} approved, ${s.rejected.length} rejected${s.undecided.length ? `, ${s.undecided.length} not reviewed` : ''}`;
  return `${s.approved.length + s.rejected.length} of ${plural(total, 'story', 'stories')} decided (${counts})`;
}

/** What to do after a submitted review, by how it went: fix the rejected stories, finish the unreviewed ones, or both. */
export function closingLine(r: ReviewResult): string {
  const rejected = r.stories.rejected.length;
  const open = r.stories.undecided.length;
  if (rejected && open) {
    return `Fix the rejected stories, then run again to finish the review: ${open === 1 ? '1 story was' : `${open} stories were`} not reviewed. Approved stories stay approved; rejected and unreviewed ones are asked again.`;
  }
  if (open)
    return `${open === 1 ? '1 story was' : `${open} stories were`} not reviewed. Run again to finish: approved stories stay approved.`;
  if (rejected)
    return 'Fix the rejected changes and run again. Approved changes stay approved; rejected and unreviewed ones are asked again.';
  return '';
}
