// Runs in the pre-commit hook (.husky/pre-commit) on the staged files only: oxlint fixes what it
// can and fails on the errors left, ESLint checks what oxlint has no rule for, then oxfmt formats (it
// skips the files it has no formatter for, and those its configuration ignores). lint-staged adds the
// files' new content to the commit. The two globs do not overlap, because lint-staged runs them in
// parallel.

import type { Configuration } from 'lint-staged';

const code = 'js,mjs,cjs,ts,mts,cts,tsx,jsx,astro';
const format = 'oxfmt --no-error-on-unmatched-pattern';

export default {
  [`*.{${code}}`]: ['effect-tsgo oxlint --fix --no-error-on-unmatched-pattern', 'eslint --max-warnings 0 --no-warn-ignored', format],
  [`!(*.{${code}})`]: format,
} satisfies Configuration;
