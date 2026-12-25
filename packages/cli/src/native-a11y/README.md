# Accessibility checks for React Native stories

What storydiff checks in a React Native story, and how. It started as a research spike; the
research is kept below the first sections, because it is why the checks are built this way.

## How it works

1. **In the app**, `probe.ts` is a Storybook decorator, published as
   `storydiff-cli/react-native`. When storydiff asks over the Storybook channel, it walks the
   rendered story's React tree and answers with each text, touchable and image element: its frame,
   text, declared colors and font, and accessibility props.

   A touchable is a host view with a press handler (`onClick`, which Pressability gives Pressable,
   the Touchables and a `Text` with `onPress`; `onPress`; or `onResponderRelease`). Scroll views
   (`RCTScrollView`, `RCTScrollContentView`, `AndroidHorizontalScrollView`,
   `AndroidHorizontalScrollContentView`, `AndroidScrollView`) are not: ScrollView gives its host
   view the responder handlers only to track drags. Text inputs (`RCTSinglelineTextInputView`,
   `RCTMultilineTextInputView`, `AndroidTextInput`) are not either: TextInput adds Pressability
   to focus on press.

2. **In capture** (`actions/react-native/scripts/capture.ts`, used by the CLI and by the React
   Native action), `story.ts` asks right after each screenshot has settled (`collect.ts` is the
   WebSocket client), `check.ts` checks the tree against the screenshot, and that is then cut to the
   rows the story draws in. When the story scrolls, `story.ts` first asks the app to lay it out as high
   as its content, photographs it in parts as the app moves it up, joins them, and has the app put it
   back. The results go on the
   story's manifest entry as `a11y`, in the shape axe's results have for web stories
   (`A11yResults` in `../report.ts`), with each node's `rect` in screenshot pixels. `a11y.json` next to
   the manifest says whether anything was checked, and if not, why.
3. **The CLI's diff and report**, and **native-core's diff and PR comment** for the action, take the
   results as they take axe's: new versus existing issues by rule and target, the report's panel,
   and boxes over the screenshot from each `rect`.

What the app adds: storydiff-cli as a dev dependency, and one decorator:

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

An app without it does not answer. After two unanswered stories (4 s each) the pass stops asking,
and the CLI, `--json`, the report and the capture log say that nothing was checked, and why.

Everything in this folder but the `probe*.ts` files runs in Node, has no dependencies and imports
nothing from outside the folder: the React Native action runs it from a copy of the repository with
only packages/native-core installed. The `probe*.ts` files run in the app and import only each other.

## The rules

| Rule                     | Impact   | Basis               | Reported when                                                                                                                                         |
| ------------------------ | -------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native-text-contrast`   | serious  | WCAG 1.4.3          | the colors measured in the screenshot, inside the text's frame, are under 4.5:1 (3:1 for 24 pt, or 18.66 pt bold)                                     |
| `native-touchable-name`  | critical | WCAG 4.1.2          | a pressable element has no label and no text inside (with a non-core native child, e.g. an SF Symbol, it needs review instead)                        |
| `native-input-name`      | critical | WCAG 4.1.2          | a text input has no `accessibilityLabel` (on Android, nor a `Text` that `accessibilityLabelledBy` points at); with only a placeholder it needs review |
| `native-image-name`      | serious  | WCAG 1.1.1          | an image marked `accessible` or role `image` has no label                                                                                             |
| `native-target-size`     | serious  | WCAG 2.5.8          | a touch area (with `hitSlop`) is under 24 × 24 and too close to another target                                                                        |
| `native-target-size-hig` | minor    | Apple HIG, Material | a touch area is under 44 × 44 pt (iOS) or 48 × 48 dp (Android)                                                                                        |

A node's `target` names one element, by the most stable thing it has:

1. its `testID`, else its `nativeID`: `RCTText#price`;
2. else its text (a text element), or the name assistive technology reads (others), after its
   role or host type: `RCTText "Total"`, `button "Save"`, `RCTSinglelineTextInputView "Email"`
   (an input's placeholder when it has no label);
3. else its host path, from the nearest ancestor with a `testID` or `nativeID`
   (`RCTView#toolbar > RCTView > RCTView`), or from the story root when none has one.

Elements that would share a target get ` (2)`, ` (3)` in tree order. The target is what tells a new
issue from an existing one (same rule, same target), as axe's selectors do on the web. So a wrapper
`View` added above an element changes only the targets of the third kind without an anchor, and a
`testID` on an element, or on a container, keeps its issues matched across such changes. A changed
text changes a target of the second kind: the issue is then reported as new.

Measured on the demo app (16 stories, 2 themes, iPhone 17e simulator, iOS 26.5, Expo Go 58,
RN 0.88): asking the app takes 1 to 2 ms (median) and checking 25 to 29 ms per screenshot; a head
capture of the 32 screenshots took 52 s with the checks and 50 s without them, twice each, so
about 60 ms per screenshot all told (decoding the PNG included).

## The question, and the constraint

storydiff runs axe-core for web stories and stores, per story, `A11yResults`
(`src/report.ts`): rules with `id`, `impact`, `help`, `helpUrl` and nodes `{ target, html,
failureSummary }`. Native stories have no DOM. The owner said contrast still applies. The lead's
rule is "only checks grounded in real element information, no pixel-guessing noise". The pixels
are used only to measure colors _inside frames the app reported_. They never decide what an
element is.

## Sources evaluated hands-on

Setup for all of the below:

- My own simulator, an "iPhone 17e" on iOS 26.5, created for this spike.
- Expo Go 58.0.9.
- The demo app (`storydiff-demo` `apps/native`, `@storybook/react-native` 11.0.1) in a worktree of
  my own.
- Metro on port 8211 and the channel server on 7117, both started as `capture.ts` starts them:
  `--no-dev --minify`, `STORYBOOK_DISABLE_UI=true`.

| Source                                                                                           | What it gives for a story                                                                                                                                                                                                                                                                                                                                       | Time per story                                                                                                                   | Setup for the user                                                                                                                                                                                         | Works in Expo Go | Verdict                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xcrun simctl` (Xcode 27.3)                                                                      | No accessibility subcommand. `ui` only sets appearance, `increase_contrast` and `content_size`; `io` only does screenshots and video.                                                                                                                                                                                                                           | n/a                                                                                                                              | none                                                                                                                                                                                                       | n/a              | Nothing to use (but `ui increase_contrast` could become a capture dimension).                                                                                                                                                                                                                                                                                  |
| `idb ui describe-all` (meta/idb v1.8.0, MIT)                                                     | **One element**: the Storybook root view (label = story id, frame = full screen), plus Expo Go's own gear button.                                                                                                                                                                                                                                               | 0.19–0.33 s                                                                                                                      | The runner needs a Python client from pip and the companion binary. The prebuilt companion is **arm64 only** (macOS 15+, Xcode 26+), so it does not run on the `macos-15-intel` runner the RN action uses. | yes              | **Unusable**, see "Why the outside view is empty". It also returned an empty tree (`Application`, frame 0×0) for minutes after a relaunch, even after a companion restart.                                                                                                                                                                                     |
| XCUITest `snapshot()`/`debugDescription`, from a tiny UI-test runner against `host.exp.Exponent` | The real element tree with type (`Button` only with `accessibilityRole="button"`, else `Other`), the label VoiceOver computes (**including native labels**: an SF Symbol inside a Pressable is read "Close", the collapsible is "Forward, Tap to expand"), identifier, frame and enabled. **No colors, fonts or styles.**                                       | snapshot 10–43 ms, `debugDescription` 35–82 ms. A `test-without-building` session costs 5–9 s, and `build-for-testing` 8 s once. | xcodegen project, no signing (`CODE_SIGNING_ALLOWED=NO` on the simulator). storydiff would ship and build the runner. The app adds nothing.                                                                | yes              | Works, and its frames matched the probe's to the point. It is authoritative for iOS names and traits but blind to contrast. It is a possible later add-on to settle "needs review" names; see below. One race: `select-story-sync` answered before the new story was mounted, so one dump showed the previous story. It needs the same settle wait as capture. |
| `AXUIElement` via Simulator.app                                                                  | Not tried. It needs the Accessibility (TCC) permission granted to the terminal, which a CI runner cannot do unattended, and I did not grant it on this machine. It would show the same iOS accessibility tree as idb, with the same single wrapper element.                                                                                                     | –                                                                                                                                | unacceptable                                                                                                                                                                                               | –                | Rejected without hands-on verification.                                                                                                                                                                                                                                                                                                                        |
| Appium / WebDriverAgent `getPageSource`                                                          | Not tried. WDA _is_ an XCUITest runner, so it returns the same data as the runner above, plus an Appium server and a WDA build.                                                                                                                                                                                                                                 | –                                                                                                                                | heavy                                                                                                                                                                                                      | –                | The XCUITest row covers it at lower cost.                                                                                                                                                                                                                                                                                                                      |
| **In-app probe** (`probe.ts`)                                                                    | Per text: frame, text, declared `color`, `fontSize`, `fontWeight`, nearest declared background, cumulative opacity, whether it is disabled or has nested colored spans. Per touchable and image: frame, `accessible`, label, computed name, role, hint, state, `hitSlop`, hidden or inside another accessible element, and native children that may add a name. | **1 ms median**                                                                                                                  | one decorator, plus storydiff as a dev dependency                                                                                                                                                          | **yes**          | **Ship this.**                                                                                                                                                                                                                                                                                                                                                 |
| `eslint-plugin-react-native-a11y` 3.5.1 (MIT)                                                    | Static rules on JSX: see the static analysis section.                                                                                                                                                                                                                                                                                                           | 0.9 s for the whole app                                                                                                          | ESLint 8 only (peer `eslint ^3…^8`). The demo uses ESLint 9 flat config, so I ran it in a separate ESLint 8 setup.                                                                                         | n/a              | Recommend a few of its rules; don't re-implement them.                                                                                                                                                                                                                                                                                                         |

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

- `probe.ts`: the decorator, which runs in the app. It imports nothing from npm, so React and the
  channel are passed in. `probe-elements.ts` walks the story and says what each element is,
  `probe-props.ts` reads its props, `probe-text.ts` its text and name, and `probe-fiber.ts` React's
  fibers and where a view is.
- `collect.ts`: the Node side, a plain WebSocket client of the channel server.
- `types.ts`: the tree format.

How it works:

- Node sends `{"type":"storydiff/a11y-request","args":[{"requestId":…}]}` to
  `ws://127.0.0.1:$STORYBOOK_WS_PORT`. The channel server relays every message to every other
  client, so it needs no server or channel change.
- The app answers with `storydiff/a11y-result`. Capture asks right after the story's screenshot
  has settled, so the tree and the pixels describe the same frame, and drops an answer for another
  story than the one selected.
- The decorator is a class component. Its instance's `_reactInternals` is its fiber. From there
  the probe takes the committed tree (`HostRoot.stateNode.current`) and walks the host fibers:
  `tag` 5 and 6, `type` (`RCTText`, `RCTVirtualText`, `RCTImageView`, …) and `memoizedProps`.
- For a long screenshot it gives the view that Storybook draws the story in a `minHeight` and a
  `translateY`, with `nativeFabricUIManager.setNativeProps(stateNode.node, …)` on Fabric or the host
  instance's `setNativeProps` on Paper. React does not render again for it, and the next story gets a
  new view.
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
- **Verified on Android too:** an Android 16 emulator, Expo Go 58.0.7. `measureInWindow` leaves out
  the height of the status bar there, so the capture adds it (`top` in `story.ts`).
- **Not verified:** the Paper fallback, Expo Image's host type (matched by `/Image/`),
  and transforms inside `measureInWindow`.
- **Declared colors.** They come from styles as written. `PlatformColor` and `DynamicColorIOS`
  cannot be resolved in JS, so their contrast rests on the pixels alone.

## The checks (`check.ts`, `contrast.ts`, `targets.ts`, `measure.ts`, `color.ts`)

`checkNativeA11y(tree, screenshot, { scale })` returns `A11yResults`, the type capture stores for
web stories. Each node adds `rect`, the frame in screenshot pixels:

- `target`: what names the element (above).
- `html`: an HTML-like description such as `<RCTText color="#3c87f7" fontSize=14>Primary link</RCTText>`.
- `failureSummary`: the measured facts.

A rule keeps its first 20 nodes, as capture does for axe's. When it has more, the rule also has
`allTargets`: every node's target (`target[0]`), in the same order, the first 20 being those of
`nodes`. Telling new issues from existing ones must compare `allTargets ?? nodes.map((n) => n.target[0])` on both sides: with only the stored 20, fixing the 3rd of 25 issues would
make the 21st look new. The report still shows `nodes`.

The report outlines web nodes by selector in the DOM snapshot. Native stories have none, so it
draws each `rect` as a box over the screenshot (`packages/cli/viewer/src/features/a11y`).

Rule ids are storydiff's own (`native-*`), not axe's. Each `helpUrl` links the WCAG 2.2
Understanding page, or the Apple HIG for the platform minimum. Impacts follow axe's scale:

- `native-text-contrast` is `serious`, like axe `color-contrast`.
- `native-touchable-name` is `critical`, like `button-name`.
- `native-input-name` is `critical`, like axe `label`.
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
   - The measured color lies between the background and the declared color, and the glyphs are
     hairlines (the median width of their core, the pixels at the text color, is at most 2
     screenshot pixels): such strokes never reach the declared color, so it is used. Thicker
     strokes do reach it, so a lighter color there is real (an animated or native-driver opacity, a
     translucent overlay) and the measured color is used.
   - Otherwise, the measured color is used and the mismatch is noted.
5. **Thresholds:** 4.5:1, or 3:1 for large text (24 pt, or 18.66 pt bold; RN sizes are pt/dp, like
   CSS px). A `Text` that no style gives a size is React Native's default, 14 (a `Text` does not
   inherit from a `View`). A `Text` with nested spans is checked at the size and weight of the
   string that is the least large. The weight is that of `fontWeight`: a bold font that is chosen by
   its name alone (`Inter_700Bold`) counts as normal text. If the font size is unknown (a probe from
   before this default), 3–4.5:1 is "needs review". Font scaling (`allowFontScaling`, Dynamic Type)
   is not applied: capture runs at the simulator's default text size, a font scale of 1.
6. **Invisible text:** a frame with no text pixels is a violation only when the declared color
   _is_ the background (contrast 1:1, a dark-mode bug). Otherwise it is "needs review", also when
   the text's declared background is another one: something of the text's color covers it.
7. **Skipped:** disabled text, text that is mostly off-screen, and invisible text: a color alpha
   times opacity under 0.01 (`opacity: 0`, `color: 'transparent'`), as axe skips hidden text. An
   _opaque_ color equal to the background is still the 1:1 violation of step 6.

How a text input is named (`native-input-name`):

- `accessibilityLabel` or `aria-label` names it everywhere.
- `accessibilityLabelledBy` / `aria-labelledby` names it on Android, when it points at the
  `nativeID` of a `Text` in the story (Android's `labelFor`). React Native passes it on Android
  only, so on iOS the field needs review.
- A `placeholder` alone needs review, never a violation. VoiceOver and TalkBack read it while the
  field is empty, and Android recommends it as the hint of an editable field
  ([Principles for improving app accessibility, "Editable elements"](https://developer.android.com/guide/topics/ui/accessibility/views/principles-views#editable-elements)).
  But it is not a label: the W3C's forms tutorial says "placeholder text is not a replacement for
  labels" ([Instructions, "Placeholder text"](https://www.w3.org/WAI/tutorials/forms/instructions/)),
  and Apple's HIG notes that it "disappears when people start typing", so a separate label is
  useful ([Text fields](https://developer.apple.com/design/human-interface-guidelines/text-fields)).
- With none of these it is a violation: the field is announced without a name.

Text inputs also count as touch targets for the two target-size rules.

Sample (`themedtext--link-primary`, light):

```json
{ "id": "native-text-contrast", "impact": "serious",
  "help": "Text must have a contrast ratio of at least 4.5:1 (3:1 for large text) against its background (WCAG 1.4.3). Colors measured in the screenshot.",
  "helpUrl": "https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html",
  "nodes": [{ "target": ["RCTText \"Primary link\""],
    "html": "<RCTText color=\"#3c87f7\" fontSize=14>Primary link</RCTText>",
    "failureSummary": "Contrast 3.49:1 (text #3c87f7 on #ffffff), needs 4.5:1 for normal text, 14pt; matches the declared color #3c87f7.",
    "rect": { "x": 72, "y": 213, "width": 1026, "height": 91 } }] }
```

## False-positive audit

I ran the prototype over **all 16 stories of the demo app in both themes** (32 story-themes). I
read every finding against its screenshot, with an overlay of the reported rectangles. Overlays
and JSON are in `/private/tmp/claude-501/s/114636085528/scratchpad/a11y/out/final/`.

| Story                       | Theme       | Finding                                        | Correct?                                                            |
| --------------------------- | ----------- | ---------------------------------------------- | ------------------------------------------------------------------- |
| ThemedText / Link Primary   | light       | contrast 3.49:1, `#3c87f7` on `#ffffff`, 14 pt | yes: real WCAG failure; passes at 6.00:1 in dark                    |
| UI/Collapsible / Default    | light, dark | target 342×24 pt < 44 (minor)                  | yes: the Pressable row is 24 pt tall, ≥ 24 so no WCAG 2.5.8 failure |
| UI/Collapsible / Long Title | light, dark | target 342×40.3 pt < 44 (minor)                | yes                                                                 |

The demo app had **5 violations and 0 "needs review"; 0 wrong.** The shipped code, run by the CLI
(`storydiff HEAD --platform react-native`) with the decorator from the packed npm package, gave the
same 5, none new. With a `#c4c4c4` subtitle and an unlabelled 48 × 48 Pressable added to two
stories, it reported exactly 3 new issues: the subtitle in light (1.74:1, large text; it passes in
dark) and the Pressable in both themes.

- Every text element was also checked: all 36 text measurements equalled the declared colors to
  the hex digit (e.g. `#60646c` on `#e0e1e6` = 4.55:1, a narrow pass).
- On an earlier run, Expo Go's floating "Tools button" (the gear) was on. It sat over the
  right-hand end of every full-width text frame. That run had **26 "needs review" and 0
  violations**: the two-color test refused to measure, as intended. With the button off (Expo Go
  dev menu, "Tools button"), it gave the result above. Capture should switch it off anyway: it is
  in the screenshots too.

A rerun after the scroll view, text input, invisible text, hairline and font size fixes (iPhone 17,
iOS 26.5, Expo Go, the demo plus a scratch story with a ScrollView holding a labelled 20 × 20
Pressable, a horizontal FlatList without text, a TextInput with only a placeholder, a labelled one,
an `opacity: 0` text and an unsized text) gave the same 5 findings on the demo's own stories, and
on the scratch story went from 9 violations (the ScrollView and the input as unnamed touchables,
the Pressable "too close" to the ScrollView, the invisible text, and a real 1.11:1 contrast) to 3
(that contrast, and the Pressable as a minor platform-minimum issue), with the placeholder-only
input as "needs review".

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

## Android

The probe runs unchanged on Android. On the demo's 16 stories (light) every text's contrast was
measured, and an unlabelled 20 × 20 Pressable added to one story was reported as 2 new issues. What
differs from iOS:

- The scale is `wm density` / 160, and the platform minimum is 48 dp.
- The native-children "needs review" probably becomes a violation there: Material icons have no
  built-in label. That needs checking with TalkBack.

`uiautomator dump` is Android's counterpart to XCUITest. It gives bounds, text, `content-desc`,
`clickable` and class, but no colors. It is slower, about 1–3 s per dump by its usual cost (not
measured here). Like XCUITest, it is only worth adding later to confirm names.

## Tests

- `packages/cli/__tests__/native-a11y.test.ts`: the checks on recorded probe JSON (names, tiny
  targets, `hitSlop`, iOS and Android minimums, distinct targets, the result shape).
- `packages/cli/__tests__/native-a11y-contrast.test.ts`: the contrast check on small synthetic PNGs
  drawn in the test (pass, fail, large text, unknown font size, a gradient background, a third
  color, thin strokes, opacity, invisible text).
- `packages/cli/__tests__/native-a11y-story.test.ts`: a capture pass against a fake app (scale from
  the root view, no answer, an answer for another story, turned off). Linux, no simulator.
- `packages/cli/__tests__/native-a11y-probe.test.ts`: the probe's walk on fake React fibers (text,
  touchables, inputs, names, hidden elements, font sizes), and its trees through the checks.
- `packages/cli/__tests__/native-a11y-collect.test.ts`: asking the app over a fake channel
  (request ids, answers out of order, errors, timeouts, late answers).
- `packages/cli/__tests__/native-a11y-report.test.ts`: native results through the CLI's diff and HTML
  report, and in Chromium the panel and the boxes, at any zoom and in every compare mode.
- `packages/cli/viewer/__tests__/boxes.test.ts`: the boxes' geometry.
- `packages/native-core/__tests__/{diff,comment}.test.ts`: the action's diff and PR comment.
- `packages/cli/__tests__/native/simulator.test.ts` (opt-in, `pnpm --filter storydiff-cli run test:native` with
  `STORYDIFF_RN_APP`): end to end on a simulator, checking the results when the app has the probe.

## What is not verified

- The Paper (old architecture) fallback, other RN and React versions, and development
  builds as opposed to Expo Go. On Android in particular: dark mode, the `AndroidTextInput`,
  `AndroidHorizontalScrollView` and `AndroidHorizontalScrollContentView` host names (taken from
  React Native 0.88's sources), and `accessibilityLabelledBy` naming a text input.
- Expo Image, react-native-svg and vector-icon host types, which are treated as native children.
- Text inside `ScrollView`s that are scrolled, transformed views, and Dynamic Type sizes other
  than the default.
- `AXUIElement` and Appium (not run, see the table).
- The React Native action's capture and PR comment on a real CI runner (the parts are tested on
  their own, and the copy and install of the action's scripts were tried locally).
