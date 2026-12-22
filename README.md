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
| `krystxf/storydiff/actions/ios@v3` | SwiftUI on an iOS simulator (with the `Storydiff` Swift package) | `storydiff-ios` | [`actions/ios`](actions/ios) |
| `krystxf/storydiff/actions/android@v3` | Jetpack Compose on an Android emulator (with the Kotlin libraries) | `storydiff-android` | [`actions/android`](actions/android) |
| `krystxf/storydiff/actions/react-native@v3` | React Native Storybook on iOS and Android | `storydiff-rn` | [`actions/react-native`](actions/react-native) |

> The native actions moved to `actions/` in v3: see [Upgrading](#upgrading) for the new `uses:`
> lines.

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
comment and the run summary. It is one self-contained file (it loads only the font of its
title, from Google Fonts, and works without it): a story list next to a compare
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
| `--review` | | Wait until every change is approved or rejected in the report; exit 0 if all are approved, 1 otherwise. See [Review before you open a pull request](#review-before-you-open-a-pull-request). |
| `--port <n>` | a free port | Port of the `--review` server (127.0.0.1 only). |
| `--timeout <minutes>` | none | With `--review`: exit 1 when this long has passed. |
| `--clear-approvals` | | Forget the saved approvals of this repository and exit. |
| `--json` | | Print one JSON object with the result as the last line of stdout; everything else goes to stderr. See [For coding agents](#for-coding-agents). |
| `--no-focus` | | With `--review` on macOS, do not bring the terminal back to the front at the end. |

The base is built in a temporary git worktree, so your files are never touched. It reuses your
installed `node_modules` through symlinks; if the base commit needs different dependencies, pass
`--base-install "pnpm install --frozen-lockfile"`. Base screenshots are cached per commit, so
later runs only rebuild your working tree. Local screenshots can differ slightly from the ones
CI takes on Linux (fonts, antialiasing), so compare local runs with local runs.

### Review before you open a pull request

`--review` turns the report into a checklist you (or a coding agent) work through before you mark
a pull request as ready. Run it where you build Storybook:

```sh
npx storydiff-cli --review
```

It compares your working tree with the default branch, which is what the pull request will show,
serves the report on `127.0.0.1` (a free port, or `--port`), opens it in your browser and waits.
Decide each changed, added and removed story. A story is captured once per theme, and one decision
covers all the themes it changed in: the theme menu is there to look at each of them.

- **Approve** (key `V`) accepts the story in every theme. "Approve all" approves every story that is
  still undecided.
- **Reject** (key `R`) opens a dialog for what is wrong, once for the story. The reason is optional.
  Pressing the button again on a rejected story lets you edit the reason or withdraw the rejection,
  and pressing Approve again on an approved one withdraws the approval.
- After each decision the report moves on to the next undecided story. `N` goes to the next
  undecided story at any time.
- In the list a story reads **Approved** or **Rejected**. The counts (`3 of 7 decided: 2 approved, 1
  rejected`) are of stories.

The command ends when every story is approved (exit code **0**, it prints `All N stories
approved` and the list of approvals), or when you press **Submit review**. Submit works at any
time; if some stories are undecided, a dialog asks first and reports them as not reviewed. Rejecting
the last story does not end the review, so you can still change a decision or a reason. After a
submit with anything rejected or not reviewed the exit code is **1** and everything is printed to
stderr, each story once with the themes it changed in:

```
storydiff: review submitted: 6 of 7 stories decided (4 approved, 2 rejected, 1 not reviewed)

Rejected:
  ✗ UI/Badge › With Icon (dark, light)
      The icon is cut off on the right.
  ✗ UI/Card › Default (dark)
      (no reason given)

Not reviewed:
  ? UI/Switch › On (dark, light)

Approved:
  ✓ UI/Badge › Default (dark, light)
  …

Fix the rejected stories, then run again to finish the review: 1 story was not reviewed. Approved stories stay approved; rejected and unreviewed ones are asked again.
```

The last line follows the outcome: with only rejections it is `Fix the rejected changes and run
again. …`, with only stories not reviewed `N stories were not reviewed. Run again to finish: approved
stories stay approved.`

When the review is over, the page turns into a plain "you can close this tab" screen. On macOS the
terminal is brought back to the front (`--no-focus` or `STORYDIFF_NO_FOCUS=1` turns that off).
Ctrl+C, SIGTERM or `--timeout <minutes>` while stories are undecided also exit 1, with the same
sections. With nothing to review it prints `Nothing to review` and exits 0. It needs no terminal.

Approvals are saved in `<temp folder>/storydiff/<id of the repository>/approvals.json` (the path is
printed), one entry per theme of a story. An approval covers exactly the pixels that were approved:
run again with the same result and it passes without opening the browser (`All N stories were
already approved`); a story that looks different again in any of its themes needs a new decision,
and its row says which theme changed since you approved it. Rejections are not carried over, but the
last run's are written to `lastRejected` in that file (`key`, `title`, `name`, `theme`, `reason`,
`at`; a rejected story has an entry per theme, with the same reason) for tools to read. `npx
storydiff-cli --clear-approvals` forgets everything.

The server only answers requests for its own address and only changes decisions for requests that
carry a random token of that run, so other websites open in your browser cannot approve anything.

**Interactive stories.** Served by the CLI, the report can show the real stories instead of
static snapshots: the play button (key `L`) in the toolbar switches between the two. A live story
sits in the compare view as its snapshot does, at the snapshot's size and on its page background,
in every mode and at every zoom. The Diff, Focus and Flash highlights are off while stories are
live: they are drawn from the screenshots, and a live story can sit or render a little differently
(the report cannot measure a story from another origin), so they would not line up. The outlines
of accessibility issues need the snapshot too. The built Storybooks of your working tree and of the
base commit are each served at the root of a local port of their own, as they are when the
screenshots are taken, so files a story loads by an absolute URL (`/fonts/…`) are found; they are
other origins than the report, so story code cannot reach the review. The base build is kept next
to the cached screenshots (`.storydiff/cache/<commit>-<themes>/storybook`), which adds the size of
one Storybook build per cached commit. In CI the report is a file and its stories stay static.

### For coding agents

Run `npx storydiff-cli --review --json` and wait for it (it blocks until a person has decided). With
`--json`, stdout holds exactly one JSON object and everything else goes to stderr:

```
{
  "version": 1,
  "base": "<ref>@<sha>", "report": "<abs path>/storydiff-report.html", "reportJson": "<abs path>/report.json",
  "totals": { "changed": 5, "added": 2, "removed": 2, "unchanged": 5 },
  "changes": [ { "key", "title", "name", "theme", "status", "diffPixels", "ratio",
                 "images": { "before", "after", "diff" } } ],   // absolute paths; changed, added, removed only
  "a11y": { "stories": n, "violations": n, "new": n,
            "issues": [ { "key", "title", "name", "theme", "rule", "impact", "help", "helpUrl", "isNew", "targets": [] } ] },
  "review": { "result": "approved" | "rejected" | "incomplete" | "not-run",
              "stories": { "approved": [story ids],
                           "rejected": [ { "id", "title", "name", "themes": ["dark", "light"], "reason" } ],
                           "notReviewed": [story ids] },
              "storyCounts": { "total", "approved", "rejected", "notReviewed" },
              // the same per capture (story and theme), as before:
              "approved": [keys], "rejected": [ { "key", "title", "name", "theme", "reason" } ], "notReviewed": [keys] }
}
```

The reviewer decides stories, each in all the themes it changed in, so read `review.stories`: a
story id is the Storybook id (`ui-card--default`), and a capture's key is that id and its theme
(`ui-card--default__dark`), which is how `changes` are listed. `review.approved`, `review.rejected`
and `review.notReviewed` are the same decisions per capture, kept for tools written for 0.3.0.

`a11y` is left out with `--no-a11y`. `review.result` is `not-run` without `--review`, `approved` when
everything is approved, `rejected` when a submitted review has rejections, and `incomplete` when it
ended by a signal or timeout, or was submitted with stories not reviewed and none rejected. Exit
codes: **0** all approved (or nothing to review); **1** rejected, incomplete, or `--fail-on-changes`
with changes; other failures (a broken build, no git repository) exit 1 with a message on stderr and
no JSON.

On exit 1, read `review.stories.rejected`, fix those stories and run again: approved stories stay
approved, only the rest is asked about. Anything in `review.stories.notReviewed` means the review is
not done.

### Agent skill

The repository ships an agent skill, `skills/storydiff/SKILL.md`. It tells a coding agent to run `storydiff-cli --review --json` before a pull request is marked ready, wait for your review in the browser, and fix the components you reject.

Install it into a project, or globally:

```sh
npx degit krystxf/storydiff/skills/storydiff .claude/skills/storydiff
```

or copy `skills/storydiff` into `~/.claude/skills/`. Other agents can be pointed at the same file.

### As a git hook

The same command works in a hook, because it needs no terminal. A **pre-push** hook is usually the
better fit: every run builds Storybook and takes screenshots, so a pre-commit hook makes each
commit take at least as long as your Storybook build does. In `.git/hooks/pre-push` (and `chmod +x`
it):

```sh
#!/bin/sh
exec npx storydiff-cli --review --build-command "npm run build-storybook"
```

To gate every commit instead, use `HEAD` as the base, which compares your working tree with the
last commit (`.git/hooks/pre-commit`):

```sh
#!/bin/sh
exec npx storydiff-cli HEAD --review --build-command "npm run build-storybook"
```

With [Husky](https://typicode.github.io/husky/) put the `npx` line in `.husky/pre-push` or
`.husky/pre-commit`. A rejection makes the hook fail, so `git commit` or `git push` stops and the
reasons are printed where the agent or you can read them. Skip a hook once with `--no-verify`.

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

## Upgrading

### From v2: the native actions moved to `actions/`

From v3, the iOS, Android and React Native actions live in `actions/` of this repository, so
their addresses gain `actions/`. Change the `uses:` lines of your workflows:

| Action | v2 | v3 |
|---|---|---|
| SwiftUI | `uses: krystxf/storydiff/ios@v2` | `uses: krystxf/storydiff/actions/ios@v3` |
| Jetpack Compose | `uses: krystxf/storydiff/android@v2` | `uses: krystxf/storydiff/actions/android@v3` |
| React Native | `uses: krystxf/storydiff/react-native@v2` | `uses: krystxf/storydiff/actions/react-native@v3` |

`@v2` keeps working on the old layout: the `v2` tags stay on the commits where the actions were
at `ios/`, `android/` and `react-native/`, so existing workflows run as they did, without the
changes of v3. Inputs, statuses, artifacts and approval comments are the same in v3. The web
action (`krystxf/storydiff@…`), the Swift package's URL and the JitPack coordinates do not change;
to get v3 of the Swift package, allow 3.x in its dependency rule.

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

The repository is a [pnpm](https://pnpm.io) workspace run with [Turborepo](https://turborepo.com).
pnpm 10 or later switches by itself to the version that `packageManager` in `package.json` pins:

| Path | What |
|---|---|
| `/` (`action.yml`) | The web action. It runs the scripts of `packages/cli` from the checkout and installs only that package's dependencies. |
| `actions/ios`, `actions/android`, `actions/react-native` | The other actions: `action.yml`, the native libraries, and each platform's own `device.ts`, `capture.ts` and `capture-pr.sh` in `scripts/` (whose `package.json` only marks them as ES modules). |
| `packages/native-core` | The scripts the three native actions share: diff, the PR comment and status, image uploads, the head/base checkout and capture helpers. The actions install only its two runtime packages at run time: `pnpm --filter @storydiff/native-core test`. |
| `apps/github-pages` | The website (Astro, Tailwind CSS), published to GitHub Pages. |
| `packages/cli` | The `storydiff-cli` npm package and the web action's scripts (`src/`), its end-to-end tests (`test/`; `test/react` is a real React Storybook used as a fixture) and the report's live preview (`dev/`). |
| `packages/ui` | The design shared by the report and the website: color tokens, film grain, shapes (plain CSS and TypeScript). |

```sh
pnpm install && (cd packages/cli && pnpm exec playwright install chromium)
pnpm check          # type check, test and build everything, cached by Turborepo
pnpm test           # end-to-end: a fixture Storybook through capture, diff, the reports and the CLI
pnpm test:react     # the same scripts on a real React Storybook (packages/cli/test/react)
pnpm report:dev     # the report viewer with live reload, on the sample report (pnpm --filter @storydiff/github-pages run demo)
pnpm site:dev       # the website at http://localhost:4321/storydiff/
```

The report page is plain HTML, CSS and JavaScript in [`packages/cli/src/report/`](packages/cli/src/report),
inlined into one file by `packages/cli/src/html-report.ts`; there is no build step.

The tests in [`packages/cli/test/`](packages/cli/test) build a small fixture Storybook of
solid-color components, so the expected screenshots and pixel counts are exact on every OS.

On pull requests, the `Action self-test` workflow also runs the web action itself (`uses: ./`)
on that React Storybook and checks the comment, the status and the uploads it produced. It
needs a `STORYDIFF_ATTACHMENT_TOKEN` secret in this repository and is skipped without one.

The website's home page embeds a sample report. `pnpm site:build` makes it by running the
real scripts on `packages/cli/test/react`, so it needs Chromium too.

## Demo

See the [demo PR](https://github.com/krystxf/storydiff-demo/pull/21)
for before/after/diff comparisons and comment-based approvals.

[storydiff-demo](https://github.com/krystxf/storydiff-demo) runs all four actions: on a
Next.js app (`apps/web`), an Expo app (`apps/native`), a SwiftUI app (`apps/ios`) and a
Compose app (`apps/android`).
