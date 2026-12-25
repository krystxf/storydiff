// Renders the sticky report comment for evaluate.ts. No I/O and no dependencies, so it is unit-tested.

import { approvalTargets } from './approvals.ts';
import { a11yBlocks, a11yLine } from './comment-a11y.ts';
import { literal, num, oneLine, plain, url } from './markdown.ts';
import { isPlatform, PLATFORM_LABEL, type Flavor, type Platform } from './platforms.ts';
import type { CheckedError, CheckedItem, CheckedReport } from './report-check.ts';
import { markers, paginate } from './report-comments.ts';

/** At most this many lines, and characters, of approval lines to copy in the first comment. */
const LISTED = { lines: 50, chars: 8000 };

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

/** Whether nothing after the approval line of this component would count: its title can look like HTML or open a code span. */
const endsTheReading = (component: string): boolean =>
  approvalTargets(`approve changes ${oneLine(component)}\napprove changes x`).length < 2;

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

/** The stories of a report, by what the comment says of them. */
type Stories = {
  /** A story that could not be captured may have changed: it blocks, and no approval covers it. */
  errors: CheckedError[];
  changed: CheckedItem[];
  /** The changed stories that still need approval, and those that have it. */
  needs: CheckedItem[];
  okChanged: CheckedItem[];
  added: CheckedItem[];
  removed: CheckedItem[];
};

const hasDiffs = ({ changed, added, removed }: Stories): boolean => changed.length + added.length + removed.length > 0;

const titleOf = (i: CheckedItem | CheckedError): string =>
  `${plain(i.title)} › ${plain(i.name)} · <i>${isPlatform(i.platform) ? PLATFORM_LABEL[i.platform] : plain(i.platform)} · ${plain(i.theme)}</i>`;

const namesOf = (platforms: Platform[]): string => platforms.map((p) => PLATFORM_LABEL[p]).join(' and ');

/** What there is of one platform: `**iOS:** 1 changed, 2 added`. */
function platformSummary(p: Platform, items: CheckedItem[], errors: CheckedError[]): string {
  const count = (status: CheckedItem['status']): number => items.filter((i) => i.platform === p && i.status === status).length;
  const bits = (['changed', 'added', 'removed'] as const).filter((s) => count(s)).map((s) => `${count(s)} ${s}`);
  const notCaptured = errors.filter((e) => e.platform === p).length;
  if (notCaptured) bits.push(`${notCaptured} not captured`);
  return `**${PLATFORM_LABEL[p]}:** ${bits.length ? bits.join(', ') : 'no changes'}`;
}

/** What blocks the pull request and what to do about it, or that every change is approved. */
function verdict({ errors, changed, needs }: Stories): string {
  let text = '';
  if (errors.length) {
    const noun = errors.length > 1 ? 'screenshots' : 'screenshot';
    const onBase = errors.some((e) => e.side !== 'head')
      ? ' If a story always fails on the base, fix it there first, or skip it with `ignore-story-names`.'
      : '';
    text += `> [!CAUTION]\n> ⛔ **${errors.length} ${noun} could not be taken**, so nothing says whether ${errors.length > 1 ? 'those stories' : 'that story'} changed. This cannot be approved: fix the cause below, or re-run the job.${onBase}\n\n`;
  }
  if (needs.length) {
    const comps = [...new Set(needs.map((i) => i.title))].sort();
    const noun = needs.length > 1 ? 'changes need' : 'change needs';
    text += `> [!IMPORTANT]\n> ⛔ **${needs.length} visual ${noun} approval** before this PR can merge.\n\n`;
    text += `To approve, comment one line per item (\`approve changes <Component>\` covers all its variants):\n\n`;
    text += approvalList([...comps.filter((c) => !endsTheReading(c)), ...comps.filter(endsTheReading)]);
    text += `An approval covers the screenshots shown when it is written: a later change needs a new one.\n\n`;
  } else if (changed.length) {
    text += `✅ All ${changed.length} visual change${changed.length > 1 ? 's' : ''} approved.\n\n`;
  }
  return text;
}

/** What the first comment says before the stories. `platforms` are the ones the report has. */
function summary(report: CheckedReport, stories: Stories, platforms: Platform[], short: string): string {
  const { totals, items } = report;
  const { errors, changed, added, removed } = stories;
  const a11y = a11yLine(report.a11yTotals);

  if (!items.length && !errors.length)
    return `✅ **No stories to compare:** neither this PR nor its base has Storydiff stories${short ? ` · \`${short}\`` : ''}\n`;
  if (!hasDiffs(stories) && !errors.length)
    return `✅ **No visual changes** across ${num(totals.unchanged)} screenshots on ${namesOf(platforms)}${short ? ` · \`${short}\`` : ''}\n${a11y && `\n${a11y}`}`;

  const parts: string[] = [];
  if (errors.length) parts.push(`⚠️ **${errors.length}** not captured`);
  if (changed.length) parts.push(`🔴 **${changed.length}** changed`);
  if (added.length) parts.push(`🟢 **${added.length}** added`);
  if (removed.length) parts.push(`⚪ **${removed.length}** removed`);
  parts.push(`${num(totals.unchanged)} unchanged`);
  // Each platform is compared with its own base; summarize them separately.
  const perPlatform = platforms.map((p) => platformSummary(p, items, errors)).join(' · ');
  return `${parts.join(' · ')}${short ? ` · \`${short}\`` : ''}\n\n${perPlatform}\n\n${a11y}${verdict(stories)}`;
}

/** Attach the section heading to its first block so a heading never ends a comment on its own. */
const section = (heading: string, list: string[]): string[] => (list.length ? [`${heading}\n\n${list[0]}`, ...list.slice(1)] : []);

/** A block for each story that failed, changed, was added or was removed, under their headings. */
function storyBlocks(stories: Stories, flavor: Flavor, opts: RenderOptions): string[] {
  const { errors, needs, okChanged, added, removed } = stories;
  const maxOpen = opts.maxOpen ?? 8;
  const img = (f: string, w = flavor.rowImageWidth): string => `<img src="${url(opts.imgUrl(f))}" width="${w}" alt="">`;
  const imgOf = (i: CheckedItem, which: 'before' | 'after' | 'diff', w?: number): string => {
    const file = i.images?.[which];
    if (file === undefined) throw new Error(`report.json: ${JSON.stringify(i.key).slice(0, 80)} has no image "${which}"`); // parseReport() refuses it
    return img(file, w);
  };
  const tableRow = (i: CheckedItem): string =>
    `| Before | After | Diff |\n| :--: | :--: | :--: |\n| ${imgOf(i, 'before')} | ${imgOf(i, 'after')} | ${imgOf(i, 'diff')} |\n\n`;
  const where = { head: 'on this PR', base: 'on the base', both: 'on this PR and its base' };
  return [
    ...section(
      '### ⚠️ Not captured',
      errors.map((e, idx) => {
        const [firstLine = ''] = String(e.error).split('\n');
        const reason = plain(firstLine.slice(0, 300));
        return `- <b>${titleOf(e)}</b>, ${where[e.side]}: ${reason}\n${idx === errors.length - 1 ? '\n' : ''}`;
      }),
    ),
    ...section(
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
    ),
    ...section(
      '### ✅ Changed — approved',
      okChanged.map((i) => `<details>\n<summary>✅ <b>${titleOf(i)}</b></summary>\n\n` + tableRow(i) + `</details>\n\n`),
    ),
    ...section(
      `### 🟢 Added <sub>(won't block)</sub>`,
      added.map(
        (i) =>
          `<details>\n<summary><b>${titleOf(i)}</b> — new story</summary>\n\n${imgOf(i, 'after', flavor.singleImageWidth)}\n\n</details>\n\n`,
      ),
    ),
    ...section(
      `### ⚪ Removed <sub>(won't block)</sub>`,
      removed.map(
        (i) =>
          `<details>\n<summary><b>${titleOf(i)}</b> — removed</summary>\n\n${imgOf(i, 'before', flavor.singleImageWidth)}\n\n</details>\n\n`,
      ),
    ),
  ];
}

/** The commit status description. */
function descriptionOf(stories: Stories): string {
  const { errors, changed, needs } = stories;
  const toApprove = `${needs.length} visual change(s) need approval`;
  if (errors.length) return `${errors.length} screenshot(s) could not be taken${needs.length ? `, ${toApprove}` : ''}`;
  if (!hasDiffs(stories)) return 'No visual changes';
  if (needs.length) return toApprove;
  if (changed.length) return `All ${changed.length} visual change(s) approved`;
  return 'No changes needing approval';
}

export function renderComment(report: CheckedReport, flavor: Flavor, opts: RenderOptions): Rendered {
  const m = markers(flavor);
  const { items } = report;
  const errors = report.errors ?? [];
  const short = opts.headSha ? opts.headSha.slice(0, 7) : '';
  const isApproved = (i: CheckedItem): boolean => opts.isApproved(i);

  const changed = items.filter((i) => i.status === 'changed');
  const stories: Stories = {
    errors,
    changed,
    needs: changed.filter((i) => !isApproved(i)),
    okChanged: changed.filter(isApproved),
    added: items.filter((i) => i.status === 'added'),
    removed: items.filter((i) => i.status === 'removed'),
  };
  const platforms = flavor.platforms.filter((p) => [...items, ...errors].some((i) => i.platform === p));

  // The head always stays in the first comment; story blocks fill it and any continuation comments.
  const head = `${m.marker}\n${flavor.heading}\n\n` + (opts.isFork ? FORK_NOTE : '') + summary(report, stories, platforms, short);
  const blocks = [
    ...storyBlocks(stories, flavor, opts),
    ...section(`### ♿ Accessibility <sub>(won't block)</sub>`, a11yBlocks(items, titleOf)),
    ...(opts.looks ?? []), // last, so a new look's time is that of the last part written
  ];
  const footer = `\n<sub>🤖 Storydiff · ${flavor.footer(namesOf(platforms))} · updates on every push. Approve with <code>approve changes &lt;Component&gt;</code>.</sub>`;
  const bodies = paginate({ head, blocks, footer }, { m, heading: flavor.heading, limit: opts.limit });
  return { bodies, blocking: stories.needs.length > 0 || errors.length > 0, description: descriptionOf(stories) };
}
