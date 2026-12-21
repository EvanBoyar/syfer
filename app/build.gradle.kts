plugins {
    id("com.android.application")
}

android {
    namespace = "app.syfer.nyc"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.syfer.nyc"
        minSdk = 30
        targetSdk = 36
        versionCode = 20
        versionName = "2.16"
    }

    // The release key never lives in the repository. Builds read it from the environment
    // (GitHub Actions secrets, or your own shell); without it, release builds come out unsigned.
    val keystorePath = System.getenv("SYFER_KEYSTORE")
    signingConfigs {
        if (keystorePath != null) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("SYFER_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("SYFER_KEY_ALIAS") ?: "syfer"
                keyPassword = System.getenv("SYFER_KEY_PASSWORD") ?: System.getenv("SYFER_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// No dependencies: the shell uses only the Android framework.
