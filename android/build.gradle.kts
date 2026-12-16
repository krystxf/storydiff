plugins {
    id("com.android.library") version "9.5.3" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.5.0" apply false
}

// JitPack builds the libraries from a tag of this repository and sets VERSION to it, so apps use
// com.github.krystxf.storydiff:storydiff:<tag> and com.github.krystxf.storydiff:storydiff-test:<tag>.
// The same coordinates let an app's build substitute a local checkout (--include-build).
subprojects {
    group = "com.github.krystxf.storydiff"
    version = System.getenv("VERSION") ?: "dev"
}
