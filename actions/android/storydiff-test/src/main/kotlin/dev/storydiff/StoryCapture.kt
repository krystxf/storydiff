package dev.storydiff

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.os.Bundle
import android.util.Log
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.test.SemanticsNodeInteractionCollection
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.isPopup
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.junit4.ComposeContentTestRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.IntOffset
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import java.io.File

/**
 * Renders every story of a [StoryCatalog] to a PNG per theme, for visual-regression diffs.
 *
 * Call it from an instrumented test of the app:
 *
 * ```kotlin
 * class StorydiffTest {
 *     @get:Rule val compose = createComposeRule()
 *
 *     @Test fun stories() = StoryCapture.run(compose, DemoStories)
 * }
 * ```
 *
 * Instrumentation arguments (`am instrument -e <name> <value>`; the storydiff action sets them):
 * - `storydiffThemes`: comma-separated `light` / `dark` (default `light,dark`).
 * - `storydiffIgnoreStoryNames`: comma-separated, case-insensitive parts of story names to skip,
 *   each from the start of the name or after a space (default `All Variants`).
 * - `storydiffOutputDir`: where the PNGs and `manifest.json` go (default `files/storydiff` in the
 *   app's internal storage, which `adb exec-out run-as <app id>` can read).
 */
object StoryCapture {
    private const val TAG = "Storydiff"
    private const val STORY_TAG = "storydiff-story"

    /** Taller padded stories fail instead of producing a huge image. */
    private const val MAX_HEIGHT_PX = 20_000

    /** A capture is taken when two consecutive draws are identical; this many draws at most. */
    private const val MAX_DRAWS = 12

    private const val PIXEL_COPY_ATTEMPTS = 4

    /**
     * Captures every story in every theme into the output folder and writes `manifest.json`.
     *
     * Throws when the configuration is invalid, when two stories share an id, or (after writing
     * the manifest) when any story failed to render. Call it once per test: it sets the rule's
     * content.
     */
    fun run(compose: ComposeContentTestRule, catalog: StoryCatalog) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val configuration = CaptureConfiguration(
            InstrumentationRegistry.getArguments(),
            File(instrumentation.targetContext.filesDir, "storydiff"),
        )
        val all = catalog.entries

        val duplicates = all.groupBy { it.id }.filterValues { it.size > 1 }
        if (duplicates.isNotEmpty()) {
            val lines = duplicates.keys.sorted().joinToString("\n") { id ->
                "  $id: " + duplicates.getValue(id).joinToString(", ") { "\"${it.title}\" / \"${it.name}\"" }
            }
            throw IllegalStateException(
                "Duplicate story ids. An id keeps only the letters a-z and the digits of the title and the name. " +
                    "Rename the stories so that each id is unique:\n$lines",
            )
        }

        val entries = all.filterNot { configuration.isIgnored(it.name) }.sortedBy { it.id }
        val directory = configuration.outputDirectory
        // Only an earlier capture: storydiffOutputDir can be a folder with other files.
        directory.listFiles { file -> Regex(".+__(light|dark)\\.png|manifest\\.json").matches(file.name) }?.forEach { it.delete() }
        check(directory.mkdirs() || directory.isDirectory) { "Cannot create $directory" }
        log(
            "capturing ${entries.size} stories (${all.size - entries.size} ignored) in " +
                configuration.themes.joinToString(",") { it.id } + " into ${directory.path}",
        )

        val host = CaptureHost(catalog)
        // The clock only moves when the capture moves it: animations sit at a fixed point in
        // time, and endless ones can't keep the test from going idle.
        compose.mainClock.autoAdvance = false
        compose.setContent { host.Content() }

        val manifest = mutableListOf<ManifestEntry>()
        val failures = mutableListOf<String>()
        for (entry in entries) {
            for (theme in configuration.themes) {
                val file = StoryId.safe(entry.id) + "__" + theme.id + ".png"
                val record = ManifestEntry(entry.id, entry.title, entry.name, theme.id)
                try {
                    val bitmap = render(compose, host, entry, theme)
                    File(directory, file).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                    record.file = file
                    log("${entry.id} [${theme.id}] -> $file")
                } catch (e: Throwable) {
                    if (e is VirtualMachineError) throw e
                    record.error = e.message ?: e.toString()
                    failures += "${entry.id} [${theme.id}]: ${record.error}"
                    log("${entry.id} [${theme.id}] FAILED: ${record.error}")
                    Log.e(TAG, "${entry.id} [${theme.id}] failed", e)
                }
                manifest += record
            }
        }
        compose.runOnUiThread { host.current = null }

        val manifestFile = File(directory, "manifest.json")
        manifestFile.writeText(ManifestEntry.json(manifest))
        log("wrote ${manifest.size - failures.size} screenshots and ${manifestFile.path}")

        if (failures.isNotEmpty()) {
            throw AssertionError(
                "${failures.size} of ${manifest.size} story captures failed:\n" + failures.joinToString("\n") { "  $it" },
            )
        }
    }

    private fun render(compose: ComposeContentTestRule, host: CaptureHost, entry: StoryEntry, theme: StoryTheme): Bitmap {
        compose.runOnUiThread {
            host.current = entry to theme
            host.offset = 0
        }
        // Let enter animations and effects (LaunchedEffect, image loads from memory) land. A dialog or
        // menu starts to animate only once its window is laid out: each new one gets the same time.
        // One that closes is the previous story's, and must not change the time this story gets.
        var windows = windows(compose)
        for (attempt in 1..MAX_DRAWS) {
            compose.mainClock.advanceTimeBy(1_000)
            compose.waitForIdle()
            val shown = windows(compose)
            if ((shown - windows).isEmpty()) break
            windows = shown
        }

        var previous: Bitmap? = null
        repeat(MAX_DRAWS) {
            val image = draw(compose, host, entry.story.layout)
            val last = previous
            if (last != null && last.sameAs(image)) {
                last.recycle()
                return image
            }
            last?.recycle()
            previous = image
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
        }
        log("warning: ${entry.id} [${theme.id}] kept changing over $MAX_DRAWS draws (an endless animation?); using the last one.")
        return previous!!
    }

    /** One screenshot of the story: the window for fullscreen, else the content in screen-sized tiles. */
    private fun draw(compose: ComposeContentTestRule, host: CaptureHost, layout: StoryLayout): Bitmap {
        val window = captureWindow(compose)
        if (layout == StoryLayout.Fullscreen) return window.copy(Bitmap.Config.ARGB_8888, false)

        val size = compose.onNodeWithTag(STORY_TAG, useUnmergedTree = true).fetchSemanticsNode().size
        check(size.height > 0) { "The story has no height (measured ${size.height} px)." }
        check(size.height <= MAX_HEIGHT_PX) {
            "The story is ${size.height} px tall, over the $MAX_HEIGHT_PX px limit. Give it a fixed height or use StoryLayout.Fullscreen."
        }
        val width = minOf(size.width, window.width)
        // A dialog or menu can be anywhere in the window, also below a short story: show all of it.
        val hasOverlay = overlays(compose).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        val height = if (hasOverlay) maxOf(size.height, window.height) else size.height
        val result = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(result)
        var offset = 0
        var tile = window
        while (true) {
            val rows = minOf(window.height, height - offset)
            canvas.drawBitmap(tile, Rect(0, 0, width, rows), Rect(0, offset, width, offset + rows), null)
            offset += rows
            if (offset >= height) break
            // Shift the content up by a screen and capture the next tile.
            compose.runOnUiThread { host.offset = offset }
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
            tile = captureWindow(compose)
        }
        if (host.offset != 0) {
            compose.runOnUiThread { host.offset = 0 }
            compose.mainClock.advanceTimeByFrame()
            compose.waitForIdle()
        }
        return result
    }

    /**
     * The window as a bitmap. PixelCopy sometimes times out on software-rendered emulators
     * ("Failed waiting for PixelCopy!"), so it gets a few tries.
     */
    private fun captureWindow(compose: ComposeContentTestRule): Bitmap {
        var attempt = 1
        while (true) {
            try {
                return drawWindow(compose)
            } catch (e: AssertionError) {
                if (attempt >= PIXEL_COPY_ATTEMPTS || e.message?.contains("PixelCopy") != true) throw e
                log("PixelCopy failed (${e.message}); retrying ($attempt/$PIXEL_COPY_ATTEMPTS)")
                attempt++
                Thread.sleep(500L * attempt)
                compose.waitForIdle()
            }
        }
    }

    /** What identifies the windows on screen: their Compose roots. */
    private fun windows(compose: ComposeContentTestRule): Set<Any?> =
        compose.onAllNodes(isRoot()).fetchSemanticsNodes(atLeastOneRootRequired = false).map { it.root }.toSet()

    /** The dialogs, popups and menus on screen. Each is a window, and a Compose root, of its own. */
    private fun overlays(compose: ComposeContentTestRule): SemanticsNodeInteractionCollection =
        compose.onAllNodes(isDialog() or isPopup(), useUnmergedTree = true)

    /**
     * The story's window with the dialogs, popups and menus over it. The dimming behind a dialog is
     * drawn by the system, not by a window, and is left out.
     */
    private fun drawWindow(compose: ComposeContentTestRule): Bitmap {
        val roots = compose.onAllNodes(isRoot())
        val rootNodes = roots.fetchSemanticsNodes()
        if (rootNodes.size == 1) return compose.onRoot().captureToImage().asAndroidBitmap()

        val storyRoot = compose.onNodeWithTag(STORY_TAG, useUnmergedTree = true).fetchSemanticsNode().root
        val index = rootNodes.indexOfFirst { it.root === storyRoot }
        val window = roots[index].captureToImage().asAndroidBitmap()
        val overlays = overlays(compose)
        val overlayNodes = overlays.fetchSemanticsNodes(atLeastOneRootRequired = false)
        // Never leave a window out silently: a change in it would go unnoticed.
        val drawn = (overlayNodes + rootNodes[index]).map { it.windowView }
        check(rootNodes.all { it.windowView in drawn }) {
            "The story shows a window that is not a Compose Dialog or Popup, which cannot be captured."
        }

        val origin = rootNodes[index].positionOnScreen
        val result = window.copy(Bitmap.Config.ARGB_8888, true)
        val canvas = Canvas(result)
        for ((i, node) in overlayNodes.withIndex()) {
            val bounds = node.boundsInRoot
            if (bounds.isEmpty) continue
            val position = node.positionOnScreen - node.positionInRoot + bounds.topLeft - origin
            // A copy, because a software canvas cannot draw a hardware bitmap.
            val image = overlays[i].captureToImage().asAndroidBitmap().copy(Bitmap.Config.ARGB_8888, false)
            canvas.drawBitmap(image, position.x, position.y, null)
        }
        return result
    }

    /** The top view of the window a node is in. */
    private val SemanticsNode.windowView: View get() = (root as ViewRootForTest).view.rootView

    private class CaptureHost(private val catalog: StoryCatalog) {
        var current by mutableStateOf<Pair<StoryEntry, StoryTheme>?>(null)
        var offset by mutableIntStateOf(0)

        @Composable
        fun Content() {
            val (entry, theme) = current ?: return
            // A new composition per story and theme, so no state leaks between captures.
            key(entry.index, theme) {
                StoryEnvironment(theme) {
                    Box(Modifier.fillMaxSize().background(theme.background)) {
                        val placement = if (entry.story.layout == StoryLayout.Fullscreen) {
                            Modifier.fillMaxSize()
                        } else {
                            // As tall as the content, even beyond the window; shifted up per tile.
                            Modifier
                                .fillMaxWidth()
                                .wrapContentHeight(Alignment.Top, unbounded = true)
                                .offset { IntOffset(0, -offset) }
                        }
                        Box(placement.background(theme.background).testTag(STORY_TAG)) {
                            catalog.decorator { StoryCanvas(entry.story) }
                        }
                    }
                }
            }
        }
    }

    private fun log(message: String) {
        Log.i(TAG, message)
        println("Storydiff: $message")
    }
}

internal class CaptureConfiguration(arguments: Bundle, defaultOutputDirectory: File) {
    val outputDirectory: File
    val themes: List<StoryTheme>
    private val ignoredNames: List<String>

    init {
        outputDirectory = arguments.getString("storydiffOutputDir")?.trim()?.takeIf { it.isNotEmpty() }?.let(::File)
            ?: defaultOutputDirectory

        val names = list(arguments.getString("storydiffThemes") ?: "").map { it.lowercase() }
        themes = (names.ifEmpty { listOf("light", "dark") }).map { name ->
            requireNotNull(StoryTheme.fromId(name)) { "Unsupported theme \"$name\" in storydiffThemes: use light and/or dark." }
        }.distinct()

        ignoredNames = list(arguments.getString("storydiffIgnoreStoryNames") ?: "All Variants").map { it.lowercase() }
    }

    fun isIgnored(storyName: String): Boolean {
        val name = " ${storyName.lowercase()}"
        return ignoredNames.any { name.contains(" $it") }
    }

    private fun list(value: String): List<String> = value.split(',').map { it.trim() }.filter { it.isNotEmpty() }
}

internal class ManifestEntry(val id: String, val title: String, val name: String, val theme: String) {
    var file: String? = null
    var error: String? = null

    companion object {
        /** The manifest as pretty-printed JSON (two-space indent, like `JSON.stringify(m, null, 2)`), keys in a fixed order. */
        fun json(entries: List<ManifestEntry>): String {
            if (entries.isEmpty()) return "[]\n"
            val q = { s: String -> JSONObject.quote(s).replace("\\/", "/") }
            return entries.joinToString(",\n", prefix = "[\n", postfix = "\n]\n") { entry ->
                val fields = mutableListOf(
                    "id" to q(entry.id),
                    "title" to q(entry.title),
                    "name" to q(entry.name),
                    "platform" to q("android"),
                    "theme" to q(entry.theme),
                    "file" to (entry.file?.let(q) ?: "null"),
                )
                entry.error?.let { fields += "error" to q(it) }
                "  {\n" + fields.joinToString(",\n") { (key, value) -> "    ${q(key)}: $value" } + "\n  }"
            }
        }
    }
}
