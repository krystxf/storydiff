// Renders the sticky report comment for evaluate.ts. No I/O and no dependencies, so it is unit-tested.

import { elementTargets } from './a11y.ts';
import type { A11yRule } from './lib.ts';
import { code, literal, num, oneLine, plain, url } from './markdown.ts';
import { isPlatform, PLATFORM_LABEL, type Flavor } from './platforms.ts';
import { isRecord, type CheckedError, type CheckedItem, type CheckedReport } from './report-check.ts';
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
