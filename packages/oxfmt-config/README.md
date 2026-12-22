# @storydiff/oxfmt-config

The [oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) options of the whole repository, in one
place (`index.js`). oxfmt has no `extends`, but its configuration can be a module, so the root
`oxfmt.config.mts` imports them:

```ts
import options from '@storydiff/oxfmt-config';
import { defineConfig } from 'oxfmt';

export default defineConfig({ ...options, ignorePatterns: ['dist/'] });
```

The workspaces have no oxfmt configuration of their own: oxfmt looks for the nearest one upwards from
each file and finds the root's, so every package gets the same options. What is not formatted is
listed in the root file (`ignorePatterns`). A package that really needs an exception adds an entry to
`overrides` here, with a comment saying why.

oxfmt formats what Prettier formatted before it, with the same options: single quotes, semicolons,
trailing commas everywhere, 140 columns, and double quotes in CSS, where the stylesheets already used
them. They were chosen by measurement: of the candidates tried, these made the smallest diff. Code
samples inside Markdown are left as written: the docs align their comments by hand, and the website
shows them as they are.

Astro files and the sorting of Tailwind classes are built into oxfmt, so there are no plugins. In
`packages/viewer` the classes are put in Tailwind's order, using the viewer's own stylesheet; the
classes in the website's `.astro` files are not sorted. oxfmt can also sort imports and the keys of
`package.json`; neither is turned on.

Swift, Kotlin, Gradle, shell and SVG files have no formatter here.

`oxfmt` is a dev dependency of this package for the type of the options. The root lists it too, for
the `format` and `format:check` scripts. The package is private and never published.
