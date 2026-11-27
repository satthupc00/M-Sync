import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Dùng chung số phiên bản với app PC (pc/package.json)
val pkg = JsonSlurper().parse(rootProject.file("../pc/package.json")) as Map<*, *>
val appVersion = pkg["version"] as String
val vParts = appVersion.split(".").map { it.toInt() }
val appVersionCode = vParts[0] * 10000 + vParts[1] * 100 + vParts[2]

android {
    namespace = "com.mondiro.msync"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.mondiro.msync"
        minSdk = 29
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
    }

    signingConfigs {
        create("release") {
            storeFile = rootProject.file("keystore/msync.jks")
            storePassword = "msync-mondiro"
            keyAlias = "msync"
            keyPassword = "msync-mondiro"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }

    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/msyncAssets"))
}

// chép whatsnew.json của bản PC vào app Android để hai bên luôn giống nhau
val copyWhatsNew by tasks.registering(Copy::class) {
    from(rootProject.file("../pc/whatsnew.json"))
    into(layout.buildDirectory.dir("generated/msyncAssets/www"))
}
tasks.named("preBuild") { dependsOn(copyWhatsNew) }

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("com.journeyapps:zxing-android-embedded:4.3.0")
}
