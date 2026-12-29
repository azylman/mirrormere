package ventures.brock.ember

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import java.io.File
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

enum class NightScheduleAction {
    NONE,
    WAKE,
    SLEEP
}

data class NightScheduleDecision(
    val action: NightScheduleAction,
    val inNightWindow: Boolean
)

enum class DisplayMode(val wireValue: String) {
    NONE("none"),
    DIM("dim"),
    SLEEP("sleep");

    companion object {
        fun fromWireValue(raw: String?): DisplayMode {
            return when (raw?.trim()?.lowercase()) {
                "dim" -> DIM
                "sleep" -> SLEEP
                else -> NONE
            }
        }
    }
}

enum class DisplayState {
    AWAKE,
    DIM,
    SLEEP
}

enum class TwaResumeAction {
    NONE,
    RELAUNCH,
    FALLBACK_TO_WEBVIEW
}

data class NightScheduleConfig(
    val start: String = "",
    val end: String = ""
) {
    val startMinutes: Int?
        get() = if (start.isBlank()) null else MainActivity.parseTimeMinutes(start, -1).takeIf { it >= 0 }

    val endMinutes: Int?
        get() = if (end.isBlank()) null else MainActivity.parseTimeMinutes(end, -1).takeIf { it >= 0 }

    val isEnabled: Boolean
        get() {
            val s = startMinutes ?: return false
            val e = endMinutes ?: return false
            return s != e
        }
}

data class AmbientLightConfig(
    val enabled: Boolean = false,
    val darkLux: Double = DEFAULT_DARK_LUX,
    val brightLux: Double = DEFAULT_BRIGHT_LUX,
    val debounceSeconds: Int = DEFAULT_DEBOUNCE_SECONDS
) {
    val debounceMs: Long
        get() = debounceSeconds.coerceAtLeast(0).toLong() * 1000L

    val hasValidHysteresis: Boolean
        get() = darkLux.isFinite() && brightLux.isFinite() && darkLux >= 0.0 && darkLux < brightLux

    companion object {
        const val DEFAULT_DARK_LUX = 15.0
        const val DEFAULT_BRIGHT_LUX = 50.0
        const val DEFAULT_DEBOUNCE_SECONDS = 5
    }
}

data class DisplayPowerConfig(
    val mode: DisplayMode = DisplayMode.NONE,
    val dimBrightness: Float = DEFAULT_DIM_BRIGHTNESS,
    val overlayOpacity: Float = DEFAULT_DIM_OVERLAY_OPACITY,
    val idleTimeoutSeconds: Int = 0,
    val nightSchedule: NightScheduleConfig = NightScheduleConfig(),
    val ambientLight: AmbientLightConfig = AmbientLightConfig()
) {
    val idleTimeoutMs: Long
        get() = idleTimeoutSeconds.coerceAtLeast(0).toLong() * 1000L

    val isActivePolicy: Boolean
        get() = mode != DisplayMode.NONE

    companion object {
        const val DEFAULT_DIM_BRIGHTNESS = 0.15f
        const val DEFAULT_DIM_OVERLAY_OPACITY = 0.0f
        const val DEFAULT_SLEEP_OVERLAY_OPACITY = 1.0f
        const val MIN_BRIGHTNESS = 0.01f
        const val MAX_BRIGHTNESS = 1.0f
        const val MIN_OVERLAY_OPACITY = 0.0f
        const val MAX_OVERLAY_OPACITY = 1.0f

        fun fromJson(rawJson: String?): DisplayPowerConfig? {
            if (rawJson.isNullOrBlank()) return null
            val root = try {
                VoiceHubClient.parseJsonObject(rawJson)
            } catch (_: IllegalArgumentException) {
                return null
            }

            val mode = DisplayMode.fromWireValue(root["mode"] as? String)
            val dimBrightness = (root["dim_brightness"] as? Number)
                ?.toDouble()
                ?.takeIf { it.isFinite() }
                ?.toFloat()
                ?.coerceIn(MIN_BRIGHTNESS, MAX_BRIGHTNESS)
                ?: DEFAULT_DIM_BRIGHTNESS

            val defaultOpacity = if (mode == DisplayMode.SLEEP) {
                DEFAULT_SLEEP_OVERLAY_OPACITY
            } else {
                DEFAULT_DIM_OVERLAY_OPACITY
            }
            val overlayOpacity = (root["overlay_opacity"] as? Number)
                ?.toDouble()
                ?.takeIf { it.isFinite() }
                ?.toFloat()
                ?.coerceIn(MIN_OVERLAY_OPACITY, MAX_OVERLAY_OPACITY)
                ?: defaultOpacity

            val idleTimeoutSeconds = (root["idle_timeout_seconds"] as? Number)
                ?.toDouble()
                ?.takeIf { it.isFinite() }
                ?.toInt()
                ?.coerceAtLeast(0)
                ?: 0

            val nightSchedule = (root["night_schedule"] as? Map<*, *>)?.let { ns ->
                NightScheduleConfig(
                    start = (ns["start"] as? String)?.trim().orEmpty(),
                    end = (ns["end"] as? String)?.trim().orEmpty()
                )
            } ?: NightScheduleConfig()

            val ambientLight = (root["ambient_light"] as? Map<*, *>)?.let { al ->
                val enabled = al["enabled"] as? Boolean ?: false
                val darkLux = (al["dark_lux"] as? Number)
                    ?.toDouble()
                    ?.takeIf { it.isFinite() }
                    ?.coerceAtLeast(0.0)
                    ?: AmbientLightConfig.DEFAULT_DARK_LUX
                val brightLux = (al["bright_lux"] as? Number)
                    ?.toDouble()
                    ?.takeIf { it.isFinite() }
                    ?.coerceAtLeast(0.0)
                    ?: AmbientLightConfig.DEFAULT_BRIGHT_LUX
                val debounceSeconds = (al["debounce_seconds"] as? Number)
                    ?.toDouble()
                    ?.takeIf { it.isFinite() }
                    ?.toInt()
                    ?.coerceAtLeast(0)
                    ?: AmbientLightConfig.DEFAULT_DEBOUNCE_SECONDS
                AmbientLightConfig(
                    enabled = enabled,
                    darkLux = darkLux,
                    brightLux = brightLux,
                    debounceSeconds = debounceSeconds
                )
            } ?: AmbientLightConfig()

            return DisplayPowerConfig(
                mode = mode,
                dimBrightness = dimBrightness,
                overlayOpacity = overlayOpacity,
                idleTimeoutSeconds = idleTimeoutSeconds,
                nightSchedule = nightSchedule,
                ambientLight = ambientLight
            )
        }

        fun toJson(config: DisplayPowerConfig): String {
            val sb = StringBuilder()
            sb.append('{')
            sb.append("\"mode\":\"").append(escapeJson(config.mode.wireValue)).append('"')
            sb.append(",\"dim_brightness\":").append(config.dimBrightness.coerceIn(MIN_BRIGHTNESS, MAX_BRIGHTNESS))
            sb.append(",\"overlay_opacity\":").append(config.overlayOpacity.coerceIn(MIN_OVERLAY_OPACITY, MAX_OVERLAY_OPACITY))
            sb.append(",\"idle_timeout_seconds\":").append(config.idleTimeoutSeconds.coerceAtLeast(0))
            sb.append(",\"night_schedule\":{")
            sb.append("\"start\":\"").append(escapeJson(config.nightSchedule.start)).append('"')
            sb.append(",\"end\":\"").append(escapeJson(config.nightSchedule.end)).append('"')
            sb.append('}')
            sb.append(",\"ambient_light\":{")
            sb.append("\"enabled\":").append(config.ambientLight.enabled)
            sb.append(",\"dark_lux\":").append(config.ambientLight.darkLux)
            sb.append(",\"bright_lux\":").append(config.ambientLight.brightLux)
            sb.append(",\"debounce_seconds\":").append(config.ambientLight.debounceSeconds.coerceAtLeast(0))
            sb.append('}')
            sb.append('}')
            return sb.toString()
        }

        private fun escapeJson(value: String): String {
            val sb = StringBuilder(value.length)
            for (ch in value) {
                when (ch) {
                    '"' -> sb.append("\\\"")
                    '\\' -> sb.append("\\\\")
                    '\b' -> sb.append("\\b")
                    '\u000C' -> sb.append("\\f")
                    '\n' -> sb.append("\\n")
                    '\r' -> sb.append("\\r")
                    '\t' -> sb.append("\\t")
                    else -> if (ch.code < 0x20) {
                        sb.append(String.format("\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
            return sb.toString()
        }
    }
}

/**
 * Native EMBER Kiosk MainActivity.
 *
 * Implements:
 * 1. Fullscreen immersive kiosk WebView with auto-reconnect on network/render errors.
 * 2. Start URL intent extra handling with persistent SharedPreferences caching and neutral fallback.
 * 3. WebChromeClient auto-granting quad-mic and camera permissions for voice/video bridging.
 * 4. Declarative display power policy (`none` by default, `dim`, or `sleep`) via EmberBridge.setDisplayPolicy.
 * 5. Debounced Sensor.TYPE_LIGHT ambient dimming via AmbientLightMonitor, with Camera2 luma fallback when available.
 * 6. Distinct dim mode (keeps WebView running, non-blocking translucent/hidden overlay) vs sleep mode (opaque touch-to-wake, WebView paused).
 * 7. Rockchip Android 16 Wi-Fi safety: zero Wi-Fi subsystem calls or state locks, FLAG_KEEP_SCREEN_ON always active.
 */
class MainActivity : Activity() {

    companion object {
        private const val TAG = "MainActivity"
        const val PREFS_NAME = "ember_prefs"
        const val KEY_START_URL = "start_url"
        const val EXTRA_START_URL = "start_url"
        const val DEFAULT_START_URL = "https://hearth.local/display?hide_cursor=true"
        const val DEFAULT_DISPLAY_MODE = "none"
        const val DEFAULT_IDLE_TIMEOUT_SECONDS = 0
        const val IDLE_TIMEOUT_MS = 0L // Disabled by default; configured via display policy
        const val DARKNESS_LUMA_THRESHOLD = 8.0
        const val SLEEP_BRIGHTNESS = 0.01f
        const val AWAKE_BRIGHTNESS = -1.0f
        const val RETRY_DELAY_MS = 5000L
        const val WAKE_GRACE_PERIOD_MS = 30_000L
        const val PERMISSION_REQUEST_CODE = 2001

        const val DEFAULT_NIGHT_START = ""
        const val DEFAULT_NIGHT_END = ""
        const val KEY_DISPLAY_POLICY = "display_policy"
        const val KEY_NIGHT_START = "night_start"
        const val KEY_NIGHT_END = "night_end"
        const val EXTRA_NIGHT_START = "night_start"
        const val EXTRA_NIGHT_END = "night_end"
        const val NIGHT_CHECK_INTERVAL_MS = 60_000L
        const val PHOTOS_SYNC_TIMEOUT_MS = 30_000L

        const val KEY_BRIDGE_ORIGINS = "bridge_origins"
        const val EXTRA_BRIDGE_ORIGINS = "bridge_origins"
        const val KEY_OTA_ENABLED = "ota_enabled"
        const val EXTRA_OTA_ENABLED = "ota_enabled"
        const val KEY_ALLOW_MIXED_CONTENT = "allow_mixed_content"
        const val EXTRA_ALLOW_MIXED_CONTENT = "allow_mixed_content"
        const val KEY_TWA_ENABLED = "twa_enabled"
        const val EXTRA_TWA_ENABLED = "twa_enabled"
        const val EXTRA_VOICE_DEBUG_CAPTURE_SECONDS = "voice_debug_capture_seconds"
        const val DEFAULT_OTA_ENABLED = true
        const val DEFAULT_ALLOW_MIXED_CONTENT = false
        const val DEFAULT_TWA_ENABLED = false
        const val MAX_TWA_RELAUNCH_ATTEMPTS = 3
        const val TWA_RELAUNCH_BACKOFF_MS = 2_000L
        const val TWA_STABLE_RESET_MS = 30_000L

        fun shouldResetTwaRelaunchAttempts(
            nowMs: Long,
            lastLaunchMs: Long,
            stableResetMs: Long = TWA_STABLE_RESET_MS
        ): Boolean = lastLaunchMs > 0L && (nowMs - lastLaunchMs) >= stableResetMs

        fun decideTwaResumeAction(
            hasLaunchedTwa: Boolean,
            awaitingPermissions: Boolean,
            nowMs: Long,
            lastLaunchMs: Long,
            relaunchAttempts: Int,
            maxAttempts: Int = MAX_TWA_RELAUNCH_ATTEMPTS,
            stableResetMs: Long = TWA_STABLE_RESET_MS,
            skipForNewIntent: Boolean = false
        ): Pair<TwaResumeAction, Int> {
            if (!hasLaunchedTwa || awaitingPermissions || skipForNewIntent) {
                return Pair(TwaResumeAction.NONE, relaunchAttempts)
            }
            val effectiveAttempts = if (shouldResetTwaRelaunchAttempts(nowMs, lastLaunchMs, stableResetMs)) {
                0
            } else {
                relaunchAttempts
            }
            return if (effectiveAttempts < maxAttempts) {
                Pair(TwaResumeAction.RELAUNCH, effectiveAttempts + 1)
            } else {
                Pair(TwaResumeAction.FALLBACK_TO_WEBVIEW, effectiveAttempts)
            }
        }

        fun parseBooleanExtraValue(rawExtra: Any?): Boolean? {
            if (rawExtra == null) return null
            return when (rawExtra) {
                is Boolean -> rawExtra
                is String -> when (rawExtra.trim().lowercase()) {
                    "true", "1", "yes" -> true
                    "false", "0", "no" -> false
                    else -> null
                }
                else -> null
            }
        }

        internal fun readBooleanExtra(intent: Intent, key: String, defaultValue: Boolean): Boolean? {
            if (!intent.hasExtra(key)) return null
            @Suppress("DEPRECATION")
            val raw = intent.extras?.get(key)
            parseBooleanExtraValue(raw)?.let { return it }
            return try {
                intent.getBooleanExtra(key, defaultValue)
            } catch (_: Exception) {
                parseBooleanExtraValue(intent.getStringExtra(key))
            }
        }

        fun resolveTwaEnabledValue(
            extraValue: Boolean?,
            savedValue: Boolean
        ): Pair<Boolean, Boolean?> {
            if (extraValue != null) {
                return Pair(extraValue, extraValue)
            }
            return Pair(savedValue, null)
        }

        internal fun performOtaInstall(
            context: Context,
            apkUrl: String,
            startUrl: String,
            extraOrigins: String?,
            otaEnabled: Boolean
        ) {
            if (!isOtaUrlAllowed(apkUrl, startUrl, extraOrigins, otaEnabled)) {
                Log.w(
                    TAG,
                    "Blocked unauthorized or disabled OTA APK install request: url=$apkUrl, otaEnabled=$otaEnabled"
                )
                return
            }

            Thread {
                var connection: HttpURLConnection? = null
                try {
                    Log.i(TAG, "Starting OTA APK download from: $apkUrl")
                    val url = URL(apkUrl)
                    connection = (url.openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15000
                        readTimeout = 30000
                        instanceFollowRedirects = true
                        connect()
                    }

                    val code = connection.responseCode
                    if (code != HttpURLConnection.HTTP_OK) {
                        connection.errorStream?.use { it.readBytes() }
                        Log.e(TAG, "OTA APK download failed with HTTP $code")
                        return@Thread
                    }

                    val apkFile = File(context.cacheDir, "ember-ota.apk")
                    if (apkFile.exists()) {
                        apkFile.delete()
                    }

                    connection.inputStream.use { input ->
                        apkFile.outputStream().use { output ->
                            input.copyTo(output)
                        }
                    }
                    Log.i(TAG, "OTA APK downloaded successfully: ${apkFile.length()} bytes")

                    val packageName = context.packageName
                    val packageInstaller = context.packageManager.packageInstaller
                    val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
                    configureOtaSessionParams(params, packageName)
                    val sessionId = packageInstaller.createSession(params)
                    val session = packageInstaller.openSession(sessionId)

                    session.use { s ->
                        apkFile.inputStream().use { fileIn ->
                            s.openWrite("ember-ota", 0, apkFile.length()).use { out ->
                                fileIn.copyTo(out)
                                s.fsync(out)
                            }
                        }

                        val statusIntent = Intent(context, OtaInstallReceiver::class.java).apply {
                            setPackage(packageName)
                        }
                        val mutableFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                            PendingIntent.FLAG_MUTABLE
                        } else {
                            0
                        }
                        val flags = PendingIntent.FLAG_UPDATE_CURRENT or mutableFlag
                        val pendingIntent = PendingIntent.getBroadcast(context, sessionId, statusIntent, flags)
                        s.commit(pendingIntent.intentSender)
                        Log.i(TAG, "PackageInstaller session $sessionId committed successfully")
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to install OTA APK from $apkUrl", e)
                } finally {
                    connection?.disconnect()
                }
            }.start()
        }

        fun resolveDebugCaptureSeconds(hasExtra: Boolean, rawValue: Int): Int? {
            if (!hasExtra || rawValue <= 0) {
                return null
            }
            return VoiceEarEngine.clampDebugCaptureSeconds(rawValue)
        }

        fun parseDebugCaptureSecondsValue(rawExtra: Any?): Int? {
            if (rawExtra == null) {
                return null
            }
            val raw = when (rawExtra) {
                is Int -> rawExtra
                is Number -> rawExtra.toInt()
                is String -> rawExtra.trim().toIntOrNull() ?: 0
                else -> 0
            }
            return resolveDebugCaptureSeconds(hasExtra = true, rawValue = raw)
        }

        fun shouldEnableWebContentsDebugging(applicationFlags: Int): Boolean {
            return (applicationFlags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        }

        fun parseTimeMinutes(hhmm: String, fallbackMinutes: Int): Int {
            return try {
                val parts = hhmm.trim().split(":")
                if (parts.size != 2) return fallbackMinutes
                val h = parts[0].toInt()
                val m = parts[1].toInt()
                if (h in 0..23 && m in 0..59) {
                    h * 60 + m
                } else {
                    fallbackMinutes
                }
            } catch (e: Exception) {
                fallbackMinutes
            }
        }

        fun isNightQuietHours(
            hour: Int,
            minute: Int,
            startMinutes: Int = -1,
            endMinutes: Int = -1
        ): Boolean {
            if (startMinutes < 0 || endMinutes < 0) return false
            val current = hour * 60 + minute
            return if (startMinutes < endMinutes) {
                current in startMinutes until endMinutes
            } else if (startMinutes > endMinutes) {
                current >= startMinutes || current < endMinutes
            } else {
                false
            }
        }

        fun isWithinNightQuietHours(
            hour: Int,
            minute: Int,
            startMinutes: Int = -1,
            endMinutes: Int = -1
        ): Boolean = isNightQuietHours(hour, minute, startMinutes, endMinutes)

        fun decideNightSchedule(
            hour: Int,
            minute: Int,
            startMinutes: Int = -1,
            endMinutes: Int = -1,
            wasInNightWindow: Boolean,
            isAsleep: Boolean,
            nowMs: Long,
            lastTouchOrWakeTimeMs: Long,
            idleTimeoutMs: Long = IDLE_TIMEOUT_MS
        ): NightScheduleDecision {
            val inNight = isNightQuietHours(hour, minute, startMinutes, endMinutes)
            val effectiveTimeoutMs = idleTimeoutMs.coerceAtLeast(0L)
            val action = if (wasInNightWindow && !inNight) {
                NightScheduleAction.WAKE
            } else if (inNight && !isAsleep && (nowMs - lastTouchOrWakeTimeMs) >= effectiveTimeoutMs) {
                NightScheduleAction.SLEEP
            } else {
                NightScheduleAction.NONE
            }
            return NightScheduleDecision(action = action, inNightWindow = inNight)
        }

        fun shouldSleepOnIdleTimeout(
            isAsleep: Boolean,
            motionMonitorRunning: Boolean,
            hour: Int,
            minute: Int,
            startMinutes: Int = -1,
            endMinutes: Int = -1,
            nowMs: Long = IDLE_TIMEOUT_MS,
            lastTouchOrWakeTimeMs: Long = 0L,
            idleTimeoutMs: Long = IDLE_TIMEOUT_MS
        ): Boolean {
            if (isAsleep || idleTimeoutMs <= 0L) return false
            val inNight = isNightQuietHours(hour, minute, startMinutes, endMinutes)
            if (!motionMonitorRunning && !inNight) return false
            val elapsed = nowMs - lastTouchOrWakeTimeMs
            return elapsed >= idleTimeoutMs
        }

        fun shouldWakeOnTouch(
            displayState: DisplayState,
            policy: DisplayPowerConfig
        ): Boolean {
            return when (displayState) {
                DisplayState.SLEEP -> true
                DisplayState.DIM -> policy.idleTimeoutSeconds > 0
                DisplayState.AWAKE -> false
            }
        }

        fun resolveDisplayPolicyFromPrefs(prefs: SharedPreferences): DisplayPowerConfig {
            val savedPolicyJson = prefs.getString(KEY_DISPLAY_POLICY, null)
            if (!savedPolicyJson.isNullOrBlank()) {
                DisplayPowerConfig.fromJson(savedPolicyJson)?.let { return it }
            }
            // Legacy fallback when only night_start/night_end extras were persisted.
            val nightStart = prefs.getString(KEY_NIGHT_START, DEFAULT_NIGHT_START) ?: DEFAULT_NIGHT_START
            val nightEnd = prefs.getString(KEY_NIGHT_END, DEFAULT_NIGHT_END) ?: DEFAULT_NIGHT_END
            val legacySchedule = NightScheduleConfig(start = nightStart, end = nightEnd)
            return if (legacySchedule.isEnabled) {
                DisplayPowerConfig(
                    mode = DisplayMode.SLEEP,
                    overlayOpacity = DisplayPowerConfig.DEFAULT_SLEEP_OVERLAY_OPACITY,
                    nightSchedule = legacySchedule
                )
            } else {
                DisplayPowerConfig()
            }
        }

        fun persistDisplayPolicy(prefs: SharedPreferences, policy: DisplayPowerConfig) {
            prefs.edit()
                .putString(KEY_DISPLAY_POLICY, DisplayPowerConfig.toJson(policy))
                .putString(KEY_NIGHT_START, policy.nightSchedule.start)
                .putString(KEY_NIGHT_END, policy.nightSchedule.end)
                .apply()
        }

        fun shouldRunMotionMonitor(
            policy: DisplayPowerConfig,
            hasLightSensor: Boolean
        ): Boolean {
            if (!policy.isActivePolicy) return false
            if (policy.mode == DisplayMode.SLEEP) return true
            return policy.ambientLight.enabled && !hasLightSensor
        }

        fun shouldSleepOnAmbientLuma(
            avgLuma: Double,
            isAsleep: Boolean,
            nowMs: Long,
            lastWakeTimeMs: Long,
            threshold: Double = DARKNESS_LUMA_THRESHOLD,
            gracePeriodMs: Long = WAKE_GRACE_PERIOD_MS
        ): Boolean {
            if (isAsleep) return false
            if (avgLuma >= threshold) return false
            val elapsed = nowMs - lastWakeTimeMs
            return elapsed > gracePeriodMs
        }

        fun resolveStartUrlValue(
            intentUrl: String?,
            savedUrl: String?,
            defaultUrl: String = DEFAULT_START_URL
        ): Pair<String, String?> {
            if (!intentUrl.isNullOrBlank()) {
                val trimmed = intentUrl.trim()
                return Pair(trimmed, trimmed)
            }
            if (!savedUrl.isNullOrBlank()) {
                val trimmed = savedUrl.trim()
                return Pair(trimmed, null)
            }
            return Pair(defaultUrl, null)
        }

        fun extractOrigin(urlString: String?): String? {
            if (urlString.isNullOrBlank()) return null
            return try {
                val trimmed = urlString.trim()
                val uri = URI(trimmed)
                val scheme = uri.scheme?.lowercase() ?: return null
                if (scheme != "http" && scheme != "https") return null
                val host = uri.host?.lowercase() ?: return null
                val port = uri.port
                if (port != -1 && !((scheme == "http" && port == 80) || (scheme == "https" && port == 443))) {
                    "$scheme://$host:$port"
                } else {
                    "$scheme://$host"
                }
            } catch (e: Exception) {
                try {
                    val url = URL(urlString.trim())
                    val protocol = url.protocol?.lowercase() ?: return null
                    if (protocol != "http" && protocol != "https") return null
                    val host = url.host?.lowercase() ?: return null
                    val port = url.port
                    if (port != -1 && !((protocol == "http" && port == 80) || (protocol == "https" && port == 443))) {
                        "$protocol://$host:$port"
                    } else {
                        "$protocol://$host"
                    }
                } catch (e2: Exception) {
                    null
                }
            }
        }

        fun parseAllowedOrigins(startUrl: String?, extraOriginsCsv: String? = null): Set<String> {
            val origins = mutableSetOf<String>()
            extractOrigin(startUrl)?.let { origins.add(it) }
            if (!extraOriginsCsv.isNullOrBlank()) {
                extraOriginsCsv.split(",").forEach { token ->
                    val trimmed = token.trim()
                    if (trimmed.isNotEmpty()) {
                        val origin = extractOrigin(trimmed)
                        if (origin != null) {
                            origins.add(origin)
                        } else if (!trimmed.contains("://")) {
                            extractOrigin("https://$trimmed")?.let { origins.add(it) }
                            extractOrigin("http://$trimmed")?.let { origins.add(it) }
                        }
                    }
                }
            }
            return origins
        }

        fun isBridgeOriginAllowed(
            currentUrl: String?,
            startUrl: String?,
            extraOriginsCsv: String? = null
        ): Boolean {
            if (currentUrl.isNullOrBlank()) return false
            val currentOrigin = extractOrigin(currentUrl) ?: return false
            val allowed = parseAllowedOrigins(startUrl, extraOriginsCsv)
            return allowed.contains(currentOrigin)
        }

        fun isOtaUrlAllowed(
            apkUrl: String,
            startUrl: String?,
            extraOriginsCsv: String? = null,
            otaEnabled: Boolean = true
        ): Boolean {
            if (!otaEnabled) return false
            if (apkUrl.isBlank()) return false
            val otaOrigin = extractOrigin(apkUrl) ?: return false
            val allowed = parseAllowedOrigins(startUrl, extraOriginsCsv)
            if (!allowed.contains(otaOrigin)) return false
            val cleanPath = try {
                URI(apkUrl.trim()).path?.lowercase() ?: ""
            } catch (e: Exception) {
                apkUrl.split("?", "#")[0].lowercase()
            }
            return cleanPath.endsWith(".apk")
        }

        fun shouldRequestSilentOtaUpdate(sdkInt: Int = Build.VERSION.SDK_INT): Boolean {
            return sdkInt >= Build.VERSION_CODES.S
        }

        fun configureOtaSessionParams(
            params: PackageInstaller.SessionParams,
            targetPackageName: String,
            sdkInt: Int = Build.VERSION.SDK_INT
        ) {
            params.setAppPackageName(targetPackageName)
            if (shouldRequestSilentOtaUpdate(sdkInt)) {
                params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
            }
        }

        fun resolveVersionCode(
            originAllowed: Boolean,
            rawVersionCode: Long
        ): Long = if (originAllowed) rawVersionCode.coerceAtLeast(0L) else 0L

        fun resolveVersionName(
            originAllowed: Boolean,
            rawVersionName: String?
        ): String = if (originAllowed) rawVersionName ?: "" else ""

        private val GOOGLE_PHOTOS_URL_REGEX =
            Regex("https://lh3\\.googleusercontent\\.com/pw/[A-Za-z0-9_-]{20,}")

        fun isGooglePhotosAlbumUrlAllowed(albumUrl: String?): Boolean {
            if (albumUrl.isNullOrBlank()) return false
            val trimmed = albumUrl.trim()
            return trimmed.startsWith("https://photos.google.com/") ||
                trimmed.startsWith("https://photos.app.goo.gl/")
        }

        fun shouldResetIdleOnTouchAction(actionMasked: Int): Boolean {
            return actionMasked == MotionEvent.ACTION_DOWN ||
                actionMasked == MotionEvent.ACTION_UP ||
                actionMasked == MotionEvent.ACTION_CANCEL
        }

        fun extractGooglePhotosUrls(html: String?): List<String> {
            if (html.isNullOrBlank()) return emptyList()
            val normalized = html.replace("\\u003d", "=").replace("\\/", "/")
            return GOOGLE_PHOTOS_URL_REGEX.findAll(normalized)
                .map { it.value }
                .distinct()
                .toList()
        }
    }

    lateinit var webView: WebView
        private set
    lateinit var sleepOverlay: View
        private set
    lateinit var motionLumaMonitor: MotionLumaMonitor
        private set
    lateinit var ambientLightMonitor: AmbientLightMonitor
        private set

    private lateinit var twaLauncherHelper: TwaLauncherHelper

    @Volatile
    var isTwaModeActive: Boolean = false
        private set

    private var isWebViewModeInitialized: Boolean = false
    private var twaLaunchedOnce: Boolean = false
    private var awaitingPermissionResult: Boolean = false
    private var pendingTwaLaunchAfterPermissions: Boolean = false
    private var skipNextTwaResumeCheck: Boolean = false
    private var twaRelaunchAttempts: Int = 0
    private var lastTwaLaunchMs: Long = 0L

    private val twaRelaunchRunnable = Runnable {
        if (!isTwaModeActive || isFinishing || isDestroyed) {
            return@Runnable
        }
        val targetUrl = resolveStartUrl(intent)
        Log.i(TAG, "Relaunching Chrome TWA after return to MainActivity (attempt $twaRelaunchAttempts)")
        launchTwa(targetUrl)
    }

    var voiceEarEngine: VoiceEarEngine? = null
        private set

    var activeVoiceConfig: VoiceConfig = VoiceConfig()
        private set

    var activeDisplayPolicy: DisplayPowerConfig = DisplayPowerConfig()
        private set

    private var pendingVoiceStops: Int = 0
    private var startVoiceWhenStopped: Boolean = false
    private var pendingDebugCaptureSeconds: Int? = null

    val mainHandler = Handler(Looper.getMainLooper())

    @Volatile
    var displayState: DisplayState = DisplayState.AWAKE
        private set

    val isAsleep: Boolean
        get() = displayState == DisplayState.SLEEP

    val isDimmed: Boolean
        get() = displayState == DisplayState.DIM

    @Volatile
    var currentPageUrl: String? = null
        private set

    var wasInNightWindow: Boolean = false
        private set

    var lastWakeTime: Long = 0L
        private set

    var lastTouchOrWakeTime: Long = 0L
        private set

    private var reloadPending: Boolean = false
    private var activeSyncWebView: WebView? = null
    private var activeAuthDialog: AlertDialog? = null
    private var activeSyncTimeoutRunnable: Runnable? = null
    @Volatile
    private var isPhotosSyncInFlight: Boolean = false

    private val idleRunnable = Runnable {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || policy.idleTimeoutMs <= 0L) return@Runnable
        val now = System.currentTimeMillis()
        if (displayState == DisplayState.AWAKE && (now - lastTouchOrWakeTime) >= policy.idleTimeoutMs) {
            Log.i(TAG, "Idle timeout reached (${policy.idleTimeoutMs} ms) - applying ${policy.mode.wireValue}")
            applyPolicyTargetState()
        }
    }

    private val reloadRunnable = Runnable {
        reloadPending = false
        if (!isDestroyed && !isFinishing) {
            Log.i(TAG, "Auto-reconnecting WebView...")
            webView.reload()
        }
    }

    private val nightScheduleRunnable = object : Runnable {
        override fun run() {
            evaluateNightSchedule()
            mainHandler.postDelayed(this, NIGHT_CHECK_INTERVAL_MS)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        handleNightScheduleIntent(intent)
        handleSecurityConfigIntent(intent)
        handleTwaConfigIntent(intent)

        twaLauncherHelper = TwaLauncherHelper(this)

        motionLumaMonitor = MotionLumaMonitor(
            context = this,
            listener = object : MotionLumaMonitor.Listener {
                override fun onMotionDetected() {
                    if (shouldWakeOnTouch(displayState, activeDisplayPolicy)) {
                        wake()
                    }
                }

                override fun onAmbientLuma(avgLuma: Double) {
                    handleAmbientLuma(avgLuma)
                }
            }
        )

        ambientLightMonitor = AmbientLightMonitor(
            context = this,
            listener = object : AmbientLightMonitor.Listener {
                override fun onAmbientStateChanged(isDark: Boolean, lux: Double) {
                    handleAmbientLightTransition(isDark, lux)
                }
            }
        )

        activeDisplayPolicy = resolveDisplayPolicy()
        val initialUrl = resolveStartUrl(intent)
        activeVoiceConfig = resolveVoiceConfig(intent, initialUrl)

        val twaEnabled = resolveTwaEnabled()
        val chromePackage = if (twaEnabled) twaLauncherHelper.resolveChromePackage(this) else null
        if (TwaLauncherHelper.shouldUseTwaMode(twaEnabled, chromePackage)) {
            isTwaModeActive = true
            warnIfWriteSettingsMissing()
            if (startEmberRuntimeService(initialUrl)) {
                checkAndRequestPermissions(twaMode = true)
                if (awaitingPermissionResult) {
                    pendingTwaLaunchAfterPermissions = true
                } else {
                    pendingTwaLaunchAfterPermissions = false
                    launchTwa(initialUrl)
                }
            }
        } else {
            isTwaModeActive = false
            ensureWebViewMode(initialUrl)
            checkAndRequestPermissions(twaMode = false)
            if (savedInstanceState == null) {
                handleDebugCaptureIntent(intent)
            }
            resetIdleTimer()
        }
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleNightScheduleIntent(intent)
        handleSecurityConfigIntent(intent)
        handleTwaConfigIntent(intent)
        activeDisplayPolicy = resolveDisplayPolicy()
        val newUrl = intent?.getStringExtra(EXTRA_START_URL)
        val effectiveUrl = if (!newUrl.isNullOrBlank()) {
            saveStartUrl(newUrl.trim())
            newUrl.trim()
        } else {
            resolveStartUrl(intent)
        }
        val previousVoiceConfig = activeVoiceConfig
        val updatedVoiceConfig = resolveVoiceConfig(intent, effectiveUrl)
        activeVoiceConfig = updatedVoiceConfig

        val twaEnabled = resolveTwaEnabled()
        val chromePackage = if (twaEnabled) twaLauncherHelper.resolveChromePackage(this) else null
        if (TwaLauncherHelper.shouldUseTwaMode(twaEnabled, chromePackage)) {
            if (!isTwaModeActive) {
                isTwaModeActive = true
                mainHandler.removeCallbacks(idleRunnable)
                stopMotionMonitor()
                stopAmbientLightMonitor()
                stopVoiceEngine()
                stopNightScheduleCheck()
            }
            mainHandler.removeCallbacks(twaRelaunchRunnable)
            warnIfWriteSettingsMissing()
            if (startEmberRuntimeService(effectiveUrl)) {
                if (awaitingPermissionResult) {
                    pendingTwaLaunchAfterPermissions = true
                } else {
                    pendingTwaLaunchAfterPermissions = false
                    if (shouldResetTwaRelaunchAttempts(System.currentTimeMillis(), lastTwaLaunchMs)) {
                        twaRelaunchAttempts = 0
                    }
                    skipNextTwaResumeCheck = true
                    launchTwa(effectiveUrl)
                }
            }
            return
        }

        if (isTwaModeActive) {
            isTwaModeActive = false
            pendingTwaLaunchAfterPermissions = false
            skipNextTwaResumeCheck = false
            stopEmberRuntimeService()
            twaLauncherHelper.unbind()
        }
        if (!isWebViewModeInitialized) {
            ensureWebViewMode(effectiveUrl)
        } else {
            applyDisplayPolicy(activeDisplayPolicy, persist = false)
            if (::webView.isInitialized) {
                val allowMixed = resolveAllowMixedContent()
                webView.settings.mixedContentMode = if (allowMixed) {
                    WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                } else {
                    WebSettings.MIXED_CONTENT_NEVER_ALLOW
                }
            }
            if (!newUrl.isNullOrBlank()) {
                loadTargetUrl(effectiveUrl)
            }
        }
        if (previousVoiceConfig != updatedVoiceConfig) {
            restartVoiceEngine()
        } else if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startVoiceEngine()
        }
        handleDebugCaptureIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        setImmersiveMode()
        if (isTwaModeActive) {
            val causedByNewIntent = skipNextTwaResumeCheck
            skipNextTwaResumeCheck = false
            val (action, nextAttempts) = decideTwaResumeAction(
                hasLaunchedTwa = twaLaunchedOnce,
                awaitingPermissions = awaitingPermissionResult,
                nowMs = System.currentTimeMillis(),
                lastLaunchMs = lastTwaLaunchMs,
                relaunchAttempts = twaRelaunchAttempts,
                skipForNewIntent = causedByNewIntent
            )
            twaRelaunchAttempts = nextAttempts
            when (action) {
                TwaResumeAction.RELAUNCH -> {
                    mainHandler.removeCallbacks(twaRelaunchRunnable)
                    mainHandler.postDelayed(twaRelaunchRunnable, TWA_RELAUNCH_BACKOFF_MS)
                }
                TwaResumeAction.FALLBACK_TO_WEBVIEW -> {
                    Log.w(TAG, "TWA relaunch attempts exhausted; falling back to embedded WebView")
                    fallBackToWebView(resolveStartUrl(intent))
                }
                TwaResumeAction.NONE -> {}
            }
            return
        }
        if (::webView.isInitialized && !isAsleep) {
            webView.onResume()
        }
        activeDisplayPolicy = resolveDisplayPolicy()
        startPolicyMonitorsAndTimers()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startVoiceEngine()
        }
    }

    override fun onPause() {
        super.onPause()
        skipNextTwaResumeCheck = false
        mainHandler.removeCallbacks(twaRelaunchRunnable)
        if (isTwaModeActive) {
            // Voice, ambient light, and HTTP bridge stay alive in EmberRuntimeService during TWA mode.
            return
        }
        if (::webView.isInitialized) {
            webView.onPause()
        }
        mainHandler.removeCallbacks(idleRunnable)
        stopMotionMonitor()
        stopAmbientLightMonitor()
        stopVoiceEngine()
        stopNightScheduleCheck()
    }

    override fun onDestroy() {
        super.onDestroy()
        if (::twaLauncherHelper.isInitialized) {
            twaLauncherHelper.unbind()
        }
        stopMotionMonitor()
        stopAmbientLightMonitor()
        stopVoiceEngine()
        stopNightScheduleCheck()
        cleanupPhotosSync()
        mainHandler.removeCallbacksAndMessages(null)
        if (::webView.isInitialized) {
            webView.destroy()
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            setImmersiveMode()
        }
    }

    @Suppress("DEPRECATION")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) {
            webView.goBack()
        }
    }

    override fun dispatchTouchEvent(ev: MotionEvent?): Boolean {
        val action = ev?.actionMasked ?: MotionEvent.ACTION_DOWN
        if (shouldResetIdleOnTouchAction(action)) {
            lastTouchOrWakeTime = System.currentTimeMillis()
            resetIdleTimer()
            if (shouldWakeOnTouch(displayState, activeDisplayPolicy)) {
                wake()
            }
        } else if (shouldWakeOnTouch(displayState, activeDisplayPolicy)) {
            wake()
        }
        return super.dispatchTouchEvent(ev)
    }

    fun applyDisplayState(state: DisplayState) {
        val previousState = displayState
        displayState = state
        val policy = activeDisplayPolicy
        runOnUiThread {
            if (!::sleepOverlay.isInitialized) return@runOnUiThread
            val lp = window.attributes
            when (state) {
                DisplayState.AWAKE -> {
                    lp.screenBrightness = AWAKE_BRIGHTNESS
                    window.attributes = lp
                    sleepOverlay.alpha = 1.0f
                    sleepOverlay.isClickable = true
                    sleepOverlay.isFocusable = true
                    sleepOverlay.visibility = View.GONE
                    if (::webView.isInitialized && previousState == DisplayState.SLEEP) {
                        webView.onResume()
                    }
                }
                DisplayState.DIM -> {
                    val targetBrightness = policy.dimBrightness.coerceIn(
                        DisplayPowerConfig.MIN_BRIGHTNESS,
                        DisplayPowerConfig.MAX_BRIGHTNESS
                    )
                    val targetOpacity = policy.overlayOpacity.coerceIn(
                        DisplayPowerConfig.MIN_OVERLAY_OPACITY,
                        DisplayPowerConfig.MAX_OVERLAY_OPACITY
                    )
                    lp.screenBrightness = targetBrightness
                    window.attributes = lp
                    // Keep touch events passing straight through to WebView while dimmed.
                    sleepOverlay.isClickable = false
                    sleepOverlay.isFocusable = false
                    if (targetOpacity <= 0.0f) {
                        sleepOverlay.alpha = 0.0f
                        sleepOverlay.visibility = View.GONE
                    } else {
                        sleepOverlay.alpha = targetOpacity
                        sleepOverlay.visibility = View.VISIBLE
                    }
                    // Keep WebView active in dim mode (do NOT call webView.onPause()).
                    if (::webView.isInitialized && previousState == DisplayState.SLEEP) {
                        webView.onResume()
                    }
                }
                DisplayState.SLEEP -> {
                    val targetOpacity = policy.overlayOpacity.coerceIn(
                        DisplayPowerConfig.MIN_OVERLAY_OPACITY,
                        DisplayPowerConfig.MAX_OVERLAY_OPACITY
                    )
                    lp.screenBrightness = SLEEP_BRIGHTNESS
                    window.attributes = lp
                    sleepOverlay.alpha = if (targetOpacity > 0.0f) {
                        targetOpacity
                    } else {
                        DisplayPowerConfig.DEFAULT_SLEEP_OVERLAY_OPACITY
                    }
                    sleepOverlay.isClickable = true
                    sleepOverlay.isFocusable = true
                    sleepOverlay.visibility = View.VISIBLE
                    if (::webView.isInitialized) {
                        webView.onPause()
                    }
                }
            }
        }
    }

    private fun applyPolicyTargetState() {
        when (activeDisplayPolicy.mode) {
            DisplayMode.DIM -> dim()
            DisplayMode.SLEEP -> sleep()
            DisplayMode.NONE -> wake()
        }
    }

    fun dim() {
        val targetBrightness = activeDisplayPolicy.dimBrightness.coerceIn(
            DisplayPowerConfig.MIN_BRIGHTNESS,
            DisplayPowerConfig.MAX_BRIGHTNESS
        )
        Log.i(
            TAG,
            "Entering dim mode (screenBrightness = $targetBrightness, overlayOpacity = ${activeDisplayPolicy.overlayOpacity})"
        )
        applyDisplayState(DisplayState.DIM)
    }

    fun sleep() {
        if (displayState == DisplayState.SLEEP) return
        Log.i(TAG, "Entering sleep mode (screenBrightness = $SLEEP_BRIGHTNESS)")
        applyDisplayState(DisplayState.SLEEP)
    }

    fun wake() {
        val now = System.currentTimeMillis()
        lastWakeTime = now
        lastTouchOrWakeTime = now
        resetIdleTimer()
        if (displayState == DisplayState.AWAKE) return
        Log.i(TAG, "Waking from ${displayState.name.lowercase()} (screenBrightness = $AWAKE_BRIGHTNESS)")
        applyDisplayState(DisplayState.AWAKE)
    }

    fun setBrightness(brightness: Float) {
        Log.i(TAG, "Setting screen brightness to $brightness")
        runOnUiThread {
            val lp = window.attributes
            lp.screenBrightness = brightness
            window.attributes = lp
        }
    }

    fun setDisplayPolicy(policyJson: String): Boolean {
        val parsed = DisplayPowerConfig.fromJson(policyJson)
        if (parsed == null) {
            Log.w(TAG, "Ignored invalid display policy JSON")
            return false
        }
        Log.i(
            TAG,
            "Applying display policy: mode=${parsed.mode.wireValue}, dimBrightness=${parsed.dimBrightness}, " +
                "overlayOpacity=${parsed.overlayOpacity}, idleTimeoutSeconds=${parsed.idleTimeoutSeconds}, " +
                "nightEnabled=${parsed.nightSchedule.isEnabled}, ambientEnabled=${parsed.ambientLight.enabled}"
        )
        applyDisplayPolicy(parsed, persist = true)
        return true
    }

    fun applyDisplayPolicy(policy: DisplayPowerConfig, persist: Boolean = true) {
        activeDisplayPolicy = policy
        if (persist) {
            persistDisplayPolicy(getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE), policy)
        }

        if (!policy.isActivePolicy) {
            stopAmbientLightMonitor(resetState = true)
            stopMotionMonitor()
            stopNightScheduleCheck()
            mainHandler.removeCallbacks(idleRunnable)
            wasInNightWindow = false
            wake()
            return
        }

        startPolicyMonitorsAndTimers()

        val (startMin, endMin) = resolveNightSchedule()
        val cal = Calendar.getInstance()
        val inNight = isNightQuietHours(cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE), startMin, endMin)
        val ambientDark = policy.ambientLight.enabled && ambientLightMonitor.isDimmed
        if (inNight || ambientDark) {
            applyPolicyTargetState()
        } else if (displayState != DisplayState.AWAKE &&
            !policy.nightSchedule.isEnabled &&
            !policy.ambientLight.enabled &&
            policy.idleTimeoutSeconds <= 0
        ) {
            wake()
        } else if (displayState == DisplayState.DIM && policy.mode == DisplayMode.SLEEP) {
            applyDisplayState(DisplayState.SLEEP)
        } else if (displayState == DisplayState.SLEEP && policy.mode == DisplayMode.DIM) {
            applyDisplayState(DisplayState.DIM)
        } else if (displayState == DisplayState.DIM) {
            applyDisplayState(DisplayState.DIM)
        }
    }

    private fun startPolicyMonitorsAndTimers() {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy) {
            stopAmbientLightMonitor(resetState = true)
            stopMotionMonitor()
            stopNightScheduleCheck()
            mainHandler.removeCallbacks(idleRunnable)
            return
        }

        if (policy.ambientLight.enabled) {
            startAmbientLightMonitor(policy.ambientLight)
        } else {
            stopAmbientLightMonitor(resetState = true)
        }

        val hasCameraPermission = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (hasCameraPermission && shouldRunMotionMonitor(policy, ambientLightMonitor.hasLightSensor)) {
            startMotionMonitor()
        } else {
            stopMotionMonitor()
        }

        resetIdleTimer()
        if (policy.nightSchedule.isEnabled) {
            startNightScheduleCheck()
        } else {
            stopNightScheduleCheck()
            wasInNightWindow = false
        }
    }

    fun resolveDisplayPolicy(): DisplayPowerConfig {
        return resolveDisplayPolicyFromPrefs(getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
    }

    fun setNightSchedule(startHHMM: String, endHHMM: String) {
        Log.i(TAG, "Updating night quiet-hours schedule: $startHHMM to $endHHMM")
        val updatedSchedule = NightScheduleConfig(start = startHHMM.trim(), end = endHHMM.trim())
        val currentPolicy = activeDisplayPolicy
        val updatedMode = if (currentPolicy.mode == DisplayMode.NONE && updatedSchedule.isEnabled) {
            DisplayMode.SLEEP
        } else {
            currentPolicy.mode
        }
        val updatedOpacity = if (currentPolicy.mode == DisplayMode.NONE && updatedMode == DisplayMode.SLEEP) {
            DisplayPowerConfig.DEFAULT_SLEEP_OVERLAY_OPACITY
        } else {
            currentPolicy.overlayOpacity
        }
        val updatedPolicy = currentPolicy.copy(
            mode = updatedMode,
            overlayOpacity = updatedOpacity,
            nightSchedule = updatedSchedule
        )
        applyDisplayPolicy(updatedPolicy, persist = true)
    }

    fun installOtaApk(apkUrl: String) {
        val startUrl = resolveStartUrl(intent)
        val extraOrigins = resolveBridgeOrigins()
        val otaEnabled = resolveOtaEnabled()
        performOtaInstall(
            context = applicationContext,
            apkUrl = apkUrl,
            startUrl = startUrl,
            extraOrigins = extraOrigins,
            otaEnabled = otaEnabled
        )
    }

    private fun runIfBridgeOriginAllowed(methodName: String, action: () -> Unit) {
        if (!isCurrentBridgeOriginAllowed()) {
            Log.w(TAG, "Blocked EmberBridge.$methodName() from untrusted cached origin ($currentPageUrl)")
            return
        }
        mainHandler.post {
            if (isFinishing || isDestroyed) return@post
            val liveTopUrl = if (::webView.isInitialized) webView.url ?: currentPageUrl else currentPageUrl
            if (!isBridgeOriginAllowed(liveTopUrl, resolveStartUrl(intent), resolveBridgeOrigins())) {
                Log.w(TAG, "Blocked EmberBridge.$methodName() after UI-thread origin check ($liveTopUrl)")
                return@post
            }
            action()
        }
    }

    /**
     * JavaScript Bridge interface exposed to Hearth via window.EmberBridge.
     */
    inner class EmberBridge {
        @JavascriptInterface
        fun sleep() {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.sleep() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("sleep") {
                Log.i(TAG, "EmberBridge.sleep() invoked from JS")
                this@MainActivity.sleep()
            }
        }

        @JavascriptInterface
        fun wake() {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.wake() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("wake") {
                Log.i(TAG, "EmberBridge.wake() invoked from JS")
                this@MainActivity.wake()
            }
        }

        @JavascriptInterface
        fun setBrightness(brightness: Float) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.setBrightness() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("setBrightness") {
                Log.i(TAG, "EmberBridge.setBrightness($brightness) invoked from JS")
                this@MainActivity.setBrightness(brightness)
            }
        }

        @JavascriptInterface
        fun setNightSchedule(startHHMM: String, endHHMM: String) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.setNightSchedule() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("setNightSchedule") {
                Log.i(TAG, "EmberBridge.setNightSchedule($startHHMM, $endHHMM) invoked from JS")
                this@MainActivity.setNightSchedule(startHHMM, endHHMM)
            }
        }

        @JavascriptInterface
        fun setDisplayPolicy(policyJson: String) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.setDisplayPolicy() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("setDisplayPolicy") {
                Log.i(TAG, "EmberBridge.setDisplayPolicy() invoked from JS")
                this@MainActivity.setDisplayPolicy(policyJson)
            }
        }

        @JavascriptInterface
        fun getVersionCode(): Long {
            val originAllowed = isCurrentBridgeOriginAllowed()
            if (!originAllowed) {
                Log.w(TAG, "Blocked EmberBridge.getVersionCode() from untrusted origin ($currentPageUrl)")
                return 0L
            }
            return try {
                @Suppress("DEPRECATION")
                val info = packageManager.getPackageInfo(packageName, 0)
                val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    info.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    info.versionCode.toLong()
                }
                resolveVersionCode(originAllowed = originAllowed, rawVersionCode = code)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to read package versionCode", e)
                0L
            }
        }

        @JavascriptInterface
        fun getVersionName(): String {
            val originAllowed = isCurrentBridgeOriginAllowed()
            if (!originAllowed) {
                Log.w(TAG, "Blocked EmberBridge.getVersionName() from untrusted origin ($currentPageUrl)")
                return ""
            }
            return try {
                @Suppress("DEPRECATION")
                val info = packageManager.getPackageInfo(packageName, 0)
                resolveVersionName(originAllowed = originAllowed, rawVersionName = info.versionName)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to read package versionName", e)
                ""
            }
        }

        @JavascriptInterface
        fun installOta(apkUrl: String) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.installOta() from untrusted origin ($currentPageUrl)")
                return
            }
            runIfBridgeOriginAllowed("installOta") {
                Log.i(TAG, "EmberBridge.installOta($apkUrl) invoked from JS")
                this@MainActivity.installOtaApk(apkUrl)
            }
        }

        @JavascriptInterface
        fun syncGooglePhotosAlbum(albumUrl: String) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.syncGooglePhotosAlbum() from untrusted origin ($currentPageUrl)")
                return
            }
            if (!isGooglePhotosAlbumUrlAllowed(albumUrl)) {
                Log.w(TAG, "Blocked EmberBridge.syncGooglePhotosAlbum() for non-Google-Photos URL: $albumUrl")
                return
            }
            runIfBridgeOriginAllowed("syncGooglePhotosAlbum") {
                Log.i(TAG, "EmberBridge.syncGooglePhotosAlbum($albumUrl) invoked from JS")
                this@MainActivity.startGooglePhotosSync(albumUrl.trim(), interactive = false)
            }
        }

        @JavascriptInterface
        fun connectGooglePhotos(albumUrl: String) {
            if (!isCurrentBridgeOriginAllowed()) {
                Log.w(TAG, "Blocked EmberBridge.connectGooglePhotos() from untrusted origin ($currentPageUrl)")
                return
            }
            if (!isGooglePhotosAlbumUrlAllowed(albumUrl)) {
                Log.w(TAG, "Blocked EmberBridge.connectGooglePhotos() for non-Google-Photos URL: $albumUrl")
                return
            }
            runIfBridgeOriginAllowed("connectGooglePhotos") {
                Log.i(TAG, "EmberBridge.connectGooglePhotos($albumUrl) invoked from JS")
                this@MainActivity.startGooglePhotosSync(albumUrl.trim(), interactive = true)
            }
        }
    }

    fun cleanupPhotosSync() {
        activeSyncTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        activeSyncTimeoutRunnable = null
        try {
            activeAuthDialog?.setOnDismissListener(null)
            if (activeAuthDialog?.isShowing == true) {
                activeAuthDialog?.dismiss()
            }
        } catch (_: Exception) {
        } finally {
            activeAuthDialog = null
        }
        try {
            activeSyncWebView?.stopLoading()
            activeSyncWebView?.destroy()
        } catch (_: Exception) {
        } finally {
            activeSyncWebView = null
            isPhotosSyncInFlight = false
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun startGooglePhotosSync(albumUrl: String, interactive: Boolean) {
        if (!isGooglePhotosAlbumUrlAllowed(albumUrl)) return
        mainHandler.post {
            if (isFinishing || isDestroyed) return@post
            if (isPhotosSyncInFlight) {
                if (!interactive) {
                    Log.i(TAG, "Skipping duplicate background Google Photos sync while sync is already in flight")
                    return@post
                }
                cleanupPhotosSync()
            }
            isPhotosSyncInFlight = true
            val cookieManager = CookieManager.getInstance()
            cookieManager.setAcceptCookie(true)
            val syncWebView = WebView(this).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                settings.databaseEnabled = true
                settings.useWideViewPort = true
                settings.loadWithOverviewMode = true
            }
            activeSyncWebView = syncWebView
            cookieManager.setAcceptThirdPartyCookies(syncWebView, true)

            var syncDone = false

            if (interactive) {
                val dialog = AlertDialog.Builder(this)
                    .setTitle("Google Photos Account Sync")
                    .setView(syncWebView)
                    .setNegativeButton("Close") { dlg, _ ->
                        dlg.dismiss()
                    }
                    .create()
                dialog.setOnDismissListener {
                    syncDone = true
                    cleanupPhotosSync()
                }
                activeAuthDialog = dialog
                dialog.show()
            } else {
                val timeoutTask = Runnable {
                    if (!syncDone) {
                        syncDone = true
                        Log.w(TAG, "Background Google Photos sync timed out after ${PHOTOS_SYNC_TIMEOUT_MS}ms")
                        dispatchPhotosSyncPayload(
                            JSONObject()
                                .put("ok", false)
                                .put("error", "timeout")
                                .put("photos", JSONArray())
                                .toString()
                        )
                        cleanupPhotosSync()
                    }
                }
                activeSyncTimeoutRunnable = timeoutTask
                mainHandler.postDelayed(timeoutTask, PHOTOS_SYNC_TIMEOUT_MS)
            }

            syncWebView.webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    super.onPageFinished(view, url)
                    if (syncDone) return
                    val current = url ?: ""
                    if (current.contains("accounts.google.com") && !interactive) {
                        syncDone = true
                        dispatchPhotosSyncPayload(
                            JSONObject()
                                .put("ok", false)
                                .put("needs_auth", true)
                                .put("photos", JSONArray())
                                .toString()
                        )
                        cleanupPhotosSync()
                        return
                    }
                    view?.evaluateJavascript(
                        "(function(){return document.documentElement ? document.documentElement.outerHTML : '';})()"
                    ) { rawJsonHtml ->
                        if (syncDone) return@evaluateJavascript
                        val urls = extractGooglePhotosUrls(rawJsonHtml)
                        if (urls.isNotEmpty()) {
                            syncDone = true
                            cookieManager.flush()
                            val arr = JSONArray()
                            urls.forEach { arr.put(it) }
                            val payload = JSONObject()
                                .put("ok", true)
                                .put("source", "ember-android")
                                .put("photos", arr)
                                .toString()
                            dispatchPhotosSyncPayload(payload)
                            cleanupPhotosSync()
                        }
                    }
                }
            }
            syncWebView.loadUrl(albumUrl)
        }
    }

    private fun dispatchPhotosSyncPayload(jsonPayload: String) {
        mainHandler.post {
            if (!::webView.isInitialized || isFinishing || isDestroyed) return@post
            val escaped = JSONObject.quote(jsonPayload)
            val script = """
                (function() {
                    var p = $escaped;
                    if (typeof window.onEmberPhotosSynced === 'function') {
                        window.onEmberPhotosSynced(p);
                    } else {
                        var frames = document.querySelectorAll('iframe');
                        for (var i = 0; i < frames.length; i++) {
                            try {
                                if (frames[i].contentWindow && typeof frames[i].contentWindow.onEmberPhotosSynced === 'function') {
                                    frames[i].contentWindow.onEmberPhotosSynced(p);
                                }
                            } catch (e) {}
                        }
                    }
                })();
            """.trimIndent()
            webView.evaluateJavascript(script, null)
        }
    }

    fun startNightScheduleCheck() {
        mainHandler.removeCallbacks(nightScheduleRunnable)
        evaluateNightSchedule()
        mainHandler.postDelayed(nightScheduleRunnable, NIGHT_CHECK_INTERVAL_MS)
    }

    fun stopNightScheduleCheck() {
        mainHandler.removeCallbacks(nightScheduleRunnable)
    }

    fun evaluateNightSchedule() {
        val cal = Calendar.getInstance()
        evaluateNightSchedule(cal.get(Calendar.HOUR_OF_DAY), cal.get(Calendar.MINUTE))
    }

    fun evaluateNightSchedule(hour: Int, minute: Int) {
        if (isFinishing || isDestroyed) return
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.nightSchedule.isEnabled) {
            wasInNightWindow = false
            return
        }
        val (startMin, endMin) = resolveNightSchedule()
        val now = System.currentTimeMillis()
        val decision = decideNightSchedule(
            hour = hour,
            minute = minute,
            startMinutes = startMin,
            endMinutes = endMin,
            wasInNightWindow = wasInNightWindow,
            isAsleep = displayState != DisplayState.AWAKE,
            nowMs = now,
            lastTouchOrWakeTimeMs = lastTouchOrWakeTime,
            idleTimeoutMs = policy.idleTimeoutMs
        )

        when (decision.action) {
            NightScheduleAction.WAKE -> {
                val ambientStillDark = policy.ambientLight.enabled && ambientLightMonitor.isDimmed
                if (!ambientStillDark) {
                    Log.i(TAG, "Exiting night quiet hours at %02d:%02d - waking".format(hour, minute))
                    wake()
                }
            }
            NightScheduleAction.SLEEP -> {
                Log.i(
                    TAG,
                    "Night quiet hours active at %02d:%02d and idle timeout elapsed (%d ms) - applying %s"
                        .format(hour, minute, now - lastTouchOrWakeTime, policy.mode.wireValue)
                )
                applyPolicyTargetState()
            }
            NightScheduleAction.NONE -> {}
        }

        wasInNightWindow = decision.inNightWindow
    }

    fun resolveNightSchedule(): Pair<Int, Int> {
        val schedule = activeDisplayPolicy.nightSchedule
        val startMin = schedule.startMinutes ?: -1
        val endMin = schedule.endMinutes ?: -1
        return Pair(startMin, endMin)
    }

    fun handleNightScheduleIntent(intent: Intent?) {
        if (intent == null) return
        val hasStart = intent.hasExtra(EXTRA_NIGHT_START)
        val hasEnd = intent.hasExtra(EXTRA_NIGHT_END)
        if (!hasStart && !hasEnd) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val currentPolicy = resolveDisplayPolicyFromPrefs(prefs)
        val start = if (hasStart) {
            intent.getStringExtra(EXTRA_NIGHT_START)?.trim().orEmpty()
        } else {
            currentPolicy.nightSchedule.start
        }
        val end = if (hasEnd) {
            intent.getStringExtra(EXTRA_NIGHT_END)?.trim().orEmpty()
        } else {
            currentPolicy.nightSchedule.end
        }
        val updatedSchedule = NightScheduleConfig(start = start, end = end)
        val updatedMode = if (currentPolicy.mode == DisplayMode.NONE && updatedSchedule.isEnabled) {
            DisplayMode.SLEEP
        } else {
            currentPolicy.mode
        }
        val updatedOpacity = if (currentPolicy.mode == DisplayMode.NONE && updatedMode == DisplayMode.SLEEP) {
            DisplayPowerConfig.DEFAULT_SLEEP_OVERLAY_OPACITY
        } else {
            currentPolicy.overlayOpacity
        }
        val updatedPolicy = currentPolicy.copy(
            mode = updatedMode,
            overlayOpacity = updatedOpacity,
            nightSchedule = updatedSchedule
        )
        persistDisplayPolicy(prefs, updatedPolicy)
    }

    private fun handleAmbientLightTransition(isDark: Boolean, lux: Double) {
        if (isFinishing || isDestroyed) return
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.ambientLight.enabled) return
        if (isDark) {
            Log.i(
                TAG,
                "Ambient light dark (lux=$lux <= ${policy.ambientLight.darkLux}) - applying ${policy.mode.wireValue}"
            )
            applyPolicyTargetState()
        } else {
            val (startMin, endMin) = resolveNightSchedule()
            val cal = Calendar.getInstance()
            val inNight = isNightQuietHours(
                cal.get(Calendar.HOUR_OF_DAY),
                cal.get(Calendar.MINUTE),
                startMin,
                endMin
            )
            if (!inNight) {
                Log.i(
                    TAG,
                    "Ambient light bright (lux=$lux >= ${policy.ambientLight.brightLux}) - waking"
                )
                wake()
            }
        }
    }

    fun handleAmbientLuma(avgLuma: Double) {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.ambientLight.enabled || ambientLightMonitor.hasLightSensor) {
            return
        }
        val now = System.currentTimeMillis()
        if (shouldSleepOnAmbientLuma(
                avgLuma = avgLuma,
                isAsleep = displayState != DisplayState.AWAKE,
                nowMs = now,
                lastWakeTimeMs = lastWakeTime,
                threshold = DARKNESS_LUMA_THRESHOLD,
                gracePeriodMs = WAKE_GRACE_PERIOD_MS
            )
        ) {
            Log.i(
                TAG,
                "Ambient darkness detected via camera fallback (luma=$avgLuma < $DARKNESS_LUMA_THRESHOLD) - applying ${policy.mode.wireValue}"
            )
            applyPolicyTargetState()
        }
    }

    fun resetIdleTimer() {
        mainHandler.removeCallbacks(idleRunnable)
        val policy = activeDisplayPolicy
        if (policy.isActivePolicy && policy.idleTimeoutMs > 0L) {
            mainHandler.postDelayed(idleRunnable, policy.idleTimeoutMs)
        }
    }

    fun resolveStartUrl(intent: Intent?): String {
        val intentUrl = intent?.getStringExtra(EXTRA_START_URL)
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val savedUrl = prefs.getString(KEY_START_URL, null)
        val (resolvedUrl, urlToPersist) = resolveStartUrlValue(intentUrl, savedUrl, DEFAULT_START_URL)
        if (urlToPersist != null) {
            saveStartUrl(urlToPersist)
        }
        return resolvedUrl
    }

    fun resolveVoiceConfig(intent: Intent?, startUrl: String = resolveStartUrl(intent)): VoiceConfig {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return VoiceConfig.resolveAndPersist(intent, prefs, startUrl)
    }

    fun saveStartUrl(url: String) {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString(KEY_START_URL, url).apply()
    }

    fun resolveBridgeOrigins(): String? {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getString(KEY_BRIDGE_ORIGINS, null)
    }

    fun resolveOtaEnabled(): Boolean {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_OTA_ENABLED, DEFAULT_OTA_ENABLED)
    }

    fun resolveAllowMixedContent(): Boolean {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_ALLOW_MIXED_CONTENT, DEFAULT_ALLOW_MIXED_CONTENT)
    }

    fun resolveTwaEnabled(): Boolean {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return prefs.getBoolean(KEY_TWA_ENABLED, DEFAULT_TWA_ENABLED)
    }

    fun handleTwaConfigIntent(intent: Intent?) {
        if (intent == null || !intent.hasExtra(EXTRA_TWA_ENABLED)) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val parsed = readBooleanExtra(intent, EXTRA_TWA_ENABLED, DEFAULT_TWA_ENABLED)
        val saved = prefs.getBoolean(KEY_TWA_ENABLED, DEFAULT_TWA_ENABLED)
        val (_, toPersist) = resolveTwaEnabledValue(
            extraValue = parsed,
            savedValue = saved
        )
        if (toPersist != null) {
            prefs.edit().putBoolean(KEY_TWA_ENABLED, toPersist).apply()
            Log.i(TAG, "Persisted twa_enabled=$toPersist")
        }
    }

    private fun warnIfWriteSettingsMissing() {
        if (!Settings.System.canWrite(this)) {
            Log.w(
                TAG,
                "WRITE_SETTINGS not granted; TWA system brightness dimming disabled. Grant via: ${EmberRuntimeService.WRITE_SETTINGS_GRANT_HINT}"
            )
        }
    }

    private fun launchTwa(url: String) {
        twaLauncherHelper.launch(
            url = url,
            onLaunched = {
                twaLaunchedOnce = true
                lastTwaLaunchMs = System.currentTimeMillis()
            },
            onFallback = {
                fallBackToWebView(url)
            }
        )
    }

    private fun startEmberRuntimeService(startUrl: String): Boolean {
        val serviceIntent = Intent(this, EmberRuntimeService::class.java).apply {
            action = EmberRuntimeService.ACTION_START
            putExtra(EXTRA_START_URL, startUrl)
        }
        return try {
            startForegroundService(serviceIntent)
            Log.i(TAG, "Started EmberRuntimeService for TWA mode")
            true
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start EmberRuntimeService; falling back to WebView", e)
            fallBackToWebView(startUrl)
            false
        }
    }

    private fun stopEmberRuntimeService() {
        try {
            val stopIntent = Intent(this, EmberRuntimeService::class.java).apply {
                action = EmberRuntimeService.ACTION_STOP
            }
            stopService(stopIntent)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to stop EmberRuntimeService", e)
        }
    }

    private fun ensureWebViewMode(url: String) {
        if (!isWebViewModeInitialized) {
            setupViews()
            setImmersiveMode()
            configureWebView()
            isWebViewModeInitialized = true
        }
        loadTargetUrl(url)
    }

    private fun fallBackToWebView(url: String) {
        mainHandler.post {
            if (isFinishing || isDestroyed) return@post
            if (!isTwaModeActive && isWebViewModeInitialized) return@post
            Log.w(TAG, "Falling back from TWA mode to embedded WebView")
            mainHandler.removeCallbacks(twaRelaunchRunnable)
            isTwaModeActive = false
            twaLaunchedOnce = false
            twaRelaunchAttempts = 0
            pendingTwaLaunchAfterPermissions = false
            skipNextTwaResumeCheck = false
            stopEmberRuntimeService()
            ensureWebViewMode(url)
            applyDisplayPolicy(activeDisplayPolicy, persist = false)
            checkAndRequestPermissions(twaMode = false)
            resetIdleTimer()
        }
    }

    fun handleSecurityConfigIntent(intent: Intent?) {
        if (intent == null) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val editor = prefs.edit()
        var modified = false

        if (intent.hasExtra(EXTRA_BRIDGE_ORIGINS)) {
            val origins = intent.getStringExtra(EXTRA_BRIDGE_ORIGINS)
            if (origins != null) {
                editor.putString(KEY_BRIDGE_ORIGINS, origins.trim())
                modified = true
            }
        }

        if (intent.hasExtra(EXTRA_OTA_ENABLED)) {
            val otaVal = try {
                intent.getBooleanExtra(EXTRA_OTA_ENABLED, DEFAULT_OTA_ENABLED)
            } catch (e: Exception) {
                intent.getStringExtra(EXTRA_OTA_ENABLED)?.trim()?.toBoolean() ?: DEFAULT_OTA_ENABLED
            }
            editor.putBoolean(KEY_OTA_ENABLED, otaVal)
            modified = true
        }

        if (intent.hasExtra(EXTRA_ALLOW_MIXED_CONTENT)) {
            val mixedVal = try {
                intent.getBooleanExtra(EXTRA_ALLOW_MIXED_CONTENT, DEFAULT_ALLOW_MIXED_CONTENT)
            } catch (e: Exception) {
                intent.getStringExtra(EXTRA_ALLOW_MIXED_CONTENT)?.trim()?.toBoolean() ?: DEFAULT_ALLOW_MIXED_CONTENT
            }
            editor.putBoolean(KEY_ALLOW_MIXED_CONTENT, mixedVal)
            modified = true
        }

        if (modified) {
            editor.apply()
        }
    }

    fun isCurrentBridgeOriginAllowed(): Boolean {
        val current = currentPageUrl ?: if (Looper.myLooper() == Looper.getMainLooper() && ::webView.isInitialized) webView.url else null
        val startUrl = resolveStartUrl(intent)
        val extraOrigins = resolveBridgeOrigins()
        return isBridgeOriginAllowed(current, startUrl, extraOrigins)
    }

    fun loadTargetUrl(url: String) {
        Log.i(TAG, "Loading target URL: $url")
        currentPageUrl = url
        webView.loadUrl(url)
    }

    fun scheduleReload() {
        if (reloadPending) return
        reloadPending = true
        Log.w(TAG, "Scheduling WebView reload in ${RETRY_DELAY_MS}ms")
        mainHandler.removeCallbacks(reloadRunnable)
        mainHandler.postDelayed(reloadRunnable, RETRY_DELAY_MS)
    }

    fun startAmbientLightMonitor(config: AmbientLightConfig = activeDisplayPolicy.ambientLight) {
        try {
            ambientLightMonitor.start(config)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start AmbientLightMonitor", e)
        }
    }

    fun stopAmbientLightMonitor(resetState: Boolean = false) {
        try {
            ambientLightMonitor.stop()
            if (resetState) {
                ambientLightMonitor.resetDimState()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop AmbientLightMonitor", e)
        }
    }

    fun startMotionMonitor() {
        try {
            if (!motionLumaMonitor.running) {
                motionLumaMonitor.start()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start MotionLumaMonitor", e)
        }
    }

    fun stopMotionMonitor() {
        try {
            if (motionLumaMonitor.running) {
                motionLumaMonitor.stop()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop MotionLumaMonitor", e)
        }
    }

    private fun handleDebugCaptureIntent(intent: Intent?) {
        if (intent == null || !intent.hasExtra(EXTRA_VOICE_DEBUG_CAPTURE_SECONDS)) {
            return
        }
        @Suppress("DEPRECATION")
        val rawExtra = intent.extras?.get(EXTRA_VOICE_DEBUG_CAPTURE_SECONDS)
        intent.removeExtra(EXTRA_VOICE_DEBUG_CAPTURE_SECONDS)
        val seconds = parseDebugCaptureSecondsValue(rawExtra)
        if (seconds == null) {
            Log.w(TAG, "Ignored invalid or non-positive $EXTRA_VOICE_DEBUG_CAPTURE_SECONDS extra")
            return
        }
        val hasAudioPermission =
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (!activeVoiceConfig.enabled) {
            pendingDebugCaptureSeconds = null
            Log.w(TAG, "Dropping debug capture request (${seconds}s): voice engine is disabled")
            return
        }
        if (!hasAudioPermission) {
            pendingDebugCaptureSeconds = null
            Log.w(TAG, "Dropping debug capture request (${seconds}s): RECORD_AUDIO permission not granted")
            return
        }
        val engine = voiceEarEngine
        if (engine != null && engine.isRunning && engine.requestDebugCapture(seconds)) {
            pendingDebugCaptureSeconds = null
        } else {
            pendingDebugCaptureSeconds = seconds
            Log.i(TAG, "Queued debug capture request (${seconds}s) until VoiceEarEngine starts")
        }
    }

    private fun flushPendingDebugCapture(engine: VoiceEarEngine) {
        val seconds = pendingDebugCaptureSeconds ?: return
        if (engine.requestDebugCapture(seconds)) {
            pendingDebugCaptureSeconds = null
        }
    }

    fun startVoiceEngine() {
        val hasAudioPermission =
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (!activeVoiceConfig.enabled || !hasAudioPermission) {
            startVoiceWhenStopped = false
            val dropped = pendingDebugCaptureSeconds
            if (dropped != null) {
                pendingDebugCaptureSeconds = null
                Log.w(TAG, "Dropping queued debug capture request (${dropped}s): voice unavailable")
            }
            return
        }
        if (pendingVoiceStops > 0) {
            startVoiceWhenStopped = true
            return
        }
        try {
            val existing = voiceEarEngine
            if (existing != null && existing.isRunning) {
                flushPendingDebugCapture(existing)
                return
            }
            if (existing != null) {
                stopVoiceEngine(restartAfterStop = true)
                return
            }
            val engine = VoiceEarEngine(
                context = applicationContext,
                voiceConfig = activeVoiceConfig,
                onWakeWordDetected = { keyword ->
                    Log.i(TAG, "Voice wake detected ($keyword) - waking display")
                    wake()
                }
            )
            voiceEarEngine = engine
            engine.start()
            flushPendingDebugCapture(engine)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start VoiceEarEngine", e)
        }
    }

    fun stopVoiceEngine(restartAfterStop: Boolean = false) {
        val engine = voiceEarEngine
        voiceEarEngine = null
        startVoiceWhenStopped = restartAfterStop
        if (engine == null) {
            if (pendingVoiceStops == 0 && restartAfterStop && !isFinishing && !isDestroyed) {
                startVoiceWhenStopped = false
                startVoiceEngine()
            }
            return
        }
        pendingVoiceStops += 1
        try {
            engine.stop {
                mainHandler.post {
                    pendingVoiceStops = (pendingVoiceStops - 1).coerceAtLeast(0)
                    if (pendingVoiceStops > 0) {
                        return@post
                    }
                    val shouldStart = startVoiceWhenStopped
                    startVoiceWhenStopped = false
                    if (shouldStart && !isFinishing && !isDestroyed) {
                        startVoiceEngine()
                    }
                }
            }
        } catch (e: Exception) {
            pendingVoiceStops = (pendingVoiceStops - 1).coerceAtLeast(0)
            Log.e(TAG, "Failed to stop VoiceEarEngine", e)
            if (pendingVoiceStops == 0 && startVoiceWhenStopped && !isFinishing && !isDestroyed) {
                startVoiceWhenStopped = false
                startVoiceEngine()
            }
        }
    }

    fun restartVoiceEngine() {
        stopVoiceEngine(restartAfterStop = true)
    }

    private fun setupViews() {
        val rootLayout = FrameLayout(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        }

        sleepOverlay = View(this).apply {
            layoutParams = FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
            isClickable = true
            isFocusable = true
            setOnClickListener {
                wake()
            }
        }

        rootLayout.addView(webView)
        rootLayout.addView(sleepOverlay)
        setContentView(rootLayout)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        if (shouldEnableWebContentsDebugging(applicationInfo.flags)) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        val allowMixed = resolveAllowMixedContent()
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = if (allowMixed) {
                WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            } else {
                WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_DEFAULT
        }

        webView.overScrollMode = View.OVER_SCROLL_NEVER
        webView.isHorizontalScrollBarEnabled = false
        webView.isVerticalScrollBarEnabled = false
        webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.addJavascriptInterface(EmberBridge(), "EmberBridge")

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                Log.i(TAG, "Granting WebChromeClient permission: ${request.resources.joinToString()}")
                request.grant(request.resources)
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (!url.isNullOrBlank()) {
                    currentPageUrl = url
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                reloadPending = false
                if (!url.isNullOrBlank()) {
                    currentPageUrl = url
                }
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                if (!url.isNullOrBlank()) {
                    currentPageUrl = url
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    Log.w(TAG, "WebView main frame error: ${error?.description}")
                    scheduleReload()
                }
            }

            @Suppress("DEPRECATION")
            override fun onReceivedError(
                view: WebView?,
                errorCode: Int,
                description: String?,
                failingUrl: String?
            ) {
                super.onReceivedError(view, errorCode, description, failingUrl)
                Log.w(TAG, "WebView error ($errorCode): $description")
                scheduleReload()
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 0) >= 400) {
                    Log.w(TAG, "WebView HTTP error: ${errorResponse?.statusCode}")
                    scheduleReload()
                }
            }

        }
    }

    private fun checkAndRequestPermissions(twaMode: Boolean = isTwaModeActive) {
        val needed = mutableListOf<String>()
        val hasCamera = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val hasAudio = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (!hasCamera) {
            needed.add(Manifest.permission.CAMERA)
        }
        if (!hasAudio) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (!twaMode) {
            if (hasCamera && shouldRunMotionMonitor(activeDisplayPolicy, ambientLightMonitor.hasLightSensor)) {
                startMotionMonitor()
            }
            if (hasAudio) {
                startVoiceEngine()
            }
        }
        if (needed.isNotEmpty()) {
            awaitingPermissionResult = true
            requestPermissions(needed.toTypedArray(), PERMISSION_REQUEST_CODE)
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERMISSION_REQUEST_CODE) {
            awaitingPermissionResult = false
            val shouldLaunchTwa = pendingTwaLaunchAfterPermissions
            pendingTwaLaunchAfterPermissions = false
            if (isTwaModeActive) {
                val targetUrl = resolveStartUrl(intent)
                if (startEmberRuntimeService(targetUrl) && shouldLaunchTwa) {
                    skipNextTwaResumeCheck = true
                    launchTwa(targetUrl)
                }
                return
            }
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED &&
                shouldRunMotionMonitor(activeDisplayPolicy, ambientLightMonitor.hasLightSensor)
            ) {
                startMotionMonitor()
            }
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                startVoiceEngine()
            }
        }
    }

    private fun setImmersiveMode() {
        val decor = window?.peekDecorView() ?: return
        decor.post {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    window.setDecorFitsSystemWindows(false)
                    decor.windowInsetsController?.let { controller ->
                        controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                        controller.systemBarsBehavior =
                            WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    }
                } else {
                    @Suppress("DEPRECATION")
                    decor.systemUiVisibility = (
                        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            or View.SYSTEM_UI_FLAG_FULLSCREEN
                    )
                }
            } catch (e: Throwable) {
                Log.w(TAG, "Immersive mode setup deferred or unsupported", e)
            }
        }
    }
}


/**
 * Dedicated BroadcastReceiver for PackageInstaller OTA session status callbacks.
 */
class OtaInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT) as? Intent
                }
                if (confirmIntent != null) {
                    confirmIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(confirmIntent)
                }
            }
            PackageInstaller.STATUS_SUCCESS -> {
                Log.i("OtaInstallReceiver", "OTA APK installation succeeded")
            }
            else -> {
                Log.e("OtaInstallReceiver", "OTA APK installation failed ($status): $message")
            }
        }
    }
}
