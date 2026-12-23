// Render the sticky PR comment AND set the `storydiff` commit status.
//
// Visual *changes* block the PR (status = failure) until approved by commenting:
//   approve changes UI/Button            -> every variant of that component
//   approve changes UI/Button › Default  -> a single story (both themes)
// Multiple approvals = multiple lines. Added/removed stories are informational
// and never block. Only people with write access to the repository can approve.
//
// An approval covers the look it was written for. The report comment carries a hidden record of
// the look of each changed story (a hash of its head screenshot, which --record-looks adds to
// report.json) and of when a report comment first showed that look: the time GitHub gives the
// comment that first carried it. An approval counts for a story when it names the story and was
// written (or last edited) after that time. A story that looks different starts over, and so does
// one that changes back.
//
// A story that could not be captured, on the PR or on its base, blocks too, and no approval covers
// it. The capture already stops the job then, so no report is made: this is the second guard.
// A report that report-check.ts cannot read, or an error of GitHub's API, sets the status to error,
// whatever it was before. Only when that call fails too does the old status stay.
//
//   node evaluate.ts                  comment and set the status
//   node evaluate.ts --record-looks   add each changed story's look to the report (no token needed)
//   node evaluate.ts --start          make sure the comment is there, and note the build in the report,
//                                     before the HTML report is made
//
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER            (required)
//      HEAD_SHA (commit the status attaches to; falls back to COMMIT_SHA)
//      GITHUB_SERVER_URL, GITHUB_API_URL, GITHUB_GRAPHQL_URL, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT,
//      GITHUB_OUTPUT, REPORT, DRY_RUN=1
//      STORYDIFF_DEFAULT_TOKEN=true: GITHUB_TOKEN is the workflow's own token (github-actions[bot])
//      STORYDIFF_FORK=1: the pull request comes from a fork (the comment warns about it)

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { FileSystem } from 'effect/FileSystem';

import { github, type GhComment } from './github.ts';
import { latestBuildLine } from './latest-build.ts';
import { isRecord, parseReport, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';
import { attempt, Failure, runMain, wordsOf } from './runtime.ts';

const MARKER = '<!-- storydiff-bot -->';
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
/** At most this many lines, and characters, of approval lines to copy in the first comment. */
const LISTED = { lines: 50, chars: 8000 };
const HEADING = '## 🖼️ Storydiff';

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
export const canApprove = (permission: string | undefined): boolean => permission === 'admin' || permission === 'write';

/**
 * The answers that say this token may not read who has access (GitHub's words): they are the same on
 * every run. A rate limit is a 403 too, but it passes.
 */
const MAY_NOT_ASK = /^GET \S+ -> 403 [^]*(?:Must have push access|Resource not accessible by)/;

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

// Normalize an approval target / story key so "UI/Button › Default", "ui/button > default" all match.
export const norm = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?[›>] ?/g, '›')
    .trim();

/**
 * A comment of any Storydiff report: this action's (and its old name's) and each native action's
 * (storydiff-ios, storydiff-android, storydiff-rn). Their approval lines are instructions, never
 * approvals, whichever action reads them: with a user token, every report's author is a person.
 */
const ANY_REPORT_MARKER = /<!-- (?:storydiff(?:-[a-z]+)?|visual-regression)-bot(?: part=\d+)? -->/;

/**
 * The approval targets in one comment, normalized with norm(): each line that starts with
 * `approve changes` (or `approve change`), indented by at most three spaces, without a trailing
 * `  # note`. Lines that GitHub does not show as text are skipped: inside a ``` or ~~~ fence, or
 * inside an HTML comment.
 *
 * Anyone can write a comment, of 65,536 characters: every pattern here reads a line once, whatever
 * is in it (hostile-comments.ts has the tests).
 */
export function approvalTargets(body: string): string[] {
  const targets: string[] = [];
  let fence = ''; // the open fence's backticks or tildes
  let isInComment = false;
  for (const raw of body.split(/\r?\n/)) {
    if (fence) {
      // A fence closes with at least as many of the same character, and nothing else.
      if (new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`).test(raw)) fence = '';
      continue;
    }
    if (isInComment) {
      // The line that closes a comment is not an approval, even after the -->.
      if (raw.includes('-->')) isInComment = false;
      continue;
    }
    let line = raw;
    const [, opening] = /^ {0,3}(`{3,}|~{3,})/.exec(line) ?? [];
    if (opening) {
      fence = opening;
      continue;
    }
    // Only as far as the last -->: each <!-- after it would be searched to the end of the line.
    const end = line.lastIndexOf('-->') + 3;
    line = line.slice(0, end).replace(/<!--[\s\S]*?-->/g, '') + line.slice(end);
    if (line.includes('<!--')) {
      isInComment = true;
      line = line.slice(0, line.indexOf('<!--'));
    }
    // One space only: the workflows in the READMEs look for `approve change` in the comment.
    const [, name] = /^ {0,3}approve changes?(\s.*)$/i.exec(line.trimEnd()) ?? [];
    // A note after the name, as the README shows: `approve changes UI/Button    # every variant`.
    // It takes two spaces or a tab before the #, so a title such as "Pages/Issue #12" stays whole.
    const target = name && norm(name.replace(/(?<![ \t])(?:[ \t]{2,}|\t)#.*$/, ''));
    if (target) targets.push(target);
  }
  return targets;
}

/**
 * Every approval line in the comments of people: not in a bot's comment, nor in any Storydiff
 * report. Whether its author may approve is for the caller to check (canApprove).
 */
export function parseApprovals(comments: GhComment[]): Approval[] {
  return comments.flatMap((c) => {
    if (!c.user?.login || c.user.type === 'Bot' || /\[bot\]$/i.test(c.user.login)) return []; // never trust bots
    if (!c.body || ANY_REPORT_MARKER.test(c.body)) return []; // a report's own instructions
    const [login, at] = [c.user.login, Date.parse(c.updated_at)];
    return approvalTargets(c.body).map((target) => ({ login, target, at }));
  });
}

/** What a story looks like: its key and its head screenshot, byte for byte. */
export const lookOf = (key: string, screenshot: Buffer): string =>
  createHash('sha256').update(key).update('\0').update(screenshot).digest('hex').slice(0, 16);

/**
 * A look in the hidden record: what a story looks like, and since when a report comment shows it
 * (milliseconds), unknown until a report comment has carried it once.
 */
type Seen = { look: string; since?: number };
/** The hidden record: the look of each changed story, by a hash of the story's key. */
export type Looks = Map<string, Seen>;

const storyHash = (key: string): string => createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
const LOOK = /^[0-9a-f]{16}$/;
/**
 * Whether the report says what a changed story looks like (--record-looks): a hash of its key and of
 * its head screenshot's bytes (16 hex digits). An approval covers this look only. Reports of older
 * versions do not have it.
 */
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
  let size = Infinity;
  for (const [story, { look, since }] of looks) {
    const entry = `${story}:${look}:${since === undefined ? '-' : Math.floor(since / 1000).toString(36)}`;
    if (size + entry.length + 1 > chunk) {
      lines.push([]);
      size = 0;
    }
    lines.at(-1)!.push(entry);
    size += entry.length + 1;
  }
  return lines.map((entries) => `<!-- storydiff-looks 1 ${entries.join(' ')} -->\n`);
}

/** The approval lines that name a story: its component, or the story itself. */
function naming(byTarget: Map<string, Approval[]>, i: CheckedItem): Approval[] {
  return [norm(i.title), norm(`${i.title} › ${i.name}`)].flatMap((target) => byTarget.get(target) ?? []);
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

/**
 * The approval lines to copy, one per component, in a fence: as many as fit LISTED, then how many
 * more there are (each story below has its own line).
 */
function approvalList(components: string[]): string {
  const lines: string[] = [];
  let chars = 0;
  for (const c of components) {
    const line = `approve changes ${oneLine(c)}`;
    if (lines.length === LISTED.lines || chars + line.length > LISTED.chars) break;
    lines.push(line);
    chars += line.length + 1;
  }
  const more = components.length - lines.length;
  const fence = lines.length ? '```\n' + lines.join('\n') + '\n```\n\n' : '';
  return fence + (more ? `…and ${more} more component${more === 1 ? '' : 's'}: each story below has its approval line.\n\n` : '');
}

// What the report says goes into Markdown that GitHub renders, and the report can come from a run
// of the pull request's own code: every string from it is escaped, kept on one line (so nothing
// from it starts a line of the comment), and every number is checked.

/** Markdown-safe text: no HTML, no links or images, no code spans or table cells broken, no line breaks, no @mentions. */
const plain = (text: unknown): string =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[`|]/g, "'")
    // A word joiner: @org/team, a@b.c, a/b#1 and a/b/issues/1 are shown, but no one is notified and GitHub links nothing.
    .replace(/@|(?<=#|GH-|\/(?:issues|pull|discussions)\/)(?=\d)/gi, '$&\u2060')
    // The characters that make a link, only shown: [x](y), https://x, www.x. And \, which would break the escape after it.
    .replace(/[[\]\\]|:(?=\/\/)|(?<=www)\./gi, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/\s+/g, ' ')
    .trim();
/** A code span that shows `text` exactly as written (on one line), backticks included, to copy. */
const literal = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const ticks = '`'.repeat(Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${line}${pad}${ticks}`;
};
/** One line of a ``` fence: shown as written; it cannot close the fence, which needs a line of its own. */
const oneLine = (text: unknown): string => String(text).replace(/\s+/g, ' ').trim();
/** A URL in an HTML attribute, a Markdown link or a table cell: nothing in it ends any of them early. */
const url = (href: unknown): string =>
  String(href)
    .replace(/[\s"'<>()[\]\\`|]/g, (c) => encodeURIComponent(c).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29'))
    .replace(/&/g, '&amp;');
/** The address of an artifact of this repository, as actions/upload-artifact gives it, or undefined for any other. */
const artifactUrl = (href: unknown, runsUrl: string): string | undefined =>
  typeof href === 'string' && href.startsWith(runsUrl) && /^\d+\/artifacts\/\d+$/.test(href.slice(runsUrl.length)) ? href : undefined;
/** The hidden line for the report's own HTML report; undefined when it has none, or an older version made it. */
function latestBuildOf({ build, htmlReportUrl }: CheckedReport, runsUrl: string): string | undefined {
  const url = artifactUrl(htmlReportUrl, runsUrl);
  if (!url || !isRecord(build)) return undefined;
  const { run, attempt, at } = build;
  if (typeof run !== 'number' || typeof attempt !== 'number' || typeof at !== 'number') return undefined;
  return latestBuildLine({ run, attempt, at, url });
}
/** A count from the report, or 0. */
const num = (n: unknown): number => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** What the comment says when the pull request comes from a fork (STORYDIFF_FORK). */
export const FORK_NOTE =
  "> [!WARNING]\n> This pull request comes from a fork. Its screenshots were taken by the fork's own code and workflow, so they show what its author chose to show: check the code before you approve, and do not rely on this status alone.\n\n";

export type RenderOptions = {
  /** Whether a changed story is approved for the look it has now (approvalCheck()). */
  isApproved(i: CheckedItem): boolean;
  /** Whether an approval names a story that still needs one: it was for an earlier look. */
  wasApproved?(i: CheckedItem): boolean;
  /** The hidden record of looks to carry for the next run (looksBlocks()). */
  looks?: string[];
  /** The head commit, shown shortened in the summary line. */
  headSha?: string;
  /** How many "needs approval" stories start expanded. */
  maxOpen?: number;
  /** Whether the pull request comes from a fork, whose run took the screenshots (FORK_NOTE). */
  isFork?: boolean;
  /** The hidden line that names the newest report (latest-build.ts), for the reports that are open. */
  latestBuild?: string;
  /** The address of this repository's workflow runs, up to a run's number: the HTML report is linked only there. */
  runsUrl?: string;
  /** An image file's hosted URL (throws for a missing one outside dry runs). */
  imgUrl(file: string): string;
  limit?: number;
};

export type Rendered = {
  /** The comment bodies: the first is the sticky report, the rest its continuations. */
  bodies: [string, ...string[]];
  blocking: boolean;
  /** The commit status description. */
  description: string;
};

export function renderComment(report: CheckedReport, opts: RenderOptions): Rendered {
  const { totals, items } = report;
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const maxOpen = opts.maxOpen ?? 8;
  const img = (f: string, w = 260): string => `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  const titleOf = (i: CheckedItem | CheckedError): string => `${plain(i.title)} › ${plain(i.name)} · <i>${plain(i.theme)}</i>`;
  const tableRow = (i: CheckedItem): string =>
    `| Before | After | Diff |\n| :--: | :--: | :--: |\n| ${img(i.images!.before!)} | ${img(i.images!.after!)} | ${img(i.images!.diff!)} |\n\n`;
  const isApproved = (i: CheckedItem): boolean => opts.isApproved(i);

  const changed = items.filter((i) => i.status === 'changed');
  const added = items.filter((i) => i.status === 'added');
  const removed = items.filter((i) => i.status === 'removed');
  const needs = changed.filter((i) => !isApproved(i));
  const okChanged = changed.filter(isApproved);
  // A story that could not be captured may have changed: it blocks, and no approval covers it.
  const errors = report.errors ?? [];
  const isBlocking = needs.length > 0 || errors.length > 0;
  const hasDiffs = changed.length + added.length + removed.length > 0;

  // The head always stays in the first comment; story blocks fill it and any continuation comments.
  let head = `${MARKER}\n${opts.latestBuild ? `${opts.latestBuild}\n` : ''}${HEADING}\n\n` + (opts.isFork ? FORK_NOTE : '');
  const blocks: string[] = [];
  // Attach the section heading to its first block so a heading never ends a comment on its own.
  const section = (heading: string, list: string[]): void => {
    if (list.length) blocks.push(`${heading}\n\n${list[0]}`, ...list.slice(1));
  };

  // Informational, like Storybook's default "todo" mode: it never changes the status.
  const a11yLine = ((): string => {
    const t = report.a11yTotals;
    if (!isRecord(t)) return '';
    const [violations, stories] = [num(t.violations), num(t.stories)];
    if (violations <= 0) return '';
    return `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** ${stories === 1 ? 'story' : 'stories'} (${num(t.new)} new) — see the HTML report\n\n`;
  })();

  if (!hasDiffs && !errors.length) {
    head += `✅ **No visual changes** across ${num(totals.unchanged)} stories${short ? ` · \`${short}\`` : ''}\n${a11yLine && `\n${a11yLine}`}`;
  } else {
    const parts: string[] = [];
    if (errors.length) parts.push(`⚠️ **${errors.length}** not captured`);
    if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
    if (added.length) parts.push(`🟢 **${added.length}** added`);
    if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
    parts.push(`${num(totals.unchanged)} unchanged`);
    head += `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${a11yLine}`;

    if (errors.length) {
      const noun = errors.length > 1 ? 'screenshots' : 'screenshot';
      const onBase = errors.some((e) => e.side !== 'head')
        ? ' If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`.'
        : '';
      head += `> [!CAUTION]\n> ⛔ **${errors.length} ${noun} could not be taken**, so nothing says whether ${errors.length > 1 ? 'those stories' : 'that story'} changed. This cannot be approved: fix the cause below, or re-run the job.${onBase}\n\n`;
    }
    if (needs.length) {
      const comps = [...new Set(needs.map((i) => i.title))].sort();
      const noun = needs.length > 1 ? 'changes need' : 'change needs';
      head += `> [!IMPORTANT]\n> ⛔ **${needs.length} visual ${noun} approval** before this PR can merge.\n\n`;
      head += `To approve, comment one line per item (\`approve changes <Component>\` covers all its variants):\n\n`;
      head += approvalList(comps);
      head += `An approval covers the screenshots shown when it is written: a later change needs a new one.\n\n`;
    } else if (changed.length) {
      head += `✅ All ${changed.length} visual change${changed.length > 1 ? 's' : ''} approved.\n\n`;
    }

    const where = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };
    section(
      '### ⚠️ Not captured',
      errors.map((e, idx) => {
        const [firstLine = ''] = String(e.error).split('\n');
        const reason = plain(firstLine.slice(0, 300));
        return `- <b>${titleOf(e)}</b>, ${where[e.side]}: ${reason}\n${idx === errors.length - 1 ? '\n' : ''}`;
      }),
    );
    section(
      '### 🔴 Changed — needs approval',
      needs.map((i, idx) => {
        const suffix =
          (i.sizeChanged ? ' — size changed' : '') + (opts.wasApproved?.(i) ? ' — its approval is older than these screenshots' : '');
        const open = idx < maxOpen ? ' open' : '';
        return (
          `<details${open}>\n<summary><b>${titleOf(i)}</b>${suffix}</summary>\n\n` +
          tableRow(i) +
          `Approve this story: ${literal(`approve changes ${i.title} › ${i.name}`)}\n\n</details>\n\n`
        );
      }),
    );
    section(
      '### ✅ Changed — approved',
      okChanged.map((i) => `<details>\n<summary>✅ <b>${titleOf(i)}</b></summary>\n\n` + tableRow(i) + `</details>\n\n`),
    );
    section(
      `### 🟢 Added <sub>(won't block)</sub>`,
      added.map((i) => `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${img(i.images!.after!, 320)}\n\n</details>\n\n`),
    );
    section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map(
        (i) => `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${img(i.images!.before!, 320)}\n\n</details>\n\n`,
      ),
    );
  }
  blocks.push(...(opts.looks ?? [])); // last, so a new look's time is that of the last part written
  const reportUrl = opts.runsUrl && artifactUrl(report.htmlReportUrl, opts.runsUrl);
  const htmlReport = reportUrl ? ` · <a href="${url(reportUrl)}">Open the HTML report</a>` : '';
  const footer = `\n<sub>🤖 Storydiff · compares against the base branch · updates on every push. Approve with <code>approve changes &lt;Component&gt;</code>.${htmlReport}</sub>`;
  const bodies = paginate({ head, blocks, footer }, opts.limit);

  let description: string;
  const toApprove = `${needs.length} visual change(s) need approval`;
  if (errors.length) description = `${errors.length} screenshot(s) could not be taken${needs.length ? `, ${toApprove}` : ''}`;
  else if (!hasDiffs) description = 'No visual changes';
  else if (isBlocking) description = toApprove;
  else if (changed.length) description = `All ${changed.length} visual change(s) approved`;
  else description = 'No changes needing approval';

  return { bodies, blocking: isBlocking, description };
}

/**
 * Add its look to each changed story whose head screenshot is next to the report: the approval
 * job gets report.json alone, so the look must travel in it. Returns how many it added.
 */
function addLooks(report: CheckedReport, dir: string): number {
  let added = 0;
  for (const i of report.items) {
    const file = i.images?.after;
    if (i.status !== 'changed' || hasLook(i) || !file || path.basename(file) !== file) continue;
    const screenshot = path.join(dir, file);
    if (!fs.lstatSync(screenshot, { throwIfNoEntry: false })?.isFile()) continue;
    i.look = lookOf(i.key, fs.readFileSync(screenshot));
    added++;
  }
  return added;
}

const main = Effect.gen(function* () {
  const files = yield* FileSystem;
  const reportPath = process.env.REPORT || '.storydiff/out/report.json';
  const readReport = Effect.flatMap(files.readFileString(reportPath), (json) => attempt(() => parseReport(json)));
  if (process.argv.includes('--record-looks')) {
    // The next step runs evaluate.ts on this same file: it stops there, and can set the status.
    const report = yield* readReport.pipe(
      Effect.catch((error) => Effect.sync(() => console.log(`left ${reportPath} as it is: ${error.message}`))),
    );
    if (!report) return;
    const added = yield* attempt(() => addLooks(report, path.dirname(reportPath)));
    yield* files.writeFileString(reportPath, JSON.stringify(report, null, 2));
    console.log(`recorded the look of ${added} changed stor${added === 1 ? 'y' : 'ies'} in ${reportPath}`);
    return;
  }

  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const pr = process.env.PR_NUMBER;
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const headSha = process.env.HEAD_SHA || process.env.COMMIT_SHA || '';
  if (!token || !repo || !pr) return yield* new Failure({ message: 'Missing GITHUB_TOKEN / GITHUB_REPOSITORY / PR_NUMBER' });

  const gh = github({ token, repo, pr, headSha });

  /**
   * The approvals whose authors may approve now: write access or more to the repository, checked
   * with the API once per person. With a token that may not ask, no one approves. Any other failure
   * ends the run: an approval that may be valid is not dropped without a word.
   */
  const byWriters = Effect.fnUntraced(function* (approvals: Approval[]) {
    const logins = [...new Set(approvals.map((a) => a.login))];
    const writers = new Set<string>();
    for (const login of logins) {
      yield* gh.permissionOf(login).pipe(
        Effect.map((permission) => {
          if (canApprove(permission)) writers.add(login);
          else if (permission === undefined) console.log(`Ignoring the approvals of ${login}: not a collaborator of ${repo}.`);
          else console.log(`Ignoring the approvals of ${login}: ${permission} access to ${repo}; approving needs write access.`);
        }),
        Effect.catchIf(
          ({ message }) => MAY_NOT_ASK.test(message),
          ({ message }) =>
            Effect.sync(() =>
              console.log(`Ignoring the approvals of ${login}: cannot check their access to ${repo} (${message.split('\n')[0]}).`),
            ),
        ),
      );
    }
    return approvals.filter((a) => writers.has(a.login));
  });

  // Update the report's own comments in place, create missing parts, and delete the rest: parts no
  // longer needed, and the other copies of a part, which two overlapping first runs leave.
  // A long report writes the parts with the record of looks first, so that a failure in between
  // never leaves it without the record: then the others, then the record's new looks, last. With
  // no record to keep, as the first time, the parts are posted in the order they are read in.
  const upsert = Effect.fnUntraced(function* (parts: string[], own: GhComment[], login: string) {
    let firstUrl: string | undefined;
    const kept = new Set<number>();
    const written = new Map<number, GhComment>();
    const write = Effect.fnUntraced(function* (n: number, body: string) {
      const oldest = written.get(n) ?? own.find((c) => reportPart(c.body) === n); // the same one for every run
      // An edit that changes nothing may not move the comment's time: then post it again, and delete this one.
      const existing = oldest?.body === body && startsLooks(body) ? undefined : oldest;
      if (existing) kept.add(existing.id);
      if (existing?.body === body) {
        // Unchanged: leave it, so that GitHub keeps its time and no edit event starts another run.
        console.log(`comment ${existing.id} (part ${n}/${parts.length}) is up to date`);
        if (n === 1) firstUrl = existing.html_url;
        written.set(n, existing);
        return;
      }
      const c = yield* existing ? gh.editComment(existing.id, body) : gh.createComment(body);
      console.log(`${existing ? 'updated' : 'created'} comment ${c.id} (part ${n}/${parts.length})`);
      if (c.user?.login && !sameLogin(c.user.login, login)) {
        console.log(`::warning::The comment was written as ${c.user.login}, not ${login}: the next run will not find it.`);
      }
      if (n === 1) firstUrl = c.html_url;
      written.set(n, c);
    });
    const isKept = parts.length > 1 && readLooks(own).size > 0;
    const all = parts.map((body, i) => ({ n: i + 1, body }));
    const record = isKept ? all.filter(({ body }) => /^<!-- storydiff-looks 1 /m.test(body)) : [];
    for (const { n, body } of record) yield* write(n, withoutNewLooks(body));
    for (const part of all) if (!record.includes(part)) yield* write(part.n, part.body);
    for (const { n, body } of record) if (withoutNewLooks(body) !== body) yield* write(n, body);
    for (const c of own) {
      if (kept.has(c.id)) continue;
      yield* gh.deleteComment(c.id); // another run may have deleted it already
      const n = reportPart(c.body);
      console.log(`deleted ${n > parts.length ? 'stale' : 'duplicate'} comment ${c.id} (part ${n})`);
    }
    return firstUrl;
  });

  // DRY_RUN avoids the network; APPROVALS lets a local dry-run simulate approval comments, which
  // then approve whatever the stories look like.
  const isDryRun = Boolean(process.env.DRY_RUN);

  /** Read the report and the approvals, write the comment and set the status. */
  const decide = Effect.gen(function* () {
    const report = yield* readReport;
    yield* attempt(() => addLooks(report, path.dirname(reportPath))); // a report from before --record-looks, with its screenshots
    const comments = isDryRun ? [] : yield* gh.fetchComments;
    const me = isDryRun ? '' : yield* gh.whoAmI;
    const own = reportComments(comments, me);
    const looks = nextLooks(readLooks(own), report.items);
    const unknown = report.items.filter((i) => i.status === 'changed' && !hasLook(i)).length;
    if (unknown) {
      console.log(
        `::warning::${unknown} changed ${unknown === 1 ? 'story has' : 'stories have'} no look in the report (made by an older version?) and cannot be approved: run the workflow again for this commit.`,
      );
    }
    let check: Pick<RenderOptions, 'isApproved' | 'wasApproved'>;
    if (isDryRun && process.env.APPROVALS) {
      const named = new Set(process.env.APPROVALS.split(/[\n,]/).map(norm).filter(Boolean));
      check = { isApproved: (i) => named.has(norm(i.title)) || named.has(norm(`${i.title} › ${i.name}`)) };
    } else {
      // Only the authors of lines that name a changed story need their access checked.
      const changed = report.items.filter((i) => i.status === 'changed');
      const targets = new Set(changed.flatMap((i) => [norm(i.title), norm(`${i.title} › ${i.name}`)]));
      check = approvalCheck(yield* byWriters(parseApprovals(comments).filter((a) => targets.has(a.target))), looks);
    }

    const runsUrl = `${server}/${repo}/actions/runs/`;
    const { bodies, blocking, description } = yield* attempt(() =>
      renderComment(report, {
        ...check,
        looks: looksBlocks(looks),
        headSha,
        maxOpen: parseInt(process.env.MAX_OPEN || '8', 10),
        isFork: Boolean(process.env.STORYDIFF_FORK),
        latestBuild: latestBuildOf(report, runsUrl),
        runsUrl,
        imgUrl: (f) => {
          const url = isRecord(report.imageUrls) ? report.imageUrls[f] : undefined;
          if (typeof url === 'string' && url) return url;
          if (!isDryRun) throw new Error(`Missing attachment URL: ${f}`);
          return f;
        },
      }),
    );

    if (isDryRun) {
      console.log(bodies.join('\n\n===== next comment =====\n\n'));
      console.log(`\n---\nstatus=${blocking ? 'failure' : 'success'} · ${description}`);
      return;
    }

    const htmlUrl = yield* upsert(bodies, own, me);
    yield* gh.setStatus(blocking ? 'failure' : 'success', description, htmlUrl || `${server}/${repo}/pull/${pr}`);
  });

  /** The comment must be there before the HTML report is, which links to it. */
  const start = Effect.gen(function* () {
    if (isDryRun) return;
    const report = yield* readReport;
    const [first] = reportComments(yield* gh.fetchComments, yield* gh.whoAmI);
    if (first) console.log(`the report goes into comment ${first.id}`);
    else {
      const { id } = yield* gh.createComment(`${MARKER}\n${HEADING}\n\nThe report comes here when the run is done.\n`);
      console.log(`created comment ${id} for the report`);
    }
    const at = yield* Clock.currentTimeMillis;
    const build = { run: Number(process.env.GITHUB_RUN_ID), attempt: Number(process.env.GITHUB_RUN_ATTEMPT), at };
    yield* files.writeFileString(reportPath, JSON.stringify({ ...report, build }, null, 2));
  });

  // The run goes on after a failure of this step, and the last step sets the status.
  if (process.argv.includes('--start')) return yield* start;
  yield* decide.pipe(
    Effect.tapCause((cause) => {
      // Whatever went wrong, a status from an earlier run must not stay: it may be a green one.
      const [reason = ''] = wordsOf(Cause.squash(cause)).split('\n');
      const runId = process.env.GITHUB_RUN_ID;
      if (isDryRun) return Effect.void;
      return gh
        .setStatus('error', reason, runId && `${server}/${repo}/actions/runs/${runId}`)
        .pipe(Effect.catch((error) => Effect.sync(() => console.error(error.message))));
    }),
  );
});

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runMain(main);
