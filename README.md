# storydiff

A reusable GitHub Action for **Chromatic-style visual regression on Storybook** — posted as a
**single, auto-updating PR comment** that shows what changed, gated by review.
No external services; works in **private repos**.

Website, with a sample report to try: **<https://krystxf.github.io/storydiff/>**

This repository holds the whole storydiff family. Each action reports under its own status, so
they can run side by side:

| Action                              | For                                                                | Status              | Docs                                           |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------- | ---------------------------------------------- |
| `krystxf/storydiff@v2`              | Web Storybook, screenshotted in Chromium                           | `storydiff`         | this README                                    |
| `krystxf/storydiff/ios@v2`          | SwiftUI on an iOS simulator (with the `Storydiff` Swift package)   | `storydiff-ios`     | [`actions/ios`](actions/ios)                   |
| `krystxf/storydiff/android@v2`      | Jetpack Compose on an Android emulator (with the Kotlin libraries) | `storydiff-android` | [`actions/android`](actions/android)           |
| `krystxf/storydiff/react-native@v2` | React Native Storybook on iOS and Android                          | `storydiff-rn`      | [`actions/react-native`](actions/react-native) |

> **On main, coming in v3.** This mark is on what is only on `main` so far: `@v2` is the newest
> release. To try it before the release, use `@main` in place of `@v2` (for a native action, also
> `actions/ios` in place of `ios`, and so on). `main` changes with every merge, so in a workflow
> you rely on, pin a commit instead (`krystxf/storydiff@<commit SHA>`).

From v3 the native actions live in `actions/` of this repository (`krystxf/storydiff/actions/ios`
and so on): see [Upgrading](#upgrading).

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
>
> Inputs and approval comments are unchanged. Existing report comments are rewritten in place.
> Old references keep working from the archived repo, but new releases ship here.

## Quickstart

> **On main, coming in v3.** This workflow is for `main`: [the README of
> v2](https://github.com/krystxf/storydiff/tree/v2#quickstart) has the one for `@v2`, which also needs a
> token for the screenshots in its comment.

Add one workflow to your repo (e.g. `.github/workflows/storydiff.yml`):

```yaml
name: Storydiff
on:
  pull_request:
    types: [opened, synchronize, reopened]
  issue_comment:
    types: [created, edited, deleted]

permissions: {} # none by default: the job lists what it needs

concurrency:
  # One run at a time per pull request. A run that joins the group cancels the one waiting in it, so
  # only commits and the reviews of people who belong to the repository join it. Any other comment gets
  # a group of its own.
  group: >-
    storydiff-${{ (github.event_name == 'pull_request' ||
    (github.event.comment.user.type != 'Bot' &&
    contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
    (contains(github.event.comment.body, 'storydiff-review:') ||
    contains(github.event.changes.body.from, 'storydiff-review:')))) &&
    (github.event.pull_request.number || github.event.issue.number) || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  storydiff:
    # changes.body.from is a comment's text before an edit, so editing a review out re-checks too.
    if: >
      github.event_name == 'pull_request' ||
      (github.event.issue.pull_request && github.event.comment.user.type != 'Bot' &&
       (contains(github.event.comment.body, 'storydiff-review:') ||
        contains(github.event.changes.body.from, 'storydiff-review:')))
    runs-on: ubuntu-latest
    permissions:
      contents: read       # check out and build both commits, read CODEOWNERS
      actions: read        # retrieve the report that a review is about
      pull-requests: write # upsert the sticky comment
      statuses: write      # set the blocking commit status
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0              # needed to build the base commit
          persist-credentials: false  # nothing pushes: keep the token out of .git/config
      - uses: pnpm/action-setup@v4 # your toolchain (or setup-node alone for npm/yarn)
      - uses: actions/setup-node@v7
        with:
          node-version: 24         # >= 24 (or >= 22.19) for native TS type stripping
          cache: pnpm
      - run: pnpm install --frozen-lockfile
        if: github.event_name == 'pull_request' # a review needs nothing of yours
      - uses: krystxf/storydiff@main
        with:
          args: >- # see Inputs
            --build-command "pnpm build-storybook"
            --base-install "pnpm install --frozen-lockfile"
```

That's it. On each push the action screenshots every story (light + dark) for the PR and its
base branch, diffs them, and posts/updates one comment. Visual **changes block** the PR until
approved.

For an app, see [iOS, Android and React Native](#ios-android-and-react-native). A pull request has one
report, one comment and one `storydiff` status: a second job with this action would replace those of the
first. For a Storybook and an app, or several of them, let the jobs
[share one report](#several-jobs-one-report).

> **On main, coming in v3.** The HTML report below and the [accessibility checks](#accessibility)
> are in the action on `main`, not in `@v2`: there, the comment and the status
> are the whole result. To try them now, use `krystxf/storydiff@main` (pin a commit SHA rather than
> `@main` in a workflow you rely on). The [CLI](#local-preview) makes the same report on your
> machine today.

When something changed, the run also uploads `storydiff-report.html` as a workflow artifact, linked
from the report comment and the run summary. It is one self-contained file: a story list next to a compare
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
  the same pixels. This uses the optional `sharp` package; without it the report keeps PNG. A local
  run also saves them as WebP files next to the report.

## iOS, Android and React Native

> **On main, coming in v3.** In `@v2`, each of these platforms has an action of its own, listed at the top.

The same action takes the screenshots of an app's stories on a simulator or an emulator, for the pull
request and its base in one job. Set the app up as for the CLI
([React Native](#react-native-stories), [iOS and Android](#ios-and-android-apps)), and take the workflow of
the [Quickstart](#quickstart) with another runner and other inputs.

**React Native**, on an iPhone simulator. With `runs-on: ubuntu-latest` it is an Android emulator:

```yaml
runs-on: ${{ github.event_name == 'pull_request' && 'macos-15-intel' || 'ubuntu-latest' }} # a review needs no Mac
timeout-minutes: 90
steps: # checkout, pnpm, Node.js and pnpm install as in the Quickstart, then:
  - uses: krystxf/storydiff@main
    with:
      platform: react-native
      working-directory: apps/native # the folder with .rnstorybook
      args: --base-install "pnpm install --frozen-lockfile"
```

**iOS** (SwiftUI). It needs no pnpm:

```yaml
runs-on: ${{ github.event_name == 'pull_request' && 'xcode-27' || 'ubuntu-latest' }}
timeout-minutes: 90
steps: # checkout and Node.js as in the Quickstart, without `cache: pnpm`, then:
  - uses: krystxf/storydiff@main
    with:
      platform: ios
      working-directory: apps/ios # the folder with the .xcodeproj or .xcworkspace
      args: --test MyAppTests/StorydiffTests --device "iPhone 17"
```

**Android** (Jetpack Compose):

```yaml
runs-on: ubuntu-latest
timeout-minutes: 60
steps: # checkout and Node.js as in the Quickstart, without `cache: pnpm`, then:
  - uses: actions/setup-java@v6
    with: { distribution: temurin, java-version: 17 }
  - uses: krystxf/storydiff@main
    with:
      platform: android
      working-directory: apps/android # the folder with gradlew
      args: --test com.example.StorydiffTest
```

- **What git does not have** is missing in both checkouts: `Pods`, a project that XcodeGen or Tuist makes,
  `google-services.json`. Make it for the pull request in a step before the action, with
  `if: github.event_name == 'pull_request'` (a review needs none of it), and for the base with
  `--base-install`, which runs only there, in the working directory: `--base-install "pod install"`.
- **The version of Xcode** decides that of iOS. Choose another one with `DEVELOPER_DIR` in `env` of the job, such
  as `/Applications/Xcode_27.2.app/Contents/Developer`.
- **The emulator** is a Pixel 7 with Android 15 (API level 35). The Linux runner needs KVM, as GitHub's have.
- **More arguments for the build** go into `env` of the step: `STORYDIFF_XCODEBUILD_ARGS` and
  `STORYDIFF_GRADLE_ARGS`.
- **When the capture fails**, the run has its logs as an artifact, `storydiff-logs-…`.

### Several jobs, one report

Take the screenshots of each platform in a job of its own (`mode: capture`), and let one job after them
make the report, the comment and the status (`mode: report`). This is the workflow of the
[Quickstart](#quickstart) with these jobs instead, for a web Storybook, and a React Native app on both
systems:

```yaml
jobs:
  capture:
    if: github.event_name == 'pull_request' # a review needs only the job below
    strategy:
      fail-fast: false # when one platform fails, the others go on
      matrix:
        include:
          - platform: web
            runner: ubuntu-latest
            folder: apps/web
            args: --build-command "pnpm build-storybook"
          - platform: react-native # on an iPhone simulator
            runner: macos-15-intel
            folder: apps/native
          - platform: react-native # on an Android emulator
            runner: ubuntu-latest
            folder: apps/native
    name: ${{ matrix.platform }} on ${{ matrix.runner }}
    runs-on: ${{ matrix.runner }}
    timeout-minutes: 90
    permissions:
      contents: read # and no more: this job runs the code of the pull request
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - uses: krystxf/storydiff@main
        with:
          mode: capture
          platform: ${{ matrix.platform }}
          working-directory: ${{ matrix.folder }}
          args: --base-install "pnpm install --frozen-lockfile" ${{ matrix.args }}

  storydiff:
    needs: [capture] # every job with `mode: capture`, and the jobs that those need
    # The condition of the Quickstart, after a capture job that failed or was skipped too.
    if: >
      !cancelled() && (github.event_name == 'pull_request' ||
      (github.event.issue.pull_request && github.event.comment.user.type != 'Bot' &&
       (contains(github.event.comment.body, 'storydiff-review:') ||
        contains(github.event.changes.body.from, 'storydiff-review:'))))
    runs-on: ubuntu-latest
    permissions: # as in the Quickstart
      contents: read
      actions: read
      pull-requests: write
      statuses: write
    steps: # no checkout: it needs nothing of yours
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: krystxf/storydiff@main
        with:
          mode: report
          needs: ${{ toJSON(needs) }} # how the capture jobs ended
```

- **A SwiftUI or a Compose app** is one more job with the steps above, `mode: capture` and the same `if` and
  `permissions`. Add its name to `needs` of the last job.
- **In the report**, the stories of each platform are in a folder with its name, such as `react-native`.
- **Two Storybooks** are two rows of the matrix. When both have a story with the same id, there is no report
  until one of them has a [`titlePrefix`](https://storybook.js.org/docs/configure#with-a-configuration-object).
- **`needs` of the last job** names every capture job, and none of those has `continue-on-error`. The last job
  cannot see a job that is missing there, or a failure that `continue-on-error` hides: stories would be missing
  while the status is green.
- **A reusable workflow** with capture jobs is called once, with a matrix in it. Two calls leave parts with the
  same name, and that is an error.
- **When a capture job is skipped**, for example by an `if` that looks at the changed files, its stories are
  not in the report and the status can still be green, so `storydiff` can be a required check. When all of
  them are skipped, the report is empty and the status green. A job that looks at the changed files belongs
  in `needs` of the last job too: when it fails, GitHub skips the capture jobs, and that must not be green.
- **When a capture job fails**, the status is `error` and there is no report. _Re-run failed jobs_ is enough:
  the screenshots of the other jobs are kept for 30 days. If your repository deletes artifacts sooner,
  re-run all jobs after that time, or the report can miss a platform. After _Re-run all jobs_ the old status
  stays until the last job starts.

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
The first run downloads Chromium. Nothing has to be added to your `.gitignore`: the `.storydiff` folders
that storydiff makes ignore themselves.

The package is [`storydiff-cli`](https://www.npmjs.com/package/storydiff-cli) on npm; installed
(`npm i -D storydiff-cli`), the command is `storydiff`. It needs Node 22.19 or newer.

| Option                        | Default               | Description                                                                                                                                                                                  |
| ----------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[branch]` or `--base <ref>`  | the default branch    | Branch, tag or commit to compare against.                                                                                                                                                    |
| `--build-command <cmd>`       | `npx storybook build` | Builds Storybook into the static dir.                                                                                                                                                        |
| `--static-dir <dir>`          | `storybook-static`    | Build output directory.                                                                                                                                                                      |
| `--themes <list>`             | `light,dark`          | Themes to capture.                                                                                                                                                                           |
| `--ignore-story-names <list>` | `All Variants`        | Story-name substrings to skip.                                                                                                                                                               |
| `--min-diff-pixels <n>`       | `20`                  | Ignore diffs smaller than this: a whole number, 0 or more.                                                                                                                                   |
| `--threshold <0-1>`           | `0.03`                | How different a pixel's color must be, from 0 to 1, lower is stricter (see below). Like `--min-diff-pixels`, another value is an error before anything is built.                             |
| `--out <dir>`                 | `.storydiff`          | Work and output directory. The cache of base screenshots is not in it (see below).                                                                                                           |
| `--base-install <cmd>`        | —                     | Install dependencies in the base checkout instead of reusing your `node_modules`.                                                                                                            |
| `--no-a11y`                   |                       | Skip the accessibility checks: axe-core on the web, the `storydiffA11y` decorator's checks for React Native. See [Accessibility](#accessibility).                                            |
| `--no-unchanged-screenshots`  |                       | On a device: leave the screenshots of unchanged stories out of the report. See [React Native stories](#react-native-stories).                                                                |
| `--no-cache`                  |                       | Rebuild the base screenshots even if that commit was captured before.                                                                                                                        |
| `--cache-limit <MB>`          | `1000`                | Size of the base screenshots that are kept, for all worktrees together. The least recently used go first; those of the current run always stay.                                              |
| `--clear-cache`               |                       | Remove the base screenshots that are kept, say how much that freed, and exit.                                                                                                                |
| `--no-open`                   |                       | Do not open the report in the browser.                                                                                                                                                       |
| `--no-html`                   |                       | Write `report.json`, the PNG screenshots and the snapshots, without the HTML report. Not with `--review`; `--json` then has no `report`.                                                     |
| `--fail-on-changes`           |                       | Exit with code 1 when a story changed, was added or removed, or could not be captured. Not with `--review`, whose exit code says if they were approved.                                      |
| `--review`                    |                       | Wait until every change is approved or rejected in the report; exit 0 if all are approved, 1 otherwise. See [Review before you open a pull request](#review-before-you-open-a-pull-request). |
| `--port <n>`                  | a free port           | Port of the `--review` server (127.0.0.1 only). Leave it out in a hook: two worktrees can run at the same time.                                                                              |
| `--timeout <minutes>`         | `0`                   | With `--review`: exit 1 when this long has passed. `0` is no limit.                                                                                                                          |
| `--clear-approvals`           |                       | Forget the saved approvals of this checkout and exit.                                                                                                                                        |
| `--version`                   |                       | Print the version and exit.                                                                                                                                                                  |
| `--json`                      |                       | Print one JSON object with the result as the last line of stdout; everything else goes to stderr. See [For coding agents](#for-coding-agents).                                               |
| `--no-focus`                  |                       | With `--review` on macOS, do not bring the terminal back to the front at the end.                                                                                                            |
| `--platform <name>`           | detected              | `web`, `react-native`, `ios` or `android`. See [React Native stories](#react-native-stories) and [iOS and Android apps](#ios-and-android-apps).                                              |

The base is built in a temporary git worktree, so your files are never touched. It reuses your
installed `node_modules` through symlinks, so what an upgraded dependency changes is on both sides
and does not show: storydiff warns when your lockfile is not the one of the base commit. In a
workspace monorepo, the repository's own packages come from the base commit, not from your working
tree. Pass `--base-install` when the base needs other dependencies, or when it uses a workspace
package whose build output is not committed (a warning names it):
`--base-install "pnpm install --frozen-lockfile && pnpm -r build"`.

The base also gets a copy of your `.env` files (`.env`, `.env.local`, …) that git ignores, from the
folder you run in and those above it, except where the base commit has a file of its own. The copy is
removed with the worktree.

The build and `--base-install` commands get no keyboard input. A question they ask gets no answer,
and `npx` installs a missing package without asking.

Base screenshots are kept, so later runs only rebuild your working tree. They
are used again as long as everything that decides them is the same: the commit, the folder you run
in, `--build-command`, `--static-dir`, `--themes`, `--ignore-story-names`, `--no-a11y`,
`--base-install`, your installed dependencies (without `--base-install`), the variables `NODE_ENV` and
`STORYBOOK_*`, the `.env` files that the base gets, which git submodules are empty in your checkout, and
the versions of storydiff and Playwright. A base with a story that throws, with a screenshot that could not
be taken, or without a submodule that git could not get, is not kept.

What storydiff does not notice, in any worktree: other environment variables that your build reads,
`.env` files in other folders, a package in `node_modules` that changed while your lockfile and what the
package manager wrote down about the install did not (one you linked or edited by hand, or any install
with Bun, which writes nothing down there), another version of Node, other fonts, and files outside the
repository. Pass `--no-cache` after such a change: it takes the base screenshots again and keeps the new
ones.

They are in `.storydiff/cache` in the root of the repository's main checkout. All its git worktrees
share that one cache, so a new worktree starts with what the others captured, and when two need the
same base at the same time, one takes the screenshots and the other waits for them. In a monorepo the
cache is in the root too, and keeps the Storybooks apart. `--out` does not move it. Only where there is
no main checkout that git can name (a bare repository, or one made with `--separate-git-dir`) does each
worktree have a cache of its own.

storydiff removes only what it made itself from the cache, and names the folders and links it leaves
there. Screenshots of storydiff 0.7 and older are among them: they are not used and do not count for
`--cache-limit`, so delete them by hand. When `.storydiff` or `.storydiff/cache` is a symbolic link,
storydiff stops: it could lead to a folder of yours.

A CI job that saves the cache between runs saves `.storydiff/cache` in the root of the repository. It has
to change its path if it saved `apps/web/.storydiff/cache`, or the `cache/` of an `--out` folder: nothing
reads those any more, and you can delete them. (The GitHub Actions of this repository use no cache.)

Local screenshots can differ slightly from the ones
CI takes on Linux (fonts, antialiasing), so compare local runs with local runs.

`--threshold` is stricter than the `0.1` of pixelmatch, which compares the pixels: both sides come from
the same browser on the same machine, so unchanged stories match exactly. At `0.1` a white box that turns
`#e5e5e5` counts as unchanged, and so do the corners of a button with a light border.

When the base commit does not have this folder, or has no Storybook in it yet, there is nothing to
compare with: storydiff says so and shows every story as added.

A screenshot is Storybook's root element together with what the story draws outside it: a dialog
portalled to the body, a positioned child, content wider than the page (up to 6400 px). Shadows and
outlines that reach out of it are cut off, and a `clip-path` other than `inset()` and `polygon()` counts
as its whole box. A story that throws, or that does not load, is listed as
not captured with the reason, in the terminal and in the report, and is neither changed nor unchanged.
In a web Storybook, one that throws only on the base is changed: Storybook's error screen is its picture before.
storydiff waits up to 15 seconds for a story to render, its play function included, then up to 30 seconds
for what it loads, and up to 15 more when it has not rendered by then. One that is still not ready is
captured as it is, with a warning that says why. A story that only polls is not waited for that long.

In a web screenshot, here and in the action, `Date` starts at 1 January 2030, 12:00 UTC, when a story opens, the
time zone is UTC, and `Math.random()` gives the same numbers each time, so a story that shows any of them
does not change by itself. The clock runs on from there: a story that shows seconds can still differ. Not changed, so with the
real date: `Intl.DateTimeFormat().format()` without a date, and `Temporal.Now`.

storydiff keeps the output of a run in the `--out` folder, `.storydiff` in the folder you run it in, so
each worktree has a report of its own: `out/` (the report), `head/`, and `base/` after a run on a device.
Every run replaces them. `DerivedData/` has the build of an iOS app, which stays. `reviews/` has the reports of `--review`. A
`.gitignore` in the folder has git ignore it, unless `--out` names a folder that was there before.
storydiff only ever empties folders it made itself. When `--out` names a folder that has a `head/` or
`out/` of yours (`--out .` in a Next.js app, say), or one inside the cache, it stops before the build.

### React Native stories

In an Expo app with [React Native Storybook](https://storybookjs.github.io/react-native/docs/intro/)
the same command captures the stories on an iPhone simulator or an Android emulator instead of in
Chromium:

```sh
cd ~/code/my-app/apps/native     # the Expo app: the folder with .rnstorybook
npx storydiff-cli                # on the iPhone 18 Pro Max simulator
npx storydiff-cli --device "iPhone 17"
npx storydiff-cli --device Pixel_9_API_36   # on an Android virtual device
npx storydiff-cli --device "iPhone 17,iPhone 16,Pixel_9_API_36"   # on several, in one report
npx storydiff-cli --review --json
```

The rest is as for web: the same branch argument, base checkout, cache, report, `--review`,
`--json` and approvals. It needs a device (macOS with Xcode and an iPhone simulator, or the
Android SDK with its Emulator and a virtual device), an app that runs in
Expo Go with Metro wrapped in `withStorybook`, and the app's dependencies installed (the same
requirements as the [React Native action](actions/react-native/README.md), whose capture script it runs).

| Option                  | Default                                        | Description                                                                                                                                                                                                                                                                     |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--platform <name>`     | detected                                       | `web` or `react-native`. A `.rnstorybook` folder or the `@storybook/react-native` package means React Native. A project that also has a web Storybook (`.storybook`) runs web, and says so: pass `--platform react-native`.                                                     |
| `--device <name\|id>`   | `iPhone 18 Pro Max`                            | An iPhone simulator, by its exact name or UDID, an Android virtual device, by its name (as `emulator -list-avds` prints it) or by the adb serial of a running one, or an Android phone, by its adb serial. Several with commas between them. See [Which device](#which-device). |
| `--os <version>`        | the newest                                     | The iOS version, when the iPhone exists with several (`26.5`, or `26`). Not for Android: a virtual device has one version.                                                                                                                                                      |
| `--config-path <dir>`   | `.rnstorybook`                                 | The Storybook config folder, relative to the app.                                                                                                                                                                                                                               |
| `--start-command <cmd>` | `npx expo start --localhost --no-dev --minify` | Starts Metro. It must not open the app (no `--ios`): storydiff opens it on the device it chose.                                                                                                                                                                                 |
| `--ws-port <n>`         | a free port                                    | Port of the Storybook channel server. Metro always gets a free port.                                                                                                                                                                                                            |

#### Which device

The name says whether it is an iPhone or an Android device. If both have the same name, the iPhone is
used; the serial (`emulator-5554`) then names the Android one.

- **Without `--device`** it is the iPhone 18 Pro Max on macOS. When that is not installed, it is the
  newest Pro Max, else the newest iPhone, and a warning says which. On Linux and Windows, which have no
  iPhone simulators, it is the Android emulator that runs, else the first virtual device.
- **A device you name must exist.** The error lists the iPhones and the Android virtual devices you
  have. storydiff never creates, wipes or deletes one.
- **Several devices** (`--device "iPhone 17,Pixel_9_API_36"`) are captured one after the other, so each adds
  its time, and one that cannot be used stops the run when its turn comes. The base is checked out once,
  and its screenshots are cached for each device. The report has one row per story, with a device switch
  next to the theme switch (or press <kbd>P</kbd>), and one decision covers the story on all of them.
  `--os` is not for a list with an Android device: name the iPhone by its UDID there.
- **An Android phone** is used only when you name it, by the serial that `adb devices` prints:
  `--device R58M123`. See [On an Android phone](#on-an-android-phone). An iPhone cannot be used.
- **The Android SDK** is the one in `ANDROID_HOME` or `ANDROID_SDK_ROOT`, else the one where Android
  Studio puts it (`~/Library/Android/sdk`, `~/Android/Sdk`, `%LOCALAPPDATA%\Android\Sdk`).

How a run goes (what is different on Android is [below](#on-an-android-emulator)):

1. The simulator is booted if it is not running, and its status bar is pinned (9:41, full battery
   and signal). Expo Go for the app's Expo SDK is installed on it if it is missing, from Expo CLI's
   download cache when it is there (otherwise about 160 MB are downloaded once).
2. Metro starts in your working tree with `STORYBOOK_ENABLED=true`, Expo Go opens the bundle, and
   every story is selected through Storybook's channel server and screenshotted once two frames
   match, in each appearance (`--themes`, `light` and `dark` only).
3. The same happens for the base commit in a temporary git worktree, with your `node_modules`
   symlinked in (`--base-install` when the base needs other dependencies). The base screenshots
   are cached per commit, themes, device and iOS version, and used again only while these are the
   same: `--no-a11y`, `--config-path`, `--start-command`, `--ignore-story-names`,
   `--base-install`, your installed dependencies (without `--base-install`), the screenshot mask
   (`STORYDIFF_SCREENSHOT_MASK`), which git submodules are empty in your checkout, the app's folder in
   the repository, its Expo SDK, and the versions of Expo Go and storydiff. Nothing else is noticed,
   such as an `EXPO_PUBLIC_*` variable: take the base again with `--no-cache` after such a change.
4. Metro and Expo Go are stopped, the status bar and the appearance are put back, and a simulator
   that storydiff booted is shut down. One that was running already keeps running.

What differs from web:

- **Only screenshots.** There is no rendered story and no live story in the report, so the compare
  view shows the images (2 up, 1 up, swipe, overlay, the diff highlight and zoom all work). The
  report's first line names each device and its version, and images are sized by the device's
  scale (3 on current iPhones).
- **Unchanged stories keep one screenshot**, so that you can look at them too. With a snapshot a
  web story needs none. It makes the report larger: with 32 unchanged screenshots of an iPhone 18
  Pro Max (copies of 6 screens of a small Expo app) it was 1.49 MB instead of 0.50 MB, about 31 KB
  and about 0.1 s of CPU a screenshot; with 500 stories in two themes (generated app-like screens)
  the report was 28 MB and took 96 s of CPU to write. `--no-unchanged-screenshots` leaves them out,
  and such a story is then only named, unless it has accessibility issues. The GitHub actions, which
  store a report per run, leave them out.
- **Its own accessibility checks**, when the app includes storydiff's probe (one decorator, see
  [Accessibility of React Native stories](#accessibility-of-react-native-stories)): text
  contrast, accessible names and touch target size, with the issues outlined on the screenshot.
  Without the probe, or with `--no-a11y`, the CLI says why nothing was checked instead of
  reporting zero issues, and the JSON has `"accessibility": { "checked": false, "reason" }` in
  place of `a11y`.
- **A screenshot is as wide as the screen and as high as what the story draws**, when the app includes
  that decorator, also with `--no-a11y`: the status bar, the home indicator and the empty space above
  and below the story are cut off, but for 32 to 64 points. So a change of only that empty space beyond
  them does not show. A story that draws nothing keeps the whole height between the bars, and one with
  `noSafeArea` can have the bars in it. Without the decorator a screenshot is the whole screen, 1320 ×
  2868 pixels on a Pro Max, with its round corners and the Dynamic Island: so the pull request that adds
  the decorator shows every story as changed, once.
- **A story that scrolls is one long screenshot of all it scrolls**, with the same decorator: the app
  lays the story out that high, so that its header, tab bar and sticky titles are in the picture
  once. It takes two or three seconds more, and one for each screen of it. A story stays as it is on
  the screen when it scrolls in a view of a fixed height, has a `Modal` open, would be higher than
  20,000 pixels, gets more rows while it is photographed, or keeps clear of the status bar itself (with
  the insets of its own `SafeAreaProvider`, or `contentInsetAdjustmentBehavior="automatic"`).

Measured on a MacBook Pro (M4 Pro) with a 16-story app in two themes (32 screenshots per side): 2 min
10 s for a first run that boots the simulator and captures both sides, 1 min 45 s with the
simulator's disk warm, and 1 min 15 s once the base is cached. About 45 s of each side is Metro
bundling and Expo Go starting; a screenshot takes about half a second.

#### On an Android emulator

- **The virtual device** needs Android 12 or newer.
- **The emulator** is started without a window, with software rendering and without a snapshot, and is
  stopped at the end. One that runs already is used as it is, and keeps running.
- **For stable screenshots** the status bar goes into Android's demo mode (9:41, full battery and
  Wi-Fi, no mobile signal, no notifications), the gesture bar at the bottom is hidden (an emulator with
  three buttons there keeps only the back button), and animations and error dialogs are turned off. All of
  it, and the appearance, is put back. If storydiff is killed, the bar stays hidden until its next run or a
  cold boot of the emulator.
- **Expo Go** must be the one for Expo SDK 58 or newer: older ones show their developer menu over
  every story. The one for the app's Expo SDK is installed if it is missing (about 220 MB, downloaded once for
  each virtual device), in place of one for another SDK. Its data is cleared before each side, or it
  would open the bundle it has instead of the new one: a login or project list in it is lost.
- **The base screenshots** are used again only on the same virtual device, system image, screen size,
  density and renderer. An emulator you started with your graphics card has another renderer than one
  storydiff starts, so its base is taken anew.
- **In `--json`** the `udid` of the device is its adb serial, and `scale` is its density over 160
  (2.625 on a Pixel 7).

#### On an Android phone

Allow USB debugging on it (Android 12 or newer), connect it, and name it: `--device R58M123`. It works for
React Native stories and for those of an [Android app](#ios-and-android-apps).

- **Keep it unlocked, connected and charging, and do not use it** during the run: whatever is on the screen
  would be in a screenshot of React Native stories.
- **Its settings** are changed for the run and put back as for an emulator: the status bar, animations, the
  appearance, notifications that pop up, and the screen that stays on. If it is disconnected before that,
  storydiff prints the command that puts them back. It prints the same command at the start, for a run that
  is killed.
- **Expo Go keeps its data.** The one for the app's Expo SDK is installed when the phone has none. storydiff
  does not replace another version, as that would delete the data: it says so and stops. The app of each
  side gets an empty storage of its own, so your own project's is not touched.
- **An Android app that is on the phone** is replaced by the build of each side, and an older build can damage
  the data of a newer one: see "Your app on the device" [below](#ios-and-android-apps).
- **The status bar** has to know Android's demo mode, or its clock would be in the screenshots. storydiff
  says so when a phone's does not.
- **The gesture bar stays**, and is in the screenshots that show the whole screen: when it is hidden the
  phone has no home gesture, and a run that is killed would leave it like that until a restart.
- **The base screenshots** are taken anew when the phone's text size, bold text, language, clock format,
  wallpaper color or navigation bar has changed, and after an update of its Android or of Expo Go.

### iOS and Android apps

The same command compares the stories of a SwiftUI or a Jetpack Compose app. They are written with
storydiff's library, and a test in the app takes their screenshots: set both up as for the
[iOS action](actions/ios/README.md#quickstart) (steps 1 to 3) or the
[Android action](actions/android/README.md#quickstart) (steps 1 to 4). No workflow and no secret is needed.

```sh
cd ~/code/my-app/ios             # the folder with the .xcodeproj or .xcworkspace
npx storydiff-cli --test AppTests/StorydiffTests

cd ~/code/my-app/android         # the folder with gradlew
npx storydiff-cli --test com.example.StorydiffTest
```

storydiff builds the app of your working tree and runs the test on a simulator (macOS with Xcode), or on an
emulator or a phone (the Android SDK, and a JDK for Gradle; on macOS or Linux), does the same for the base
commit in a temporary git
worktree, and opens the report. The branch argument, `--review`, `--json`, the approvals and
[the device](#which-device) are as for React Native, except that an Android app runs on the emulator that
runs, else the first virtual device, on macOS too, and an iOS app only on a simulator whose iOS is not newer
than the SDK of the selected Xcode.

| Option              | Default                 | Description                                                                                                                                                                                          |
| ------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--platform <name>` | detected                | `ios` or `android`. Without a Storybook in the folder, an Xcode project or workspace means iOS, and `gradlew` means Android. With both it is iOS, and says so.                                       |
| `--test <name>`     | all tests               | The test that takes the screenshots: `Target/Class` on iOS, the class on Android. Without it, the scheme's or the module's other tests run too, and one that fails keeps the base from being cached. |
| `--project <path>`  | the only one            | iOS: the `.xcworkspace` or `.xcodeproj`, from this folder. By default the only workspace, else the only project.                                                                                     |
| `--scheme <name>`   | the name of the project | iOS: the scheme to test.                                                                                                                                                                             |
| `--module <name>`   | `app`                   | Android: the Gradle module with the test, such as `feature:catalog`.                                                                                                                                 |
| `--variant <name>`  | `debug`                 | Android: the build variant, which must be debuggable.                                                                                                                                                |

`STORYDIFF_XCODEBUILD_ARGS` and `STORYDIFF_GRADLE_ARGS` hold more arguments for the build, such as
`-skipMacroValidation` or `--offline`.

- **What git does not have** is missing in the base: `Pods`, a project that XcodeGen or Tuist makes,
  `google-services.json`. Make it with `--base-install`, which runs in this folder of the base:
  `--base-install "pod install"`, or `--base-install "cp $PWD/app/google-services.json app/"`. (`local.properties`
  is not needed: Gradle gets the Android SDK from storydiff.)
- **Your app on the device** is replaced by the one that was built last, often the one of the base. Its
  data is not deleted, but both builds and the tests use it: an older build that opens the database of a
  newer one can crash or drop its tables, and without `--test` the module's other tests run on it too. If
  that data matters, keep a device for storydiff (`--device`). On such a device, `STORYDIFF_KEEP_APP=false`
  removes the Android app and its data before each side, so that neither opens what the other left. If Android refuses to install over an app
  that was signed with another key, remove that app.
- **The base screenshots** are used again while these are the same: the commit, the themes, the device and
  its system, the options above, the two variables with build arguments, `--ignore-story-names`,
  `--base-install`, and the versions of Xcode and storydiff. Take them again with `--no-cache` after another
  change that decides how the app looks.
- **Accessibility is not checked**, and the report and `--json` say so.
- **Time:** the demo app (17 stories, two themes) took about 3 minutes on an iPhone simulator and about 4 on an
  emulator, with the device booted and both sides built from nothing (a busy MacBook Pro, M4 Pro). With the
  base cached and only the changes to build it was 50 seconds on the simulator.

### Review before you open a pull request

`--review` turns the report into a checklist you (or a coding agent) work through before you mark
a pull request as ready. Run it where you build Storybook:

```sh
npx storydiff-cli --review
```

It compares your working tree with the default branch, which is what the pull request will show,
serves the report on `127.0.0.1` (a free port, or `--port`), opens it in your browser and waits.
Decide each changed, added and removed story. A story is captured once per theme (and device), and one
decision covers all that it changed in: the theme and device menus are there to look at each of them.

- **Approve** (key `V`) accepts the story in every theme, and on every device. "Approve all" approves
  every story that is still undecided, also those a filter or a search hides: it asks first and says how
  many.
- **Reject** (key `R`) opens a dialog for what is wrong, once for the story. The reason is optional.
  Pressing the button again on a rejected story lets you edit the reason or withdraw the rejection,
  and **Withdraw** next to an approved one takes the approval back (pressing `V` again does not).
- The report opens on the first story that needs a decision. After each decision the report moves on to the next undecided story. `N` goes to the next
  undecided story at any time.
- In the list a story reads **Approved** or **Rejected**. The counts (`3 of 7 decided: 2 approved, 1
  rejected`) are of stories.

The command ends when every story is approved (exit code **0**, it prints `All N stories
approved` and the list of approvals), or when you press **Submit review**. Submit works at any
time; if some stories are undecided, a dialog asks first and reports them as not reviewed. Rejecting
the last story does not end the review, so you can still change a decision or a reason. After a
submit with anything rejected or not reviewed the exit code is **1** and everything is printed to
stderr, each story once with the themes and devices it changed in:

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
sections; before the review is open, while the stories are built and captured, a signal ends the command
with its own code and no result: 130 for Ctrl+C, 143 for SIGTERM, 129 for SIGHUP. With nothing to review it prints `Nothing to review` and exits 0. It needs no terminal.

A story that could not be captured cannot be reviewed, so the review does not pass without it: the
page names it above the story list, and even with every other story approved (or none changed) the
command exits 1 and lists it under `Could not be captured:` with the reason. Your approvals are
kept: fix the story and run again.

Approvals are saved in `<state folder>/<id of the checkout>/approvals.json` (the path is printed),
one entry per theme of a story. Each git worktree has its own. The state folder is one only you can
open:
`~/Library/Application Support/storydiff` on macOS, `$XDG_STATE_HOME/storydiff` or
`~/.local/state/storydiff` on Linux, `%LOCALAPPDATA%\storydiff` on Windows, or the one that
`STORYDIFF_STATE_DIR` names. An approval covers exactly the pixels that were approved:
run again with the same result and it passes without opening the browser (`All N stories were
already approved`); a story that looks different again in any of its themes needs a new decision,
and its row says which theme changed since you approved it. Rejections are not carried over, but the
last run's are written to `lastRejected` in that file (`key`, `title`, `name`, `theme`, `reason`,
`at`; a rejected story has an entry per theme, with the same reason) for tools to read. `npx
storydiff-cli --clear-approvals` forgets everything. A file that cannot be read, or that another
version wrote in a form this one does not know, stops the review and is left as it is.

A review keeps its pictures and report in a folder of its own, `.storydiff/reviews/<start>-<process
id>/` (the path is printed, and is in the `--json` result), so a second review in the same
repository, or a run without `--review`, does not change what an open one shows. Its interactive
stories come from copies of both builds that are there until the review ends, so you can build
Storybook again meanwhile. The reports of the last three reviews are kept.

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
to the cached screenshots (`.storydiff/cache/<commit>-<themes>-<hash>/storybook`), which adds the size of
one Storybook build per cached commit. In CI the report is a file and its stories stay static.

While a live story has the keyboard (you clicked in it), the stage says so and the report's shortcuts
wait. `Esc`, a click on that note, or moving the pointer out of the story gives the keyboard back; in a
text field, a menu or a dialog of the story only the first two do, so that you can type in it. A story
that focuses a field as it loads does not get the keyboard.

### For coding agents

Run `npx storydiff-cli --review --json` and wait for it (it blocks until a person has decided). With
`--json`, stdout holds exactly one JSON object and everything else goes to stderr:

```
{
  "version": 1,
  "platform": "web" | "react-native" | "ios" | "android",
  "devices": [ { "name": "iPhone 18 Pro Max", "os": "iOS 27.2" | "Android 16", "udid", "scale": 3 } ],   // not for the web
  "base": "<ref>@<sha>", "report": "<abs path>/storydiff-report.html", "reportJson": "<abs path>/report.json",
  "totals": { "changed": 5, "added": 2, "removed": 2, "unchanged": 5 },
  // "device" in the lists below is the name of one of "devices"; a web story has none.
  "changes": [ { "key", "title", "name", "theme", "device", "status", "diffPixels", "ratio",
                 "images": { "before", "after", "diff" } } ],   // absolute paths, WebP or PNG; changed, added, removed only
  "errors": [ { "key", "title", "name", "theme", "device", "side": "base" | "head" | "both", "error" } ],   // could not be captured
  "a11y": { "stories": n, "violations": n, "new": n,
            "issues": [ { "key", "title", "name", "theme", "device", "rule", "impact", "help", "helpUrl", "isNew", "targets": [] } ] },
  "warnings": [ "pnpm-lock.yaml is not the same at …" ],   // what makes the result less sure than it looks
  "review": { "result": "approved" | "rejected" | "incomplete" | "errors" | "not-run",
              "stories": { "approved": [story ids],
                           "rejected": [ { "id", "title", "name", "themes": ["dark", "light"], "reason" } ],
                           "notReviewed": [story ids],
                           "notCaptured": [story ids] },   // nobody could decide these; not in "total"
              "storyCounts": { "total", "approved", "rejected", "notReviewed", "notCaptured" },
              // the same per capture (story, device and theme), as before:
              "approved": [keys], "rejected": [ { "key", "title", "name", "theme", "reason" } ], "notReviewed": [keys] }
}
```

The reviewer decides stories, each in all the themes it changed in, so read `review.stories`: a
story id is the Storybook id (`ui-card--default`), and a capture's key is that id and its theme
(`ui-card--default__dark`), with the device between them when it has one
(`ui-card--default__iPhone-17__dark`), which is how `changes` are listed. Only an id with other
characters than `A-Z`, `a-z`, `0-9`, `.`, `_` and `-` (accents, for example), or with more than 200,
looks different in the key: look up the story's `id` in the `items` of `reportJson`, which have both.
`review.approved`, `review.rejected` and `review.notReviewed` are the same decisions per capture,
kept for tools written for 0.3.0.

`reportJson` lists every story, unchanged ones too, in its `items`. There, `file` is the file that
defines the story, from the root of the repository (`apps/web/src/Button.stories.tsx`), as
CODEOWNERS names files. For a story that the base has it is the base's file, also when your change
moves it; for an added story it is the new one. It is `null` when it is not known: Storybook's index
names no file, or one that is not in the commit (a generated story, or one you have not committed
yet), or files of the same names in two folders leave open which is meant. The capture warns about
those that the index names.

`errors` lists the captures that failed on a side, so nothing is known about those stories: they are
in neither `totals` nor `changes`. `--review` does not ask about them, and does not pass without them:
the exit code is 1, and `review.result` is `errors` where it would be `approved`. With
`--fail-on-changes` they make the exit code 1 too.

When the HTML report cannot be written, the exit code is 1, the JSON has no `report` and
`warnings` says why; `report.json` and the images are still there.

`a11y` is left out with `--no-a11y`. For React Native stories it is there when the app answered
storydiff's probe (its rules are `native-*`, see
[Accessibility of React Native stories](#accessibility-of-react-native-stories)); when nothing was
checked, as for iOS and Android apps, `"accessibility": { "checked": false, "reason" }` says why, also with `--no-a11y`. `review.result` is `not-run` without `--review` or when the HTML report could not be written, `approved` when
everything is approved, `rejected` when a submitted review has rejections, `incomplete` when it
ended by a signal or timeout, or was submitted with stories not reviewed and none rejected, and
`errors` when nothing was left to decide but a story could not be captured (`errors` at the top level
says why; the other results can have such stories too, in `review.stories.notCaptured`). Exit
codes: **0** all approved (or nothing to review); **1** rejected, incomplete, errors, or `--fail-on-changes`
with a story that changed, was added or removed, or is in `errors`; **130**, **143** or **129** stopped
by Ctrl+C, SIGTERM or SIGHUP before the review was open, with no JSON; other failures (a broken build,
no git repository) exit 1 with a message on stderr and no JSON.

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

> **On main, coming in v3.** This section is about the web action on `main`. In `@v2`, and in the
> native actions, a comment with the line `approve changes UI/Button` approves: see [the README of
> v2](https://github.com/krystxf/storydiff/tree/v2#approving--revoking) and [iOS](actions/ios),
> [Android](actions/android) and [React Native](actions/react-native).

1. Open the report from the link in the pull request comment.
2. Approve or reject each changed story, and say something about any of them if you like.
3. Press **Submit review**. The report makes a comment of your review: post it on the pull request.

The status `storydiff` is `pending` until every changed story is approved, `failure` while one is
rejected, and `success` after that. The pull request comment is short: how many stories are rejected (with
the reasons), wait for a review and are approved, and who reviewed. The screenshots and every message
are in the report. A comment that says nothing about a review changes nothing.

Each changed story needs **at least one approval and no rejection from a code owner**. Where
`CODEOWNERS` names no user for the file, everyone with write access counts as one.

- **Who can approve:** the users that `CODEOWNERS` of the base branch names for the story's file. When
  it names nobody for that file, or only teams or email addresses (the workflow's token cannot tell who
  is in a team), and in a repository without `CODEOWNERS`: people with write access (write, maintain or
  admin). A code owner needs write access too. Reviews of anyone else are shown but do not count, and
  those of bots neither. With a `CODEOWNERS`, a web story whose file storydiff did not find cannot
  be approved: the comment says so. An iOS or Android app does not say which file a story is
  in, so everyone with write access can approve its stories, whatever `CODEOWNERS` says.
- **What a review covers:** the stories as they look in the report it was made in. It keeps counting
  after a push that leaves their screenshots as they are. A story that changes again needs a new review;
  when it is back at the look that was reviewed, the review counts again.
- **When people disagree:** the latest review of each person counts, and one rejection is enough to block,
  however many approved.
- **Revoking:** delete the comment, or post a new review. Hiding a comment changes nothing.
- **Editing:** when somebody else edits a comment of a reviewer, also one without a review, what the
  reviewer said before it does not count any more: their stories wait for a new review. When reviewers
  edit an approval of their own, it does not get newer: it stays behind a rejection they posted after it.
  A rejection does get newer when they edit it.
- **The check trusts everyone with write access:** it does not notice when one of them deletes the
  rejection of somebody else. After you change the base branch of a pull request, push again: its
  `CODEOWNERS` may name others. Where that is not enough, require GitHub's own review from code owners.
- **The report must come from the same workflow file:** a review is checked against the report that a
  `pull_request` run of that file made for the pull request's latest commit. Keep both triggers in one
  file. When there is no such report, run the workflow again.
- **The status belongs to the commit:** two open pull requests with the same head commit share it, and
  the run that ends last decides for both. Open the second one from a branch with a commit of its own.
- **When the check itself fails:** run the workflow again for this commit.
  - The `storydiff` status becomes `error` with the reason, also when it was green before, if the
    report cannot be downloaded or read (for example because another version of the action made it) or GitHub's API
    fails while the list of saved reports, the run that made the report, the comments, `CODEOWNERS` or the access of a reviewer are read, or the comment is written.
  - The status stays as it was, also a green one, if a review's run cannot read the pull
    request, if the saved report has expired (that run passes),
    if the reviewer has no write access and GitHub does not report them as an
    owner, member or collaborator (the comment shows their review all the same), or if GitHub does not accept the new status.
- **What the workflow's `concurrency` group cannot prevent:** GitHub keeps one waiting run per group,
  and a new one replaces it. None of these cases approves a change by itself:
  - A review of an owner, member or collaborator, written just after a push while the run
    before it is still being cancelled, replaces the run of the new commit. The commit then gets the
    `storydiff` status `error`, not a comparison: re-run the cancelled run, or push again.
  - When GitHub does not report someone with write access as an owner, member or collaborator, their
    comment runs outside the group, at the same time as other runs. The one that ends last sets the
    status, so it can be out of date, also green after a review was withdrawn, until the next run.
  - The run of a reviewer without write access is outside the group too. It leaves the status alone,
    unless GitHub does not say what access they have. It can put an older comment back, which then says less than the status until the next run.
  - A fork's pull request runs its own workflow file, which can name any group and so cancel or
    replace the runs of another pull request. Check that the latest commit has a finished run.
- **Pull requests from forks:** a fork's run uses the fork's own code and workflow, so its
  screenshots show what its author chose to show. The comment warns about it: read the code before
  you approve, and do not rely on the `storydiff` status alone.

Added and removed stories never block, but a web pull request without any story fails the job. A
story that throws on the PR, or that cannot be captured on the PR or on its base (it takes too long, or
its page crashes), sets the status to `error`. That blocks, and no review covers it: fix the cause, or
re-run the job that takes the screenshots. A story that throws only on the base is a change to approve, with
Storybook's error screen as its picture before.
A pull request cannot fix a story that can never be captured on its base: fix it on the base branch first,
or skip it by adding its name to `--ignore-story-names`.

## Accessibility

> **On main, coming in v3.** In the action, the checks run from `krystxf/storydiff@main`; `@v2`
> does not run them. The CLI (`storydiff-cli` on npm) runs them today.

Every story is also checked with [axe-core](https://github.com/dequelabs/axe-core), through `@axe-core/playwright`, with the same defaults as Storybook's a11y addon: the story's body without Storybook's own chrome, the `region` rule off (a component rarely has landmarks), and both violations and "needs review" results.

The HTML report shows the issues: a count on each story's row, an Accessibility panel (press `A`) that lists the rules with their elements, and a highlight of the element in the rendered story when you point at one. Issues that the base branch did not have are marked **New**. The pull request comment says how many are new.

It is informational only: accessibility never changes the check's result. Automated checks catch only some issues. To skip it, pass `--no-a11y`.

### Accessibility of React Native stories

A React Native story is a screenshot of a device, with no DOM for axe to read. storydiff checks
it with what the app itself knows about each element, which a small Storybook decorator reports
over the channel the capture already uses, plus the screenshot for the colors:

```sh
npm install --save-dev storydiff-cli     # so that Metro can bundle the decorator
```

```tsx
// .rnstorybook/preview.tsx
import React from 'react';
import type { Preview } from '@storybook/react-native';
import { addons } from 'storybook/preview-api';
import { storydiffA11y } from 'storydiff-cli/react-native';

const preview: Preview = {
  decorators: [/* yours, */ storydiffA11y({ React, getChannel: () => addons.getChannel() })],
};

export default preview;
```

The decorator does nothing until storydiff asks; it imports nothing itself, so it works with
whatever React and Storybook versions the app has. The rules, with ids of their own so they are
never mistaken for axe's:

| Rule                     | Impact   | What it checks                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native-text-contrast`   | serious  | [WCAG 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html): 4.5:1, or 3:1 for large text (24 pt, or 18.66 pt bold). Text and background colors are measured in the screenshot inside each text element's frame, and checked against the declared `color`. Text over a gradient or an image, or in more than one color, goes to "needs review" with the reason, never to a guess. |
| `native-touchable-name`  | critical | [WCAG 4.1.2](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html): a pressable element with no `accessibilityLabel` and no text inside. One with a native child that may name it (an SF Symbol) needs review instead.                                                                                                                                                                    |
| `native-input-name`      | critical | [WCAG 4.1.2](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html): a text input with no `accessibilityLabel` (on Android, `accessibilityLabelledBy` names it too). One with only a placeholder needs review: it is gone once something is typed.                                                                                                                                         |
| `native-image-name`      | serious  | [WCAG 1.1.1](https://www.w3.org/WAI/WCAG22/Understanding/non-text-content.html): an image marked `accessible` (or role `image`) without a label. Decorative images, not marked, are left alone.                                                                                                                                                                                                       |
| `native-target-size`     | serious  | [WCAG 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html): a touch area under 24 × 24 (`hitSlop` counts) that is too close to another target.                                                                                                                                                                                                                                |
| `native-target-size-hig` | minor    | Apple's 44 × 44 pt ([HIG](https://developer.apple.com/design/human-interface-guidelines/accessibility#Mobile-considerations)) and Material's 48 × 48 dp.                                                                                                                                                                                                                                              |

The report lists them in the same panel as axe's and outlines each element on the screenshot;
issues the base did not have are marked **New** (by rule and element: its path from the story root
with its text or name). An unchanged story with issues keeps its screenshot in the report, so that
they can be shown. Asking the app and checking take about 100 ms per screenshot.

Without the decorator the app does not answer: after two stories storydiff stops asking, and the
output, `--json` and the report (a story's panel reads "Accessibility was not checked", with the
reason) say so rather than showing zero issues.

## Inputs

| Input               | Default               | Description                                                                      |
| ------------------- | --------------------- | -------------------------------------------------------------------------------- |
| `platform`          | `web`                 | `web`, `react-native`, `ios` or `android`.                                       |
| `working-directory` | `.`                   | Folder of the Storybook or the app, such as `apps/web`.                          |
| `args`              |                       | Options of the CLI, written as in a shell.                                       |
| `mode`              |                       | `capture` or `report`: see [several jobs, one report](#several-jobs-one-report). |
| `needs`             |                       | For `mode: report`: `${{ toJSON(needs) }}`.                                      |
| `github-token`      | `${{ github.token }}` | Token with `pull-requests`/`statuses` write, `actions`/`contents` read.          |

`args` takes these options of the [CLI](#local-preview), with the same defaults: `--build-command`,
`--static-dir`, `--themes`, `--ignore-story-names`, `--min-diff-pixels`, `--threshold`, `--no-a11y` and
`--base-install`, and for an app those of [React Native](#react-native-stories) or
[iOS and Android](#ios-and-android-apps).

```yaml
args: >-
  --build-command 'pnpm codegen && pnpm build-storybook'
  --themes light
```

The pull request is built in the workspace, and its base in a checkout of its own in a temporary folder:

- Keep `--base-install`. Without it the base is built with the packages of the pull request: what an
  upgraded dependency changes does not show, and a removed one can break the build of the base.
- What earlier steps of the job generated or changed is only in the workspace, except `.env` files that git
  ignores, in the working directory and the folders above it. Do it in `--build-command`, or for the base in
  `--base-install`, such as `--base-install "pnpm install --frozen-lockfile && pnpm -r build"`. A generated
  story that the base lacks shows as added, which blocks nothing.
- Commands start in the folder to build. Write paths relative to it: with `$GITHUB_WORKSPACE` the base can
  be built from the files of the pull request, and then no change is ever found. Put a command with a `$`
  into single quotes: between double quotes it is filled in too early.
- Commands run in `sh`. Join several with `&&`: on lines of their own, one that fails does not stop the
  next.

## Upgrading

### From v2: the native actions moved to `actions/`

> **On main, coming in v3.** v3 is not released yet, so this section describes `main`. Until v3,
> keep `@v2`, or try `main` with `krystxf/storydiff/actions/ios@main` and so on (pin a commit SHA
> rather than `@main` in a workflow you rely on).

From v3, the iOS, Android and React Native actions live in `actions/` of this repository, so
their addresses gain `actions/`. Change the `uses:` lines of your workflows:

| Action          | v2 and older                               | v3 and later                                       |
| --------------- | ------------------------------------------ | -------------------------------------------------- |
| SwiftUI         | `krystxf/storydiff/ios`, at `@v2`          | `krystxf/storydiff/actions/ios`, at `@v3`          |
| Jetpack Compose | `krystxf/storydiff/android`, at `@v2`      | `krystxf/storydiff/actions/android`, at `@v3`      |
| React Native    | `krystxf/storydiff/react-native`, at `@v2` | `krystxf/storydiff/actions/react-native`, at `@v3` |

`@v2` keeps working on the old layout: the `v2` tags stay on the commits where the actions were
at `ios/`, `android/` and `react-native/`, so existing workflows run as they did, without the
changes of v3. The native actions' inputs, statuses and artifacts carry over to v3, which adds:

- the HTML report artifact of the web action, linked from its comment;
- accessibility checks, in the web and React Native actions;
- a new way to measure color differences, in every action and the CLI: the same screenshots and
  `pixelmatch-threshold` can give another result, so check it again if you set it yourself.

The native actions of v3 are stricter about approvals (see the README of each): they need write
access and cover only the look they were written for. The comments are written the same way, but
**approvals on pull requests that are open while you upgrade must be given again**: push to each of
them (re-running an old run would use the old workflow file), then comment once the new report is
there. The web action has a new way to approve: see the next section.

The web action (`krystxf/storydiff`), the Swift package's URL and the JitPack coordinates do not
change. To get v3 of the Swift package, allow 3.x in its dependency rule (Xcode's "Up to Next
Major Version" from 2.5.0 stops before 3.0.0); for the Kotlin libraries, use a v3 tag.

### From v2: the web action is approved in its report

> **On main, coming in v3.**

The web action no longer reads `approve changes …` comments. People review in the HTML report and post
the comment it makes (see [Approving / revoking](#approving--revoking)). To upgrade:

1. In your workflow, replace `approve change` with `storydiff-review:` in the four places of the
   [Quickstart](#quickstart), or no review starts a run. Keep `contents: read` in the job's `permissions`:
   the action reads `CODEOWNERS` with it, and fails without it.
2. When you have a `CODEOWNERS`, check that it names the people who are to approve stories: from now on
   only they can.
3. Take `attachment-token` out of the workflow: the comment has no screenshots any more, the report has
   them. Delete the `STORYDIFF_ATTACHMENT_TOKEN` secret, unless one of the native actions uses it.
4. Write the other inputs as options in `args` (see [Inputs](#inputs)): `pixelmatch-threshold` is
   `--threshold`, and the rest keep their names.
5. Push to each open pull request. Its old report has no review, and approvals that were given as comments
   do not carry over.

A change that nobody has reviewed now has the status `pending`, not `failure`. As a required check it
blocks the merge all the same.

## Privacy

storydiff has no service of its own and sends nothing to one. The action talks only to GitHub:
it posts the comment and the status, and keeps the reports, which hold the screenshots, as workflow
artifacts. The native actions also upload the screenshots as pull request attachments, for their
comment. The CLI uploads nothing; its first run downloads Chromium.

The HTML report is one file that works offline. Opening it sends requests in two cases only:

- A story's picture or font that could not be copied into the file is loaded from its own address.
- A report that shows the review of its pull request loads the reviewers' pictures from GitHub, and in a
  public repository it asks GitHub's API, without a key, whether there is a newer report.

This project's website loads the font of its headings from Google Fonts.

## Requirements & notes

- **Node ≥ 24** (or ≥ 22.19) in the caller — the action runs TypeScript scripts via Node's
  native type stripping.
- **`fetch-depth: 0`** in `actions/checkout` so the base commit can be built.
- The run of a review needs the GitHub CLI (`gh`) on the runner. GitHub's own runners have it.
- The `issue_comment` trigger runs from your repo's **default branch**, so this workflow must be
  on `main` before reviews take effect.
- To make the gate _hard-block_ merges, add the **`storydiff`** status as a required check
  in branch protection (needs GitHub Pro or a public repo for private repositories).
- While the job runs, the `storydiff` status is pending. If the job fails or is cancelled, the status
  becomes `error`.
- **On main, coming in v3:** a run where nothing changed makes no HTML report: the comment only says so.
  New accessibility issues count as changes here.
- **On main, coming in v3:** a review that says something new makes a new HTML report, with the review in
  it, and the comment then links to that one. Each is a full copy of the report in the repository's
  artifact storage, and the older ones stay until the retention policy removes them. Set a shorter
  retention in the repository's Actions settings if your reports are large. A review of someone without
  write access makes none: it is in the comment at once, and in the next report.
- A review is checked against an Actions report artifact for the exact PR head SHA. Reports follow the
  repository's artifact retention policy; after expiry, rerun storydiff before you review.
- A screenshot covers the story and what it renders outside its root, such as a dialog, popover or
  toast portalled to the body. **On main, coming in v3:** `@v2` leaves out what is outside the root.
- Fork PR workflows normally lack the write permissions required to publish reports.

## Development

The repository is a [pnpm](https://pnpm.io) workspace run with [Turborepo](https://turborepo.com).
pnpm 10 or later switches by itself to the version that `packageManager` in `package.json` pins:

| Path                                                     | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/` (`action.yml`)                                       | The web action. It runs the scripts of `packages/cli` from the checkout and installs only that package's dependencies.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `actions/ios`, `actions/android`, `actions/react-native` | The other actions: `action.yml`, the native libraries, and each platform's own `device.ts`, `capture.ts` and `capture-pr.sh` in `scripts/` (whose `package.json` only marks them as ES modules).                                                                                                                                                                                                                                                                                                                           |
| `packages/native-core`                                   | The scripts the three native actions share: diff, the PR comment and status, image uploads, the head/base checkout and capture helpers. The actions install only its runtime packages at run time: `pnpm --filter @storydiff/native-core test`.                                                                                                                                                                                                                                                                            |
| `apps/github-pages`                                      | The website (Astro, Tailwind CSS), published to GitHub Pages.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/cli`                                           | The `storydiff-cli` npm package and the web action's scripts (`src/`; `src/native/` is the CLI's flow for stories on a device, which runs the `capture.ts` of the native actions and is built with a compiled copy of them in `dist/native`), its end-to-end tests (`__tests__/`; `__tests__/react` is a real React Storybook used as a fixture) and the report viewer (`viewer/`): a React and TypeScript app, built into one script and one stylesheet that every HTML report inlines (`viewer-dist/`, kept out of git). |
| `packages/ui`                                            | The design shared by the report and the website: color tokens, film grain, shapes, and the React components (`@storydiff/ui/react`).                                                                                                                                                                                                                                                                                                                                                                                       |
| `apps/storybook`                                         | A Storybook of those components.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

```sh
pnpm install && (cd packages/cli && pnpm exec playwright install chromium)
pnpm check          # type check, test and build everything; Turborepo caches the tests and builds
pnpm test           # the viewer's unit tests, then end-to-end: a fixture Storybook through capture, diff, the reports and the CLI
pnpm test:react     # the same scripts on a real React Storybook (packages/cli/__tests__/react)
STORYDIFF_RN_APP=<expo app> pnpm --filter storydiff-cli run test:native   # opt-in: the React Native flow on an iOS simulator (macOS)
pnpm report:dev     # the report viewer with hot reload, on the sample report (pnpm exec turbo run demo)
pnpm site:dev       # the website at http://localhost:4321/storydiff/
pnpm storybook      # the shared components (packages/ui/react) in a Storybook, at http://localhost:6006
```

oxfmt formats the repository and sorts the imports, with the options in
[`.oxfmtrc.json`](.oxfmtrc.json): `pnpm format` writes, `pnpm format:check` reports.
oxlint checks it (`pnpm lint`, and `pnpm lint:fix`), with the rules in
[`.oxlintrc.json`](.oxlintrc.json): every finding fails the CI. ESLint runs after it, in the same
commands, for what oxlint has no rule for ([`eslint.config.mjs`](eslint.config.mjs)): the names of
booleans (`isOpen`, `hasChanges`, `shouldRetry`, which needs type information), of types, of the React
code's files and of the viewer's folders, and what the capture code that runs inside a page
(`packages/cli/src/capture/in-page`) can use there. The pre-commit hook runs them all on the staged files. The
commits that only formatted are listed in `.git-blame-ignore-revs`; run
`git config blame.ignoreRevsFile .git-blame-ignore-revs` once so that
`git blame` skips them (GitHub does by itself).

The TypeScript compiler options the packages share are in
[`packages/typescript-config`](packages/typescript-config): each `tsconfig.json` extends one of its
files and keeps only what is its own. The website extends Astro's preset too.

The report viewer is a React app in [`packages/cli/viewer`](packages/cli/viewer). Vite builds it into one
script and one stylesheet in [`packages/cli/viewer-dist/`](packages/cli/viewer-dist), and
`packages/cli/src/html-report.ts` inlines them, with the report's data, into one HTML file. The
built viewer is not in git: `pnpm test`, `pnpm check` and the site's build make it first, and
`pnpm --filter storydiff-cli run build:viewer` makes it alone, for running the scripts by hand. The npm
package is published with a fresh build of it. The web action runs the CLI from source, so it builds
the viewer on the runner. See [`packages/cli/viewer/README.md`](packages/cli/viewer/README.md) for the dev
loop, also on a review.

To release `storydiff-cli`, merge the pull request titled `chore(main): release storydiff-cli 0.x.y`.
[release-please](https://github.com/googleapis/release-please) keeps it up to date with the version
and the changelog, from the `feat`, `fix`, `perf` and breaking commits on `main`; merging it publishes to npm
and tags the commit `storydiff-cli-v0.x.y`. Before merging, press "Approve workflows to run" on it so
that its checks run, and check that the newest `e2e (web, macos)` on `main` passed.
Leave its branch to release-please: no "Update branch" and no edits by hand, which the
next push to `main` overwrites. The GitHub Actions are not part of it: their `v2` tags and releases are made by hand.
If publishing fails after the merge, the tag and the GitHub release exist but npm lacks the version: run
the `Publish to npm` workflow by hand on `main`.

The tests in [`packages/cli/__tests__/`](packages/cli/__tests__) build a small fixture Storybook of
solid-color components, so the expected screenshots and pixel counts are exact on every OS.

On pull requests, the `Action self-test` workflow also runs the web action itself (`uses: ./`)
on that React Storybook and checks the comment, the status and the HTML report it produced. It is
skipped on pull requests from forks.

The website's home page embeds a sample report. `pnpm site:build` makes it by running the
real scripts on `packages/cli/__tests__/react`, so it needs Chromium too.

## Demo

See the [demo PR](https://github.com/krystxf/storydiff-demo/pull/21)
for before/after/diff comparisons and approvals.

[storydiff-demo](https://github.com/krystxf/storydiff-demo) runs all four actions: on a
Next.js app (`apps/web`), an Expo app (`apps/native`), a SwiftUI app (`apps/ios`) and a
Compose app (`apps/android`).

## License

[MIT](LICENSE).
