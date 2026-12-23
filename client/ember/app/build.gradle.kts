import java.net.HttpURLConnection
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption

plugins {
    id("com.android.application") version "9.5.3"
}

val sherpaAarUrl = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/sherpa-onnx-2.0.4.aar"
val sherpaAarFile = layout.projectDirectory.file("libs/sherpa-onnx-2.0.4.aar").asFile
val sherpaKwsTarUrl =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2"
val sileroVadUrl =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx"
val sherpaModelsDir = layout.projectDirectory.dir("src/main/assets/sherpa").asFile
val kwsModelFiles = mapOf(
    "tokens.txt" to "tokens.txt",
    "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx" to "encoder.int8.onnx",
    "decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx" to "decoder.int8.onnx",
    "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx" to "joiner.int8.onnx"
)
val sileroVadFile = File(sherpaModelsDir, "silero_vad.onnx")

fun moveAtomic(source: File, destination: File) {
    try {
        Files.move(
            source.toPath(),
            destination.toPath(),
            StandardCopyOption.REPLACE_EXISTING,
            StandardCopyOption.ATOMIC_MOVE
        )
    } catch (_: Exception) {
        Files.move(
            source.toPath(),
            destination.toPath(),
            StandardCopyOption.REPLACE_EXISTING
        )
    }
}

fun downloadToFile(urlString: String, destination: File) {
    destination.parentFile?.mkdirs()
    val tmpFile = File(destination.parentFile, "${destination.name}.tmp")
    var currentUrl = urlString
    var redirects = 0
    val maxRedirects = 10

    try {
        while (true) {
            val connection = (URI(currentUrl).toURL().openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 30_000
                readTimeout = 120_000
                setRequestProperty("User-Agent", "ember-gradle-build")
            }
            try {
                val code = connection.responseCode
                if (code in listOf(
                        HttpURLConnection.HTTP_MOVED_PERM,
                        HttpURLConnection.HTTP_MOVED_TEMP,
                        HttpURLConnection.HTTP_SEE_OTHER,
                        307,
                        308
                    )
                ) {
                    val location = connection.getHeaderField("Location")
                        ?: throw GradleException("Redirect ($code) missing Location header for $currentUrl")
                    redirects += 1
                    if (redirects > maxRedirects) {
                        throw GradleException("Too many redirects downloading $urlString")
                    }
                    currentUrl = URI(currentUrl).resolve(location).toString()
                    continue
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    throw GradleException("Failed to download $urlString: HTTP $code")
                }
                connection.inputStream.use { input ->
                    tmpFile.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }
                if (tmpFile.length() == 0L) {
                    throw GradleException("Downloaded empty file from $urlString")
                }
                moveAtomic(tmpFile, destination)
                return
            } finally {
                connection.disconnect()
            }
        }
    } catch (e: Exception) {
        tmpFile.delete()
        throw e
    }
}

val downloadSherpaAar = tasks.register("downloadSherpaAar") {
    group = "sherpa"
    description = "Download Sherpa-ONNX v2.0.4 Android AAR into app/libs/"
    val targetFile = sherpaAarFile
    outputs.file(targetFile)
    onlyIf { !targetFile.exists() || targetFile.length() == 0L }
    doLast {
        logger.lifecycle("Downloading Sherpa-ONNX AAR to ${targetFile.path}...")
        downloadToFile(sherpaAarUrl, targetFile)
    }
}

val downloadSherpaModels = tasks.register("downloadSherpaModels") {
    group = "sherpa"
    description = "Download Sherpa-ONNX INT8 Zipformer KWS and Silero VAD models into assets/sherpa/"
    val targetDir = sherpaModelsDir
    val kwsMap = kwsModelFiles
    val vadFile = sileroVadFile
    outputs.files(kwsMap.values.map { File(targetDir, it) } + vadFile)
    onlyIf {
        kwsMap.values.any { destName ->
            val f = File(targetDir, destName)
            !f.exists() || f.length() == 0L
        } || !vadFile.exists() || vadFile.length() == 0L
    }
    doLast {
        targetDir.mkdirs()
        val needsKws = kwsMap.values.any { destName ->
            val f = File(targetDir, destName)
            !f.exists() || f.length() == 0L
        }
        if (needsKws) {
            val archiveFile = File(temporaryDir, "sherpa-kws.tar.bz2")
            try {
                logger.lifecycle("Downloading Sherpa-ONNX KWS model archive...")
                downloadToFile(sherpaKwsTarUrl, archiveFile)
                val extracted = mutableSetOf<String>()
                tarTree(resources.bzip2(archiveFile)).visit {
                    if (!isDirectory) {
                        val destName = kwsMap[name]
                        if (destName != null) {
                            val destFile = File(targetDir, destName)
                            val tmpDest = File(targetDir, "$destName.tmp")
                            try {
                                copyTo(tmpDest)
                                moveAtomic(tmpDest, destFile)
                            } catch (e: Exception) {
                                tmpDest.delete()
                                throw e
                            }
                            extracted.add(destName)
                        }
                    }
                }
                val missing = kwsMap.values.filterNot { it in extracted }
                if (missing.isNotEmpty()) {
                    throw GradleException("Missing expected files in Sherpa KWS archive: $missing")
                }
            } finally {
                archiveFile.delete()
            }
        }
        if (!vadFile.exists() || vadFile.length() == 0L) {
            logger.lifecycle("Downloading Silero VAD model to ${vadFile.path}...")
            downloadToFile(sileroVadUrl, vadFile)
        }
    }
}

tasks.matching { it.name == "preBuild" }.configureEach {
    dependsOn(downloadSherpaAar, downloadSherpaModels)
}

val emberVersionCodeProp = providers.gradleProperty("emberVersionCode").orNull?.trim()
val resolvedVersionCode = when {
    emberVersionCodeProp.isNullOrEmpty() -> 1
    else -> emberVersionCodeProp.toIntOrNull()?.takeIf { it >= 1 }
        ?: throw GradleException(
            "Invalid emberVersionCode property '$emberVersionCodeProp' (must be an integer >= 1)"
        )
}
val resolvedVersionName = providers.gradleProperty("emberVersionName").orNull
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?: "1.0.0"

val emberKeystorePath = System.getenv("EMBER_KEYSTORE_PATH")?.trim().orEmpty()
val emberKeystorePassword = System.getenv("EMBER_KEYSTORE_PASSWORD").orEmpty()
val emberKeyAlias = System.getenv("EMBER_KEY_ALIAS")?.trim().orEmpty()
val emberKeyPassword = System.getenv("EMBER_KEY_PASSWORD").orEmpty()
val hasAnyEmberSigningVar = emberKeystorePath.isNotEmpty() ||
    emberKeystorePassword.isNotEmpty() ||
    emberKeyAlias.isNotEmpty() ||
    emberKeyPassword.isNotEmpty()
val hasEmberSigningConfig = emberKeystorePath.isNotEmpty() &&
    emberKeystorePassword.isNotEmpty() &&
    emberKeyAlias.isNotEmpty() &&
    emberKeyPassword.isNotEmpty()
if (hasAnyEmberSigningVar && !hasEmberSigningConfig) {
    throw GradleException(
        "Incomplete EMBER signing configuration: set all of EMBER_KEYSTORE_PATH, " +
            "EMBER_KEYSTORE_PASSWORD, EMBER_KEY_ALIAS, and EMBER_KEY_PASSWORD, or leave all unset."
    )
}

android {
    namespace = "ventures.brock.ember"
    compileSdk = 34

    defaultConfig {
        applicationId = "ventures.brock.ember"
        minSdk = 29
        targetSdk = 34
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName
    }

    signingConfigs {
        if (hasEmberSigningConfig) {
            val keystoreFile = file(emberKeystorePath)
            if (!keystoreFile.isFile) {
                throw GradleException("EMBER_KEYSTORE_PATH does not exist: $emberKeystorePath")
            }
            create("ember") {
                storeFile = keystoreFile
                storePassword = emberKeystorePassword
                keyAlias = emberKeyAlias
                keyPassword = emberKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasEmberSigningConfig) {
                signingConfigs.getByName("ember")
            } else {
                signingConfigs.getByName("debug")
            }
        }
        debug {
            isMinifyEnabled = false
            if (hasEmberSigningConfig) {
                signingConfig = signingConfigs.getByName("ember")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    androidResources {
        noCompress += "onnx"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

dependencies {
    // Lightweight native runtime: uses standard Android platform APIs
    // without external AndroidX dependencies to ensure fast CI compilation.
    implementation(files("libs/sherpa-onnx-2.0.4.aar").builtBy(downloadSherpaAar))
    testImplementation("junit:junit:4.13.2")
}
