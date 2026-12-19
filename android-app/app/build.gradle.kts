plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.devtools.ksp")
}

fun projectValue(name: String): String = providers.gradleProperty(name).orElse("").get()
val enforceAppCheck = providers.gradleProperty("ENFORCE_APP_CHECK").orElse("false").get().toBoolean()

android {
    namespace = "com.subly.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.subly.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"

        buildConfigField("String", "FIREBASE_API_KEY", "\"${projectValue("FIREBASE_API_KEY")}\"")
        buildConfigField("String", "FIREBASE_APP_ID", "\"${projectValue("FIREBASE_APP_ID")}\"")
        buildConfigField("String", "FIREBASE_PROJECT_ID", "\"${projectValue("FIREBASE_PROJECT_ID")}\"")
        buildConfigField("String", "FIREBASE_MESSAGING_SENDER_ID", "\"${projectValue("FIREBASE_MESSAGING_SENDER_ID")}\"")
        buildConfigField("String", "FIREBASE_WEB_CLIENT_ID", "\"${projectValue("FIREBASE_WEB_CLIENT_ID")}\"")
        buildConfigField("boolean", "ENFORCE_APP_CHECK", enforceAppCheck.toString())
        buildConfigField(
            "String",
            "SUBLY_WEB_URL",
            "\"${projectValue("SUBLY_WEB_URL").ifBlank { "https://forwin-arch.github.io/MP3convert/" }}\""
        )
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.room:room-runtime:2.7.0")
    implementation("androidx.room:room-ktx:2.7.0")
    ksp("androidx.room:room-compiler:2.7.0")
    implementation("androidx.credentials:credentials:1.5.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.5.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("com.google.android.gms:play-services-auth:21.3.0")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-functions")
    implementation("com.google.firebase:firebase-appcheck-playintegrity")
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.10.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}