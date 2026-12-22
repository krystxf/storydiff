// Runs in the pre-commit hook (.husky/pre-commit) on the staged files only: ESLint fixes what it
// can and fails on the errors left, then oxfmt formats (it skips the files it has no formatter for,
// and those its configuration ignores). lint-staged adds the files' new content to the commit. The
// two globs do not overlap, because lint-staged runs them in parallel.
const code = 'js,mjs,cjs,ts,mts,cts,tsx,jsx,astro';
const format = 'oxfmt --no-error-on-unmatched-pattern';

export default {
  [`*.{${code}}`]: ['eslint --fix --no-warn-ignored', format],
  [`!(*.{${code}})`]: format,
};
