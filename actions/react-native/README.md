# storydiff for React Native

Visual regression for [React Native Storybook](https://storybookjs.github.io/react-native/docs/intro/) on **iOS and Android**. Every story is captured on an iOS simulator and an Android emulator, in light and dark mode. Each platform is compared with that platform's screenshots of the PR's base commit. The result is a **single, auto-updating PR comment** with before/after/diff images, and changed stories block the `storydiff-rn` status until someone approves them. No external services; works in private repos.

The React Native member of the storydiff family, `krystxf/storydiff/react-native@v2`. The [web action](../../README.md) does the same for web Storybook, [`actions/ios`](../ios) for SwiftUI and [`actions/android`](../android) for Jetpack Compose. They can all run in one repo: they report under different names (`storydiff`, `storydiff-rn`, `storydiff-ios`, `storydiff-android`).

## Requirements

- An Expo app that runs in Expo Go, with [React Native Storybook](https://storybookjs.github.io/react-native/docs/intro/) (tested with v11) in `.rnstorybook/`.
- Metro wrapped with `withStorybook`, so that `STORYBOOK_ENABLED=true` swaps the app entry for Storybook.
- Node 24 in the workflow. The scripts are TypeScript, run through Node's type stripping.

## Quickstart

1. Create a repository Actions secret named `STORYDIFF_ATTACHMENT_TOKEN`. Its value must be a user PAT or OAuth token with push access to the repository. The Actions `GITHUB_TOKEN` can't upload images as PR attachments.
2. Add a workflow, for example `.github/workflows/storydiff-rn.yml`:

```yaml
name: Storydiff (React Native)
on:
  pull_request:
    types: [opened, synchronize, reopened]
  issue_comment:
    types: [created, edited, deleted]

permissions: {} # none by default: each job lists what it needs

concurrency:
  # One run at a time per pull request. A run that joins the group cancels the one waiting in it, so
  # only commits and the approval comments of people who belong to the repository join it. Any other
  # comment gets a group of its own.
  group: >-
    storydiff-rn-${{ (github.event_name == 'pull_request' ||
    (github.event.comment.user.type != 'Bot' &&
    contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
    (contains(github.event.comment.body, 'approve change') ||
    contains(github.event.changes.body.from, 'approve change')))) &&
    (github.event.pull_request.number || github.event.issue.number) || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  # Screenshots of the PR and its base, per platform, in parallel.
  capture:
    if: github.event_name == 'pull_request'
    name: capture (${{ matrix.platform }})
    strategy:
      fail-fast: false # one platform failing must not cancel the other
      matrix:
        include:
          - platform: ios
            runner: macos-15-intel
          - platform: android
            runner: ubuntu-latest
    runs-on: ${{ matrix.runner }}
    timeout-minutes: 60
    permissions:
      contents: read  # check out the PR and its base commit
      statuses: write # show progress in the storydiff-rn status
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # needed to capture the base commit
          persist-credentials: false # nothing pushes: keep the token out of .git/config
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - uses: krystxf/storydiff/react-native@v2
        with:
          mode: capture
          platform: ${{ matrix.platform }}

  # One comment and status for both platforms. Approval comments, and edits that take one out,
  # only re-run this job (changes.body.from is a comment's text before an edit).
  report:
    needs: capture
    if: >
      !cancelled() && (
        (github.event_name == 'pull_request' && needs.capture.result == 'success') ||
        (github.event_name == 'issue_comment' && github.event.issue.pull_request &&
         github.event.comment.user.type != 'Bot' &&
         (contains(github.event.comment.body, 'approve change') ||
          contains(github.event.changes.body.from, 'approve change')))
      )
    runs-on: ubuntu-latest
    permissions:
      actions: read        # read reports back for approval checks
      pull-requests: write # upsert the sticky comment
      statuses: write      # set the storydiff-rn status
    steps:
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: krystxf/storydiff/react-native@v2
        with:
          mode: report
          attachment-token: ${{ secrets.STORYDIFF_ATTACHMENT_TOKEN }}
```

> **On main, coming in v3.** The action moves to `krystxf/storydiff/actions/react-native`. It also adds the [accessibility checks](#accessibility) and their `a11y` input. To try `main`, use `krystxf/storydiff/actions/react-native@main` in both jobs, pinned to a commit SHA rather than `@main` in a workflow you rely on: `main` changes with every merge. See [Upgrading](../../README.md#upgrading).

3. Keep the workflow on the default branch, because GitHub runs `issue_comment` workflows from there.
4. Optionally, require the **`storydiff-rn`** status in branch protection.

**Monorepos:** point `working-directory` at the app, for example `working-directory: apps/native`, and install dependencies with your package manager (pnpm works). A base commit that doesn't have the app yet records no stories, so every story shows up as added. The action supports one app per repository: a second one shares the `storydiff-rn` status and the comment, and hides the changes of the first.

## Approving changes

Comment on the PR, one line per item. To approve every story of a component, give its title:

```text
approve changes Components/HintRow
```

To approve one story, give its title and name, with `›` (or `>`) between them:

```text
approve changes Components/HintRow › Default
```

> **On main, coming in v3.** The rules below are those of `main`. In `@v2`, repository owners,
> organization members and collaborators can approve whatever their access is, an approval also
> covers later changes of the story, and a line with a `# note` approves nothing.

- **Who can approve:** people with write access to the repository (write, maintain or admin).
  Comments of anyone else, and of bots, are ignored.
- **What an approval covers:** the stories it names, on both platforms and in both themes, as the report shows them when the
  comment is written. It keeps counting after a push that leaves their screenshots as they are. A
  story that changes again needs a new approval, also when it changes back to how it looked before.
- **Revoking:** delete the comment, or edit the line out. A comment counts from its last edit, so
  editing one approves what the report shows at that time. A hidden comment does not
  approve: the next run stops counting it.
- **Notes:** a `#` after two or more spaces, or a tab, starts a note. After a single space it belongs
  to the title, as in `Pages/Issue #12`. Lines in a code block or a quote do not count.

  ```text
  approve changes Components/HintRow    # checked with design
  ```

- **Where to write it:** on its own line, at the start of the comment. An approval below HTML, a pasted
  screenshot, a `<` directly before a letter, or a code block in a list may be ignored.

- **The report must come from the same workflow file:** an approval comment is checked against the
  report that a `pull_request` run of that file made for the pull request's latest commit. Keep both
  triggers in one file. When there is no such report, run the workflow again.
- **The status belongs to the commit:** two open pull requests with the same head commit share it, and
  the run that ends last decides for both. Open the second one from a branch with a commit of its own.
- **When the check itself fails:** run the workflow again for this commit.
  - The `storydiff-rn` status becomes `error` with the reason, also when it was green before, if the
    saved report cannot be found, fetched, unpacked or read (for example because another version of the
    action made it) or GitHub's API fails while the comments are read or written, or while the access of
    an approver is read.
  - The status stays as it was, also a green one, if an approval comment's run cannot read the pull
    request, if the saved report has expired (that run passes), or if GitHub does not accept the new status.
- **What the workflow's `concurrency` group cannot prevent:** GitHub keeps one waiting run per group,
  and a new one replaces it. None of these cases approves a change by itself:
  - An approval comment of an owner, member or collaborator, written just after a push while the run
    before it is still being cancelled, replaces the run of the new commit. The commit then gets the
    `storydiff-rn` status `error`, not a comparison: re-run the cancelled run, or push again.
  - When GitHub does not report someone with write access as an owner, member or collaborator, their
    comment runs outside the group, at the same time as other runs. The one that ends last sets the
    status, so it can be out of date, also green after an approval was withdrawn, until the next run.
    The same goes for the comment of anyone else when GitHub does not say what access they have.
  - A fork's pull request runs its own workflow file, which can name any group and so cancel or
    replace the runs of another pull request. Check that the latest commit has a finished run.
- **Pull requests from forks:** a fork's run uses the fork's own code and workflow, so its
  screenshots show what its author chose to show. The comment warns about it: read the code before
  you approve, and do not rely on the `storydiff-rn` status alone.

Added and removed stories never block. A story that cannot be captured, on the PR or on its base,
fails the capture job. That blocks too, and no approval covers it: fix the cause or re-run the job.
A pull request cannot fix a story that always fails on its base: fix it on the base branch first, or
skip it by adding its name to `ignore-story-names`.

## Modes

| Mode                            | Runs on            | What it does                                                                                                                                                 |
| ------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `capture` + `platform: ios`     | macOS runner       | Boots an iOS simulator and captures every story for the PR head and its base. Uploads the screenshots as an artifact.                                        |
| `capture` + `platform: android` | Linux runner (KVM) | The same on an Android emulator ([android-emulator-runner](https://github.com/ReactiveCircus/android-emulator-runner)).                                      |
| `report`                        | any                | Diffs each platform against its own base, posts the comment and sets the `storydiff-rn` status. On `approve changes …` comments it only re-checks approvals. |

## How screenshots are taken

**Where the scripts live:** this folder's [`scripts/`](scripts) holds what is React Native-specific: `device.ts` (with `expo-go.ts`), `capture.ts` (with `metro.ts`, `channel.ts`, `driver.ts`, `screen.ts`, `app.ts` and `stories.ts`) and `capture-pr.sh`, plus a `package.json` that marks them as ES modules for Node's type stripping. The diff, the PR comment and status, the image uploads and the head/base checkout (`diff.ts`, `evaluate.ts`, `publish-attachments.ts`, `status.ts`, `capture-head-and-base.sh`) are shared with the other native actions in [`packages/native-core`](../../packages/native-core). The accessibility checks come from [`packages/cli/src/native-a11y`](../../packages/cli/src/native-a11y). The action runs a copy of all three from `$RUNNER_TEMP` and installs only what they need from npm (effect, pixelmatch and pngjs).

1. `device.ts` prepares the device:
   - the status bar shows 9:41 with full battery
   - animations are off
   - on Android, Expo Go is pre-installed with its runtime permissions granted
   - on iOS, links open Expo Go without asking
2. `capture.ts` starts `npx expo start --<platform> --localhost --no-dev --minify` in `working-directory` with:
   - `STORYBOOK_ENABLED=true`: Metro swaps the app entry for `.rnstorybook/index.ts`
   - `STORYBOOK_DISABLE_UI=true`: the story renders without the on-device sidebar
   - `STORYBOOK_WS_HOST/PORT`: the address of the channel server the app connects to
3. Stories come from the channel server's `GET /index.json`. Each one is opened with `POST /select-story-sync/<id>`. The screen is captured once it has moved off the previous story and two frames match. Then the app is asked over the same channel where the story is and what is in it, which needs [the decorator](#accessibility): a story that scrolls is laid out as high as its content and captured in parts, which are joined, the rows above and below what the story draws are cut off, and, unless `a11y` is `false`, its elements are checked. Without the decorator a screenshot is the whole screen. This repeats for each appearance (`light`, `dark`).
4. `capture-pr.sh` does this for the PR head, then (through native-core's `capture-head-and-base.sh`) runs `git checkout --force` to the base commit and does it again on the same device.

## Inputs

| Input                  | Default                                                     | Description                                                                                                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                 | required                                                    | `capture` or `report`.                                                                                                                                                                                                              |
| `platform`             |                                                             | `capture`: `ios` or `android`.                                                                                                                                                                                                      |
| `working-directory`    | `.`                                                         | `capture`: the Expo app's folder, relative to the repository root (for monorepos).                                                                                                                                                  |
| `start-command`        | `npx expo start --<platform> --localhost --no-dev --minify` | `capture`: starts Metro in `working-directory` and opens the app on the device.                                                                                                                                                     |
| `config-path`          | `.rnstorybook`                                              | `capture`: Storybook config folder, relative to `working-directory`. A commit without it records no stories.                                                                                                                        |
| `ios-device`           | first iPhone on the newest runtime                          | `capture`: simulator name, e.g. `iPhone 16`.                                                                                                                                                                                        |
| `android-api-level`    | `34`                                                        | `capture`: emulator API level.                                                                                                                                                                                                      |
| `android-profile`      | `pixel_7`                                                   | `capture`: emulator hardware profile.                                                                                                                                                                                               |
| `themes`               | `light,dark`                                                | `capture`: device appearances to capture.                                                                                                                                                                                           |
| `ws-port`              | `7007`                                                      | `capture`: Storybook channel server port.                                                                                                                                                                                           |
| `ready-timeout`        | `600`                                                       | `capture`: seconds to wait for Metro and the app (includes installing Expo Go).                                                                                                                                                     |
| `ignore-story-names`   | `All Variants`                                              | `capture`: comma-separated story-name substrings to skip.                                                                                                                                                                           |
| `a11y`                 | `true`                                                      | **On main, coming in v3.** `capture`: check every story for accessibility and list the issues in the comment (see [Accessibility](#accessibility)). Needs the decorator in the app. Never fails the check. Set `false` to turn off. |
| `min-diff-pixels`      | `20`                                                        | `report`: ignore smaller diffs.                                                                                                                                                                                                     |
| `pixelmatch-threshold` | `0.03`                                                      | `report`: per-pixel color tolerance (0–1, lower is stricter). Base and head come from the same device, so unchanged stories match exactly; pixelmatch's 0.1 would miss subtle color-token changes.                                  |
| `attachment-token`     |                                                             | `report`: user PAT or OAuth token with push access, for image uploads.                                                                                                                                                              |
| `github-token`         | `${{ github.token }}`                                       | Comments, statuses, artifacts.                                                                                                                                                                                                      |

## Accessibility

> **On main, coming in v3.** The action checks accessibility from `krystxf/storydiff/actions/react-native@main`; `@v2` does not. The decorator is in `storydiff-cli` on npm today, and the [CLI](../../README.md#react-native-stories) uses it on your machine.

Each story is checked for text contrast (WCAG 1.4.3, colors measured in the screenshot), accessible
names on pressable elements, text inputs and images (WCAG 4.1.2, 1.1.1) and touch target size (WCAG 2.5.8, and
the 44 pt / 48 dp platform minimum), from what the app reports about each element. The rules and
what they check are in the [main README](../../README.md#accessibility-of-react-native-stories).
The app reports through a Storybook decorator, which needs `storydiff-cli` as a dev dependency:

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

The PR comment then gets a line with the number of issues and how many are new, and lists them per
screenshot (the ones with new issues first). As in the web action, accessibility is informational:
it never changes the `storydiff-rn` status. Issues are new when the base did not have the same rule
on the same element (its path from the story root, with its text or name); a base commit without
the decorator has no results, so nothing is marked new. Its screenshots are of the whole screen, so
the pull request that adds the decorator shows every story as changed, once. Without the decorator nothing is checked,
the comment has no accessibility line, and the capture log says why.

## Notes

- **iOS runner:** `macos-15-intel` is used because hosted arm64 macOS runners often go unassigned for lack of capacity. Expo Go's simulator build is universal. Booting the simulator there can take about 10 minutes, so keep `timeout-minutes` generous.
- **Expo Go on Android** relaunches its cached production bundle. Each pass clears Expo Go's data, so the base pass really runs the base code.
- **Recovery:** Expo Go can fail to load the bundle or crash mid-capture. If no story renders within 180 s of opening, the app is reopened (at most 3 times). If the start command quits before a story renders, as Expo CLI does when a slow simulator does not open the app in time, the pass starts again (at most twice). If a story stops rendering mid-capture, the app is reopened and that story retried (at most 3 times per pass). Once those reopens are used up, the pass stops when 2 stories in a row don't render, instead of retrying each remaining story for about 20 s. Every launch, including a reopen, happens in the first theme, so screenshots don't depend on whether a reopen happened. A failed capture uploads Metro logs, a screenshot of the device and Expo Go's crash logs.
- **Fork PRs** normally lack the secret and write permissions that publishing needs.

### If the app crashes during capture

The channel server answers "rendered" for a story as soon as Storybook in the app takes it, also when the screen shows Expo Go's "Something went wrong" page instead. So the capture also watches the screenshots. When 3 stories in a row get identical screenshots, or a pass over the stories ends, it selects a story that looked different before them (or, at the start of a pass, up to 3 later stories, of other components first) and checks that the screen changes. If it does, the stories just look alike. If it doesn't, the app has stopped rendering: it is reopened once and the stories since the last good one are captured again. If the screen is stuck a second time, the capture fails instead of reporting every story as changed:

- the job fails, and the `storydiff-rn` status says that the app did not render the stories, which is not a visual change
- the screen it was stuck on is saved as `stuck-screen.png`, in the `storydiff-rn-logs-…` artifact next to `metro.log`
- no screenshots are uploaded, so no report or comment is made from them

Re-run the job: a crash on a cold emulator is usually a one-off. If it happens again, the app's error is in `metro.log`. A Storybook of at most 3 stories that all look the same only gets a warning, since there's nothing else to compare. To turn the check off, set `STORYDIFF_SAME_SCREEN_CHECK: 'false'` in the capture job's `env`. The capture also warns when switching to dark mode changed no screenshot at all: either the switch didn't reach the app, or the app ignores the device appearance.

## Demo

[storydiff-demo](https://github.com/krystxf/storydiff-demo) runs this action for its Expo app in `apps/native`, next to the web action for `apps/web`, the SwiftUI action for `apps/ios` and the Compose action for `apps/android`.
