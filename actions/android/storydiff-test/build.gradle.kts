plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
    `maven-publish`
}

android {
    namespace = "dev.storydiff.test"
    compileSdk = 36
    defaultConfig {
        minSdk = 24
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    publishing {
        singleVariant("release") {
            withSourcesJar()
        }
    }
}

dependencies {
    api(project(":storydiff"))
    api(platform("androidx.compose:compose-bom:2026.06.01"))
    api("androidx.compose.ui:ui-test-junit4") // ComposeContentTestRule is part of StoryCapture's API
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.test:runner:1.7.0") // InstrumentationRegistry
}

publishing {
    publications {
        register<MavenPublication>("release") {
            artifactId = "storydiff-test"
            afterEvaluate { from(components["release"]) }
        }
    }
}
