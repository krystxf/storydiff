// ESLint for the whole repository. The rules catch bugs, plus the checkable rules of the Applifting
// frontend playbook (each marked "playbook:" with its page). Formatting is Prettier's: the
// eslint-config-prettier block at the end turns off every rule that would fight it.
//
//   pnpm lint
import js from '@eslint/js';
import eslintReact from '@eslint-react/eslint-plugin';
import prettier from 'eslint-config-prettier';
import astro from 'eslint-plugin-astro';
import checkFile from 'eslint-plugin-check-file';
import jsxA11y from 'eslint-plugin-jsx-a11y-x';
import promise from 'eslint-plugin-promise';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import { builtinRules } from 'eslint/use-at-your-own-risk';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// no-restricted-syntax has one severity per config. This second copy of it carries the patterns
// that only warn, so the ones that must fail stay errors.
const local = { rules: { 'warn-syntax': builtinRules.get('no-restricted-syntax') } };

const ts = ['**/*.{ts,mts,cts,tsx}'];
const code = ['**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}'];

// Files that a tool loads by its default export, so the "named exports only" rule cannot apply.
const defaultExportFiles = [
  '**/*.config.{js,mjs,cjs,ts,mts}',
  '**/.storybook/*.{ts,tsx}',
  '**/*.stories.{ts,tsx}',
  'packages/prettier-config/index.js',
];

// TypeScript that no tsconfig.json includes: linted without type information.
const untypedTs = [
  // The fixture Storybook app (storydiff-react-fixture), a workspace package of its own.
  'packages/cli/__tests__/react/src/**',
  'packages/cli/__tests__/react/.storybook/**',
];

export default defineConfig(
  globalIgnores([
    'packages/cli/viewer-dist/',
    '**/node_modules/',
    '**/dist/',
    '**/build/',
    '**/.astro/',
    '**/.turbo/',
    '**/storybook-static*/',
    'apps/github-pages/public/demo/',
    '**/.storydiff/',
    '**/.storydiff-*/',
    '**/.vrt/',
    '.claude/',
    'actions/android/gradle/',
  ]),

  {
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },

  // ---- every JavaScript and TypeScript file ----
  {
    files: code,
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    plugins: { promise, local },
    rules: {
      // playbook: coding-patterns/boolean-conversion — `if (!!user)` and `Boolean(user)` are both
      // fine there, so ESLint must not call the explicit conversion redundant.
      'no-extra-boolean-cast': 'off',
      // playbook: coding-patterns/boolean-conversion — `new Boolean(user)` is always truthy.
      'no-new-wrappers': 'error',
      // playbook: coding-patterns/boolean-conversion — no loose comparison with `true`.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      // playbook: coding-patterns/function-best-practices — async/await, not promise chains.
      'promise/prefer-await-to-then': ['warn', { strict: false }],
      // playbook: coding-patterns/function-best-practices — arrow functions, not declarations.
      // An error in the viewer (below), which follows it. Off for the Node scripts: 214 function
      // declarations, no autofix, and they call functions declared further down (hoisting), so each
      // would have to move above its first use, for no change in behaviour.
      'func-style': 'off',
      // playbook: coding-patterns/function-best-practices — arrow callbacks (autofix keeps `this`).
      'prefer-arrow-callback': 'error',
      // playbook: tooling/code-comments — markers are TODO:, FIXME: or NOTE:, not XXX or HACK.
      'no-warning-comments': ['warn', { terms: ['xxx', 'hack'], location: 'start' }],
      // playbook: coding-patterns/function-best-practices — 1–2 arguments, 3 is a warning sign, more
      // take an options object.
      'max-params': ['warn', { max: 3 }],
      // playbook: coding-patterns/function-best-practices — named exports, not default exports.
      'no-restricted-exports': ['warn', { restrictDefaultExports: { direct: true, named: true, defaultFrom: true, namedFrom: true } }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      'no-console': 'off',
    },
  },

  // ---- TypeScript ----
  {
    files: ts,
    extends: [tseslint.configs.recommended],
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      // playbook: typescript/type-vs-interface — "Never use the `any` type."
      '@typescript-eslint/no-explicit-any': 'warn',
      // playbook: typescript/type-vs-interface — default to `type`.
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      // Node runs these files by stripping types: an import that is only a type must say so, or
      // the stripped import asks the module for a name it does not export. Matches
      // verbatimModuleSyntax (packages/ui) where a tsconfig sets it. A type written as
      // `import('x').T` is stripped whole, so it is allowed.
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports', disallowTypeAnnotations: false }],
      'no-restricted-syntax': [
        'error',
        // playbook: typescript/enumerations — union of string literals or an `as const` object.
        // Node's type stripping (erasableSyntaxOnly) cannot run an enum either.
        {
          selector: 'TSEnumDeclaration',
          message: 'Use a union of string literals or an `as const` object (playbook: typescript/enumerations).',
        },
        { selector: 'TSModuleDeclaration[declare!=true][kind!="global"]', message: 'Namespaces are not erasable: Node cannot strip them.' },
        { selector: 'TSParameterProperty', message: 'Parameter properties are not erasable: Node cannot strip them.' },
      ],
      'local/warn-syntax': [
        'warn',
        // playbook: coding-patterns/function-best-practices — no boolean flag parameters: two
        // functions, or an options object ({ isTemporary: true }).
        {
          selector: ':function > Identifier[typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]',
          message: 'A boolean flag parameter: split the function or take an options object (playbook: function-best-practices).',
        },
        {
          selector: ':function > AssignmentPattern[right.type="Literal"][right.raw=/^(true|false)$/]',
          message: 'A boolean flag parameter: split the function or take an options object (playbook: function-best-practices).',
        },
        // playbook: typescript/typeguards — parse outside data instead of casting it. Flagged only:
        // adding a validation library (zod, narrowland) is the owner's decision.
        {
          selector: 'TSAsExpression > CallExpression.expression[callee.object.name="JSON"][callee.property.name="parse"]',
          message: 'Outside data cast with `as`: parse it instead (playbook: typescript/typeguards).',
        },
        {
          selector: 'TSAsExpression > CallExpression.expression[callee.property.name="json"]',
          message: 'A response body cast with `as`: parse it instead (playbook: typescript/typeguards).',
        },
      ],
      // playbook: components/writing-components — no FC / React.FC on components.
      '@typescript-eslint/no-restricted-types': [
        'error',
        {
          types: {
            FC: 'Type the props, not the component (playbook: components/writing-components).',
            'React.FC': 'Type the props, not the component (playbook: components/writing-components).',
            FunctionComponent: 'Type the props, not the component (playbook: components/writing-components).',
            'React.FunctionComponent': 'Type the props, not the component (playbook: components/writing-components).',
          },
        },
      ],
    },
  },

  // ---- TypeScript with type information (every file a tsconfig.json includes) ----
  {
    files: ts,
    ignores: [...untypedTs, '**/*.astro/*'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // node:test's test() and describe() return promises the runner itself awaits.
      '@typescript-eslint/no-floating-promises': [
        'error',
        { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }] },
      ],
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      // Passing on what a catch caught is fine; a new rejection must be an Error.
      '@typescript-eslint/prefer-promise-reject-errors': ['error', { allowThrowingUnknown: true }],
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      '@typescript-eslint/no-base-to-string': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
      '@typescript-eslint/no-unnecessary-type-assertion': 'warn',
      '@typescript-eslint/naming-convention': [
        'warn',
        // playbook: naming-conventions/variable-naming — types are PascalCase.
        // playbook: naming-conventions/naming-tips — no `T` prefix (unless names clash).
        { selector: 'typeLike', format: ['PascalCase'], custom: { regex: '^T[A-Z]', match: false } },
        // Names taken apart from outside data keep that data's names: fields of report.json, of the
        // --json output, of GitHub's and Open Graph's APIs (wire formats are not renamed). Fields
        // themselves are not checked for the same reason.
        { selector: ['variable', 'parameter'], modifiers: ['destructured'], types: ['boolean'], format: null },
        // playbook: naming-conventions/variable-naming — booleans start with is/has/can/….
        {
          selector: ['variable', 'parameter'],
          types: ['boolean'],
          format: ['PascalCase'],
          prefix: ['is', 'has', 'can', 'will', 'should', 'did', 'was', 'are', 'does', 'needs'],
          leadingUnderscore: 'allow',
        },
      ],
    },
  },

  // ---- browser code: the report viewer and the fixture Storybook ----
  {
    files: ['packages/viewer/src/**', 'packages/cli/__tests__/react/src/**'],
    languageOptions: { globals: globals.browser },
  },

  // ---- React: the report viewer (packages/viewer) and the fixture Storybook ----
  {
    files: ['packages/viewer/**/*.{ts,tsx}', 'packages/cli/__tests__/react/**/*.{ts,tsx}'],
    extends: [eslintReact.configs['recommended-typescript'], reactHooks.configs.flat.recommended],
    rules: {
      // Each hooks rule once: from eslint-plugin-react-hooks (the React team's), not again here.
      '@eslint-react/rules-of-hooks': 'off',
      '@eslint-react/exhaustive-deps': 'off',
      '@eslint-react/set-state-in-effect': 'off',
      '@eslint-react/purity': 'off',
    },
  },
  {
    // playbook: html-accessibility/accessibility and html-accessibility/semantic-html — alt text,
    // labels, keyboard access, native elements, real links.
    files: ['packages/viewer/**/*.tsx', 'packages/cli/__tests__/react/**/*.tsx'],
    extends: [jsxA11y.configs.recommended],
  },
  {
    files: ['packages/viewer/src/**/*.{ts,tsx}'],
    plugins: { 'check-file': checkFile },
    rules: {
      // The viewer's app is new code, written to the playbook from the start: its conventions are
      // errors. Its Node scripts (scripts/, vite.config.ts) are held to the same rules as the others.
      'func-style': ['error', 'expression'],
      'no-restricted-exports': ['error', { restrictDefaultExports: { direct: true, named: true, defaultFrom: true, namedFrom: true } }],
      'promise/prefer-await-to-then': ['error', { strict: false }],
      // playbook: naming-conventions/file-naming — components PascalCase, hooks and everything
      // else camelCase.
      'check-file/filename-naming-convention': [
        'error',
        {
          'packages/viewer/src/**/use*.{ts,tsx}': 'CAMEL_CASE',
          'packages/viewer/src/**/*.tsx': 'PASCAL_CASE',
          'packages/viewer/src/**/*.ts': 'CAMEL_CASE',
        },
        { ignoreMiddleExtensions: true },
      ],
      // playbook: naming-conventions/file-naming — folders camelCase, or PascalCase for a folder
      // of related components.
      'check-file/folder-naming-convention': ['error', { 'packages/viewer/src/**/': '+([a-zA-Z0-9])' }],
    },
  },
  {
    // Exceptions to the file names: the Vite entry, and shadcn/ui's generated components, which
    // its CLI names in kebab-case (playbook: ui-styling/ui-components recommends shadcn/ui).
    files: ['packages/viewer/src/app/main.tsx', 'packages/viewer/src/components/ui/**', 'packages/viewer/src/vite-env.d.ts'],
    rules: { 'check-file/filename-naming-convention': 'off' },
  },

  // ---- the website (Astro) ----
  {
    // playbook: naming-conventions/file-naming — components PascalCase. Pages are routes, named by
    // their URL.
    files: ['apps/github-pages/src/{components,layouts}/**/*.astro'],
    plugins: { 'check-file': checkFile },
    rules: { 'check-file/filename-naming-convention': ['error', { '**/*.astro': 'PASCAL_CASE' }] },
  },
  ...astro.configs.recommended,
  // playbook: html-accessibility/accessibility and html-accessibility/semantic-html, for the
  // site's markup (the jsx-a11y rules, run by eslint-plugin-astro through eslint-plugin-jsx-a11y-x).
  ...astro.configs['jsx-a11y-recommended'],
  {
    // Scripts inside .astro files run in the browser.
    files: ['**/*.astro/*.js', '**/*.astro/*.ts'],
    languageOptions: { globals: globals.browser },
  },

  // Files a tool loads by their default export.
  { files: defaultExportFiles, rules: { 'no-restricted-exports': 'off' } },

  // Turns off every rule that Prettier makes redundant. Keep it last.
  prettier,
);
