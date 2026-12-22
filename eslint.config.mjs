// oxlint is the linter (.oxlintrc.json). ESLint runs only the rules oxlint does not have, and a rule
// comes here only for that reason: no presets. `pnpm lint` runs both, and every finding fails the CI.
//
// naming-convention: oxlint 1.98.0 rejects it in its config, and its JS plugins get no types. Once oxlint
// has it, the rule moves to .oxlintrc.json, and ESLint goes if nothing else is left here.
import { defineConfig, globalIgnores, includeIgnoreFile } from 'eslint/config';
import tseslint from 'typescript-eslint';

const prefixes = ['is', 'has', 'can', 'will', 'should', 'did', 'was', 'are', 'does', 'needs'];

export default defineConfig(
  includeIgnoreFile(`${import.meta.dirname}/.gitignore`),
  // No tsconfig.json includes them, so they have no type information.
  globalIgnores(['lint-staged.config.ts', 'packages/cli/__tests__/react/{src,.storybook}/']),
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // Not projectService: it looks only in the nearest tsconfig.json, and the stories of
        // packages/ui are in that of apps/storybook.
        project: ['{actions,apps,packages}/*/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        // Report, not TReport.
        { selector: 'typeLike', format: ['PascalCase'], custom: { regex: '^T[A-Z]', match: false } },
        // isOpen, hasChanges, shouldRetry; IS_CI for a constant.
        {
          selector: ['variable', 'parameter'],
          types: ['boolean'],
          format: ['PascalCase', 'UPPER_CASE'],
          prefix: [...prefixes, ...prefixes.map((word) => `${word.toUpperCase()}_`)],
          leadingUnderscore: 'allow',
        },
        // Destructured names keep the names of outside data (report.json, GitHub's API).
        { selector: ['variable', 'parameter'], modifiers: ['destructured'], types: ['boolean'], format: null },
      ],
    },
  },
);
