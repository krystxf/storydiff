# Accessibility checks for React Native stories (spike)

**Status: research spike with a working prototype. Nothing here is wired into the CLI, the React
Native action or the report.**

## Recommendation

Ship a small set of checks fed by **an in-app probe**: a Storybook decorator that reads the
rendered React tree. Combine it with **colors measured in the screenshot** that capture already
takes. Do **not** build on the iOS accessibility tree read from outside the app (idb, simctl,
AXUIElement). With React Native Storybook it shows one element per story and nothing inside it.

What to ship, in order:

1. **Text contrast** (`native-text-contrast`, WCAG 1.4.3). The probe gives the frame, font size,
   weight and declared color of each text. The colors are measured in the screenshot inside that
   frame. When the pixels are not clean two-color text (an image, a gradient, an emoji, a colored
   span or an overlay), it reports "needs review" with the reason, never a violation. All 36 text
   elements of the demo app, in both themes, measured exactly their declared colors.
2. **Missing name** on touchables (`native-touchable-name`, WCAG 4.1.2) and on images marked
   accessible (`native-image-name`, WCAG 1.1.1). A touchable that contains a native view, such as
   an SF Symbol, goes to "needs review" instead: iOS can name it natively, and JS cannot see that
   name.
3. **Touch target size.** Under 24×24 with a neighbour closer than WCAG 2.5.8's spacing
   exception allows is a `serious` violation (`native-target-size`). Under the platform minimum is
   `minor` (`native-target-size-hig`): 44×44 pt for Apple HIG, 48×48 dp for Material. `hitSlop`
   counts toward the size.

What the user adds: one decorator in `.rnstorybook/preview.tsx`, plus storydiff as a dev
dependency so Metro can resolve the decorator. The spike's form is below. A shipped version would
be `import { withStorydiffA11y } from 'storydiff-cli/react-native'` plus one `decorators` entry.
Apps without the decorator get no native a11y results, rather than noisy ones.

Per-story cost on top of capture:

- The probe answered in **1 ms median** (5 ms max), over the Storybook channel capture already
  uses.
- The checks took **96 ms median** (552 ms max), most of it decoding the 1170×2532 PNG.
- No extra screenshots, no extra processes, no Xcode build. It works in **Expo Go**: everything
  below ran in Expo Go 58, RN 0.88 (new architecture), on an iOS 26.5 simulator.

## The question, and the constraint

storydiff runs axe-core for web stories and stores, per story, `A11yResults`
(`src/lib.ts`): rules with `id`, `impact`, `help`, `helpUrl` and nodes `{ target, html,
failureSummary }`. Native stories have no DOM. The owner said contrast still applies. The lead's
rule is "only checks grounded in real element information, no pixel-guessing noise". The pixels
are used only to measure colors *inside frames the app reported*. They never decide what an
element is.

## Sources evaluated hands-on

Setup for all of the below:

- My own simulator, an "iPhone 17e" on iOS 26.5, created for this spike.
- Expo Go 58.0.9.
- The demo app (`storydiff-demo` `apps/native`, `@storybook/react-native` 11.0.1) in a worktree of
  my own.
- Metro on port 8211 and the channel server on 7117, both started as `capture.mts` starts them:
  `--no-dev --minify`, `STORYBOOK_DISABLE_UI=true`.

| Source | What it gives for a story | Time per story | Setup for the user | Works in Expo Go | Verdict |
| --- | --- | --- | --- | --- | --- |
| `xcrun simctl` (Xcode 27.3) | No accessibility subcommand. `ui` only sets appearance, `increase_contrast` and `content_size`; `io` only does screenshots and video. | n/a | none | n/a | Nothing to use (but `ui increase_contrast` could become a capture dimension). |
| `idb ui describe-all` (meta/idb v1.8.0, MIT) | **One element**: the Storybook root view (label = story id, frame = full screen), plus Expo Go's own gear button. | 0.19–0.33 s | The runner needs a Python client from pip and the companion binary. The prebuilt companion is **arm64 only** (macOS 15+, Xcode 26+), so it does not run on the `macos-15-intel` runner the RN action uses. | yes | **Unusable**, see "Why the outside view is empty". It also returned an empty tree (`Application`, frame 0×0) for minutes after a relaunch, even after a companion restart. |
| XCUITest `snapshot()`/`debugDescription`, from a tiny UI-test runner against `host.exp.Exponent` | The real element tree with type (`Button` only with `accessibilityRole="button"`, else `Other`), the label VoiceOver computes (**including native labels**: an SF Symbol inside a Pressable is read "Close", the collapsible is "Forward, Tap to expand"), identifier, frame and enabled. **No colors, fonts or styles.** | snapshot 10–43 ms, `debugDescription` 35–82 ms. A `test-without-building` session costs 5–9 s, and `build-for-testing` 8 s once. | xcodegen project, no signing (`CODE_SIGNING_ALLOWED=NO` on the simulator). storydiff would ship and build the runner. The app adds nothing. | yes | Works, and its frames matched the probe's to the point. It is authoritative for iOS names and traits but blind to contrast. It is a possible later add-on to settle "needs review" names; see below. One race: `select-story-sync` answered before the new story was mounted, so one dump showed the previous story. It needs the same settle wait as capture. |
| `AXUIElement` via Simulator.app | Not tried. It needs the Accessibility (TCC) permission granted to the terminal, which a CI runner cannot do unattended, and I did not grant it on this machine. It would show the same iOS accessibility tree as idb, with the same single wrapper element. | – | unacceptable | – | Rejected without hands-on verification. |
| Appium / WebDriverAgent `getPageSource` | Not tried. WDA *is* an XCUITest runner, so it returns the same data as the runner above, plus an Appium server and a WDA build. | – | heavy | – | The XCUITest row covers it at lower cost. |
| **In-app probe** (`probe.ts`) | Per text: frame, text, declared `color`, `fontSize`, `fontWeight`, nearest declared background, cumulative opacity, whether it is disabled or has nested colored spans. Per touchable and image: frame, `accessible`, label, computed name, role, hint, state, `hitSlop`, hidden or inside another accessible element, and native children that may add a name. | **1 ms median** | one decorator, plus storydiff as a dev dependency | **yes** | **Ship this.** |
| `eslint-plugin-react-native-a11y` 3.5.1 (MIT) | Static rules on JSX: see the static analysis section. | 0.9 s for the whole app | ESLint 8 only (peer `eslint ^3…^8`). The demo uses ESLint 9 flat config, so I ran it in a separate ESLint 8 setup. | n/a | Recommend a few of its rules; don't re-implement them. |

### Why the outside view is empty

`@storybook/react-native` 11 renders the story inside `WithSafeArea`
(`dist/index.js`, about line 1330). That is a `View` with `accessible: true`,
`accessibilityLabel: id` and `testID: id`. On iOS `accessible={true}` makes the view one
accessibility element and hides its descendants, so VoiceOver, idb and AXUIElement see only the
story id. XCUITest's snapshot still walks into it, which is why the XCUITest row has data. storydiff
cannot change this from a decorator: the wrapper sits above every decorator.

idb sample (`hintrow--default`, the whole tree):

```json
[{"type":"Application","AXLabel":"Expo Go","frame":{"x":0,"y":0,"width":390,"height":844}},
 {"type":"GenericElement","AXLabel":"components-hintrow--default","AXUniqueId":"components-hintrow--default",
  "frame":{"x":0,"y":0,"width":390,"height":844}},
 {"type":"Image","AXLabel":"gearshape.fill","frame":{"x":341,"y":60,"width":26,"height":26}}]
```

XCUITest sample (the spike's `TouchCases` story, layout-only `Other`s removed):

```text
Other, {{0.0, 0.0}, {390.0, 844.0}}, identifier: 'spike-a11ystress--touch-cases', label: 'spike-a11ystress--touch-cases'
  Other, {{40.0, 87.0}, {20.0, 20.0}}, label: 'Close'          <- no accessibilityLabel: the SF Symbol names it
  Other, {{64.0, 87.0}, {20.0, 20.0}}, label: 'Close'          <- accessibilityLabel="Close"
  Other, {{40.0, 119.0}, {20.0, 20.0}}, label: 'Settings'
  Button, {{40.0, 151.0}, {310.0, 45.0}}, label: 'Big enough button'
  Other, {{40.0, 268.0}, {40.0, 40.0}}
    Image, {{40.0, 268.0}, {40.0, 40.0}}                       <- decorative RN Image
  Other, {{40.0, 320.0}, {40.0, 40.0}}                         <- accessible Image without a label
  Other, {{40.0, 372.0}, {40.0, 40.0}}, label: 'React logo'
```

## The in-app probe

- `probe.ts`: the decorator, which runs in the app. It imports nothing, so React and the channel
  are passed in.
- `collect.ts`: the Node side, a plain WebSocket client of the channel server.
- `types.ts`: the tree format.

Spike wiring in the demo's `.rnstorybook/preview.tsx`. It is the last, outermost decorator, so it
also sees the themed background:

```tsx
import React from 'react';
import { addons } from 'storybook/preview-api';
import { storydiffA11y } from './storydiff-probe';
// ...
decorators: [themedBackground, storydiffA11y({ React, getChannel: () => addons.getChannel(), platform: 'ios' })],
```

How it works:

- Node sends `{"type":"storydiff/a11y-request","args":[{"requestId":…}]}` to
  `ws://127.0.0.1:$STORYBOOK_WS_PORT`. The channel server relays every message to every other
  client, so it needs no server or channel change.
- The app answers with `storydiff/a11y-result`. Capture would ask right after the story's
  screenshot has settled, so the tree and the pixels describe the same frame.
- The decorator is a class component. Its instance's `_reactInternals` is its fiber. From there
  the probe takes the committed tree (`HostRoot.stateNode.current`) and walks the host fibers:
  `tag` 5 and 6, `type` (`RCTText`, `RCTVirtualText`, `RCTImageView`, …) and `memoizedProps`.
- It measures each element with `nativeFabricUIManager.measureInWindow(stateNode.node)` on Fabric,
  or the host instance's `measureInWindow` on Paper. `UIManager.measureInWindow(tag)` is a stub
  under bridgeless (RN 0.88 `BridgelessUIManager.js`).

Sample tree (`ui-collapsible--default`, light):

```json
{ "source": "rn-fiber-probe", "platform": "ios", "storyId": "components-ui-collapsible--default",
  "elements": [
   { "id": "e2", "hostType": "RCTView", "path": "Story > RCTView > RCTView > RCTView", "kind": "touchable",
     "accessible": true, "name": "Tap to expand", "state": {}, "frame": { "x": 24, "y": 71, "width": 342, "height": 24 } },
   { "id": "e5", "hostType": "RCTText", "path": "Story > RCTView > RCTView > RCTView > RCTText", "kind": "text",
     "insideAccessible": true, "text": "Tap to expand", "color": "#000000", "fontSize": 14, "fontWeight": "500",
     "backgroundColor": "#ffffff", "frame": { "x": 56, "y": 72.67, "width": 93, "height": 20.33 } } ] }
```

**Robustness.**

- **Fiber fields.** The probe reads React internals: `_reactInternals` (React 17 and later) and
  the fiber fields. React DevTools and testing tools read the same ones, and they have been stable
  since React 16, but they are not public API. Pin a test per supported RN version.
- **React DevTools hook.** I considered it and did not need it. Under capture's `--no-dev` build,
  React Native does not install `__REACT_DEVTOOLS_GLOBAL_HOOK__`. Using it would mean defining the
  hook before the renderer loads, through a Metro prelude.
- **Verified:** Fabric / bridgeless on RN 0.88.2, React 19.3, Expo Go 58, the minified production
  bundle, with React Compiler on.
- **Not verified:** the Paper fallback, Android, Expo Image's host type (matched by `/Image/`),
  and transforms inside `measureInWindow`.
- **Declared colors.** They come from styles as written. `PlatformColor` and `DynamicColorIOS`
  cannot be resolved in JS, so their contrast rests on the pixels alone.

## The checks (`check.ts`, `measure.ts`, `color.ts`)

`checkNativeA11y(tree, screenshotPng, { scale })` returns `A11yResults`. That is the type capture
stores for web stories, so the report panel can list these results unchanged. Each node adds
`rect`, the frame in screenshot pixels:

- `target`: the host path.
- `html`: an HTML-like description such as `<RCTText color="#3c87f7" fontSize=14>Primary link</RCTText>`.
- `failureSummary`: the measured facts.

The report outlines web nodes by selector in the DOM snapshot. Native stories have none, so the
report would need a small change to draw `rect` over the screenshot. I did not make it (the report
is out of scope here).

Rule ids are storydiff's own (`native-*`), not axe's. Each `helpUrl` links the WCAG 2.2
Understanding page, or the Apple HIG for the platform minimum. Impacts follow axe's scale:

- `native-text-contrast` is `serious`, like axe `color-contrast`.
- `native-touchable-name` is `critical`, like `button-name`.
- `native-image-name` is `serious`.
- `native-target-size` is `serious`, like axe `target-size`. That is the normative WCAG AA
  criterion (2.5.8), including its spacing exception.
- `native-target-size-hig` is `minor`, because it is a platform guideline, not a WCAG failure. In
  the demo it is the most common finding.

How the contrast check works:

1. **Background:** the dominant color of a 2 px ring on the frame's edge. If less than 85% of the
   ring is that color, the result is "needs review" (an image, a gradient or another element).
2. **Text color:** the median of the text pixels farthest from the background.
3. **Only two colors:** every text pixel must be a blend of the two, in sRGB or linear light. If
   more than 8% are not, the result is "needs review".
4. **Cross-check against the declared color.** The declared color is composited with its opacity
   over the measured background. Three outcomes:
   - It matches the measured color: noted in the summary.
   - The measured color lies between the background and the declared color (strokes too thin to
     reach it): the declared color is used.
   - Otherwise, the measured color is used and the mismatch is noted.
5. **Thresholds:** 4.5:1, or 3:1 for large text (24 pt, or 18.66 pt bold; RN sizes are pt/dp,
   like CSS px). If the font size is unknown, 3–4.5:1 is "needs review".
6. **Invisible text:** a frame with no text pixels is a violation only when the declared color
   *is* the background (contrast 1:1, a dark-mode bug). Otherwise it is "needs review".
7. **Skipped:** disabled text and text that is mostly off-screen.

Sample (`themedtext--link-primary`, light):

```json
{ "id": "native-text-contrast", "impact": "serious",
  "help": "Text must have a contrast ratio of at least 4.5:1 (3:1 for large text) against its background (WCAG 1.4.3). Colors measured in the screenshot.",
  "helpUrl": "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html",
  "nodes": [{ "target": ["Story > RCTView > RCTText"],
    "html": "<RCTText color=\"#3c87f7\" fontSize=14>Primary link</RCTText>",
    "failureSummary": "Contrast 3.49:1 (text #3c87f7 on #ffffff), needs 4.5:1 for normal text, 14pt; matches the declared color #3c87f7.",
    "rect": { "x": 72, "y": 213, "width": 1026, "height": 91 } }] }
```

## False-positive audit

I ran the prototype over **all 16 stories of the demo app in both themes** (32 story-themes). I
read every finding against its screenshot, with an overlay of the reported rectangles. Overlays
and JSON are in `/private/tmp/claude-501/s/114636085528/scratchpad/a11y/out/final/`.

| Story | Theme | Finding | Correct? |
| --- | --- | --- | --- |
| ThemedText / Link Primary | light | contrast 3.49:1, `#3c87f7` on `#ffffff`, 14 pt | yes: real WCAG failure; passes at 6.00:1 in dark |
| UI/Collapsible / Default | light, dark | target 342×24 pt < 44 (minor) | yes: the Pressable row is 24 pt tall, ≥ 24 so no WCAG 2.5.8 failure |
| UI/Collapsible / Long Title | light, dark | target 342×40.3 pt < 44 (minor) | yes |

The demo app had **5 violations and 0 "needs review"; 0 wrong.**

- Every text element was also checked: all 36 text measurements equalled the declared colors to
  the hex digit (e.g. `#60646c` on `#e0e1e6` = 4.55:1, a narrow pass).
- On an earlier run, Expo Go's floating "Tools button" (the gear) was on. It sat over the
  right-hand end of every full-width text frame. That run had **26 "needs review" and 0
  violations**: the two-color test refused to measure, as intended. With the button off (Expo Go
  dev menu, "Tools button"), it gave the result above. Capture should switch it off anyway: it is
  in the screenshots too.

The demo has no images, icon buttons or low-contrast text. So I added three **scratch-only
stories with known answers** (`Spike/A11yStress`, in my demo worktree, never committed) and ran
them in both themes. Every case gave the expected answer:

- **Contrast violations:**
  - `#999` 16 pt measured 2.84:1.
  - `#888` 18 pt measured 3.54:1.
  - Black at opacity 0.35 measured 2.43:1 (`#a6a6a6` on white), noted as "matches the declared
    color #000000 at opacity 0.35".
  - Black on black is reported as 1:1.
- **Contrast passes:**
  - `#888` at 24 pt, and at 19 pt bold (large text).
  - Thin 11 pt light `#767676` at 4.54:1.
  - White on `#1d4ed8`.
  - A disabled button (exempt).
- **"Needs review":** a red span inside black text, emoji, and white text over an image.
- **Names:**
  - An empty 48×48 Pressable is a violation.
  - An `accessible` Image without a label is a violation; a decorative Image and a labelled one
    are not.
  - A hidden Pressable is skipped.
- **Target size:**
  - Two 20×20 Pressables 4 pt apart are 2 `native-target-size` violations.
  - A 20×20 with `hitSlop={12}` passes.
  - A 45 pt tall button passes.

**One false positive was found and fixed during the audit.** An icon-only Pressable whose only
child is an SF Symbol (`expo-symbols`) was first reported as `native-touchable-name`. XCUITest
showed that VoiceOver reads it as "Close": the symbol carries a localized label natively. The
probe now lists such non-core native children, and the check reports "needs review" for them.
After the fix: **0 wrong findings out of 21 violations** in the final run of 38 story-themes.

## Static analysis: eslint-plugin-react-native-a11y

I ran 3.5.1 with its `ios` preset over the demo's `src` (ESLint 8 and the TS parser, in a separate
folder): **20 errors in 0.9 s.**

- 11 × `has-valid-accessibility-ignores-invert-colors`. Every `Image` gets this. It is noise for
  most apps.
- 6 × `has-valid-accessibility-descriptors`, a touchable without a role. It caught the
  Collapsible's role-less Pressable, a real VoiceOver issue (no "button" trait) that none of the
  runtime checks here report.
- 3 × `has-accessibility-hint`. It demands a hint wherever there is a label; hints are optional.

On the stress stories it caught the role-less Pressables. It missed the unlabelled `accessible`
Image, and by design it cannot see contrast, target size, opacity or dark-mode colors.
Recommendation:

- **Recommend it in the docs** with `has-valid-accessibility-descriptors`,
  `has-valid-accessibility-role`, `has-valid-accessibility-state` and `no-nested-touchables`.
- Don't re-implement those in storydiff.
- Note that its peer range stops at ESLint 8.
- The runtime checks above cover what lint cannot: rendered colors, measured sizes, and names
  computed from the rendered children.

A runtime `native-touchable-role` check (no `accessibilityRole` on a Pressable) would be easy to
add from the same probe data. I left it out of the "small honest set" asked for.

## Android later

The probe is plain JS and should work unchanged on Android: the host names are the same on
Fabric, and so are `measureInWindow` and the channel. I have not run it on Android. What would
change:

- The scale comes from the screenshot width ÷ window width (or `wm density` / 160).
- The platform minimum becomes 48 dp; the check already switches on `tree.platform`.
- The native-children "needs review" probably becomes a violation there: Material icons have no
  built-in label. That needs checking with TalkBack.

`uiautomator dump` is Android's counterpart to XCUITest. It gives bounds, text, `content-desc`,
`clickable` and class, but no colors. It is slower, about 1–3 s per dump by its usual cost (not
measured here). Like XCUITest, it is only worth adding later to confirm names.

## Tests

`packages/cli/test/native-a11y.test.ts`:

- Recorded probe JSON from the simulator, plus small synthetic PNGs drawn in the test (anti-aliased
  strokes).
- Covers pass, fail, the large-text threshold, unknown font size, a gradient background, a third
  color, thin strokes, opacity, invisible text, disabled and off-screen text, names, tiny targets,
  `hitSlop`, iOS vs Android minimums and the result shape.
- Runs on Linux without a simulator.

```text
$ node --disable-warning=ExperimentalWarning --test test/native-a11y.test.ts
# tests 22
# suites 4
# pass 22
# fail 0
# cancelled 0
# skipped 0
# todo 0
```

## What I could not verify

- Android, the Paper (old architecture) fallback, other RN and React versions, and dev builds as
  opposed to Expo Go.
- Expo Image, react-native-svg and vector-icon host types, which are treated as native children.
- Text inside `ScrollView`s that are scrolled, transformed views, and Dynamic Type sizes other
  than the default.
- Whether CI screenshots show Expo Go's tools button. The action does not turn it off today.
- `AXUIElement` and Appium (not run, see the table).
- The report rendering `rect` outlines (not built), and capture calling the probe (not wired).

## Machine state

- **Simulator:** I created my own "a11y-spike iPhone 17e" (iOS 26.5), used only that one, and
  shut it down and deleted it at the end. It was also shut down once by the lead's runtime cleanup
  mid-run. I rebooted it and re-ran the final audit and timings after that.
- **Appearance:** I changed it only on my device.
- **Processes:** I stopped my Metro (port 8211) and channel server (port 7117), and my idb
  companion (gRPC port 10911), by their PIDs.
- **Worktree:** I removed my demo worktree (`git worktree list` in the demo checkout shows only
  the three that existed before).
- **Downloads:** I deleted the idb downloads, the venv, the XCUITest project and the ESLint
  sandbox. No `~/.idb` was created.
- **Left in the scratch folder:** the screenshots, trees and overlays under `.../a11y/out/`. The
  `package/` folder and `storybook-addon-a11y-*.tgz` in that folder are not mine, and I left them.
