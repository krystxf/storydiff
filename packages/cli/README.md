# storydiff-cli

Visual regression for Storybook on your machine: `storydiff` builds Storybook for your working
tree (uncommitted changes included) and for the commit your branch started from, screenshots
every story in Chromium, diffs them and opens an HTML report. Nothing is uploaded or posted.

It is the local side of [Storydiff](https://github.com/krystxf/storydiff), a GitHub Action that
posts the same comparison on pull requests. Website, with a sample report to try:
<https://krystxf.github.io/storydiff/>

```sh
cd ~/code/my-app                 # wherever you build Storybook
npx storydiff-cli                # compare with the default branch
npx storydiff-cli develop        # or with another branch, tag or commit
npx storydiff-cli --build-command "pnpm build-storybook"
npx storydiff-cli --review       # approve or reject each changed story; exit 0 once all are approved
npx storydiff-cli --review --json   # the same, with one JSON result on stdout (for coding agents)
```

It needs Node 22.19 or newer. Installed (`npm i -D storydiff-cli`), the command is `storydiff`. The
first run downloads Chromium. The `.storydiff` folders it makes ignore themselves, so your `.gitignore`
stays as it is, and all git worktrees of a repository share one cache of base screenshots.
`storydiff --help` lists every option.

## React Native

In an Expo app with React Native Storybook (a `.rnstorybook` folder), the same command captures
the stories in Expo Go on an iPhone simulator, an Android emulator or an Android phone, and everything
after that is the same: the report, `--review`, `--json`.

```sh
cd ~/code/my-app/apps/native            # the Expo app
npx storydiff-cli                       # on the iPhone 18 Pro Max simulator
npx storydiff-cli --device "iPhone 17"  # or another one, by name or UDID (--os 26.5 for its iOS version)
npx storydiff-cli --device Pixel_9_API_36   # on an Android virtual device, by its name
npx storydiff-cli --device R58M123      # on an Android phone, by the serial that "adb devices" prints
npx storydiff-cli --device "iPhone 17,Pixel_9_API_36"   # on several devices, in one report with a switch between them
npx storydiff-cli --platform react-native   # in a project that has a web Storybook too
```

- **Requirements:** macOS and Xcode with an iPhone simulator, or (also on Linux) the Android SDK with
  its Emulator and a virtual device, or a phone with USB debugging
  ([what a run does to it](https://github.com/krystxf/storydiff#on-an-android-phone)); an app that runs in Expo Go with Metro
  wrapped in `withStorybook`, and its dependencies installed.
- **Device:** when the iPhone 18 Pro Max is not installed, the newest Pro Max (else the newest
  iPhone) is used and a warning names it. A device you ask for with `--device` must exist.
  Without macOS it is the Android emulator that runs, else the first virtual device. A phone is only
  used when you name it.
- **Only screenshots:** the report has no rendered or live stories for React Native. An
  unchanged story keeps one screenshot; `--no-unchanged-screenshots` leaves it out.
- **Accessibility checks:** text contrast, accessible names and touch target size, once the app
  includes storydiff's probe: `storydiffA11y` from `storydiff-cli/react-native` in the decorators
  of `.rnstorybook/preview.tsx`
  ([how](https://github.com/krystxf/storydiff#accessibility-of-react-native-stories)). Without it,
  or with `--no-a11y`, the output says that nothing was checked, and why.
- **If the app crashes during capture:** when stories in a row get the same screenshot and the
  screen does not change for another story either (Expo Go shows its error page), the app is
  reopened and those stories captured again. If that happens twice, storydiff stops with an error
  instead of reporting every story as changed, and saves the screen as `stuck-screen.png` next to
  Metro's `metro.log`. Run it again; if it happens again, the app's error is in `metro.log`.
  `STORYDIFF_SAME_SCREEN_CHECK=false` turns the check off.
- **Time:** about 2 minutes for a first run of 16 stories in two themes, 1 min 15 s once the
  base is cached.

## iOS and Android apps

In the folder of an Xcode project or of `gradlew`, the same command compares the stories of a SwiftUI or
a Jetpack Compose app, on an iPhone simulator, or an Android emulator or phone:

```sh
npx storydiff-cli --test AppTests/StorydiffTests        # iOS: --project, --scheme
npx storydiff-cli --test com.example.StorydiffTest      # Android: --module, --variant
```

The stories are written with storydiff's library, and a test in the app takes their screenshots
([iOS](https://github.com/krystxf/storydiff/tree/main/actions/ios#quickstart),
[Android](https://github.com/krystxf/storydiff/tree/main/actions/android#quickstart)). The base is built from
what is committed: `--base-install "pod install"` makes what else it needs.
[More](https://github.com/krystxf/storydiff#ios-and-android-apps).

The full documentation (every option, the review mode, the JSON output, using it as a git hook):
[the CLI section of the Storydiff README](https://github.com/krystxf/storydiff#local-preview), also
at <https://krystxf.github.io/storydiff/docs/cli/>. The options for React Native stories are at
<https://krystxf.github.io/storydiff/docs/react-native/>.

## In this repository

This folder (`packages/cli`) is the npm package and also holds the scripts the GitHub Action
runs (`action.yml` at the repository root runs `src/*.ts` directly with Node).

| Path          | What                                                                                                                                                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`        | The CLI (`cli.ts`) and the scripts it shares with the action (capture, diff, the HTML report, the PR comment and status).                                                                                             |
| `src/web/`    | The web flow: building Storybook, the screenshots in Chromium, the name of a base in the cache, the order of both sides.                                                                                              |
| `src/native/` | The React Native flow: platform detection, the simulator, the emulator or phone, Expo Go. The capture itself is `actions/react-native/scripts/capture.ts`, used in place from a checkout.                             |
| `src/review/` | The review of `--review`: its server, the saved approvals, what was decided, and what is said at the end.                                                                                                             |
| `viewer/`     | The report viewer, a React app ([README](viewer/README.md)). Not in the npm package, which ships it built.                                                                                                            |
| `viewer-dist` | The built viewer (generated: `pnpm run build:viewer`). The HTML report inlines it.                                                                                                                                    |
| `__tests__/`  | End-to-end tests on a fixture Storybook; `__tests__/react` is a real React Storybook. `__tests__/native` runs the React Native flow on an iOS simulator (opt-in: `STORYDIFF_RN_APP=<expo app> pnpm run test:native`). |

`pnpm run build` compiles `src/` to `dist/` and copies the built viewer to `dist/viewer/`, so the
published package is self-contained and needs no React. It also compiles the capture scripts of
`actions/*/scripts` and their helpers into `dist/native` (`tsconfig.native.json`), laid out as in the
repository. See
[Development](https://github.com/krystxf/storydiff#development) in the root README.
