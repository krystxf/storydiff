// What the diff and the comment both read from accessibility results. Not in lib.ts, which needs
// pngjs: the comment is made on the approval path, where effect is all that comes from npm.

import * as Schema from 'effect/Schema';

/** An element a rule found, as the web's axe results have it (A11yNode in packages/cli/src/report.ts). */
const a11yNodeSchema = Schema.Struct({
  target: Schema.Array(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  html: Schema.String,
  failureSummary: Schema.String,
  /** Where it is on the screenshot, in its pixels. */
  rect: Schema.optionalKey(Schema.Struct({ x: Schema.Finite, y: Schema.Finite, width: Schema.Finite, height: Schema.Finite })),
});

export const a11yRuleSchema = Schema.Struct({
  id: Schema.String,
  impact: Schema.NullOr(Schema.String),
  help: Schema.String,
  helpUrl: Schema.String,
  nodes: Schema.Array(a11yNodeSchema),
  /** A rule with more elements than `nodes` lists (20): the target of every one (`target[0]`). */
  allTargets: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type A11yRule = typeof a11yRuleSchema.Type;

type Target = A11yRule['nodes'][number]['target'];

/** The target of every element that a rule found: `nodes` holds the first 20 only, and allTargets all of them when there are more. */
export const elementTargets = (rule: Pick<A11yRule, 'allTargets'> & { nodes: readonly { target: Target }[] }): Target[] =>
  rule.allTargets?.map((t) => [t]) ?? rule.nodes.map((n) => n.target);
