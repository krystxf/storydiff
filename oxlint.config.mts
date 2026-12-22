// oxlint for the whole repository: rules that catch bugs, limits that show long and tangled code, and
// the checkable rules of the Applifting frontend playbook (each marked "playbook:" with its page).
// Formatting is oxfmt's.
//
//   pnpm lint
//
// Errors fail the CI. Warnings do not yet: they are the list of what to clean up. A rule that the code
// already keeps is an error; one that it does not is a warning until the code does.
//
// Three categories of oxlint are on whole: correctness, suspicious and perf. What is wrong for this
// code is turned off by name, with the reason. The rules of the other categories (pedantic, style,
// restriction, nursery) are matters of taste or not always right, so each one wanted is named.
//
// The rules with type information (typescript/no-floating-promises and the like) are run by
// oxlint-tsgolint, from each file's own tsconfig.json.
import { defineConfig } from 'oxlint';

const errors = (...rules: string[]) => Object.fromEntries(rules.map((rule) => [rule, 'error' as const]));
const warnings = (...rules: string[]) => Object.fromEntries(rules.map((rule) => [rule, 'warn' as const]));

const typescript = ['**/*.{ts,mts,cts,tsx}'];
const react = ['packages/{viewer,ui}/**/*.{ts,tsx}', 'apps/storybook/**/*.{ts,tsx}', 'packages/cli/__tests__/react/**/*.{ts,tsx}'];
// Browser code written to the playbook from the start: the report viewer and the shared components.
const viewer = ['packages/viewer/src/**/*.{ts,tsx}', 'packages/ui/react/**/*.{ts,tsx}'];
const tests = ['**/__tests__/**'];

// What decides whether a pull request is approved, and what it runs. The actions run it on its own,
// some of it before anything is installed, with a token that can write: no code from npm.
const approvalPath = [
  'packages/cli/src/{evaluate,status,publish-attachments}.ts',
  'packages/native-core/scripts/{evaluate,status,publish-attachments,comment,platforms,same-screen}.ts',
];

// Files that a tool loads by its default export, so the "named exports only" rule cannot apply.
const defaultExportFiles = [
  '**/*.config.{js,mjs,cjs,ts,mts}',
  '**/.storybook/*.{ts,tsx}',
  '**/*.stories.{ts,tsx}',
  'packages/oxfmt-config/index.js',
  'oxlint.plugin.mts',
];

const unusedVars = { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' };
const noDefaultExports = { restrictDefaultExports: { direct: true, named: true, defaultFrom: true, namedFrom: true } };

const notBoolean = 'name!=/^_?((is|has|can|will|should|did|was|are|does|needs)[A-Z]|(IS|HAS|CAN|WILL|SHOULD|DID|WAS|ARE|DOES|NEEDS)_)/';
const booleanName = 'The name of a boolean starts with is, has, can, … (playbook: naming-conventions/variable-naming).';
const booleanFlag = 'A boolean flag parameter: split the function or take an options object (playbook: function-best-practices).';
const typedComponent = 'Type the props, not the component (playbook: components/writing-components).';
const declaredType =
  ':matches(TSTypeAliasDeclaration, TSInterfaceDeclaration, ClassDeclaration, ClassExpression, TSEnumDeclaration) > Identifier.id';

export default defineConfig({
  plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import', 'promise', 'node', 'react', 'react-perf', 'jsx-a11y'],
  jsPlugins: ['./oxlint.plugin.mts'],
  categories: { correctness: 'error', suspicious: 'error', perf: 'error' },
  options: { typeAware: true, reportUnusedDisableDirectives: 'error' },
  env: { node: true },
  // oxlint also skips what .gitignore lists (node_modules, build output).
  ignorePatterns: [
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
  ],

  // ---- every file: JavaScript, TypeScript, and the frontmatter and scripts of .astro files ----
  // oxlint does not read the markup of .astro files.
  rules: {
    // ---- off, although their category is on ----
    // The JSX transform imports React itself.
    'react/react-in-jsx-scope': 'off',
    // One after the other on purpose: a device, a browser page, GitHub's API.
    'no-await-in-loop': 'off',
    // `__name` marks what is put on `window` for the page and the tests to find.
    'no-underscore-dangle': 'off',
    // Wants every helper moved to the top of its file, away from the one place that uses it.
    'unicorn/consistent-function-scoping': 'off',
    // Does not see that a callback changes the variable while the loop awaits.
    'no-unmodified-loop-condition': 'off',
    // Every `as` that narrows. The ones that matter, on outside data, are in local/warn-syntax.
    'typescript/no-unsafe-type-assertion': 'off',
    // Asks to remove the String(…) around values that come from outside and only claim to be strings.
    'typescript/no-unnecessary-type-conversion': 'off',
    // Early exits (`return send(…)`) in functions that return nothing.
    'typescript/consistent-return': 'off',
    // Stylesheets and polyfills are imported for their effect.
    'import/no-unassigned-import': 'off',
    // promise/prefer-await-to-then asks for the same code to go.
    'promise/always-return': 'off',
    // `image.onload = …` on an object made one line above.
    'unicorn/prefer-add-event-listener': 'off',
    // Lists of a few items, and copies that are meant to be copies.
    'unicorn/prefer-set-has': 'off',
    'oxc/no-map-spread': 'off',
    // Nothing in the viewer is slow because of a new function or object in its props.
    'react-perf/jsx-no-jsx-as-prop': 'off',
    'react-perf/jsx-no-new-array-as-prop': 'off',
    'react-perf/jsx-no-new-function-as-prop': 'off',
    'react-perf/jsx-no-new-object-as-prop': 'off',
    // The same findings as react/exhaustive-deps, which has the comments that explain the exceptions.
    'react/exhaustive-effect-dependencies': 'off',
    'react/memo-dependencies': 'off',
    // A slider, a group of buttons and a region have the ARIA role that says what they are.
    'jsx-a11y/prefer-tag-over-role': 'off',

    // ---- on in their category, but not kept yet ----
    ...warnings(
      'no-shadow',
      'react/iframe-missing-sandbox',
      'react/no-array-index-key',
      'typescript/no-misused-spread',
      'typescript/no-unnecessary-template-expression',
      'typescript/no-unnecessary-type-parameters',
      'typescript/require-array-sort-compare',
      'oxc/no-accumulating-spread',
      'unicorn/prefer-array-find',
      'unicorn/prefer-array-flat-map',
    ),
    // In place, `sort()` also changes the array of whoever passed it in.
    'unicorn/no-array-sort': ['warn', { allowAfterSpread: true }],
    'unicorn/no-array-reverse': 'warn',

    // ---- bugs ----
    ...errors(
      'array-callback-return',
      'default-case-last',
      'no-alert',
      'no-case-declarations',
      'no-constructor-return',
      'no-empty',
      'no-fallthrough',
      'no-inner-declarations',
      'no-new-func',
      'no-new-wrappers',
      'no-object-constructor',
      'no-proto',
      'no-prototype-builtins',
      'no-redeclare',
      'no-regex-spaces',
      'no-self-compare',
      'no-unreachable-loop',
      'no-useless-assignment',
      'preserve-caught-error',
      'radix',
      'node/handle-callback-err',
      'node/no-new-require',
      'node/no-path-concat',
      'promise/no-return-in-finally',
      'promise/no-return-wrap',
      'unicorn/consistent-empty-array-spread',
      'unicorn/no-abusive-eslint-disable',
      'unicorn/no-document-cookie',
      'unicorn/no-instanceof-array',
      'unicorn/no-length-as-slice-end',
      'unicorn/no-useless-promise-resolve-reject',
    ),
    ...warnings('no-param-reassign', 'no-sequences', 'unicorn/no-object-as-default-parameter', 'unicorn/prefer-type-error'),
    'no-unused-vars': ['error', unusedVars],
    // playbook: coding-patterns/boolean-conversion — no loose comparison with `true`.
    eqeqeq: ['error', 'always', { null: 'ignore' }],

    // ---- modules ----
    ...errors('import/first', 'import/no-commonjs', 'import/no-cycle', 'import/no-duplicates', 'import/no-mutable-exports'),
    'unicorn/prefer-node-protocol': 'error',
    // playbook: coding-patterns/function-best-practices — named exports, not default exports.
    'no-restricted-exports': ['error', noDefaultExports],

    // ---- readable code ----
    ...errors(
      'logical-assignment-operators',
      'no-else-return',
      'no-lone-blocks',
      'no-lonely-if',
      'no-useless-return',
      'oxc/branches-sharing-code',
      'unicorn/no-lonely-if',
      'unicorn/no-typeof-undefined',
      'unicorn/no-unreadable-iife',
      'unicorn/no-useless-switch-case',
      'unicorn/prefer-array-flat',
      'unicorn/prefer-array-some',
      'unicorn/prefer-date-now',
      'unicorn/prefer-negative-index',
      'unicorn/prefer-optional-catch-binding',
      'unicorn/prefer-regexp-test',
    ),
    ...warnings('no-nested-ternary', 'unicorn/prefer-at', 'unicorn/prefer-math-min-max'),
    // playbook: coding-patterns/function-best-practices — async/await, not promise chains.
    'promise/prefer-await-to-then': ['warn', { strict: false }],
    // playbook: coding-patterns/function-best-practices — arrow callbacks (autofix keeps `this`).
    'prefer-arrow-callback': 'error',
    // playbook: tooling/code-comments — markers are TODO:, FIXME: or NOTE:, not XXX or HACK.
    'no-warning-comments': ['warn', { terms: ['xxx', 'hack'], location: 'start' }],

    // ---- long and tangled code: the list for the refactor ----
    'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
    'max-lines-per-function': ['warn', { max: 60, skipBlankLines: true, skipComments: true }],
    'max-depth': ['warn', { max: 4 }],
    'max-nested-callbacks': ['warn', { max: 4 }],
    complexity: ['warn', { max: 15 }],
    // playbook: coding-patterns/function-best-practices — 1–2 arguments, 3 is a warning sign, more
    // take an options object.
    'max-params': ['warn', { max: 3 }],
  },

  overrides: [
    // ---- JavaScript: TypeScript finds these itself ----
    { files: ['**/*.{js,mjs,cjs,jsx}'], rules: errors('no-undef') },

    // ---- TypeScript ----
    {
      files: typescript,
      rules: {
        ...errors(
          'no-array-constructor',
          'no-var',
          'prefer-const',
          'prefer-rest-params',
          'prefer-spread',
          'typescript/ban-ts-comment',
          'typescript/consistent-type-assertions',
          'typescript/consistent-type-exports',
          'typescript/no-empty-object-type',
          'typescript/no-import-type-side-effects',
          'typescript/no-invalid-void-type',
          'typescript/no-namespace',
          'typescript/no-require-imports',
          'typescript/no-unsafe-function-type',
        ),
        // `x!` hides the missing case until it happens.
        'typescript/no-non-null-assertion': 'warn',
        // playbook: typescript/type-vs-interface — "Never use the `any` type."
        'typescript/no-explicit-any': 'warn',
        // playbook: typescript/type-vs-interface — default to `type`.
        'typescript/consistent-type-definitions': ['error', 'type'],
        // Node runs these files by stripping types: an import that is only a type must say so, or
        // the stripped import asks the module for a name it does not export. Matches
        // verbatimModuleSyntax (packages/ui) where a tsconfig sets it. A type written as
        // `import('x').T` is stripped whole, so it is allowed.
        'typescript/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports', disallowTypeAnnotations: false }],
        // playbook: components/writing-components — no FC / React.FC on components.
        'typescript/no-restricted-types': [
          'error',
          {
            types: {
              FC: typedComponent,
              'React.FC': typedComponent,
              FunctionComponent: typedComponent,
              'React.FunctionComponent': typedComponent,
            },
          },
        ],

        // With type information.
        ...errors(
          'typescript/no-misused-promises',
          'typescript/only-throw-error',
          'typescript/prefer-find',
          'typescript/prefer-reduce-type-parameter',
          'typescript/related-getter-setter-pairs',
        ),
        // An `any` that spreads: from JSON and from React Native's internals.
        ...warnings(
          'typescript/no-unsafe-argument',
          'typescript/no-unsafe-assignment',
          'typescript/no-unsafe-call',
          'typescript/no-unsafe-member-access',
          'typescript/no-unsafe-return',
        ),
        ...warnings(
          'typescript/no-deprecated',
          'typescript/prefer-includes',
          'typescript/prefer-optional-chain',
          'typescript/require-await',
          'typescript/restrict-plus-operands',
          'typescript/use-unknown-in-catch-callback-variable',
        ),
        // Only where the left side cannot be '', 0 or false: `process.env.X || 'default'` means the
        // empty string too.
        'typescript/prefer-nullish-coalescing': ['warn', { ignorePrimitives: true }],
        // node:test's test() and describe() return promises the runner itself awaits.
        'typescript/no-floating-promises': [
          'error',
          { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'it', 'describe', 'suite'] }] },
        ],
        // Passing on what a catch caught is fine; a new rejection must be an Error.
        'typescript/prefer-promise-reject-errors': ['error', { allowThrowingUnknown: true }],
        'typescript/return-await': ['error', 'in-try-catch'],
        'typescript/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],

        'local/no-restricted-syntax': [
          'error',
          // playbook: typescript/enumerations — union of string literals or an `as const` object.
          // Node's type stripping (erasableSyntaxOnly) cannot run an enum either.
          {
            selector: 'TSEnumDeclaration',
            message: 'Use a union of string literals or an `as const` object (playbook: typescript/enumerations).',
          },
          {
            selector: 'TSModuleDeclaration[declare!=true][kind!="global"]',
            message: 'Namespaces are not erasable: Node cannot strip them.',
          },
          { selector: 'TSParameterProperty', message: 'Parameter properties are not erasable: Node cannot strip them.' },
        ],
        'local/warn-syntax': [
          'warn',
          // playbook: coding-patterns/function-best-practices — no boolean flag parameters: two
          // functions, or an options object ({ isTemporary: true }).
          { selector: ':function > Identifier[typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]', message: booleanFlag },
          { selector: ':function > AssignmentPattern[right.type="Literal"][right.raw=/^(true|false)$/]', message: booleanFlag },
          // playbook: typescript/typeguards — parse outside data instead of casting it. Flagged
          // only: adding a validation library (zod, narrowland) is the owner's decision.
          {
            selector: 'TSAsExpression > CallExpression.expression[callee.object.name="JSON"][callee.property.name="parse"]',
            message: 'Outside data cast with `as`: parse it instead (playbook: typescript/typeguards).',
          },
          {
            selector: 'TSAsExpression > CallExpression.expression[callee.property.name="json"]',
            message: 'A response body cast with `as`: parse it instead (playbook: typescript/typeguards).',
          },
        ],
        // oxlint has no typescript/naming-convention. These patterns see the code, not its types: a
        // boolean is found by its annotation, or by a value that can only be one (`!x`, `a === b`,
        // `true`, `list.includes(x)`), so `const ok = check()` is not.
        'local/naming': [
          'warn',
          // playbook: naming-conventions/variable-naming — types are PascalCase.
          // playbook: naming-conventions/naming-tips — no `T` prefix (unless names clash).
          {
            selector: `:matches(${declaredType}, TSTypeParameter > Identifier.name)[name=/^[^A-Z]|_|^T[A-Z]/]`,
            message: 'The name of a type is PascalCase, without a `T` prefix (playbook: naming-conventions).',
          },
          // playbook: naming-conventions/variable-naming — booleans start with is/has/can/….
          {
            selector: `:matches(VariableDeclarator > Identifier.id, :function > Identifier.params)[${notBoolean}][typeAnnotation.typeAnnotation.type="TSBooleanKeyword"]`,
            message: booleanName,
          },
          {
            selector: `:function > AssignmentPattern[right.type="Literal"][right.raw=/^(true|false)$/] > Identifier.left[${notBoolean}]`,
            message: booleanName,
          },
          {
            selector: `VariableDeclarator[init.type="UnaryExpression"][init.operator="!"] > Identifier.id[${notBoolean}]`,
            message: booleanName,
          },
          {
            selector: `VariableDeclarator[init.type="BinaryExpression"][init.operator=/^([=!]==?|[<>]=?|in|instanceof)$/] > Identifier.id[${notBoolean}]`,
            message: booleanName,
          },
          {
            selector: `VariableDeclarator[init.type="Literal"][init.raw=/^(true|false)$/] > Identifier.id[${notBoolean}]`,
            message: booleanName,
          },
          {
            selector: `VariableDeclarator[init.type="CallExpression"][init.callee.property.name=/^(test|includes|some|every|startsWith|endsWith|has|existsSync)$/] > Identifier.id[${notBoolean}]`,
            message: booleanName,
          },
        ],
      },
    },

    // ---- browser code: the report viewer, the shared components, the Storybooks, and the website ----
    {
      files: [
        'packages/viewer/src/**',
        'packages/ui/react/**',
        'apps/storybook/.storybook/**',
        'packages/cli/__tests__/react/src/**',
        '**/*.astro',
      ],
      env: { browser: true, astro: true },
    },

    {
      // The report is a web page: nothing of Node's exists there, and its console is the reader's.
      files: [...viewer, 'packages/ui/**/*.ts'],
      rules: { 'import/no-nodejs-modules': 'error', 'no-console': 'error' },
    },

    // ---- React: the report viewer, the shared components (packages/ui/react) and the Storybooks ----
    {
      files: react,
      rules: {
        // The rest of the hooks rules, and those from the React Compiler, are in the categories.
        ...errors(
          'react/rules-of-hooks',
          'react/button-has-type',
          'react/checked-requires-onchange-or-readonly',
          'react/jsx-no-target-blank',
          'react/jsx-no-useless-fragment',
          'react/no-clone-element',
          'react/no-danger',
          'react/no-react-children',
          'react/no-unknown-property',
        ),
        'react/jsx-key': ['error', { checkKeyMustBeforeSpread: true }],
        ...warnings('react/hook-use-state', 'react/unsupported-syntax', 'jsx-a11y/anchor-ambiguous-text'),
      },
    },
    {
      // playbook: html-accessibility/accessibility and html-accessibility/semantic-html — alt text,
      // labels, keyboard access, native elements, real links. The correctness category has the rules;
      // these are the ones with options, from jsx-a11y's recommended configuration.
      files: ['packages/{viewer,ui}/**/*.tsx', 'packages/cli/__tests__/react/**/*.tsx'],
      rules: {
        'jsx-a11y/interactive-supports-focus': [
          'error',
          { tabbable: ['button', 'checkbox', 'link', 'searchbox', 'spinbutton', 'switch', 'textbox'] },
        ],
        'jsx-a11y/no-interactive-element-to-noninteractive-role': ['error', { tr: ['none', 'presentation'], canvas: ['img'] }],
        'jsx-a11y/no-noninteractive-element-interactions': [
          'error',
          {
            handlers: ['onClick', 'onError', 'onLoad', 'onMouseDown', 'onMouseUp', 'onKeyPress', 'onKeyDown', 'onKeyUp'],
            alert: ['onKeyUp', 'onKeyDown', 'onKeyPress'],
            body: ['onError', 'onLoad'],
            dialog: ['onKeyUp', 'onKeyDown', 'onKeyPress'],
            iframe: ['onError', 'onLoad'],
            img: ['onError', 'onLoad'],
          },
        ],
        'jsx-a11y/no-noninteractive-element-to-interactive-role': [
          'error',
          {
            ul: ['listbox', 'menu', 'menubar', 'radiogroup', 'tablist', 'tree', 'treegrid'],
            ol: ['listbox', 'menu', 'menubar', 'radiogroup', 'tablist', 'tree', 'treegrid'],
            li: ['menuitem', 'menuitemradio', 'menuitemcheckbox', 'option', 'row', 'tab', 'treeitem'],
            table: ['grid'],
            td: ['gridcell'],
            fieldset: ['radiogroup', 'presentation'],
          },
        ],
        'jsx-a11y/no-noninteractive-tabindex': ['error', { tags: [], roles: ['tabpanel'], allowExpressionValues: true }],
        'jsx-a11y/no-static-element-interactions': [
          'error',
          {
            allowExpressionValues: true,
            handlers: ['onClick', 'onMouseDown', 'onMouseUp', 'onKeyPress', 'onKeyDown', 'onKeyUp'],
          },
        ],
      },
    },
    {
      files: viewer,
      rules: {
        // The viewer's app is new code, written to the playbook from the start: its conventions are
        // errors. Its Node scripts (scripts/, vite.config.ts) are held to the same rules as the others.
        // playbook: coding-patterns/function-best-practices — arrow functions, not declarations.
        // Off for the Node scripts: 214 function declarations, no autofix, and they call functions
        // declared further down (hoisting), so each would have to move above its first use, for no
        // change in behaviour.
        'func-style': ['error', 'expression'],
        'promise/prefer-await-to-then': ['error', { strict: false }],
        // playbook: naming-conventions/file-naming — components PascalCase, hooks and everything
        // else camelCase (the entries below); folders camelCase, or PascalCase for a folder of
        // related components.
        'unicorn/filename-case': ['error', { case: 'camelCase' }],
        'local/file-path': [
          'error',
          {
            pattern: '^packages/(viewer/src|ui/react)/([a-zA-Z0-9]+/)*[^/]+$',
            message: 'The names of folders are camelCase (playbook: file-naming).',
          },
        ],
      },
    },
    {
      // Components, but not hooks. The website's pages are not here: they are routes, named by
      // their URL.
      files: ['packages/viewer/src/**/*.tsx', 'packages/ui/react/**/*.tsx', 'apps/github-pages/src/{components,layouts}/**/*.astro'],
      excludeFiles: ['packages/viewer/src/**/use*.tsx'],
      rules: { 'unicorn/filename-case': ['error', { case: 'pascalCase' }] },
    },
    {
      // Exceptions to the file names: the Vite entry and its types.
      files: ['packages/viewer/src/app/main.tsx', 'packages/viewer/src/vite-env.d.ts'],
      rules: { 'unicorn/filename-case': 'off' },
    },

    // ---- the approval path: no code from npm, whichever way it is imported ----
    {
      files: approvalPath,
      rules: {
        'no-restricted-imports': [
          'error',
          {
            paths: [
              {
                name: './lib.ts',
                allowTypeImports: true,
                message: 'lib.ts imports pngjs, and the approval path runs without node_modules: import types only.',
              },
            ],
            patterns: [
              {
                group: ['*', '!node:*', '!./*'],
                allowTypeImports: true,
                message: 'The approval path runs without node_modules: only node: modules and its own files.',
              },
            ],
          },
        ],
      },
    },

    // ---- tests ----
    {
      files: tests,
      rules: {
        // A fake class needs only its name.
        'typescript/no-extraneous-class': 'off',
        // A missing value fails the test, which is what a test is for.
        'typescript/no-non-null-assertion': 'off',
        // A `describe` is as long as its tests, and nests them.
        'max-lines-per-function': 'off',
        'max-nested-callbacks': 'off',
        'max-lines': ['warn', { max: 800, skipBlankLines: true, skipComments: true }],
      },
    },

    {
      // The nearest tsconfig.json leaves the stories out, so Storybook's types are missing here;
      // apps/storybook type-checks them.
      files: ['packages/ui/react/**/*.stories.tsx'],
      rules: { 'typescript/no-unsafe-assignment': 'off' },
    },

    // Files a tool loads by their default export.
    { files: defaultExportFiles, rules: { 'no-restricted-exports': 'off' } },
  ],
});
