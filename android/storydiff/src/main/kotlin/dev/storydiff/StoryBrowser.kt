package dev.storydiff

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.plus
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * An on-device story browser, like on-device Storybook: every story of [catalog] grouped by
 * title, each opening in its layout, with a light/dark switch.
 *
 * ```kotlin
 * if (showStories) StoryBrowser(DemoStories, onClose = { showStories = false })
 * ```
 *
 * @param onClose shows a Close button (and handles back on the list) when set.
 */
@Composable
fun StoryBrowser(catalog: StoryCatalog, modifier: Modifier = Modifier, onClose: (() -> Unit)? = null) {
    val systemTheme = if (isSystemInDarkTheme()) StoryTheme.Dark else StoryTheme.Light
    var forcedTheme by rememberSaveable { mutableStateOf<StoryTheme?>(null) }
    var openIndex by rememberSaveable { mutableStateOf<Int?>(null) }
    val theme = forcedTheme ?: systemTheme
    val open = openIndex?.let { catalog.entries.getOrNull(it) }

    BackHandler(enabled = open != null || onClose != null) {
        if (open != null) openIndex = null else onClose?.invoke()
    }

    StoryEnvironment(theme) {
        val colors = BrowserColors(theme)
        Column(modifier.fillMaxSize().background(theme.background)) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                    .padding(horizontal = 8.dp)
                    .height(52.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                when {
                    open != null -> BarButton("‹ Stories", colors) { openIndex = null }
                    onClose != null -> BarButton("Close", colors, onClose)
                }
                BasicText(
                    open?.name ?: "Stories",
                    Modifier.weight(1f).padding(horizontal = 8.dp),
                    style = TextStyle(colors.text, 17.sp, FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val isDark = theme == StoryTheme.Dark
                BarButton(if (isDark) "Light" else "Dark", colors) {
                    forcedTheme = if (isDark) StoryTheme.Light else StoryTheme.Dark
                }
            }
            Box(Modifier.fillMaxWidth().height(1.dp).background(colors.separator))
            if (open != null) {
                StoryPreview(open, catalog)
            } else {
                StoryList(catalog, colors) { openIndex = it.index }
            }
        }
    }
}

@Composable
private fun StoryList(catalog: StoryCatalog, colors: BrowserColors, onOpen: (StoryEntry) -> Unit) {
    val groups = remember(catalog) { catalog.entries.groupBy { it.title }.toList() }
    if (groups.isEmpty()) {
        Box(Modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
            BasicText(
                "No stories. Add StoryCollections to the StoryCatalog.",
                style = TextStyle(colors.secondary, 15.sp),
            )
        }
        return
    }
    LazyColumn(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))) {
        for ((title, entries) in groups) {
            item(key = "title:$title") {
                BasicText(
                    title,
                    Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp),
                    style = TextStyle(colors.secondary, 13.sp, FontWeight.Medium),
                )
            }
            items(entries, key = { it.index }) { entry ->
                BasicText(
                    entry.name,
                    Modifier
                        .fillMaxWidth()
                        .clickable { onOpen(entry) }
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    style = TextStyle(colors.text, 17.sp),
                )
            }
        }
        item { Spacer(Modifier.height(16.dp)) }
    }
}

@Composable
private fun StoryPreview(entry: StoryEntry, catalog: StoryCatalog) {
    if (entry.story.layout == StoryLayout.Fullscreen) {
        Box(Modifier.fillMaxSize()) {
            catalog.decorator { StoryCanvas(entry.story) }
        }
    } else {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            catalog.decorator { StoryCanvas(entry.story) }
        }
    }
}

@Composable
private fun BarButton(label: String, colors: BrowserColors, onClick: () -> Unit) {
    BasicText(
        label,
        Modifier.clickable(onClick = onClick).padding(horizontal = 8.dp, vertical = 8.dp),
        style = TextStyle(colors.accent, 17.sp),
    )
}

private class BrowserColors(theme: StoryTheme) {
    private val dark = theme == StoryTheme.Dark
    val text = if (dark) Color.White else Color.Black
    val secondary = if (dark) Color(0xFF9A9AA0) else Color(0xFF6C6C70)
    val separator = if (dark) Color(0xFF38383A) else Color(0xFFD1D1D6)
    val accent = if (dark) Color(0xFF4C9BFF) else Color(0xFF1A73E8)
}
