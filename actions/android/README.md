# storydiff for Jetpack Compose

Visual regression for **Jetpack Compose** on an Android emulator. You describe your composables as stories in Kotlin. An instrumented test renders every story in light and dark mode, for the PR and for its base commit, on the same emulator. The result is a **single, auto-updating PR comment** with before/after/diff images, and changed stories block the `storydiff-android` status until someone approves them. No external services; works in private repos.

This folder holds both halves: the Kotlin libraries (stories, the capture and an in-app story browser), built by [JitPack](https://jitpack.io) from this repository's tags, and the GitHub Action that runs them, `krystxf/storydiff/android@v2`.

It is the Compose member of the storydiff family. The [web action](../../README.md) does the same for web Storybook, [`actions/ios`](../ios) for SwiftUI and [`actions/react-native`](../react-native) for React Native Storybook. They all use the same comment, approval syntax and diffing, and can run in one repo because each reports under its own name (`storydiff`, `storydiff-ios`, `storydiff-android`, `storydiff-rn`).

## Requirements

- An Android app with Jetpack Compose, built with Gradle (a `gradlew` in the repository), minSdk 24 or higher.
- A Linux runner with KVM for `capture`; GitHub's `ubuntu-latest` has it, the Android SDK and a JDK. `report` runs on any runner.
- Node 24 in the workflow (22.19 or newer works). The action's scripts are TypeScript, run through Node's type stripping.

## Quickstart

1. **Add the libraries.** Add JitPack to the repositories in `settings.gradle.kts`:

   ```kotlin
   dependencyResolutionManagement {
       repositories {
           google()
           mavenCentral()
           maven("https://jitpack.io") { content { includeGroup("com.github.krystxf.storydiff") } }
       }
   }
   ```

   Then, in the app module, with `<tag>` a release of this repository such as `v2.6.0`:

   ```kotlin
   dependencies {
       implementation("com.github.krystxf.storydiff:storydiff:<tag>")
       androidTestImplementation("com.github.krystxf.storydiff:storydiff-test:<tag>")
       debugImplementation("androidx.compose.ui:ui-test-manifest") // the activity the test renders in
   }
   ```

   The module needs `testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"` in its `defaultConfig`.

2. **Write stories.** A story is a named composable. Group them in a `StoryCollection`, usually an `object` next to the component:

   ```kotlin
   import dev.storydiff.Story
   import dev.storydiff.StoryCollection

   object HintRowStories : StoryCollection("Components/HintRow") {
       override val stories = listOf(
           Story("Default") { HintRow() },
           Story("Custom content") { HintRow(title = "Open Storybook", hint = "npm run storybook") },
           // Story("Screen", layout = StoryLayout.Fullscreen) { … }   layouts: Padded (default), Centered, Fullscreen
       )
   }
   ```

   The title works like a Storybook title (it defaults to the class name without `Stories`): it groups stories, and the PR comment and approvals use it. A story's id is made of the letters a-z and the digits of its title and name: `Components/HintRow › Custom content` becomes `components-hintrow--custom-content`. Each story needs an id of its own, so two stories that differ only in other characters (`ボタン` and `カード`) count as duplicates.

3. **List them in a catalog.** Kotlin can't find an app's classes at runtime, so the collections are listed once. The optional decorator wraps every story, typically in the app's theme:

   ```kotlin
   val AppStories = StoryCatalog(
       listOf(HintRowStories, ThemedTextStories, HomeScreenStories),
       decorator = { content -> AppTheme { content() } },
   )
   ```

   To browse the stories in the running app, show `StoryBrowser(AppStories, onClose = { … })`, a composable that lists every story with a light/dark switch (the equivalent of on-device Storybook). For example, put it behind a debug menu.

4. **Add the capture test** to `src/androidTest`:

   ```kotlin
   import androidx.compose.ui.test.junit4.v2.createComposeRule
   import dev.storydiff.StoryCapture
   import org.junit.Rule
   import org.junit.Test

   class StorydiffTest {
       @get:Rule val compose = createComposeRule()

       @Test fun stories() = StoryCapture.run(compose, AppStories)
   }
   ```

5. **Create the secret.** Add a repository Actions secret named `STORYDIFF_ATTACHMENT_TOKEN`. Its value must be a user PAT or OAuth token with push access to the repository. The Actions `GITHUB_TOKEN` can't upload images as PR attachments.

6. **Add the workflow**, for example `.github/workflows/storydiff-android.yml`:

   ```yaml
   name: Storydiff (Jetpack Compose)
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
       storydiff-android-${{ (github.event_name == 'pull_request' ||
       (github.event.comment.user.type != 'Bot' &&
       contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association) &&
       (contains(github.event.comment.body, 'approve change') ||
       contains(github.event.changes.body.from, 'approve change')))) &&
       (github.event.pull_request.number || github.event.issue.number) || github.run_id }}
     cancel-in-progress: ${{ github.event_name == 'pull_request' }}

   jobs:
     # Screenshots of the PR and its base, on one emulator.
     capture:
       if: github.event_name == 'pull_request'
       runs-on: ubuntu-latest
       timeout-minutes: 60
       permissions:
         contents: read  # check out the PR and its base commit
         statuses: write # show progress in the storydiff-android status
       steps:
         - uses: actions/checkout@v7
           with:
             fetch-depth: 0 # needed to capture the base commit
             persist-credentials: false # nothing pushes: keep the token out of .git/config
         - uses: actions/setup-java@v6
           with:
             distribution: temurin
             java-version: 17
         - uses: gradle/actions/setup-gradle@v6
           with:
             cache-provider: basic # the open-source cache; the default one falls under Gradle's Terms of Use
         - uses: actions/setup-node@v7
           with:
             node-version: 24
         - uses: krystxf/storydiff/android@v2
           with:
             mode: capture
             module: app
             test: com.example.StorydiffTest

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
         statuses: write      # set the storydiff-android status
       steps:
         - uses: actions/setup-node@v7
           with:
             node-version: 24
         - uses: krystxf/storydiff/android@v2
           with:
             mode: report
             attachment-token: ${{ secrets.STORYDIFF_ATTACHMENT_TOKEN }}
   ```

   > **On main, coming in v3.** The action moves to `krystxf/storydiff/actions/android`. To try `main`, use `krystxf/storydiff/actions/android@main` in both jobs, pinned to a commit SHA rather than `@main` in a workflow you rely on: `main` changes with every merge. See [Upgrading](../../README.md#upgrading).

7. Keep the workflow on the default branch, because GitHub runs `issue_comment` workflows from there.
8. Optionally, require the **`storydiff-android`** status in branch protection.

**Monorepos:** point `working-directory` at the folder with `gradlew`, for example `working-directory: apps/android`. A base commit that has no stories yet records none, so every story shows up as added. The action supports one app per repository: a second one shares the `storydiff-android` status and the comment, and hides the changes of the first.

## Inputs

| Input                  | Default                              | Description                                                                                                                                  |
| ---------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`                 | required                             | `capture` or `report`.                                                                                                                       |
| `working-directory`    | `.`                                  | `capture`: folder with the Gradle wrapper, relative to the repository root. Gradle runs here.                                                |
| `module`               | `app`                                | `capture`: Gradle project with the capture test, e.g. `app` or `feature:catalog`.                                                            |
| `variant`              | `debug`                              | `capture`: build variant to build and test, e.g. `freeDebug`. It must be debuggable.                                                         |
| `test`                 | all instrumented tests of the module | `capture`: fully qualified class of the capture test, e.g. `com.example.StorydiffTest`.                                                      |
| `api-level`            | `35`                                 | `capture`: emulator API level.                                                                                                               |
| `target`               | `google_apis`                        | `capture`: system image target.                                                                                                              |
| `arch`                 | `x86_64`                             | `capture`: system image ABI (`arm64-v8a` on Apple silicon runners).                                                                          |
| `profile`              | `pixel_7`                            | `capture`: emulator hardware profile.                                                                                                        |
| `themes`               | `light,dark`                         | `capture`: appearances to capture.                                                                                                           |
| `ignore-story-names`   | `All Variants`                       | `capture`: comma-separated, case-insensitive story-name substrings to skip.                                                                  |
| `gradle-args`          |                                      | `capture`: extra Gradle arguments on one line, split like a shell would.                                                                     |
| `min-diff-pixels`      | `20`                                 | `report`: ignore smaller diffs.                                                                                                              |
| `pixelmatch-threshold` | `0.03`                               | `report`: per-pixel color tolerance (0–1, lower is stricter). Base and head come from the same emulator, so unchanged stories match exactly. |
| `attachment-token`     |                                      | `report`: user PAT or OAuth token with push access, for image uploads.                                                                       |
| `github-token`         | `${{ github.token }}`                | Comments, statuses, artifacts.                                                                                                               |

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
  - The `storydiff-android` status becomes `error` with the reason, also when it was green before, if the
    saved report cannot be found, fetched, unpacked or read (for example because another version of the
    action made it) or GitHub's API fails while the comments are read or written, or while the access of
    an approver is read.
  - The status stays as it was, also a green one, if an approval comment's run cannot read the pull
    request, if the saved report has expired (that run passes), or if GitHub does not accept the new status.
- **What the workflow's `concurrency` group cannot prevent:** GitHub keeps one waiting run per group,
  and a new one replaces it. None of these cases approves a change by itself:
  - An approval comment of an owner, member or collaborator, written just after a push while the run
    before it is still being cancelled, replaces the run of the new commit. The commit then gets the
    `storydiff-android` status `error`, not a comparison: re-run the cancelled run, or push again.
  - When GitHub does not report someone with write access as an owner, member or collaborator, their
    comment runs outside the group, at the same time as other runs. The one that ends last sets the
    status, so it can be out of date, also green after an approval was withdrawn, until the next run.
    The same goes for the comment of anyone else when GitHub does not say what access they have.
  - A fork's pull request runs its own workflow file, which can name any group and so cancel or
    replace the runs of another pull request. Check that the latest commit has a finished run.
- **Pull requests from forks:** a fork's run uses the fork's own code and workflow, so its
  screenshots show what its author chose to show. The comment warns about it: read the code before
  you approve, and do not rely on the `storydiff-android` status alone.

Added and removed stories never block. A story that cannot be captured, on the PR or on its base,
fails the capture job. That blocks too, and no approval covers it: fix the cause or re-run the job.
A pull request cannot fix a story that always fails on its base: fix it on the base branch first, or
skip it by adding its name to `ignore-story-names`.

## Modes

| Mode      | Runs on               | What it does                                                                                                                                                                                              |
| --------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `capture` | Linux runner with KVM | Starts an emulator ([android-emulator-runner](https://github.com/ReactiveCircus/android-emulator-runner)) and runs the capture test for the PR head and its base. Uploads the screenshots as an artifact. |
| `report`  | any                   | Diffs head against base, posts the comment and sets the `storydiff-android` status. On `approve changes …` comments it only re-checks approvals.                                                          |

## How screenshots are taken

**Where the scripts live:** this folder's [`scripts/`](scripts) holds what is Android-specific: `device.ts`, `capture.ts` (with `apks.ts`, which builds the APKs, and `instrument.ts`, which runs the test) and `capture-pr.sh`, plus a `package.json` that marks them as ES modules for Node's type stripping. The diff, the PR comment and status, the image uploads and the head/base checkout (`diff.ts`, `evaluate.ts`, `publish-attachments.ts`, `status.ts`, `capture-head-and-base.sh`) are shared with the other native actions in [`packages/native-core`](../../packages/native-core). The action runs a copy of both from `$RUNNER_TEMP` and installs only what they need from npm (effect, pixelmatch and pngjs).

1. `device.ts` waits for the emulator to boot and turns off animations.
2. `capture.ts` checks whether the commit has stories, meaning some `*.kt` file under `working-directory` imports from `dev.storydiff`. If none does, it records no stories and builds nothing.
3. Otherwise it runs, in `working-directory`, `./gradlew :app:assembleDebug :app:assembleDebugAndroidTest <gradle-args>`, installs both APKs, and starts the test:

   ```sh
   adb shell am instrument -w -e class com.example.StorydiffTest \
     -e storydiffThemes light,dark -e storydiffIgnoreStoryNames 'All Variants' \
     com.example.test/androidx.test.runner.AndroidJUnitRunner
   ```

   The Gradle and test output go to `gradle.log` and `instrument.log`, the device log to `logcat.txt`; the job log only shows a short summary.

4. `StoryCapture.run()` renders each story in the test's activity with night mode forced on or off (so `isSystemInDarkTheme()` and `-night` resources follow it), font scale 1 and locale en-US, and the Compose clock paused, so animations sit at a fixed point in time. A padded or centered story is as tall as its content, captured in screen-sized tiles when it's taller than the screen. It writes `<id>__<theme>.png` per story and theme, plus `manifest.json`, to the app's internal storage, which `capture.ts` copies out with `adb exec-out run-as`.
5. `capture-pr.sh` does this for the PR head, then (through native-core's `capture-head-and-base.sh`) runs `git checkout --force` to the base commit and does it again on the same emulator in the same job.
6. The report job compares every head screenshot with its base screenshot using [pixelmatch](https://github.com/mapbox/pixelmatch).

## Demo

[storydiff-demo](https://github.com/krystxf/storydiff-demo) has a Compose app in `apps/android` that mirrors the components of its Expo app (`apps/native`) and SwiftUI app (`apps/ios`), each with stories. Its [`storydiff-android.yml`](https://github.com/krystxf/storydiff-demo/blob/main/.github/workflows/storydiff-android.yml) workflow runs this action on it for every PR that touches `apps/android`.

To try an unreleased change to the libraries in an app, build it against a checkout of this repository: `./gradlew --include-build path/to/storydiff/actions/android …` replaces the JitPack artifacts with the local modules.

## Notes

- **Emulator:** the capture uses software rendering (`-gpu swiftshader_indirect`), so the same commit always renders the same pixels. Screenshots don't include the status or navigation bar.
- **Dialogs, popups and menus:** a story that shows a Compose `Dialog`, `Popup`, `DropdownMenu` or bottom sheet is captured with the whole window behind it, at least one screen tall. The system's dimming behind a dialog is not in the screenshot, and over a story taller than the screen the dialog shows once per screen. Dialogs need API level 28 or higher. A window that Compose did not open, such as the platform's own `AlertDialog`, is not captured.
- **Variant:** `run-as` only works for debuggable builds; the default `debug` variant is.
- **Failures:** a build error, a failing test, a missing `manifest.json` or a story that fails to render fails the capture job. Then the `storydiff-android-logs-<pr>-<sha>-android` artifact holds `gradle.log`, `instrument.log` and `logcat.txt`, for head and base.
- **On your machine:** `npx storydiff-cli` in the folder with `gradlew` compares your working tree with its base on an emulator. See [iOS and Android apps](../../README.md#ios-and-android-apps).
- **Running a capture locally:** with an emulator running (and `ANDROID_SERIAL` set if several devices are connected), run `pnpm install --filter @storydiff/native-core --filter storydiff-monorepo` in a clone of this repository, then, from `actions/android`:

  ```sh
  node scripts/capture.ts --out /tmp/storydiff --app-dir path/to/app --module app --test com.example.StorydiffTest
  ```

- **Fork PRs** normally lack the secret and write permissions that publishing needs.
