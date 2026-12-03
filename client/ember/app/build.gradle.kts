plugins {
    id("com.android.application") version "8.13.2"
    id("org.jetbrains.kotlin.android") version "1.9.22"
}

android {
    namespace = "ventures.brock.ember"
    compileSdk = 34

    defaultConfig {
        applicationId = "ventures.brock.ember"
        minSdk = 29
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    // Lightweight native runtime: uses standard Android platform APIs
    // without external AndroidX dependencies to ensure fast CI compilation.
    testImplementation("junit:junit:4.13.2")
}
