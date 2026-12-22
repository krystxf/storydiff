# @storydiff/ui

The Storydiff design, defined once and used by the report viewer (`packages/cli/src/report`) and
the website (`apps/github-pages`).

- `wordmark.css`: `--font-wordmark`, the font for the name "storydiff" (Libre Baskerville Bold; each page loads it from Google Fonts with a `<link>`).
- `tokens.css`: color roles from one seed hue (`--hue`), light and dark by `prefers-color-scheme`,
  surfaces, outline, status tones, fonts, motion (`--spring`, `--fade`).
- `tailwind.css`: the same tokens as a Tailwind v4 theme (colors, fonts, easing, radii), for the website only; the report never inlines it.
- `grain.css`: the film grain, the corner glow and the page background (`--grain-layer` sets its z-index).
- `shapes.js` (+ `shapes.d.ts`): `polygon`, `scallop`, `superellipse`, `POINTS` and the named
  `shapes` (circle, burst, clover, square, cookie, flower, threeSided, fiveSided, eightSided).

Rule: this package stays plain CSS and plain ESM JavaScript, with no framework and no build step.
The report is one HTML file that works offline, so these files are inlined into it as they are
(`packages/cli/src/ui.ts` strips the `export` keywords from `shapes.js`). For the npm package,
`npm run build` copies them to `packages/cli/dist/ui/`.

Not here yet: the shared component classes (buttons, segmented control, menu, dialog).
