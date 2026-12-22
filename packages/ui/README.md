# @storydiff/ui

The Storydiff design, defined once and used by the report viewer (`packages/cli/src/report`) and
the website (`apps/github-pages`).

- `wordmark.css`: `--font-wordmark`, the font for the name "storydiff" (Libre Baskerville Bold; each page loads it from Google Fonts with a `<link>`).
- `tokens.css`: color roles from one seed hue (`--hue`), light and dark by `prefers-color-scheme`,
  surfaces, outline, status tones, fonts, motion (`--spring`, `--fade`).
- `tailwind.css`: the same tokens as a Tailwind v4 theme, for the website only; the report never
  inlines it. Colors, fonts, the type scale, radii, breakpoints, the shapes as `clip-*` utilities
  (the page sets the polygons as `--shape-*`), the `current` variant (`aria-current="page"`) and
  the springs `transition-morph` and `transition-shape`.
- `grain.css`: the film grain, the corner glow and the page background (`--grain-layer` sets its z-index).
- `shapes.ts`: `polygon`, `scallop`, `superellipse`, `POINTS` and the named
  `shapes` (circle, burst, clover, square, cookie, flower, threeSided, fiveSided, eightSided).

Rule: this package stays plain CSS and dependency-free TypeScript, with no framework and no build
step of its own. The report is one HTML file that works offline, so these files are inlined into it
(`packages/cli/src/ui.ts`). The CSS goes in as it is. `shapes.ts` goes in as a plain script: from a
checkout, Node's own type stripper (`module.stripTypeScriptTypes`, Node 22.18 or later) removes its
types when the report is made, then `ui.ts` drops the `export` keywords. So `shapes.ts` must stay
erasable (no enums, namespaces or parameter properties; `tsconfig.json` sets `erasableSyntaxOnly`)
and made of `export const`/`export function` declarations whose top-level names are all exported.
For the npm package, `pnpm run build` (in `packages/cli`) copies the CSS to `packages/cli/dist/ui/`
and compiles `shapes.ts` there to `shapes.js` with `tsc`, so the published CLI (Node 20) never
strips types. `pnpm run typecheck` checks `shapes.ts`.

Not here yet: the shared component classes (buttons, segmented control, menu, dialog).
