// The pure half of evaluate.ts: read approvals from PR comments and render the sticky report
// comment. No I/O and no dependencies, so it is unit-tested and runs on the approval path before
// any npm install.
//
// An approval covers the look it was written for. The report comment carries a hidden record of
// the look of each changed story (a hash of its head screenshot, from diff.ts) and of when a
// report comment first showed that look: the time GitHub gives the comment that first carried it.
// An approval counts for a story when it names the story and was written (or last edited) after
// that time. A story that looks different starts over, and so does one that changes back.

import { createHash } from 'node:crypto';

import { elementTargets } from './a11y.ts';
import type { A11yRule } from './lib.ts';
import { isPlatform, PLATFORM_LABEL, type Flavor } from './platforms.ts';
import { isRecord, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';

/** GitHub's comment limit, with headroom for the part header and footer. */
const COMMENT_LIMIT = 65536 - 1000;
/** At most this many lines, and characters, of approval lines to copy in the first comment. */
const LISTED = { lines: 50, chars: 8000 };

export type GhComment = {
  id: number;
  body: string;
  html_url: string;
  /** When the comment was last written (created or edited), by GitHub's clock. */
  updated_at: string;
  user?: { type?: string; login?: string };
};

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
export const reportPart = (body: string | undefined, m: Markers): number =>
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

/**
 * A look in the hidden record: what a story looks like, and since when a report comment shows it
 * (milliseconds), unknown until a report comment has carried it once.
 */
type Seen = { look: string; since?: number };
/** The hidden record: the look of each changed story, by a hash of the story's key. */
export type Looks = Map<string, Seen>;

const storyHash = (key: string): string => createHash('sha256').update(String(key)).digest('hex').slice(0, 12);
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
/** Text for a code span, where GitHub shows entities as they are written. */
const code = (text: unknown): string => `\`${String(text).replace(/`/g, "'").replace(/\s+/g, ' ').trim()}\``;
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

export function renderComment(report: CheckedReport, flavor: Flavor, opts: RenderOptions): Rendered {
  const m = markers(flavor);
  const { totals, items } = report;
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const maxOpen = opts.maxOpen ?? 8;
  const img = (f: string, w = flavor.rowImageWidth): string => `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  const titleOf = (i: CheckedItem | CheckedError): string =>
    `${plain(i.title)} › ${plain(i.name)} · <i>${isPlatform(i.platform) ? PLATFORM_LABEL[i.platform] : plain(i.platform)} · ${plain(i.theme)}</i>`;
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
  let head = `${m.marker}\n${flavor.heading}\n\n` + (opts.isFork ? FORK_NOTE : '');
  const blocks: string[] = [];
  // Attach the section heading to its first block so a heading never ends a comment on its own.
  const section = (heading: string, list: string[]): void => {
    if (list.length) blocks.push(`${heading}\n\n${list[0]}`, ...list.slice(1));
  };

  // Each platform is compared with its own base; summarize them separately.
  const reportPlatforms = flavor.platforms.filter((p) => [...items, ...errors].some((i) => i.platform === p));
  const platformNames = reportPlatforms.map((p) => PLATFORM_LABEL[p]).join(' and ');
  const perPlatform = reportPlatforms
    .map((p) => {
      const count = (status: CheckedItem['status']): number => items.filter((i) => i.platform === p && i.status === status).length;
      const bits = (['changed', 'added', 'removed'] as const).filter((s) => count(s)).map((s) => `${count(s)} ${s}`);
      const notCaptured = errors.filter((e) => e.platform === p).length;
      if (notCaptured) bits.push(`${notCaptured} not captured`);
      return `**${PLATFORM_LABEL[p]}:** ${bits.length ? bits.join(', ') : 'no changes'}`;
    })
    .join(' · ');

  // Accessibility (react-native, when the app has storydiff's probe): informational, as for the web.
  // The web's comment points at its HTML report; this one lists the issues itself.
  const t = isRecord(report.a11yTotals) ? report.a11yTotals : undefined;
  const [violations, stories] = [num(t?.violations), num(t?.stories)];
  const a11yLine = t
    ? `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** screenshot${stories === 1 ? '' : 's'} (${num(t.new)} new)${violations ? ' — listed below' : ''}\n\n`
    : '';

  if (!items.length && !errors.length) {
    head += `✅ **No stories to compare:** neither this PR nor its base has Storydiff stories${short ? ` · \`${short}\`` : ''}\n`;
  } else if (!hasDiffs && !errors.length) {
    head += `✅ **No visual changes** across ${num(totals.unchanged)} screenshots on ${platformNames}${short ? ` · \`${short}\`` : ''}\n${a11yLine && `\n${a11yLine}`}`;
  } else {
    const parts: string[] = [];
    if (errors.length) parts.push(`⚠️ **${errors.length}** not captured`);
    if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
    if (added.length) parts.push(`🟢 **${added.length}** added`);
    if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
    parts.push(`${num(totals.unchanged)} unchanged`);
    head += `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${perPlatform}\n\n${a11yLine}`;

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
      added.map(
        (i) =>
          `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${img(i.images!.after!, flavor.singleImageWidth)}\n\n</details>\n\n`,
      ),
    );
    section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map(
        (i) =>
          `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${img(i.images!.before!, flavor.singleImageWidth)}\n\n</details>\n\n`,
      ),
    );
  }
  section(`### ♿ Accessibility <sub>(won't block)</sub>`, a11yBlocks(items, titleOf));
  blocks.push(...(opts.looks ?? [])); // last, so a new look's time is that of the last part written
  const footer = `\n<sub>🤖 Storydiff · ${flavor.footer(platformNames)} · updates on every push. Approve with <code>approve changes &lt;Component&gt;</code>.</sub>`;
  const bodies = paginate({ head, blocks, footer }, { m, heading: flavor.heading, limit: opts.limit });

  let description: string;
  const toApprove = `${needs.length} visual change(s) need approval`;
  if (errors.length) description = `${errors.length} screenshot(s) could not be taken${needs.length ? `, ${toApprove}` : ''}`;
  else if (!hasDiffs) description = 'No visual changes';
  else if (isBlocking) description = toApprove;
  else if (changed.length) description = `All ${changed.length} visual change(s) approved`;
  else description = 'No changes needing approval';

  return { bodies, blocking: isBlocking, description };
}

const NODES_SHOWN = 5;
/**
 * Where the rules of packages/cli/src/native-a11y have their help: a report can name any address, and only these are linked.
 * No `..` and no `%2e`, which would lead out of the folder.
 */
const HELP_URL = /^https:\/\/(?:www\.w3\.org\/WAI|developer\.apple\.com\/design)\/(?:[\w/#-]|\.\w)+$/;

type Node = Pick<A11yRule['nodes'][number], 'target' | 'failureSummary'>;
type Rule = Pick<A11yRule, 'id' | 'impact' | 'help' | 'helpUrl' | 'allTargets'> & { nodes: Node[] };
type A11y = { violations: Rule[]; newViolations: string[]; newNodes: number };

const isString = (value: unknown): value is string => typeof value === 'string';
const isListOf = <T>(value: unknown, isOne: (one: unknown) => one is T): value is T[] => Array.isArray(value) && value.every(isOne);
const isTarget = (value: unknown): value is string | string[] => isString(value) || isListOf(value, isString);
const isNode = (value: unknown): value is Node => isRecord(value) && isListOf(value.target, isTarget) && isString(value.failureSummary);
const isRule = (value: unknown): value is Rule =>
  isRecord(value) &&
  [value.id, value.help, value.helpUrl].every(isString) &&
  (value.impact === null || isString(value.impact)) &&
  isListOf(value.nodes, isNode) &&
  (value.allTargets === undefined || isListOf(value.allTargets, isString));
const isA11y = (value: unknown): value is A11y =>
  isRecord(value) && isListOf(value.violations, isRule) && isListOf(value.newViolations, isString) && typeof value.newNodes === 'number';

/** Whether an item has accessibility issues to list. Throws on results that this version cannot read. */
function hasA11y(i: CheckedItem): i is CheckedItem & { a11y: A11y } {
  if (!isA11y(i.a11y)) throw new Error(`report.json: the accessibility results of ${JSON.stringify(i.key).slice(0, 80)} cannot be read`);
  return i.a11y.violations.length > 0;
}

/** One block per screenshot with accessibility violations: the ones with new issues first, open. */
function a11yBlocks(items: CheckedItem[], titleOf: (i: CheckedItem) => string): string[] {
  const withIssues = items.filter((i) => i.status !== 'removed' && i.a11y !== undefined).filter(hasA11y);
  const ordered = [...withIssues.filter((i) => i.a11y.newNodes), ...withIssues.filter((i) => !i.a11y.newNodes)];
  return ordered.map((i) => {
    const a11y = i.a11y;
    const count = a11y.violations.reduce((n, r) => n + elementTargets(r).length, 0);
    const rules = a11y.violations.map((r) => {
      const isNew = a11y.newViolations.includes(r.id);
      const nodes = r.nodes.slice(0, NODES_SHOWN).map((n) => {
        const target = n.target.map((t) => (Array.isArray(t) ? t.join(' ') : t)).join(' ');
        return `  - ${code(target)}: ${plain(n.failureSummary)}\n`;
      });
      const rest = elementTargets(r).length - nodes.length;
      const more = rest > 0 ? `  - and ${rest} more\n` : '';
      const help = HELP_URL.test(r.helpUrl) ? `[${plain(r.help)}](${url(r.helpUrl)})` : plain(r.help);
      return `- ${isNew ? '**New** · ' : ''}${plain(r.impact ?? 'unknown')} · ${help} (${code(r.id)})\n${nodes.join('')}${more}`;
    });
    const summary = `${count} issue${count === 1 ? '' : 's'}${a11y.newNodes ? `, ${num(a11y.newNodes)} new` : ''}`;
    return `<details${a11y.newNodes ? ' open' : ''}>\n<summary><b>${titleOf(i)}</b> — ${summary}</summary>\n\n${rules.join('')}\n</details>\n\n`;
  });
}
