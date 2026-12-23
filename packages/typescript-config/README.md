# @storydiff/typescript-config

The TypeScript compiler options the packages of this repository share. A package lists it and
extends one of its files:

```json
{ "devDependencies": { "@storydiff/typescript-config": "workspace:*" } }
```

```json
{ "extends": "@storydiff/typescript-config/node.json", "include": ["src/**/*.ts"] }
```

| File         | What it sets                                                                                                                                                                                                                                  | Extended by                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `base.json`  | Strict type checking, `list[0]` that may be undefined, no emit, and code that Node and Vite run as it is, by stripping the types: `.ts` import extensions, and only syntax that can be erased (no enums, namespaces or parameter properties). | `node.json`, `react.json`, `apps/github-pages`                                                                    |
| `node.json`  | `base.json`, with Node's own module resolution, Node's types, and the DOM's (scripts that run code in a page).                                                                                                                                | `packages/cli`, `packages/native-core` (which `actions/ios`, `actions/android` and `actions/react-native` extend) |
| `react.json` | `base.json`, for React code that Vite bundles: the DOM's types, JSX, the bundler's module resolution, and nothing left unused.                                                                                                                | `packages/ui`, `packages/cli/viewer`                                                                              |

What only one project needs stays in its own `tsconfig.json`, and so does every path (`include`,
`rootDir`, `outDir`, `paths`, `typeRoots`): in an extended file, paths are relative to that file. Add
a file here when two projects share the options. `apps/github-pages` extends Astro's preset after
`base.json`.

The files hold no comments and nothing here runs: only `tsc`, editors, oxlint and Vite read them. The
actions install production dependencies only, so they never install this package.

The package is private and never published.
