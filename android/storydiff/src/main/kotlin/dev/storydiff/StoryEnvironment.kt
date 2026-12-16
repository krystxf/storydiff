package dev.storydiff

import android.content.res.Configuration
import android.os.LocaleList
import android.view.ContextThemeWrapper
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import java.util.Locale

/** The appearance a story is rendered in. */
enum class StoryTheme(val id: String, internal val nightMode: Int, val background: Color) {
    Light("light", Configuration.UI_MODE_NIGHT_NO, Color.White),
    Dark("dark", Configuration.UI_MODE_NIGHT_YES, Color.Black),
    ;

    companion object {
        fun fromId(id: String): StoryTheme? = entries.firstOrNull { it.id == id }
    }
}

/**
 * Renders [content] in [theme] with the settings a device could change fixed, so captures are
 * repeatable: night mode follows the theme (`isSystemInDarkTheme()` and `-night` resources),
 * font scale 1, locale en-US, left to right.
 */
@Composable
fun StoryEnvironment(theme: StoryTheme, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val base = LocalConfiguration.current
    val configuration = remember(base, theme) {
        Configuration(base).apply {
            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or theme.nightMode
            fontScale = 1f
            setLocales(LocaleList(Locale.US))
            setLayoutDirection(Locale.US)
        }
    }
    // A wrapper of the activity's context, so code that looks for the activity still finds it,
    // with resources for the forced configuration.
    val themedContext = remember(context, configuration) {
        ContextThemeWrapper(context, 0).apply { applyOverrideConfiguration(configuration) }
    }
    CompositionLocalProvider(
        LocalContext provides themedContext,
        LocalConfiguration provides configuration,
        LocalDensity provides Density(density.density, fontScale = 1f),
        LocalLayoutDirection provides LayoutDirection.Ltr,
        content = content,
    )
}

/** Places a story's content according to its layout. Shared by the capture and [StoryBrowser]. */
@Composable
fun StoryCanvas(story: Story, modifier: Modifier = Modifier) {
    when (story.layout) {
        StoryLayout.Padded -> Box(modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.TopStart) {
            story.content()
        }
        StoryLayout.Centered -> Box(modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.TopCenter) {
            story.content()
        }
        StoryLayout.Fullscreen -> Box(modifier.fillMaxSize()) {
            story.content()
        }
    }
}
