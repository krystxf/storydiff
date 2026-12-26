package dev.storydiff

import org.junit.Assert.assertEquals
import org.junit.Test

/** The same cases as StoryIDTests.swift: base and head are matched by these ids. */
class StoryIdTest {
    @Test
    fun slugFollowsStorybook() {
        assertEquals("components-hintrow", StoryId.slug("Components/HintRow"))
        assertEquals("components-ui-collapsible", StoryId.slug("Components/UI/Collapsible"))
        assertEquals("small-bold", StoryId.slug("Small bold"))
        assertEquals("hello-world", StoryId.slug("  --Hello,   World!-- "))
        assertEquals("cr-me-br-l-e-2", StoryId.slug("Crème brûlée 2"))
        assertEquals("", StoryId.slug("!!!"))
    }

    @Test
    fun idJoinsTitleAndName() {
        assertEquals("components-hintrow--custom-content", StoryId.make("Components/HintRow", "Custom content"))
    }

    @Test
    fun safeFileName() {
        assertEquals("components-hintrow--default", StoryId.safe("components-hintrow--default"))
        assertEquals("a-b-c-d.e_f", StoryId.safe("a/b c:d.e_f"))
    }
}
