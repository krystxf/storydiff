// Reads approvals from the comments of a pull request. No I/O and no dependencies, so it is unit-tested.
//
// An approval covers the look it was written for. The report comment carries a hidden record of
// the look of each changed story (a hash of its head screenshot, from diff.ts) and of when a
// report comment first showed that look: the time GitHub gives the comment that first carried it.
// An approval counts for a story when it names the story and was written (or last edited) after
// that time. A story that looks different starts over, and so does one that changes back.

import type { RenderOptions } from './comment.ts';
import { storyHash, type Looks } from './looks.ts';
import type { CheckedItem } from './report-check.ts';
import type { GhComment } from './report-comments.ts';

/**
 * One `approve changes …` line: who wrote it, what it names (normalized with norm()) and when its
 * comment was last written, in milliseconds.
 */
export type Approval = { login: string; target: string; at: number };

/**
 * Whether a permission, as GET /repos/{repo}/collaborators/{login}/permission gives it, may approve:
 * write access or more. GitHub reports maintain as write, triage as read, and a custom role as
 * the base role it extends.
 */
export const canApprove = (permission: string): boolean => permission === 'admin' || permission === 'write';

// Normalize an approval target / story key so "UI/Button › Default", "ui/button > default" all match.
export const norm = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?[›>] ?/g, '›')
    .trim();

/**
 * A comment of any Storydiff report: the web action's, each native action's (storydiff-ios,
 * storydiff-android, storydiff-rn) and the old name's. Their approval lines are instructions, never
 * approvals, whichever action reads them: with a user token, every report's author is a person.
 */
const ANY_REPORT_MARKER = /<!-- (?:storydiff(?:-[a-z]+)?|visual-regression)-bot(?: part=\d+)? -->/;

/** What can start HTML, as in the web action's review-block.ts. */
const HTML = /<[a-z/!?]/i;

/** The column after this start of a line: a tab goes to the next multiple of four. */
const columnAfter = (start: string): number => Array.from(start).reduce((at, char) => at + (char === '\t' ? 4 - (at % 4) : 1), 0);

/**
 * The approval targets in one comment, normalized with norm(): each line that starts with
 * `approve changes` (or `approve change`), indented by at most three spaces, without a trailing
 * `  # note`. Lines that GitHub does not show as text are skipped: inside a ``` or ~~~ fence, or
 * inside an HTML comment. Where that takes a Markdown parser to tell, the rest of the comment is skipped.
 *
 * shortcut: titles of links, the alt text of images, math and footnotes are read as text;
 * use a Markdown parser when that matters.
 *
 * Anyone can write a comment, of 65,536 characters: no pattern here may take time that grows faster
 * than the line, whatever is in it (hostile-comments.ts has the tests).
 */
export function approvalTargets(body: string): string[] {
  const targets: string[] = [];
  let fence = ''; // the open fence's backticks or tildes
  let fenceColumn = 0; // where it starts, or 0 when it is surely a fence outside of a list
  let isAfterItem = false;
  let isInComment = false;
  // From the fourth column on it can also be text, where HTML and backticks mean something.
  const isUnclear = (text: string): boolean => fenceColumn > 3 && (HTML.test(text) || text.includes('`'));
  for (const raw of body.replace(/^\ufeff/, '').split(/\r\n|\r|\n/)) {
    if (fence) {
      const column = columnAfter(/^[ \t]*/.exec(raw)?.[0] ?? '');
      // A fence closes with at least as many of the same character, and nothing else.
      const isClosing = new RegExp(`^[ \\t]*${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(raw);
      // Only a Markdown parser can tell where a list item ends, and its fence with it: when a fence has
      // perhaps ended, or is perhaps still open, nothing after it counts.
      if (fenceColumn && /[^ \t]/.test(raw) && (column < fenceColumn || (isClosing && column > fenceColumn))) return targets;
      if (isUnclear(raw) && raw.trim() !== fence) return targets;
      if (isClosing && column <= Math.max(3, fenceColumn)) fence = '';
      continue;
    }
    if (isInComment) {
      // The line that closes a comment is not an approval, even after the -->.
      const end = raw.indexOf('-->');
      if (end >= 0 && HTML.test(raw.slice(end))) return targets;
      if (end >= 0) isInComment = false;
      continue;
    }
    let line = raw;
    isAfterItem ||= /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/.test(line);
    // With a backtick after them, backticks are code in a line of text.
    const [, before = '', opening, info = ''] = /^([-*+\d.) \t]*)(`{3,}|~{3,})(.*)$/s.exec(line) ?? [];
    if (opening && !(opening.startsWith('`') && info.includes('`'))) {
      // Any other start is text, or can be: only a list that starts with 1 can start below a line of text.
      const markers = before.split(/[ \t]+/);
      if (markers.pop() || !markers.every((marker) => /^(?:[-*+]|1[.)])?$/.test(marker))) return targets;
      fence = opening;
      fenceColumn = !isAfterItem && /^ {0,3}$/.test(before) ? 0 : columnAfter(before);
      if (isUnclear(info)) return targets;
      continue;
    }
    // Only at the start of a line is it surely a comment: elsewhere it can be code, or end with a list item.
    if (raw.startsWith('<!--') && !raw.includes('-->')) {
      isInComment = true;
      continue;
    }
    // Only as far as the last -->: each <!-- after it would be searched to the end of the line.
    // One with a backtick or a < stays: it can be code, or no comment.
    const end = line.lastIndexOf('-->') + 3;
    line = line.slice(0, end).replace(/<!--(?!-?>)[\s\S]*?-->/g, (found) => (/[`<]/.test(found.slice(1)) ? found : '')) + line.slice(end);
    // One space only: the workflows in the READMEs look for `approve change` in the comment.
    const [, name] = /^ {0,3}approve changes?(\s.*)$/i.exec(line.trimEnd()) ?? [];
    // A note after the name, as the README shows: `approve changes UI/Button    # every variant`.
    // It takes two spaces or a tab before the #, so a title such as "Pages/Issue #12" stays whole.
    const target = name && norm(name.replace(/(?<![ \t])(?:[ \t]{2,}|\t)#.*$/, ''));
    if (target) targets.push(target);
    // HTML, or code in backticks that this line does not close, can hide what follows, or show it as code.
    // Where it ends takes a Markdown parser: nothing after it counts. A fence in a quote ends with the quote.
    // Links and emails in angle brackets are no HTML.
    const plain = line.replace(/(?<!\\)<(?:[a-z][a-z\d+.-]{1,31}:[^\s<>`]*|[\w.+-]{1,64}@[a-z\d.-]{1,255})>/gi, ' ');
    // A line that starts with a comment is HTML, where backticks mean nothing.
    // Elsewhere, code that ends in the line is no HTML. A backtick in an address opens none, and the first run that
    // is not closed takes the rest of the line: each run after it would be searched to the end.
    const text =
      line !== raw
        ? plain
        : plain.replace(/(?<![`\\])(`+)(?!`).*?(?<!`)\1(?!`)|`.*|\]\([^)]*|(?::\/\/|www\.)[^ \t]*/gi, (found, code) => (code ? '' : found));
    if (HTML.test(text) || (text.includes('`') && !/^ {0,3}> ?`{3,}[^`]*$/.test(line))) return targets;
  }
  return targets;
}

/**
 * Every approval line in the comments of people: not in a bot's comment, nor in a hidden
 * one, nor in any Storydiff report. Whether its author may approve is for the caller to check (canApprove).
 */
export function parseApprovals(comments: GhComment[]): Approval[] {
  return comments.flatMap((c) => {
    if (!c.user?.login || c.user.type === 'Bot' || /\[bot\]$/i.test(c.user.login)) return []; // never trust bots
    // Hiding a comment moves its updated_at: an old approval would look new.
    // shortcut: showing it again may do the same, and that still counts. GraphQL's lastEditedAt would tell it from an edit.
    if (c.minimized) return [];
    if (!c.body || ANY_REPORT_MARKER.test(c.body)) return []; // a report's own instructions
    const [login, at] = [c.user.login, Date.parse(c.updated_at)];
    return approvalTargets(c.body).map((target) => ({ login, target, at }));
  });
}

/** What an approval line can call a story: its component, or the story itself. */
export const targetsOf = (i: Pick<CheckedItem, 'title' | 'name'>): string[] => [norm(i.title), norm(`${i.title} › ${i.name}`)];

/** The approval lines that name a story. */
function naming(byTarget: Map<string, Approval[]>, i: CheckedItem): Approval[] {
  return targetsOf(i).flatMap((target) => byTarget.get(target) ?? []);
}

/**
 * Whether a changed story is approved: an approval names it and was written after a report comment
 * first showed its current look. The approvals must already be checked (canApprove).
 */
export function approvalCheck(approvals: Approval[], looks: Looks): Pick<RenderOptions, 'isApproved' | 'wasApproved'> {
  const byTarget = new Map<string, Approval[]>();
  for (const a of approvals) {
    const named = byTarget.get(a.target) ?? [];
    byTarget.set(a.target, named);
    named.push(a);
  }
  return {
    isApproved: (i) => {
      const since = looks.get(storyHash(i.key))?.since;
      return since !== undefined && naming(byTarget, i).some((a) => a.at > since);
    },
    wasApproved: (i) => naming(byTarget, i).length > 0,
  };
}
