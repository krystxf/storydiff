# storydiff for Jetpack Compose

Kotlin libraries, built by [JitPack](https://jitpack.io) from this repository's tags. You describe your composables as stories in Kotlin, and an instrumented test takes a screenshot of each one, in light and dark mode, on an Android device. [Storydiff](../../README.md) runs that test on two commits and shows what changed, [on your machine](../../README.md#ios-and-android-apps) and [on a pull request](../../README.md#ios-android-and-react-native). The stories can be browsed in the app too.

## Requirements

An Android app with Jetpack Compose, built with Gradle (a `gradlew` in the repository), minSdk 24 or higher.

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

   The title works like a Storybook title (it defaults to the class name without `Stories`): it groups stories. A story's id is made of the letters a-z and the digits of its title and name: `Components/HintRow › Custom content` becomes `components-hintrow--custom-content`. Each story needs an id of its own, so two stories that differ only in other characters (`ボタン` and `カード`) count as duplicates.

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

5. **Compare.** In the folder with `gradlew`, with your class in place of this one:

   ```sh
   npx storydiff-cli --test com.example.StorydiffTest
   ```

   [iOS and Android apps](../../README.md#ios-and-android-apps) has the options, and [iOS, Android and React Native](../../README.md#ios-android-and-react-native) the workflow for pull requests.

## How screenshots are taken

- A commit has stories when a `*.kt` file in the folder imports from `dev.storydiff`. For any other, nothing is built and no stories are recorded, so every story shows up as added when the base commit predates them.
- `StoryCapture.run()` renders each story in the test's activity with night mode forced on or off (so `isSystemInDarkTheme()` and `-night` resources follow it), font scale 1 and locale en-US, and the Compose clock paused, so animations sit at a fixed point in time. The status and navigation bars are not in the screenshot. A padded or centered story is as tall as its content, captured in screen-sized tiles when it's taller than the screen.
- The screenshots are copied out of the app's internal storage, which only a debuggable variant allows. The default, `debug`, is one.

## Notes

- **Dialogs, popups and menus:** a story that shows a Compose `Dialog`, `Popup`, `DropdownMenu` or bottom sheet is captured with the whole window behind it, at least one screen tall. The system's dimming behind a dialog is not in the screenshot, and over a story taller than the screen the dialog shows once per screen. Dialogs need API level 28 or higher. A window that Compose did not open, such as the platform's own `AlertDialog`, is not captured.
- **Example:** [storydiff-demo](https://github.com/krystxf/storydiff-demo) has a Compose app with stories in `apps/android`.
- **An unreleased change to the libraries** can be tried in an app: the Gradle option `--include-build /path/to/storydiff/actions/android` (for the CLI in `STORYDIFF_GRADLE_ARGS`) replaces the JitPack artifacts with the modules of a checkout of this repository.
