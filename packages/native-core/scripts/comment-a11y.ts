// The accessibility section of the report comment. The results are text from the pull request's own run, like all of
// the report: they are checked here, and escaped.

import { elementTargets } from './a11y.ts';
import type { A11yRule } from './lib.ts';
import { code, num, plain, url } from './markdown.ts';
import { isRecord, type CheckedItem } from './report-check.ts';

/**
 * How many accessibility issues there are (react-native, when the app has storydiff's probe): informational, as for
 * the web. The web's comment points at its HTML report; this one lists the issues itself.
 */
export function a11yLine(totals: unknown): string {
  const t = isRecord(totals) ? totals : undefined;
  const [violations, stories] = [num(t?.violations), num(t?.stories)];
  return t
    ? `♿ **${violations}** accessibility issue${violations === 1 ? '' : 's'} in **${stories}** screenshot${stories === 1 ? '' : 's'} (${num(t.new)} new)${violations ? ' — listed below' : ''}\n\n`
    : '';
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

/** Each comment holds only so much, and issues that were there before come back on every pull request. */
const SCREENSHOTS_SHOWN = 30;

/** One block per screenshot with accessibility violations, up to SCREENSHOTS_SHOWN: the ones with new issues first, open. */
export function a11yBlocks(items: CheckedItem[], titleOf: (i: CheckedItem) => string): string[] {
  const withIssues = items.filter((i) => i.status !== 'removed' && i.a11y !== undefined).filter(hasA11y);
  const ordered = [...withIssues.filter((i) => i.a11y.newNodes), ...withIssues.filter((i) => !i.a11y.newNodes)];
  const blocks = ordered.slice(0, SCREENSHOTS_SHOWN).map((i) => {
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
  const hidden = ordered.slice(SCREENSHOTS_SHOWN);
  if (!hidden.length) return blocks;
  const withNew = hidden.filter((i) => i.a11y.newNodes).length;
  return [...blocks, `…and ${hidden.length} more with issues${withNew ? `, ${withNew} of them with new ones` : ''}\n\n`];
}
