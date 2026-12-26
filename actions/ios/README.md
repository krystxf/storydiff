# storydiff for SwiftUI

The `Storydiff` Swift package. You describe your views as stories in Swift, and a test in the app takes a screenshot of each one, in light and dark mode, on an iOS simulator. [Storydiff](../../README.md) runs that test on two commits and shows what changed, [on your machine](../../README.md#ios-and-android-apps) and [on a pull request](../../README.md#ios-android-and-react-native). The stories can be browsed in the app too.

The package's manifest is the repository's root [`Package.swift`](../../Package.swift), because Swift Package Manager only reads one there.

## Requirements

An iOS 17+ app in an Xcode project or workspace (Xcode 16 or later), with a unit test target hosted by the app.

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

   `title` works like a Storybook title (it defaults to the class name without `Stories`): it groups stories. A story's id is made of the letters a-z and the digits of its title and name: `Components/HintRow › Custom content` becomes `components-hintrow--custom-content`. Each story needs an id of its own, so two stories that differ only in other characters (`ボタン` and `カード`) count as duplicates.

   To browse the stories in the running app, show `StoryBrowser()`, a SwiftUI view that lists every story (the equivalent of on-device Storybook). For example, put it behind a debug menu.

3. **Add the capture test** to the unit test target:

   ```swift
   import XCTest
   import Storydiff

   final class StorydiffTests: XCTestCase {
       @MainActor func testStories() throws { try StoryCapture.run() }
   }
   ```

4. **Compare.** In the folder of the Xcode project, with your target and class in place of these:

   ```sh
   npx storydiff-cli --test MyAppTests/StorydiffTests
   ```

   [iOS and Android apps](../../README.md#ios-and-android-apps) has the options, and [iOS, Android and React Native](../../README.md#ios-android-and-react-native) the workflow for pull requests.

## How screenshots are taken

- A commit has stories when a `*.swift` file in the folder contains `import Storydiff`. For any other, nothing is built and no stories are recorded, so every story shows up as added when the base commit predates them.
- `StoryCapture.run()` finds every `StoryCollection` and renders each story in its own window, with the appearance forced to light or dark and a fixed Dynamic Type size and locale.
- Parallel testing is turned off, so the test runs on the prepared simulator instead of on clones of it.

## Notes

- **Signing:** simulator builds normally need no signing. If your project insists, set `STORYDIFF_XCODEBUILD_ARGS` to `CODE_SIGNING_ALLOWED=NO`. Packages with Swift macros or build plugins need `-skipMacroValidation` or `-skipPackagePluginValidation` on CI.
- **Example:** [storydiff-demo](https://github.com/krystxf/storydiff-demo) has a SwiftUI app with stories in `apps/ios`. Run it to browse them in `StoryBrowser`.
