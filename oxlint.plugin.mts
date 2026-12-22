import path from 'node:path';

// The few rules of oxlint.config.mts that oxlint does not have. It loads them as `local/…`, through
// its JavaScript plugin API, which is ESLint's: https://oxc.rs/docs/guide/usage/linter/js-plugins.html

type Node = { type: string };
type Context = {
  options: unknown[];
  cwd: string;
  filename: string;
  report: (problem: { node: Node; message: string }) => void;
};
type Rule = { meta: { schema: false }; create: (context: Context) => Record<string, (node: Node) => void> };

/** Reports every node that a selector matches. Options: `{ selector, message }`, one per pattern. */
const restrictedSyntax: Rule = {
  meta: { schema: false },
  create: (context) => {
    const patterns = context.options as { selector: string; message: string }[];
    return Object.fromEntries(patterns.map(({ selector, message }) => [selector, (node: Node) => context.report({ node, message })]));
  },
};

export default {
  meta: { name: 'local' },
  rules: {
    // One rule under three names, because a rule has one severity and one list of patterns per file:
    // the patterns that must fail, those that only warn, and those about names.
    'no-restricted-syntax': restrictedSyntax,
    'warn-syntax': restrictedSyntax,
    naming: restrictedSyntax,
    /** Reports a file whose path does not match. Options: `{ pattern, message }`; the path counts from the repository root. */
    'file-path': {
      meta: { schema: false },
      create: (context) => ({
        Program: (node) => {
          const [{ pattern, message }] = context.options as [{ pattern: string; message: string }];
          const file = path.relative(context.cwd, context.filename).split(path.sep).join('/');
          if (!new RegExp(pattern).test(file)) context.report({ node, message });
        },
      }),
    } satisfies Rule,
  },
};
