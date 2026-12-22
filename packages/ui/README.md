# @storydiff/ui

The Storydiff design, defined once and used by the report viewer (`packages/viewer`) and the
website (`apps/github-pages`).

- `wordmark.css`: `--font-wordmark`, the font for the name "storydiff" (Libre Baskerville Bold; each page loads it from Google Fonts with a `<link>`).
- `tokens.css`: color roles from one seed hue (`--hue`), light and dark by `prefers-color-scheme`,
  surfaces, outline, status tones, fonts, motion (`--spring`, `--fade`).
- `tailwind.css`: the same tokens as a Tailwind v4 theme, for the website and the report viewer's
  components. Colors, fonts, the type scale, radii, breakpoints, the shapes as `clip-*` utilities
  (the page sets the polygons as `--shape-*`), the `current` variant (`aria-current="page"`) and
  the springs `transition-morph` and `transition-shape`.
- `grain.css`: the film grain, the corner glow and the page background (`--grain-layer` sets its z-index).
- `shapes.ts`: `polygon`, `scallop`, `superellipse`, `POINTS` and the named
  `shapes` (circle, burst, clover, square, cookie, flower, threeSided, fiveSided, eightSided).

Rule: this package stays plain CSS and dependency-free TypeScript, with no framework and no build
step of its own. The report is one HTML file that works offline: the viewer's build
(`packages/viewer`, Vite) bundles these files into the stylesheet and the script every report
inlines. `shapes.ts` must stay erasable (no enums, namespaces or parameter properties;
the shared TypeScript config sets `erasableSyntaxOnly`), as Node and Vite run it as it is.
`pnpm run typecheck` checks `shapes.ts`.

Not here yet: the shared component classes (buttons, segmented control, menu, dialog).
