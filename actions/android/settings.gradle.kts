pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "storydiff"

// storydiff: stories, the catalog and the on-device browser (for the app).
// storydiff-test: StoryCapture, which renders every story to PNGs (for the app's androidTest).
include(":storydiff", ":storydiff-test")
