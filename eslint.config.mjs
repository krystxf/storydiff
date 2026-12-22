// oxlint is the linter (.oxlintrc.json). ESLint runs only the rules oxlint does not have, and a rule
// comes here only for that reason: no presets. `pnpm lint` runs both, and every finding fails the CI.
//
// naming-convention: oxlint 1.98.0 rejects it in its config, and its JS plugins get no types. Once oxlint
// has it, the rule moves to .oxlintrc.json, and ESLint goes if nothing else is left here.
// check-file: oxlint has no rule for folder names, and its unicorn/filename-case cannot say PascalCase
// for components and camelCase for the rest without refusing names such as HTMLView.tsx.

import checkFile from 'eslint-plugin-check-file';
import { defineConfig, globalIgnores, includeIgnoreFile } from 'eslint/config';
import tseslint from 'typescript-eslint';

const prefixes = ['is', 'has', 'can', 'will', 'should', 'did', 'was', 'are', 'does', 'needs'];

export default defineConfig(
  includeIgnoreFile(`${import.meta.dirname}/.gitignore`),
  // No tsconfig.json includes them, so they have no type information.
  globalIgnores(['lint-staged.config.ts', 'packages/cli/__tests__/react/{src,.storybook}/']),
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // Not projectService: it looks only in the nearest tsconfig.json, and the stories of
        // packages/ui are in that of apps/storybook.
        project: ['{actions,apps,packages}/{*,cli/viewer}/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        // Report, not TReport.
        { selector: 'typeLike', format: ['PascalCase'], custom: { regex: '^T[A-Z][a-z]', match: false } },
        // isOpen, hasChanges, shouldRetry; IS_CI for a constant.
        {
          selector: ['variable', 'parameter'],
          types: ['boolean'],
          format: ['PascalCase', 'UPPER_CASE'],
          prefix: [...prefixes, ...prefixes.map((word) => `${word.toUpperCase()}_`)],
          leadingUnderscore: 'allow',
        },
        // Shorthand destructured names keep the names of outside data (report.json, GitHub's API).
        { selector: ['variable', 'parameter'], modifiers: ['destructured'], types: ['boolean'], format: null },
      ],
    },
  },
  {
    // The React code: components in PascalCase, hooks and everything else in camelCase.
    files: ['packages/{cli/viewer/src,ui/react}/**/*.{ts,tsx,mts,cts}'],
    ignores: ['packages/cli/viewer/src/app/main.tsx'], // the Vite entry
    plugins: { 'check-file': checkFile },
    rules: {
      'check-file/filename-naming-convention': [
        'error',
        { '**/use*.*': 'CAMEL_CASE', '**/!(use*).tsx': 'PASCAL_CASE', '**/!(use*).{ts,mts,cts}': 'CAMEL_CASE' },
        { ignoreMiddleExtensions: true },
      ],
      'check-file/folder-naming-convention': ['error', { 'packages/cli/viewer/src/**/': '+([a-zA-Z0-9])' }],
    },
  },
);
