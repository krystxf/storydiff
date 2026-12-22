package dev.storydiff

import androidx.compose.runtime.Composable

/** How a story is laid out, like Storybook's `layout` parameter. */
enum class StoryLayout {
    /**
     * 16 dp padding around the content, which sits at the top start corner. Captured at the
     * device's screen width, with the height that fits the content and no window insets.
     */
    Padded,

    /** Like [Padded], with the content centered horizontally. */
    Centered,

    /** The content fills the device's screen and gets its window insets. */
    Fullscreen,
}

/**
 * One rendered state of a component: a name, a layout and the composable to render.
 *
 * ```kotlin
 * Story("Default") { HintRow() }
 * Story("Screen", layout = StoryLayout.Fullscreen) { HomeScreen() }
 * ```
 */
class Story(
    /** The story's display name. Its id is `slug(title) + "--" + slug(name)`, as in Storybook. */
    val name: String,
    val layout: StoryLayout = StoryLayout.Padded,
    val content: @Composable () -> Unit,
)

/**
 * A group of stories for one component, like a Storybook CSF file. Usually an `object` next to
 * the component, listed in the app's [StoryCatalog]:
 *
 * ```kotlin
 * object HintRowStories : StoryCollection("Components/HintRow") {
 *     override val stories = listOf(
 *         Story("Default") { HintRow() },
 *         Story("Custom content") { HintRow(title = "Open Storybook", hint = "npm run storybook") },
 *     )
 * }
 * ```
 *
 * @param title the Storybook title, such as `"Components/HintRow"`. Defaults to the class name
 *   without a trailing `Stories`.
 */
abstract class StoryCollection(title: String? = null) {
    val title: String = title ?: defaultTitle(javaClass.simpleName)

    /** The stories in this collection, in display order. */
    abstract val stories: List<Story>

    private companion object {
        fun defaultTitle(className: String): String =
            if (className.endsWith("Stories") && className.length > "Stories".length) {
                className.removeSuffix("Stories")
            } else {
                className
            }
    }
}
