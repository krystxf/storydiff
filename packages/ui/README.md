# @storydiff/ui

The Storydiff design, defined once and used by the report viewer (`packages/viewer`) and the
website (`apps/github-pages`).

- `wordmark.css`: `--font-wordmark`, the font for the name "storydiff" (Libre Baskerville Bold; each page loads it from Google Fonts with a `<link>`).
- `tokens.css`: color roles from one seed hue (`--hue`), light and dark by `prefers-color-scheme`,
  surfaces, outline, status tones, fonts, motion (`--spring`, `--fade`).
- `tailwind.css`: the same tokens as a Tailwind v4 theme, for the website and the report viewer's
  components. Colors, fonts, the type scale, radii, breakpoints, the shapes as `clip-*` utilities
  (the page sets the polygons as `--shape-*`) and the springs `transition-morph`,
  `transition-pill` and `transition-shape`.
- `grain.css`: the film grain, the corner glow and the page background (`--grain-layer` sets its z-index).
- `shapes.ts`: `polygon`, `scallop`, `superellipse`, `POINTS` and the named
  `shapes` (circle, burst, clover, square, cookie, flower, threeSided, fiveSided, eightSided).
- `segmented.css`: the connected row of a toggle group's buttons and of `SegmentedNav`'s links. `react.css` brings it along.
- `react.css`: what the React components need besides Tailwind: their classes for Tailwind to find
  (`@source`) and the rules that are not utilities. Import it after `tailwind.css`.
- `react/`: the React components, imported from `@storydiff/ui/react`. Those only the website
  renders are in `react/site/`, imported from `@storydiff/ui/react/site`: the report gets neither their code nor
  their classes, only the rules of the nav's links in the shared `segmented.css`.

Rules:

- The CSS and `shapes.ts` stay free of any framework; only `react/` knows React. A page that does not
  import `@storydiff/ui/react` gets none of it. React is a peer dependency: whoever renders the
  components brings it.
- There is no build step here. The report is one HTML file that works offline: the viewer's build
  (`packages/viewer`, Vite) bundles these files into the stylesheet and the script every report
  inlines. The syntax must stay erasable (no enums, namespaces or parameter properties;
  the shared TypeScript config sets `erasableSyntaxOnly`), as Node runs `shapes.ts` as it is.
- A component here knows nothing of the report: no story, no store, no shortcut registry. What is
  about those stays in the viewer, around the component.
- The components bring no reset. They sit on the viewer's base rules or on Tailwind's Preflight.

## Storybook

```sh
pnpm storybook                                 # http://localhost:6006, with a light and dark switch
pnpm --filter @storydiff/storybook run build   # a static one, in apps/storybook/storybook-static
```

The app is `apps/storybook`; the stories are here, next to what they show: `react/Button.tsx` has
`react/Button.stories.tsx`, titled `UI/Button` (`Site/…` for those in `react/site/`). Add one with every component, with its variants and
states. Keep a story the same on every run (no dates, no randomness), so that it can be compared by
screenshot. The report and the website never get the stories: `react.css` leaves them out of
`@source`, and `tsconfig.json` out of the type check, which `apps/storybook` does.
