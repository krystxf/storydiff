# storydiff

A reusable GitHub Action for **Chromatic-style visual regression on Storybook** — posted as a
**single, auto-updating PR comment** with before/after/diff images, gated by comment approval.
No external services; works in **private repos**.

Website, with a sample report to try: **<https://krystxf.github.io/storydiff/>**

This repository holds the whole storydiff family. They share the comment, the approval syntax
and the diffing, and each reports under its own status, so they can run side by side:

| Action | For | Status | Docs |
|---|---|---|---|
| `krystxf/storydiff@v2` | Web Storybook, screenshotted in Chromium | `storydiff` | this README |
| `krystxf/storydiff/ios@v2` | SwiftUI on an iOS simulator (with the `Storydiff` Swift package) | `storydiff-ios` | [`ios/`](ios) |
| `krystxf/storydiff/android@v2` | Jetpack Compose on an Android emulator (with the Kotlin libraries) | `storydiff-android` | [`android/`](android) |
| `krystxf/storydiff/react-native@v2` | React Native Storybook on iOS and Android | `storydiff-rn` | [`react-native/`](react-native) |

> `krystxf/storydiff-ios` and `krystxf/storydiff-rn` moved here (since v2.5.0). To migrate,
> replace `krystxf/storydiff-ios@v1` with `krystxf/storydiff/ios@v2` and
> `krystxf/storydiff-rn@v1` with `krystxf/storydiff/react-native@v2`, and add the Swift package
> from `https://github.com/krystxf/storydiff` instead of `…/storydiff-ios`. Inputs, statuses and
> approval comments are unchanged.

> Formerly `krystxf/storybook-vrt`. To migrate:
>
> 1. Replace `krystxf/storybook-vrt@…` with `krystxf/storydiff@…`.
> 2. In branch protection, require the **`storydiff`** status instead of `visual-regression`
>    (since v2.4.0).
> 3. Optionally rename your `VRT_ATTACHMENT_TOKEN` secret to `STORYDIFF_ATTACHMENT_TOKEN`. The
>    secret name only appears in your workflow, so this is cosmetic.
>
> Inputs and approval comments are unchanged. Existing report comments are rewritten in place.
> Old references keep working from the archived repo, but new releases ship here.

## Quickstart

Create a repository Actions secret named `STORYDIFF_ATTACHMENT_TOKEN` containing a user PAT or OAuth
token with push access to the repository. The built-in Actions `GITHUB_TOKEN` cannot upload
attachments. Keep this token scoped to repositories that need screenshot publishing.

Add one workflow to your repo (e.g. `.github/workflows/storydiff.yml`):

```yaml
name: Storydiff
on:
  pull_request:
    types: [opened, synchronize, reopened]
  issue_comment:
    types: [created, edited, deleted]

permissions:
  contents: read       # check out and build both commits
  actions: read        # retrieve reports for approval checks
  pull-requests: write  # upsert the sticky comment
  statuses: write       # set the blocking commit status

jobs:
  storydiff:
    if: >
      github.event_name == 'pull_request' ||
      (github.event.issue.pull_request && github.event.comment.user.type != 'Bot' &&
       contains(github.event.comment.body, 'approve changes'))
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0           # needed to build the base commit
      - uses: pnpm/action-setup@v4 # your toolchain (or setup-node alone for npm/yarn)
      - uses: actions/setup-node@v4
        with:
          node-version: 24         # >= 24 (or >= 22.18) for native TS type stripping
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: krystxf/storydiff@v2
        with:
          attachment-token: ${{ secrets.STORYDIFF_ATTACHMENT_TOKEN }}
          build-command: pnpm build-storybook
          ignore-story-names: "All Variants" # optional; comma-separated, case-insensitive
```

That's it. On each push the action screenshots every story (light + dark) for the PR and its
base branch, diffs them, and posts/updates one comment. Visual **changes block** the PR until
approved.

Each run also uploads `storydiff-report.html` as a workflow artifact, linked from the report
comment and the run summary. It is one self-contained file: a story list next to a compare
view. The list is a tree like Storybook's (folder, component, story); click a heading to collapse
or expand it (the choice is kept in your browser), and the folders in a story's title are buttons that
scroll the list to them. Each story has one row, however many themes it was captured in; pick the
theme in the select above the story (or press <kbd>T</kbd>), and <kbd>J</kbd>/<kbd>K</kbd> step between stories keeping the
theme. The header shows the result, how many pixels differ and the accessibility issues, and the
canvas takes the story's own page background. The compare view has **2 up** (key <kbd>1</kbd>, before on the left, after on the right), **1 up**
(<kbd>2</kbd>, only the new version; hold <kbd>B</kbd> to see the old one), **Swipe** (<kbd>3</kbd>)
and **Overlay** with opacity (<kbd>4</kbd>), a story opens at actual size (100%, never scaled up) and scrolls when it is larger than the pane, with
scrollbars; zoom in to 200% or 400% with <kbd>+</kbd>, or out to **Fit** (offered only for a story larger than
the pane) with <kbd>−</kbd>, and back to 100% with <kbd>0</kbd>; and a
command menu (<kbd>⌘K</kbd> / <kbd>Ctrl K</kbd>) to filter, switch views and jump to a story.

- **Diff, Focus and Flash.** Three buttons above the new version, like Chromatic's. **Diff**
  (<kbd>D</kbd>, on by default and remembered) paints the changed pixels in bright green over the
  new version. **Focus** (<kbd>X</kbd>, crosshair) dims everything except the areas that changed.
  **Flash** (<kbd>S</kbd>, lightning) alternates the highlight between green and purple, about five
  times a second (once a second with reduced motion), and turns Diff on. They apply to changed
  stories in every view.
- **Viewed marks.** Press <kbd>V</kbd> to mark a capture (a story in one theme) as viewed and <kbd>N</kbd> for the next one
  you have not. A row counts as viewed when every theme that changed is. The marks are a private note: they are kept in your browser's storage, sent
  nowhere, and approve nothing. A mark ends when the story changes again.
- **Rendered stories.** Every story, unchanged ones included, is shown as the real component: a
  static snapshot of its DOM and CSS (fonts and images inlined), crisp at any zoom, with
  selectable text and `:hover` styles. No JavaScript runs in it. The screenshots and the pixel
  diff are still what is checked and approved; the Diff button shows that diff over the new version.
- **Size.** The screenshots are embedded as lossless WebP, about half the size of the PNGs with
  the same pixels. This uses the optional `sharp` package; without it the report keeps PNG.

## Local preview

See the same diff before you push. The CLI builds Storybook for your working tree (uncommitted
changes included) and for the commit your branch started from, then opens an HTML report.
Nothing is uploaded or posted.

```sh
cd ~/code/my-app                 # wherever you build Storybook
npx storydiff-cli                # compare with the default branch
npx storydiff-cli develop        # or with another branch, tag or commit
npx storydiff-cli --build-command "pnpm build-storybook"
```

Your working tree is compared with the commit it forked from that branch, like a pull request.
The first run downloads Chromium. Add `.storydiff/` to your `.gitignore`.

The package is [`storydiff-cli`](https://www.npmjs.com/package/storydiff-cli) on npm; installed
(`npm i -D storydiff-cli`), the command is `storydiff`.

| Option | Default | Description |
|---|---|---|
| `[branch]` or `--base <ref>` | the default branch | Branch, tag or commit to compare against. |
| `--build-command <cmd>` | `npx storybook build` | Builds Storybook into the static dir. |
| `--static-dir <dir>` | `storybook-static` | Build output directory. |
| `--themes <list>` | `light,dark` | Themes to capture. |
| `--ignore-story-names <list>` | `All Variants` | Story-name substrings to skip. |
| `--min-diff-pixels <n>` | `20` | Ignore diffs smaller than this. |
| `--threshold <0-1>` | `0.1` | Per-pixel color sensitivity. |
| `--out <dir>` | `.storydiff` | Work and output directory. |
| `--base-install <cmd>` | — | Install dependencies in the base checkout instead of reusing your `node_modules`. |
| `--no-cache` | | Rebuild the base screenshots even if that commit was captured before. |
| `--no-open` | | Do not open the report in the browser. |
| `--fail-on-changes` | | Exit with code 1 when stories changed. |

The base is built in a temporary git worktree, so your files are never touched. It reuses your
installed `node_modules` through symlinks; if the base commit needs different dependencies, pass
`--base-install "pnpm install --frozen-lockfile"`. Base screenshots are cached per commit, so
later runs only rebuild your working tree. Local screenshots can differ slightly from the ones
CI takes on Linux (fonts, antialiasing), so compare local runs with local runs.

## Approving / revoking

Comment on the PR (owner/member/collaborator only), one line per item:

```
approve changes UI/Button            # every variant of the component
approve changes UI/Button › Default  # a single story
```

Deleting (or editing out) an approval comment **revokes** it. Added/removed stories never block.

## Accessibility

Every story is also checked with [axe-core](https://github.com/dequelabs/axe-core), through `@axe-core/playwright`, with the same defaults as Storybook's a11y addon: the story's body without Storybook's own chrome, the `region` rule off (a component rarely has landmarks), and both violations and "needs review" results.

The HTML report shows the issues: a count on each story's row, an Accessibility panel (press `A`) that lists the rules with their elements, and a highlight of the element in the rendered story when you point at one. Issues that the base branch did not have are marked **New**. The pull request comment gets one line with the totals.

It is informational only: accessibility never changes the check's result. Automated checks catch only some issues. To skip it, set the `a11y` input to `false` (action) or pass `--no-a11y` (CLI).

## Inputs

| Input | Default | Description |
|---|---|---|
| `build-command` | `npx storybook build` | Builds Storybook into `static-dir` (run for head and base). |
| `static-dir` | `storybook-static` | Build output directory. |
| `themes` | `light,dark` | Comma-separated Storybook themes (`globals=theme:<name>`). |
| `min-diff-pixels` | `20` | Ignore diffs smaller than this many pixels. |
| `pixelmatch-threshold` | `0.1` | Per-pixel color sensitivity (0–1). |
| `ignore-story-names` | `All Variants` | Comma-separated, case-insensitive story-name substrings to skip. |
| `a11y` | `true` | Run accessibility checks on every story (see [Accessibility](#accessibility)). Set `false` to turn off. |
| `attachment-token` | required | User PAT or OAuth token with repository push access for image uploads. |
| `github-token` | `${{ github.token }}` | Token with `pull-requests`/`statuses` write, `actions` read. |

## Requirements & notes

- **Node ≥ 24** (or ≥ 22.18) in the caller — the action runs TypeScript scripts via Node's
  native type stripping.
- **`fetch-depth: 0`** in `actions/checkout` so the base commit can be built.
- The `issue_comment` trigger runs from your repo's **default branch**, so this workflow must be
  on `main` before approvals take effect.
- To make the gate *hard-block* merges, add the **`storydiff`** status as a required check
  in branch protection (needs GitHub Pro or a public repo for private repositories).
- While the job runs, the `storydiff` status is pending and shows progress, such as
  `Uploading images: batch 2/6`. If the job fails or is cancelled, the status becomes `error`.
- Create a `STORYDIFF_ATTACHMENT_TOKEN` repository secret containing a user PAT with repository push access.
  GitHub App installation tokens, including Actions `GITHUB_TOKEN`, cannot upload attachments.
  The separate `github-token` input still defaults to the normal workflow token for comments and statuses.
- GitHub CLI ≥ 2.99 with `gh pr comment --attach` support is required. The publisher batches uploads
  at 50 images per command and rejects images over 10 MiB.
- Temporary upload comments are deleted only after the sticky report embeds their hosted image URLs.
- Approval checks read an Actions report artifact for the exact PR head SHA. Reports follow the
  repository's artifact retention policy; after expiry, rerun storydiff before approving.
- Fork PR workflows normally lack the secrets and write permissions required to publish reports.

## Development

The repository is an npm workspace run with [Turborepo](https://turborepo.com):

| Path | What |
|---|---|
| `/` (`action.yml`, `scripts/`) | The web action and the `storydiff-cli` npm package. |
| `ios/`, `android/`, `react-native/` | The other actions: `action.yml`, the native libraries, and each platform's own `device.mts`, `capture.mts` and `capture-pr.sh` in `scripts/`. |
| `packages/native-core` | The scripts the three native actions share: diff, the PR comment and status, image uploads, the head/base checkout and capture helpers. The actions install it from its own small lockfile at run time, so it is not a workspace member: `npm ci --prefix packages/native-core && npm test --prefix packages/native-core`. |
| `apps/github-pages` | The website (Astro, Tailwind CSS), published to GitHub Pages. |
| `packages/ui` | The design shared by the report and the website: color tokens, film grain, shapes (plain CSS and JS). |
| `test/` | End-to-end tests; `test/react` is a real React Storybook used as a fixture. |

```sh
npm ci && npx playwright install chromium
npm run check       # type check, test and build everything, cached by Turborepo
npm test            # end-to-end: a fixture Storybook through capture, diff, the reports and the CLI
(cd test/react && npm ci) && npm run test:react   # the same scripts on a real React Storybook
npm run site:dev    # the website at http://localhost:4321/storydiff/
```

The report page is plain HTML, CSS and JavaScript in [`scripts/report/`](scripts/report), inlined
into one file by `scripts/html-report.mts`; there is no build step.

The tests in [`test/`](test) build a small fixture Storybook of solid-color components, so the
expected screenshots and pixel counts are exact on every OS.

On pull requests, the `Action self-test` workflow also runs the web action itself (`uses: ./`)
on that React Storybook and checks the comment, the status and the uploads it produced. It
needs a `STORYDIFF_ATTACHMENT_TOKEN` secret in this repository and is skipped without one.

The website's home page embeds a sample report. `npm run site:build` makes it by running the
real scripts on `test/react`, so it needs Chromium too.

## Demo

See the [demo PR](https://github.com/krystxf/storydiff-demo/pull/21)
for before/after/diff comparisons and comment-based approvals.

[storydiff-demo](https://github.com/krystxf/storydiff-demo) runs all four actions: on a
Next.js app (`apps/web`), an Expo app (`apps/native`), a SwiftUI app (`apps/ios`) and a
Compose app (`apps/android`).
