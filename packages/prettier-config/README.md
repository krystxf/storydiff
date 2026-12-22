# @storydiff/prettier-config

The Prettier configuration of the whole repository, in one place (`index.js`). The root
`package.json` uses it:

```json
{
  "prettier": "@storydiff/prettier-config",
  "devDependencies": { "@storydiff/prettier-config": "workspace:*" }
}
```

The workspaces have no Prettier key of their own: Prettier looks for the nearest configuration
upwards from each file and finds the root's, so every package gets the same options. No other file
sets Prettier options, and `.prettierignore` stays at the repository root. A package that really
needs an exception adds an entry to `overrides` here, with a comment saying why.

The options were chosen by measurement: of the candidates tried on the code as it was, these made
the smallest diff (single quotes, semicolons, trailing commas everywhere, 140 columns, double quotes
in CSS, where the stylesheets already used them). Code samples inside Markdown are left as written:
the docs align their comments by hand, and the website shows them as they are. In `packages/viewer`, `prettier-plugin-tailwindcss`
also puts the Tailwind classes in Tailwind's order, using the viewer's own stylesheet; it is not used
for the website's `.astro` files, which it does not sort.

Prettier and the plugins are this package's own `devDependencies`, and `index.js` passes the plugins
to Prettier by absolute path, resolved from here: with pnpm's isolated `node_modules` no other
package can import them by name. They are dev dependencies, not dependencies or peers, so that no
production install (the actions install only production dependencies) ever pulls them in. The root
also lists `prettier`, for the `format` and `format:check` scripts.

The package is private and never published.
