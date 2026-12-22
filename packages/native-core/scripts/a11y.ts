// What the diff and the comment both read from accessibility results. Not in lib.ts, which needs
// pngjs: the comment is made without the packages installed.

import type { A11yRule } from './lib.ts';

type Target = A11yRule['nodes'][number]['target'];

/** The target of every element that a rule found: `nodes` holds the first 20 only, and allTargets all of them when there are more. */
export const elementTargets = (rule: Pick<A11yRule, 'allTargets'> & { nodes: { target: Target }[] }): Target[] =>
  rule.allTargets?.map((t) => [t]) ?? rule.nodes.map((n) => n.target);
