pluginManagement {
    repositories {
        google()
        // Use Google's Maven Central mirror first to avoid HTTP 429 rate limits on shared CI runner IPs.
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Use Google's Maven Central mirror first to avoid HTTP 429 rate limits on shared CI runner IPs.
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        mavenCentral()
    }
}

rootProject.name = "ember"
include(":app")
