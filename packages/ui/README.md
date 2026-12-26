# @storydiff/ui

The Storydiff design, defined once and used by the report viewer (`packages/cli/viewer`) and the
website (`apps/github-pages`).

- `wordmark.css`: `--font-wordmark`, the font of the website's headings and of the name in its header (Libre
  Baskerville Bold; the page loads it from Google Fonts with a `<link>`). The report draws the name and needs no font.
- `tokens.css`: color roles from one seed hue (`--hue`), light and dark by `prefers-color-scheme`,
  surfaces, outline, status tones, fonts, motion (`--spring`, `--fade`).
- `tailwind.css`: the same tokens as a Tailwind v4 theme, for the website and the report viewer's
  components. Colors, fonts, the type scale, radii, breakpoints, the shapes as `clip-*` utilities
  (the page sets the polygons as `--shape-*`) and the springs `transition-morph`,
  `transition-pill` and `transition-shape`. The tokens also go by shadcn/ui's names (`bg-muted`,
  `text-sm`), for the components added from it.
- `grain.css`: the film grain, the corner glow and the page background (`--grain-layer` sets its z-index).
- `shapes.ts`: `polygon`, `scallop`, `superellipse`, `POINTS` and the named
  `shapes` (circle, burst, clover, square, cookie, flower, threeSided, fiveSided, eightSided).
- `react.css`: what the React components need besides Tailwind: their classes for Tailwind to find
  (`@source`), and the transitions and keyframes a class list cannot say. Import it after `tailwind.css`.
- `react/`: the React components, imported from `@storydiff/ui/react`. Those only the website
  renders are in `react/site/`, imported from `@storydiff/ui/react/site`: the report gets neither their code nor
  their classes.

Rules:

- The CSS and `shapes.ts` stay free of any framework; only `react/` knows React. A page that does not
  import `@storydiff/ui/react` gets none of it. React is a peer dependency: whoever renders the
  components brings it.
- There is no build step here. The report is one HTML file that works offline: the viewer's build
  (`packages/cli/viewer`, Vite) bundles these files into the stylesheet and the script every report
  inlines. The syntax must stay erasable (no enums, namespaces or parameter properties;
  the shared TypeScript config sets `erasableSyntaxOnly`), as Node runs `shapes.ts` as it is.
- A component here knows nothing of the report: no story, no store, no shortcut registry. What is
  about those stays in the viewer, around the component.
- The components bring no reset. They sit on the viewer's base rules or on Tailwind's Preflight.

## Adding a component from shadcn/ui

The components are shadcn/ui's, restyled: `components.json`, style `radix-nova`. In `packages/ui`:

```sh
yes n | pnpm dlx shadcn@latest add alert-dialog
```

`yes n` keeps our components: on macOS, where `button.tsx` is `Button.tsx`, the CLI asks to overwrite
those the new one uses. Its imports of `cn` (`packages/cn`, not npm's package of that name) and of our components
(`imports` in `package.json`) work as they are. By hand:

1. On Linux, delete the files it wrote for components we have (`button.tsx`).
2. Import the icons from `./Icons.tsx` instead of `lucide-react`, add the missing ones there, and put
   `line-icon` on them: `[&>svg]:line-icon`. shadcn's CLI knows no icons of a project's own.
3. Use our variants of `Button`: `primary` for `default`, `secondary` for `outline`, `surface` for `ghost`,
   and `IconButton` for the sizes of an icon. The type check finds these.
4. Add `border-border` where a border has no color: it would take the text's.
5. Use our tokens for the variables a class reads without the theme, which are not defined here and fail
   without a word: `--radius` (`input-group`, `sonner`), `--muted`, `--secondary` and `--foreground`
   (`bubble`), `--border`, `--popover` and `--popover-foreground` (`sonner`), `--sidebar-border` and
   `--sidebar-accent` (`sidebar`).
6. Rename the file in PascalCase, name it in `imports` like the others, run `pnpm lint:fix` and `pnpm format`, and add a story.

Entrances (`animate-in`) and the utilities `scroll-fade` and `shimmer` do nothing here: their packages are
not installed. In the report, which has no Preflight, reset a button or a list yourself.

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
