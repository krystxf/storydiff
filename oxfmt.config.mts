import options from '@storydiff/oxfmt-config';
import { defineConfig } from 'oxfmt';

// oxfmt for the whole repository: `pnpm format` writes, `pnpm format:check` checks. The options are
// in packages/oxfmt-config; this file adds what is not formatted.
export default defineConfig({
  ...options,
  // oxfmt also skips what .gitignore lists, lockfiles and node_modules. These are committed (or may
  // be) but not written by hand: build output, generated reports and tool state.
  ignorePatterns: [
    // The page template of every report: packages/cli/src/report-page.ts and
    // packages/viewer/scripts/dev.ts find its placeholders by their exact text, line breaks included.
    'packages/viewer/report.html',

    // Build output
    'dist/',
    'build/',
    '.astro/',
    '.turbo/',
    'storybook-static*/',
    'apps/github-pages/public/demo/',

    // Outputs of the actions, the CLI and the tests
    'storybook.lock',
    '.storydiff/',
    '.storydiff-*/',
    '.vrt/',

    // Native projects: Gradle and Xcode files
    'actions/android/gradle/',
    '*.xcodeproj/',
    '*.xcworkspace/',

    // Tool and agent state
    '.claude/',
    '.husky/_/',
  ],
});
