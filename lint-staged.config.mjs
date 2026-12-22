// Runs in the pre-commit hook (.husky/pre-commit) on the staged files only: ESLint fixes what it
// can and fails on the errors left, then Prettier formats. lint-staged adds the files' new content
// to the commit. The two globs do not overlap, because lint-staged runs them in parallel.
const code = 'js,mjs,cjs,ts,mts,cts,tsx,jsx,astro';

export default {
  [`*.{${code}}`]: ['eslint --fix --no-warn-ignored', 'prettier --write'],
  [`!(*.{${code}})`]: 'prettier --write --ignore-unknown',
};
