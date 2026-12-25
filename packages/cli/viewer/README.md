# Report viewer

The report viewer: what a Storydiff HTML report shows, opened from disk, from a CI artifact, from
`storydiff --review` (Approve and Reject), or embedded on the website. A React 19 and TypeScript
app with Tailwind CSS 4 (themed from `packages/ui/tailwind.css`). Its buttons, dialogs, menus and
icons are the shared components of `packages/ui/react`: shadcn/ui's (Radix, cmdk), restyled to the
report's own look.

## Build

```sh
pnpm --filter storydiff-cli run build:viewer
```

Vite builds `src/app/main.tsx` into `packages/cli/viewer-dist/`: `viewer.js` (one script, no chunks),
`viewer.css` and `report.html` (the page, from `report.html` here). `packages/cli/src/report-page.ts`
fills the page with them and the report's data, so a report stays one file with nothing to load but
the wordmark font. The output has no hashes or timestamps, and it is not in git: `pnpm test` and
`pnpm check` build it first, the npm package is published with a fresh build, and the GitHub Action,
which runs the CLI from source, builds it on the runner.

The build also writes `THIRD-PARTY-NOTICES.txt` next to them: the licence of each package bundled in
the script or the stylesheet (React, Radix, cmdk, Tailwind CSS and the rest), which `viewer.js`
points to in its first line. The CLI's build copies the folder whole, so the npm package ships it.

The report's data types are `packages/cli/src/report-data.ts`, shared with the CLI that writes them.
The review of the pull request is a second element of the page, `review-data`, which the action can
replace in a finished report (`packages/cli/src/review-slot.ts`). A newer action than the viewer can
write it, so `src/lib/reviewData.ts` parses it with an Effect schema, checked against the type in
`packages/cli/src/review-data.ts`.

## Dev loop

```sh
pnpm report:dev                                   # the website's sample report
pnpm report:dev --from path/to/storydiff-report.html
pnpm report:dev --review                          # as a review, with a review server in-process
pnpm report:dev --review-url http://127.0.0.1:PORT/   # the review a storydiff --review is running
pnpm report:dev --port 5300
```

Vite's dev server with hot reload, on the data of a real report (the sample is made by
`pnpm exec turbo run demo`).

- `--review` starts the CLI's own review server (`packages/cli/src/review/server.ts`) on the report's
  stories, with its decisions in a temporary file, and proxies `/api` to it: Approve, Reject, the
  dialogs, Submit and the end screen all work, with nothing captured.
- `--review-url` takes the page of a running `storydiff --review` (the URL it opened in the browser):
  its data, its token, its live Storybooks, and proxies `/api` to it, so the decisions reach that
  command. Live frames load from that command's Storybook servers as in the real page.

## Structure

```
src/
  app/            the page: App, the keyboard shortcuts' handler, the entry, the stylesheet (styles.css loads
                  a file for each part of the page from styles/, in the order of the cascade)
  components/     shared by the features: the tooltip that names a button's shortcut
  features/
    storyList/    the sidebar: wordmark, tally filters, search, progress, the story tree
    storyHeader/  the title with its crumbs, the facts, Viewed or Approve and Reject, the pager
    toolbar/      compare modes, theme select, diff layers, zoom, view switches
    stage/        the panes, the layers and frames, zoom and scroll, the foot under the stage
    a11y/         the accessibility panel and the outlines in the frames
    review/       who keeps the decisions (api/: the CLI's server, or the page of a pull request's
                  report), the reject, submit and comment dialogs, the end screen
    discussion/   what was said on the pull request, and the reviewers: in the sidebar (the first above the
                  story where the sidebar is hidden or has no room)
    commandMenu/  the ⌘K menu and its commands
    shortcuts/    the sheet ? opens
  hooks/          useViewer (the store, by selector), useMediaQuery
  lib/            the model of the report's data, formatting, storage, zoom maths, the stage's elements, the
                  shortcut registry
  stores/         the page's state, in zustand (viewer.ts), and the files that read and change it by job: opening a
                  report, moving between stories, the folders, the view switches, the menus, the review; the a11y
                  focus; the color of the page (seed.ts); the stage's view (viewport.ts)
```

Every keyboard shortcut is defined once, in `src/lib/shortcuts.ts`: the key handler, the tooltips'
key chips, the command menu's hints and the `?` sheet read it. Unit tests (`pnpm --filter
storydiff-cli run test:viewer`) cover the registry, the tree, the zoom maths, the selector handling and the
command search; the browser tests are in `packages/cli/__tests__`.
