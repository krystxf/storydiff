# storydiff-react-native

Visual regression for [React Native Storybook](https://storybookjs.github.io/react-native/docs/intro/) on iOS and Android, posted as a single, updating PR comment with before/after/diff images. A React Native port of [krystxf/storybook-vrt](https://github.com/krystxf/storybook-vrt). The comment, attachment upload, approval and status logic are the same.

## Modes

| Mode | Runs on | What it does |
| --- | --- | --- |
| `capture` + `platform: ios` | macOS runner | Boots an iOS simulator and captures every story for the PR head and its base. Uploads the screenshots as an artifact. |
| `capture` + `platform: android` | Linux runner (KVM) | The same on an Android emulator ([android-emulator-runner](https://github.com/ReactiveCircus/android-emulator-runner)). |
| `report` | any | Diffs each platform against its own base, posts the comment and sets the `visual-regression` status. On `approve changes …` comments it only re-checks approvals. |

See [`visual-regression.yml`](../../workflows/visual-regression.yml) for the matrix and report jobs.

## How screenshots are taken

1. `device.mts` prepares the device:
   - the status bar shows 9:41 with full battery
   - animations are off
   - on Android, Expo Go is pre-installed with its runtime permissions granted
2. `capture.mts` starts `npx expo start --<platform> --localhost --no-dev --minify` with:
   - `STORYBOOK_ENABLED=true`: Metro swaps the app entry for `.rnstorybook/index.ts`
   - `STORYBOOK_DISABLE_UI=true`: the story renders without the on-device sidebar
   - `STORYBOOK_WS_HOST/PORT`: the address of the channel server the app connects to
3. Stories come from the channel server's `GET /index.json`. Each one is opened with `POST /select-story-sync/<id>`, and the screen is captured once two frames match. This repeats for each appearance (`light`, `dark`).
4. `capture-pr.sh` does this for the PR head, then runs `git checkout --force` to the base commit and does it again on the same device.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `mode` | required | `capture` or `report`. |
| `platform` | | `capture`: `ios` or `android`. |
| `start-command` | `npx expo start --<platform> --localhost --no-dev --minify` | Starts Metro and opens the app on the device. |
| `config-path` | `.rnstorybook` | Storybook config folder. A commit without it records no stories. |
| `ios-device` | first iPhone on the newest runtime | Simulator name, e.g. `iPhone 16`. |
| `android-api-level` | `34` | Emulator API level. |
| `android-profile` | `pixel_7` | Emulator hardware profile. |
| `themes` | `light,dark` | Device appearances to capture. |
| `ws-port` | `7007` | Storybook channel server port. |
| `ready-timeout` | `600` | Seconds to wait for Metro and the app (includes installing Expo Go). |
| `ignore-story-names` | `All Variants` | Comma-separated story-name substrings to skip. |
| `min-diff-pixels` | `20` | `report`: ignore smaller diffs. |
| `pixelmatch-threshold` | `0.03` | `report`: per-pixel color tolerance (0–1, lower is stricter). Stricter than storybook-vrt's 0.1, which misses subtle color-token changes. Base and head come from the same device, so unchanged stories match exactly. |
| `attachment-token` | | `report`: user PAT or OAuth token with push access, for image uploads. |
| `github-token` | `${{ github.token }}` | Comments, statuses, artifacts. |

## Notes

- Node 24 is required. The scripts are TypeScript run through Node's type stripping (`npm run typecheck` checks them).
- The action copies itself to `$RUNNER_TEMP` before capturing, because checking out the base commit changes the workspace.
- On Android, Expo Go relaunches its cached production bundle. Each pass clears Expo Go's data so the base pass really runs base code.
- Fork PRs normally lack the secret and write permissions that publishing needs.
