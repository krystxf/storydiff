# storydiff for SwiftUI

Visual regression for **SwiftUI** on an iOS simulator. You describe your views as stories in Swift. An XCTest renders every story in light and dark mode, for the PR and for its base commit, on the same simulator. The result is a **single, auto-updating PR comment** with before/after/diff images, and changed stories block the `storydiff-ios` status until someone approves them. No external services; works in private repos.

This folder holds both halves: the `Storydiff` Swift package (stories, the capture test and an in-app story browser) and the GitHub Action that runs it, `krystxf/storydiff/ios@v2`. The package's manifest is the repository's root [`Package.swift`](../../Package.swift), because Swift Package Manager only reads one there.

It is the SwiftUI member of the storydiff family. The [web action](../../README.md) does the same for web Storybook, [`actions/android`](../android) for Jetpack Compose and [`actions/react-native`](../react-native) for React Native Storybook. They all use the same comment, approval syntax and diffing, and can run in one repo because each reports under its own name (`storydiff`, `storydiff-ios`, `storydiff-android`, `storydiff-rn`).

## Requirements

- An iOS 17+ app in an Xcode project or workspace (Xcode 16 or later), with a unit test target hosted by the app.
- A macOS runner with Xcode and an iOS simulator runtime for `capture`. `report` runs on any runner.
- Node 24 in the workflow (22.19 or newer works). The action's scripts are TypeScript, run through Node's type stripping.

## Quickstart

1. **Add the Swift package.** In Xcode, choose File › Add Package Dependencies…, enter `https://github.com/krystxf/storydiff` (version 2.5.0 or later), and add the `Storydiff` library to your app target. The unit test target must be hosted by the app (its Host Application is the app, which is Xcode's default): it imports Storydiff through the app and finds the app's stories there.

2. **Write stories.** A story is a named SwiftUI view. Group them in a `StoryCollection` subclass, usually next to the component:

   ```swift
   import Storydiff
   import SwiftUI

   final class HintRowStories: StoryCollection {   // found automatically, no registration
       override class var title: String { "Components/HintRow" }
       override class var stories: [Story] {
           [
               Story("Default") { HintRow() },
               Story("Custom content") { HintRow(title: "Open Storybook", hint: "…") },
               // Story("Screen", layout: .fullscreen) { … }   layouts: .padded (default), .centered, .fullscreen
           ]
       }
   }
   ```

   `title` works like a Storybook title (it defaults to the class name without `Stories`): it groups stories, and the PR comment and approvals use it. A story's id is made of the letters a-z and the digits of its title and name: `Components/HintRow › Custom content` becomes `components-hintrow--custom-content`. Each story needs an id of its own, so two stories that differ only in other characters (`ボタン` and `カード`) count as duplicates.

   To browse the stories in the running app, show `StoryBrowser()`, a SwiftUI view that lists every story (the equivalent of on-device Storybook). For example, put it behind a debug menu.

3. **Add the capture test** to the unit test target:

   ```swift
   import XCTest
   import Storydiff

   final class StorydiffTests: XCTestCase {
       @MainActor func testStories() throws { try StoryCapture.run() }
   }
   ```

4. **Create the secret.** Add a repository Actions secret named `STORYDIFF_ATTACHMENT_TOKEN`. Its value must be a user PAT or OAuth token with push access to the repository. The Actions `GITHUB_TOKEN` can't upload images as PR attachments.

5. **Add the workflow**, for example `.github/workflows/storydiff-ios.yml`:

   ```yaml
   name: Storydiff (SwiftUI)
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
       storydiff-ios-${{ (github.event_name == 'pull_request' ||
       (github.event.comment.user.type != 'Bot' &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
       (contains(github.event.comment.body, 'approve change') ||
       contains(github.event.changes.body.from, 'approve change')))) &&
       (github.event.pull_request.number || github.event.issue.number) || github.run_id }}
     cancel-in-progress: ${{ github.event_name == 'pull_request' }}

   jobs:
     # Screenshots of the PR and its base, on one simulator.
     capture:
       if: github.event_name == 'pull_request'
       runs-on: xcode-27
       timeout-minutes: 60
       permissions:
         contents: read  # check out the PR and its base commit
         statuses: write # show progress in the storydiff-ios status
       steps:
         - uses: actions/checkout@v7
           with:
             fetch-depth: 0 # needed to capture the base commit
             persist-credentials: false # nothing pushes: keep the token out of .git/config
         - uses: actions/setup-node@v7
           with:
             node-version: 24
         - uses: krystxf/storydiff/ios@v2
           with:
             mode: capture
             project: MyApp.xcodeproj
             scheme: MyApp
             test: MyAppTests/StorydiffTests
             device: iPhone 17

     # The comment and status. Approval comments, and edits that take one out, only re-run this job.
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
         statuses: write      # set the storydiff-ios status
       steps:
         - uses: actions/setup-node@v7
           with:
             node-version: 24
         - uses: krystxf/storydiff/ios@v2
           with:
             mode: report
             attachment-token: ${{ secrets.STORYDIFF_ATTACHMENT_TOKEN }}
   ```

   > **On main, coming in v3.** The action moves to `krystxf/storydiff/actions/ios`. To try `main`, use `krystxf/storydiff/actions/ios@main` in both jobs, pinned to a commit SHA rather than `@main` in a workflow you rely on: `main` changes with every merge. See [Upgrading](../../README.md#upgrading).

6. Keep the workflow on the default branch, because GitHub runs `issue_comment` workflows from there.
7. Optionally, require the **`storydiff-ios`** status in branch protection.

**Monorepos:** point `working-directory` at the folder with the Xcode project, for example `working-directory: apps/ios`. A base commit that has no stories yet records none, so every story shows up as added. The action supports one app per repository: a second one shares the `storydiff-ios` status and the comment, and hides the changes of the first.

## Inputs

| Input                  | Default                            | Description                                                                                                                                                                                                           |
| ---------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                 | required                           | `capture` or `report`.                                                                                                                                                                                                |
| `working-directory`    | `.`                                | `capture`: folder of the Xcode project or workspace, relative to the repository root. xcodebuild runs here.                                                                                                           |
| `project`              |                                    | `capture`: `.xcodeproj` to test, relative to `working-directory`.                                                                                                                                                     |
| `workspace`            |                                    | `capture`: `.xcworkspace` to test, relative to `working-directory`. Set `project` or `workspace`, not both. With neither, the action uses the only `.xcworkspace` in `working-directory`, else the only `.xcodeproj`. |
| `scheme`               |                                    | `capture`, required: the scheme to test.                                                                                                                                                                              |
| `test`                 | all tests of the scheme            | `capture`: `-only-testing` identifier of the capture test, e.g. `MyAppTests/StorydiffTests`.                                                                                                                          |
| `device`               | first iPhone on the newest runtime | `capture`: simulator name, e.g. `iPhone 17`. Only runtimes the selected Xcode supports count.                                                                                                                         |
| `themes`               | `light,dark`                       | `capture`: appearances to capture.                                                                                                                                                                                    |
| `ignore-story-names`   | `All Variants`                     | `capture`: comma-separated, case-insensitive story-name substrings to skip.                                                                                                                                           |
| `xcodebuild-args`      |                                    | `capture`: extra xcodebuild arguments on one line, split like a shell would, e.g. `-skipMacroValidation CODE_SIGNING_ALLOWED=NO`.                                                                                     |
| `min-diff-pixels`      | `20`                               | `report`: ignore smaller diffs.                                                                                                                                                                                       |
| `pixelmatch-threshold` | `0.03`                             | `report`: per-pixel color tolerance (0–1, lower is stricter). Base and head come from the same simulator, so unchanged stories match exactly; pixelmatch's 0.1 would miss subtle color changes.                       |
| `attachment-token`     |                                    | `report`: user PAT or OAuth token with push access, for image uploads.                                                                                                                                                |
| `github-token`         | `${{ github.token }}`              | Comments, statuses, artifacts.                                                                                                                                                                                        |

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
- **What an approval covers:** the stories it names, in both themes, as the report shows them when the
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
  - The `storydiff-ios` status becomes `error` with the reason, also when it was green before, if the
    saved report cannot be found, fetched, unpacked or read (for example because another version of the
    action made it) or GitHub's API fails while the comments are read or written, or while the access of
    an approver is read.
  - The status stays as it was, also a green one, if an approval comment's run cannot read the pull
    request, if the saved report has expired (that run passes), or if GitHub does not accept the new status.
- **What the workflow's `concurrency` group cannot prevent:** GitHub keeps one waiting run per group,
  and a new one replaces it. None of these cases approves a change by itself:
  - An approval comment of an owner, member or collaborator, written just after a push while the run
    before it is still being cancelled, replaces the run of the new commit. The commit then gets the
    `storydiff-ios` status `error`, not a comparison: re-run the cancelled run, or push again.
  - When GitHub does not report someone with write access as an owner, member or collaborator, their
    comment runs outside the group, at the same time as other runs. The one that ends last sets the
    status, so it can be out of date, also green after an approval was withdrawn, until the next run.
    The same goes for the comment of anyone else when GitHub does not say what access they have.
  - A fork's pull request runs its own workflow file, which can name any group and so cancel or
    replace the runs of another pull request. Check that the latest commit has a finished run.
- **Pull requests from forks:** a fork's run uses the fork's own code and workflow, so its
  screenshots show what its author chose to show. The comment warns about it: read the code before
  you approve, and do not rely on the `storydiff-ios` status alone.

Added and removed stories never block. A story that cannot be captured, on the PR or on its base,
fails the capture job. That blocks too, and no approval covers it: fix the cause or re-run the job.
A pull request cannot fix a story that always fails on its base: fix it on the base branch first, or
skip it by adding its name to `ignore-story-names`.

## Modes

| Mode      | Runs on                 | What it does                                                                                                                                 |
| --------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `capture` | macOS runner with Xcode | Boots an iOS simulator and runs the capture test for the PR head and its base. Uploads the screenshots as an artifact.                       |
| `report`  | any                     | Diffs head against base, posts the comment and sets the `storydiff-ios` status. On `approve changes …` comments it only re-checks approvals. |

## How screenshots are taken

**Where the scripts live:** this folder's [`scripts/`](scripts) holds what is iOS-specific: `device.ts`, `capture.ts` (with `xcodebuild.ts`, which runs xcodebuild) and `capture-pr.sh`, plus a `package.json` that marks them as ES modules for Node's type stripping. The diff, the PR comment and status, the image uploads and the head/base checkout (`diff.ts`, `evaluate.ts`, `publish-attachments.ts`, `status.ts`, `capture-head-and-base.sh`) are shared with the other native actions in [`packages/native-core`](../../packages/native-core). The action runs a copy of both from `$RUNNER_TEMP` and installs only what they need from npm (effect, pixelmatch and pngjs).

1. `device.ts` picks the simulator: the `device` input, else the first iPhone on the newest iOS runtime the selected Xcode supports. It boots it, waits for `simctl bootstatus`, and pins the status bar to 9:41 with full battery and signal.
2. `capture.ts` checks whether the commit has stories, meaning some `*.swift` file under `working-directory` contains `import Storydiff`. If none does, it records no stories and builds nothing.
3. Otherwise it runs, in `working-directory`:

   ```sh
   TEST_RUNNER_STORYDIFF_OUTPUT_DIR=<out> TEST_RUNNER_STORYDIFF_THEMES=light,dark \
   TEST_RUNNER_STORYDIFF_IGNORE_STORY_NAMES='All Variants' \
   xcodebuild test -project MyApp.xcodeproj -scheme MyApp \
     -destination 'platform=iOS Simulator,id=<udid>' -only-testing:MyAppTests/StorydiffTests \
     -derivedDataPath "$RUNNER_TEMP/storydiff-ios/DerivedData" -resultBundlePath <out>/result.xcresult \
     -parallel-testing-enabled NO <xcodebuild-args>
   ```

   xcodebuild strips the `TEST_RUNNER_` prefix, so the test sees `STORYDIFF_OUTPUT_DIR` and the rest. The full output goes to `<out>/xcodebuild.log`; the job log only shows a short summary.

4. `StoryCapture.run()` finds every `StoryCollection` and renders each story in its own window, with the appearance forced to light or dark and a fixed Dynamic Type size and locale. It writes `<id>__<theme>.png` per story and theme, plus `manifest.json`.
5. `capture-pr.sh` does this for the PR head, then (through native-core's `capture-head-and-base.sh`) runs `git checkout --force` to the base commit and does it again on the same simulator in the same job. Both builds share one DerivedData folder, so the base build only recompiles what the PR changed.
6. The report job compares every head screenshot with its base screenshot using [pixelmatch](https://github.com/mapbox/pixelmatch).

## Demo

[storydiff-demo](https://github.com/krystxf/storydiff-demo) has a SwiftUI app in `apps/ios` (`StorydiffDemo.xcodeproj`) that mirrors the components of its Expo app (`apps/native`), each with stories. Run the app to browse them in `StoryBrowser`.

Its [`storydiff-ios.yml`](https://github.com/krystxf/storydiff-demo/blob/main/.github/workflows/storydiff-ios.yml) workflow runs this action on the demo for every PR that touches `apps/ios`. [This PR](https://github.com/krystxf/storydiff-demo/pull/29) changes some components and shows the resulting comment. To check an unreleased change to the action, point that workflow's `uses:` at your branch, e.g. `krystxf/storydiff/actions/ios@my-branch`.

## Notes

- **Runner:** `xcode-27` is GitHub's newest GA arm64 macOS image: macOS 27 with Xcode 27.0, 27.1 (default) and 27.2. Set `DEVELOPER_DIR` on the job to use another Xcode, for example `/Applications/Xcode_27.2.app/Contents/Developer`, as the demo workflow does. The simulator's iOS version follows the selected Xcode. On that image, the only iPhone on Xcode 27.1's newest runtime (iOS 27.1) is the iPhone Duo, so set `device` if you want a regular iPhone.
- **Signing:** simulator builds normally need no signing. If your project insists, add `CODE_SIGNING_ALLOWED=NO` to `xcodebuild-args`. Packages with Swift macros or build plugins need `-skipMacroValidation` or `-skipPackagePluginValidation` on CI.
- **Parallel testing** is turned off, so the test runs on the prepared simulator instead of on clones of it.
- **Failures:** a build error, a failing test, a missing `manifest.json` or a story that fails to render fails the capture job. Then the `storydiff-ios-logs-<pr>-<sha>-ios` artifact holds `xcodebuild.log` and the zipped result bundle, for head and base. Open `result.xcresult` in Xcode for test failures and attachments.
- **On your machine:** `npx storydiff-cli` in the folder of the Xcode project compares your working tree with its base on a simulator. See [iOS and Android apps](../../README.md#ios-and-android-apps).
- **Running a capture locally:** in a clone of this repository, run `pnpm install --filter @storydiff/native-core --filter storydiff-monorepo`, then, from `actions/ios` and with [storydiff-demo](https://github.com/krystxf/storydiff-demo) cloned next to the repository:

  ```sh
  udid=$(node scripts/device.ts --device "iPhone 17")   # boots it
  node scripts/capture.ts --device-id "$udid" --out /tmp/storydiff \
    --app-dir ../../../storydiff-demo/apps/ios --scheme StorydiffDemo --test StorydiffDemoTests/StorydiffTests
  ```

- **Fork PRs** normally lack the secret and write permissions that publishing needs.
