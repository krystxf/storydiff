package dev.storydiff

import androidx.compose.runtime.Composable

/**
 * Every story of the app: the collections, and an optional decorator that wraps each story,
 * typically in the app's theme. [StoryCapture][dev.storydiff.StoryCapture] captures it and
 * [StoryBrowser] shows it.
 *
 * Kotlin can't list an app's classes at runtime the way Swift's runtime can, so collections are
 * listed here once:
 *
 * ```kotlin
 * val DemoStories = StoryCatalog(
 *     listOf(HintRowStories, ThemedTextStories, HomeScreenStories),
 *     decorator = { content -> DemoTheme { content() } },
 * )
 * ```
 *
 * The decorator runs inside the story's forced light or dark configuration, so a theme that
 * reads `isSystemInDarkTheme()` follows it.
 */
class StoryCatalog(
    val collections: List<StoryCollection>,
    val decorator: @Composable (content: @Composable () -> Unit) -> Unit = { content -> content() },
) {
    constructor(vararg collections: StoryCollection) : this(collections.toList())

    /** Every story, sorted by title and then kept in each collection's own order. */
    val entries: List<StoryEntry> by lazy {
        val sorted = collections.withIndex().sortedWith(
            compareBy<IndexedValue<StoryCollection>> { it.value.title }.thenBy { it.index },
        )
        buildList {
            for ((_, collection) in sorted) {
                for (story in collection.stories) {
                    add(StoryEntry(StoryId.make(collection.title, story.name), collection.title, story, size))
                }
            }
        }
    }
}

/** A story together with its collection's title and its Storybook id. */
class StoryEntry(
    val id: String,
    val title: String,
    val story: Story,
    /** Position in [StoryCatalog.entries]; distinct even when two entries share an id. */
    val index: Int,
) {
    val name: String get() = story.name
}

/** Storybook's story ids, shared with the web, iOS and React Native actions. */
object StoryId {
    /**
     * Storybook's id rule for one part: lowercase, runs of anything but `[a-z0-9]` become `-`,
     * and `-` is trimmed from both ends.
     */
    fun slug(string: String): String {
        val result = StringBuilder()
        var pendingDash = false
        for (char in string.lowercase()) {
            if (char in 'a'..'z' || char in '0'..'9') {
                if (pendingDash && result.isNotEmpty()) result.append('-')
                pendingDash = false
                result.append(char)
            } else {
                pendingDash = true
            }
        }
        return result.toString()
    }

    fun make(title: String, name: String): String = slug(title) + "--" + slug(name)

    /** A file-name-safe form of an id: anything but `[a-zA-Z0-9._-]` becomes `-`. */
    fun safe(string: String): String = string.map { char ->
        if (char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char == '.' || char == '_' || char == '-') char else '-'
    }.joinToString("")
}
