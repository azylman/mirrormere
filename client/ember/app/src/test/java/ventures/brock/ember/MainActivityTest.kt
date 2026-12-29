package ventures.brock.ember

import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInstaller
import android.content.pm.ServiceInfo
import android.os.Build
import android.view.MotionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.Base64

/**
 * Direct JUnit 4 unit tests for MainActivity and MotionLumaMonitor pure companion logic.
 *
 * Exercises:
 * 1. Google Photos URL allowlist and DOM URL extraction.
 * 2. Time string parsing and night quiet-hours schedule calculations.
 * 3. Night schedule state machine decisions with default IDLE_TIMEOUT_MS.
 * 4. Ambient luminance and idle sleep timeout rules.
 * 5. Start URL resolution precedence and cache persistence decisions.
 * 6. Origin extraction, allowlist parsing, bridge guards, and OTA URL filtering.
 * 7. MotionLumaMonitor frame luminance and delta motion detection math.
 */
class MainActivityTest {

    @Test
    fun testIsGooglePhotosAlbumUrlAllowed() {
        assertTrue(MainActivity.isGooglePhotosAlbumUrlAllowed("https://photos.google.com/share/AF1QipExample"))
        assertTrue(MainActivity.isGooglePhotosAlbumUrlAllowed("  https://photos.app.goo.gl/AbCdEf123456  "))
        assertFalse(MainActivity.isGooglePhotosAlbumUrlAllowed("https://evil.example.com/photos.google.com"))
        assertFalse(MainActivity.isGooglePhotosAlbumUrlAllowed("javascript:alert(1)"))
        assertFalse(MainActivity.isGooglePhotosAlbumUrlAllowed(""))
        assertFalse(MainActivity.isGooglePhotosAlbumUrlAllowed("   "))
        assertFalse(MainActivity.isGooglePhotosAlbumUrlAllowed(null))
    }

    @Test
    fun testExtractGooglePhotosUrls() {
        val sampleDom = """
            "https:\/\/lh3.googleusercontent.com\/pw\/AP1GczMockPhotoTokenAlpha1234567890\u003dw1920-h1080"
            "https://lh3.googleusercontent.com/pw/AP1GczMockPhotoTokenBeta0987654321=s0"
            "https://lh3.googleusercontent.com/pw/AP1GczMockPhotoTokenAlpha1234567890=w800"
            "https://lh3.googleusercontent.com/pw/short"
        """.trimIndent()

        val extracted = MainActivity.extractGooglePhotosUrls(sampleDom)
        assertEquals(2, extracted.size)
        assertEquals("https://lh3.googleusercontent.com/pw/AP1GczMockPhotoTokenAlpha1234567890", extracted[0])
        assertEquals("https://lh3.googleusercontent.com/pw/AP1GczMockPhotoTokenBeta0987654321", extracted[1])

        assertTrue(MainActivity.extractGooglePhotosUrls("").isEmpty())
        assertTrue(MainActivity.extractGooglePhotosUrls("   ").isEmpty())
        assertTrue(MainActivity.extractGooglePhotosUrls(null).isEmpty())
    }

    @Test
    fun testParseTimeMinutes() {
        assertEquals(1350, MainActivity.parseTimeMinutes("22:30", 0))
        assertEquals(390, MainActivity.parseTimeMinutes("06:30", 0))
        assertEquals(365, MainActivity.parseTimeMinutes("6:05", 0))
        assertEquals(0, MainActivity.parseTimeMinutes("00:00", 999))
        assertEquals(1439, MainActivity.parseTimeMinutes("23:59", 0))

        // Fallbacks on invalid formatting
        assertEquals(123, MainActivity.parseTimeMinutes("24:00", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("-1:00", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("12:60", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("invalid", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("   ", 123))
        assertEquals(123, MainActivity.parseTimeMinutes("12", 123))
    }

    @Test
    fun testIsNightQuietHours() {
        // Default schedule is disabled (no hard-coded quiet hours)
        assertFalse(MainActivity.isNightQuietHours(0, 0))
        assertFalse(MainActivity.isNightQuietHours(3, 15))
        assertFalse(MainActivity.isNightQuietHours(6, 29))
        assertFalse(MainActivity.isNightQuietHours(12, 0))
        assertFalse(MainActivity.isNightQuietHours(23, 59))
        assertFalse(MainActivity.isWithinNightQuietHours(0, 0))
        assertFalse(MainActivity.isWithinNightQuietHours(12, 0))

        // Explicit 00:00 to 06:30 schedule
        assertTrue(MainActivity.isNightQuietHours(0, 0, 0, 6 * 60 + 30))
        assertTrue(MainActivity.isNightQuietHours(3, 15, 0, 6 * 60 + 30))
        assertTrue(MainActivity.isNightQuietHours(6, 29, 0, 6 * 60 + 30))
        assertFalse(MainActivity.isNightQuietHours(6, 30, 0, 6 * 60 + 30))
        assertFalse(MainActivity.isNightQuietHours(12, 0, 0, 6 * 60 + 30))
        assertFalse(MainActivity.isNightQuietHours(23, 59, 0, 6 * 60 + 30))

        // Custom overnight schedule: 22:30 to 06:30
        val startMin = 22 * 60 + 30
        val endMin = 6 * 60 + 30
        assertFalse(MainActivity.isNightQuietHours(22, 29, startMin, endMin))
        assertTrue(MainActivity.isNightQuietHours(22, 30, startMin, endMin))
        assertTrue(MainActivity.isNightQuietHours(23, 59, startMin, endMin))
        assertTrue(MainActivity.isNightQuietHours(0, 0, startMin, endMin))
        assertTrue(MainActivity.isNightQuietHours(3, 15, startMin, endMin))
        assertTrue(MainActivity.isNightQuietHours(6, 29, startMin, endMin))
        assertFalse(MainActivity.isNightQuietHours(6, 30, startMin, endMin))
        assertFalse(MainActivity.isNightQuietHours(12, 0, startMin, endMin))

        // Daytime schedule: 09:00 to 17:00
        val dayStart = 9 * 60
        val dayEnd = 17 * 60
        assertFalse(MainActivity.isNightQuietHours(8, 59, dayStart, dayEnd))
        assertTrue(MainActivity.isNightQuietHours(9, 0, dayStart, dayEnd))
        assertTrue(MainActivity.isNightQuietHours(16, 59, dayStart, dayEnd))
        assertFalse(MainActivity.isNightQuietHours(17, 0, dayStart, dayEnd))

        // Empty window: start == end
        assertFalse(MainActivity.isNightQuietHours(10, 0, 10 * 60, 10 * 60))

        // isWithinNightQuietHours alias parity
        assertTrue(MainActivity.isWithinNightQuietHours(0, 0, 0, 6 * 60 + 30))
        assertFalse(MainActivity.isWithinNightQuietHours(12, 0, 0, 6 * 60 + 30))
    }

    @Test
    fun testDecideNightSchedule() {
        val t0 = 1_000_000L
        val nightStart = 0
        val nightEnd = 6 * 60 + 30
        val fifteenMin = 15 * 60 * 1000L

        // Default disabled schedule never sleeps
        val dDisabled = MainActivity.decideNightSchedule(
            hour = 2,
            minute = 0,
            wasInNightWindow = false,
            isAsleep = false,
            nowMs = t0 + fifteenMin,
            lastTouchOrWakeTimeMs = t0
        )
        assertEquals(NightScheduleAction.NONE, dDisabled.action)
        assertFalse(dDisabled.inNightWindow)

        // Daytime, not in night window -> NONE
        val d1 = MainActivity.decideNightSchedule(
            hour = 12,
            minute = 0,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = false,
            isAsleep = false,
            nowMs = t0,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.NONE, d1.action)
        assertFalse(d1.inNightWindow)

        // Entering night window, but idle timeout has not elapsed -> NONE, inNightWindow = true
        val d2 = MainActivity.decideNightSchedule(
            hour = 0,
            minute = 0,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = false,
            isAsleep = false,
            nowMs = t0 + 10 * 60 * 1000L,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.NONE, d2.action)
        assertTrue(d2.inNightWindow)

        // In night window, idle timeout elapsed (15 min) -> SLEEP
        val d3 = MainActivity.decideNightSchedule(
            hour = 0,
            minute = 5,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = true,
            isAsleep = false,
            nowMs = t0 + fifteenMin,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.SLEEP, d3.action)
        assertTrue(d3.inNightWindow)

        // In night window, already asleep -> NONE
        val d4 = MainActivity.decideNightSchedule(
            hour = 1,
            minute = 0,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = true,
            isAsleep = true,
            nowMs = t0 + 60 * 60 * 1000L,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.NONE, d4.action)
        assertTrue(d4.inNightWindow)

        // Exiting night quiet hours (morning transition at 06:30) -> WAKE
        val d5 = MainActivity.decideNightSchedule(
            hour = 6,
            minute = 30,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = true,
            isAsleep = true,
            nowMs = t0 + 390 * 60 * 1000L,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.WAKE, d5.action)
        assertFalse(d5.inNightWindow)

        // Explicit 0ms idle timeout enters night window immediately
        val dImmediate = MainActivity.decideNightSchedule(
            hour = 2,
            minute = 0,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = true,
            isAsleep = false,
            nowMs = t0,
            lastTouchOrWakeTimeMs = t0,
            idleTimeoutMs = 0L
        )
        assertEquals(NightScheduleAction.SLEEP, dImmediate.action)
        assertTrue(dImmediate.inNightWindow)

        // Just before explicit timeout expires -> NONE
        val dNotYet = MainActivity.decideNightSchedule(
            hour = 2,
            minute = 0,
            startMinutes = nightStart,
            endMinutes = nightEnd,
            wasInNightWindow = true,
            isAsleep = false,
            nowMs = fifteenMin - 1L,
            lastTouchOrWakeTimeMs = 0L,
            idleTimeoutMs = fifteenMin
        )
        assertEquals(NightScheduleAction.NONE, dNotYet.action)
    }

    @Test
    fun testShouldSleepOnAmbientLuma() {
        val t0 = 1000L

        // Already asleep -> false
        assertFalse(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 4.0,
                isAsleep = true,
                nowMs = t0 + 40_000L,
                lastWakeTimeMs = t0
            )
        )

        // Normal daylight/ambient light (luma >= threshold) -> false
        assertFalse(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 80.0,
                isAsleep = false,
                nowMs = t0 + 40_000L,
                lastWakeTimeMs = t0
            )
        )

        // Luma exactly equal to threshold -> false (only < threshold sleeps)
        assertFalse(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = MainActivity.DARKNESS_LUMA_THRESHOLD,
                isAsleep = false,
                nowMs = t0 + 40_000L,
                lastWakeTimeMs = t0
            )
        )

        // Darkness within grace period (elapsed <= WAKE_GRACE_PERIOD_MS) -> false
        assertFalse(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 5.0,
                isAsleep = false,
                nowMs = t0 + 20_000L,
                lastWakeTimeMs = t0
            )
        )

        // Darkness after grace period (elapsed > WAKE_GRACE_PERIOD_MS) -> true
        assertTrue(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 5.0,
                isAsleep = false,
                nowMs = t0 + 35_000L,
                lastWakeTimeMs = t0
            )
        )

        // Verify default threshold and grace period parameters
        assertTrue(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 7.9,
                isAsleep = false,
                nowMs = MainActivity.WAKE_GRACE_PERIOD_MS + 1L,
                lastWakeTimeMs = 0L
            )
        )
        assertFalse(
            MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = 7.9,
                isAsleep = false,
                nowMs = MainActivity.WAKE_GRACE_PERIOD_MS,
                lastWakeTimeMs = 0L
            )
        )
    }

    @Test
    fun testShouldSleepOnIdleTimeout() {
        val fifteenMin = 15 * 60 * 1000L
        val nightStart = 0
        val nightEnd = 6 * 60 + 30

        // Default idle timeout is disabled (0ms) -> never sleeps
        assertEquals(0L, MainActivity.IDLE_TIMEOUT_MS)
        assertFalse(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = false,
                motionMonitorRunning = true,
                hour = 12,
                minute = 0
            )
        )

        // Already asleep -> false
        assertFalse(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = true,
                motionMonitorRunning = true,
                hour = 12,
                minute = 0,
                nowMs = fifteenMin,
                idleTimeoutMs = fifteenMin
            )
        )

        // Motion monitor running and idle timeout elapsed -> true
        assertTrue(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = false,
                motionMonitorRunning = true,
                hour = 12,
                minute = 0,
                nowMs = fifteenMin,
                lastTouchOrWakeTimeMs = 0L,
                idleTimeoutMs = fifteenMin
            )
        )

        // Motion monitor running but idle timeout not elapsed -> false
        assertFalse(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = false,
                motionMonitorRunning = true,
                hour = 12,
                minute = 0,
                nowMs = fifteenMin - 1L,
                lastTouchOrWakeTimeMs = 0L,
                idleTimeoutMs = fifteenMin
            )
        )

        // Motion monitor stopped during daytime (not in night window) -> false
        assertFalse(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = false,
                motionMonitorRunning = false,
                hour = 12,
                minute = 0,
                startMinutes = nightStart,
                endMinutes = nightEnd,
                nowMs = fifteenMin,
                lastTouchOrWakeTimeMs = 0L,
                idleTimeoutMs = fifteenMin
            )
        )

        // Motion monitor stopped during explicit night quiet hours, idle timeout elapsed -> true
        assertTrue(
            MainActivity.shouldSleepOnIdleTimeout(
                isAsleep = false,
                motionMonitorRunning = false,
                hour = 2,
                minute = 0,
                startMinutes = nightStart,
                endMinutes = nightEnd,
                nowMs = fifteenMin,
                lastTouchOrWakeTimeMs = 0L,
                idleTimeoutMs = fifteenMin
            )
        )
    }

    @Test
    fun testResolveStartUrlValue() {
        val defaultUrl = MainActivity.DEFAULT_START_URL

        // Intent extra overrides cached prefs and instructs persistence
        val (u1, p1) = MainActivity.resolveStartUrlValue("https://hearth.local/custom", "https://hearth.local/cached")
        assertEquals("https://hearth.local/custom", u1)
        assertEquals("https://hearth.local/custom", p1)

        // No intent extra falls back to cached prefs (no persistence needed)
        val (u2, p2) = MainActivity.resolveStartUrlValue(null, "https://hearth.local/cached")
        assertEquals("https://hearth.local/cached", u2)
        assertNull(p2)

        // Blank intent extra falls back to cached prefs
        val (u3, p3) = MainActivity.resolveStartUrlValue("   ", "https://hearth.local/cached")
        assertEquals("https://hearth.local/cached", u3)
        assertNull(p3)

        // Neither intent extra nor cached prefs falls back to default URL
        val (u4, p4) = MainActivity.resolveStartUrlValue(null, null)
        assertEquals(defaultUrl, u4)
        assertNull(p4)

        // Blank cached prefs falls back to default URL
        val (u5, p5) = MainActivity.resolveStartUrlValue(null, "   ")
        assertEquals(defaultUrl, u5)
        assertNull(p5)

        // Custom default URL parameter
        val (u6, p6) = MainActivity.resolveStartUrlValue(null, null, "https://custom.display")
        assertEquals("https://custom.display", u6)
        assertNull(p6)
    }

    @Test
    fun testExtractOrigin() {
        assertEquals("https://hearth.local", MainActivity.extractOrigin("https://hearth.local/display?hide_cursor=true"))
        assertEquals("http://kiosk.local:8080", MainActivity.extractOrigin("http://kiosk.local:8080/display#top"))
        assertEquals("http://203.0.113.10:8123", MainActivity.extractOrigin("http://203.0.113.10:8123/lovelace/home"))
        assertEquals("https://203.0.113.10", MainActivity.extractOrigin("https://203.0.113.10/lovelace"))

        // Default ports omitted per RFC 6454
        assertEquals("http://example.com", MainActivity.extractOrigin("http://example.com:80/path"))
        assertEquals("https://example.com", MainActivity.extractOrigin("https://example.com:443/path"))

        // Non-default ports preserved
        assertEquals("https://example.com:8443", MainActivity.extractOrigin("https://example.com:8443/secure"))
        assertEquals("http://example.com:443", MainActivity.extractOrigin("http://example.com:443/odd"))
        assertEquals("https://example.com:80", MainActivity.extractOrigin("https://example.com:80/odd"))

        // Case normalization
        assertEquals("https://hearth.local:8080", MainActivity.extractOrigin("HTTPS://HEARTH.LOCAL:8080/display"))

        // Invalid, empty, or non-http(s) schemes return null
        assertNull(MainActivity.extractOrigin(null))
        assertNull(MainActivity.extractOrigin(""))
        assertNull(MainActivity.extractOrigin("   "))
        assertNull(MainActivity.extractOrigin("not-a-valid-url"))
        assertNull(MainActivity.extractOrigin("ftp://files.example.com"))
        assertNull(MainActivity.extractOrigin("javascript:alert(1)"))
        assertNull(MainActivity.extractOrigin("file:///sdcard/app.apk"))
    }

    @Test
    fun testParseAllowedOrigins() {
        // Auto-trust start_url origin
        val o1 = MainActivity.parseAllowedOrigins("https://hearth.local/display?hide_cursor=true")
        assertEquals(setOf("https://hearth.local"), o1)

        // Extra origins via CSV
        val o2 = MainActivity.parseAllowedOrigins(
            "https://hearth.local/display",
            "https://example.org, http://203.0.113.50:8080"
        )
        assertEquals(
            setOf("https://hearth.local", "https://example.org", "http://203.0.113.50:8080"),
            o2
        )

        // Handling whitespace, trailing commas, empty tokens
        val o3 = MainActivity.parseAllowedOrigins(
            "https://hearth.local",
            "  ,  https://extra.local  ,  , "
        )
        assertEquals(setOf("https://hearth.local", "https://extra.local"), o3)

        // Scheme-less extra origin tokens expand to both https and http
        val o4 = MainActivity.parseAllowedOrigins("https://hearth.local", "frame.example.com:8080")
        assertEquals(
            setOf("https://hearth.local", "https://frame.example.com:8080", "http://frame.example.com:8080"),
            o4
        )

        // Empty inputs
        assertEquals(emptySet<String>(), MainActivity.parseAllowedOrigins(null, null))
        assertEquals(emptySet<String>(), MainActivity.parseAllowedOrigins("", ""))
    }

    @Test
    fun testIsBridgeOriginAllowed() {
        val start = "https://hearth.local/display?hide_cursor=true"

        assertTrue(MainActivity.isBridgeOriginAllowed("https://hearth.local/display", start))
        assertTrue(MainActivity.isBridgeOriginAllowed("https://hearth.local/settings/audio?debug=true", start))

        assertFalse(MainActivity.isBridgeOriginAllowed("https://malicious.evil.com/phish", start))
        assertFalse(MainActivity.isBridgeOriginAllowed("http://hearth.local/display", start)) // Protocol mismatch
        assertFalse(MainActivity.isBridgeOriginAllowed("https://hearth.local:8443/display", start)) // Port mismatch
        assertFalse(MainActivity.isBridgeOriginAllowed(null, start))
        assertFalse(MainActivity.isBridgeOriginAllowed("", start))
        assertFalse(MainActivity.isBridgeOriginAllowed("invalid-url", start))

        // Multi-origin setup via bridge_origins
        val extras = "https://frame.example.com:8080, http://203.0.113.30:3000"
        assertTrue(MainActivity.isBridgeOriginAllowed("https://hearth.local/display", start, extras))
        assertTrue(MainActivity.isBridgeOriginAllowed("https://frame.example.com:8080/home", start, extras))
        assertTrue(MainActivity.isBridgeOriginAllowed("http://203.0.113.30:3000/dash", start, extras))
        assertFalse(MainActivity.isBridgeOriginAllowed("http://203.0.113.30:8080/other", start, extras))
    }

    @Test
    fun testIsOtaUrlAllowed() {
        val start = "https://hearth.local/display"

        // Authorized OTA download from start_url origin
        assertTrue(MainActivity.isOtaUrlAllowed("https://hearth.local/ota/ember-v2.apk", start))
        assertTrue(
            MainActivity.isOtaUrlAllowed(
                "https://hearth.local/downloads/ember-release.apk?version=2.1&token=xyz",
                start
            )
        )

        // OTA disabled flag blocks even authorized origins
        assertFalse(
            MainActivity.isOtaUrlAllowed(
                "https://hearth.local/ota/ember-v2.apk",
                start,
                otaEnabled = false
            )
        )

        // Untrusted origins blocked
        assertFalse(MainActivity.isOtaUrlAllowed("https://evil.com/ota/ember-v2.apk", start))
        assertFalse(MainActivity.isOtaUrlAllowed("http://hearth.local/ota/ember-v2.apk", start))

        // Non-APK extensions blocked
        assertFalse(MainActivity.isOtaUrlAllowed("https://hearth.local/ota/script.sh", start))
        assertFalse(MainActivity.isOtaUrlAllowed("https://hearth.local/ota/ember.apk.tar.gz", start))
        assertFalse(MainActivity.isOtaUrlAllowed("https://hearth.local/ota/ember.exe", start))

        // Configured extra origin for updates allowed
        val extras = "https://updates.example.org:8443"
        assertTrue(
            MainActivity.isOtaUrlAllowed(
                "https://updates.example.org:8443/packages/ember-latest.apk",
                start,
                extraOriginsCsv = extras
            )
        )

        // Malformed or blank URLs blocked
        assertFalse(MainActivity.isOtaUrlAllowed("", start))
        assertFalse(MainActivity.isOtaUrlAllowed("   ", start))
        assertFalse(MainActivity.isOtaUrlAllowed("not-a-url", start))
    }

    @Test
    fun testComputeFrameLumaAndDelta() {
        val totalPixels = 160 * 120

        // Test 1: Uniform dark frame (luma = 10) with no previous frame
        val darkFrame = ByteArray(totalPixels) { 10.toByte() }
        val (lumaDarkInit, deltaInit, motionInit) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = darkFrame,
            prevFrame = null,
            motionThreshold = 12.0
        )
        assertEquals(10.0, lumaDarkInit, 0.001)
        assertEquals(0.0, deltaInit, 0.001)
        assertFalse(motionInit)

        // Test 2: Identical consecutive frames (delta = 0.0)
        val (lumaDark, deltaSame, motionSame) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = darkFrame,
            prevFrame = darkFrame,
            motionThreshold = 12.0
        )
        assertEquals(10.0, lumaDark, 0.001)
        assertEquals(0.0, deltaSame, 0.001)
        assertFalse(motionSame)

        // Test 3: Minor sensor noise (delta 3.0 < 12.0 threshold)
        val noiseFrame = ByteArray(totalPixels) { 13.toByte() }
        val (lumaNoise, deltaNoise, motionNoise) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = noiseFrame,
            prevFrame = darkFrame,
            motionThreshold = 12.0
        )
        assertEquals(13.0, lumaNoise, 0.001)
        assertEquals(3.0, deltaNoise, 0.001)
        assertFalse(motionNoise)

        // Test 4: Significant motion (delta 15.0 >= 12.0 threshold)
        val motionFrame = ByteArray(totalPixels) { 25.toByte() }
        val (lumaMotion, deltaMotion, motionDetected) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = motionFrame,
            prevFrame = darkFrame,
            motionThreshold = 12.0
        )
        assertEquals(25.0, lumaMotion, 0.001)
        assertEquals(15.0, deltaMotion, 0.001)
        assertTrue(motionDetected)

        // Test 5: Inverted scene motion where whole-frame average luma is unchanged
        // Frame A: half 0, half 100 -> avg luma = 50.0
        // Frame B: half 100, half 0 -> avg luma = 50.0
        // Whole-frame delta is 0.0, but pixel-by-pixel mean delta is 100.0 >= 12.0!
        val splitA = ByteArray(totalPixels) { if (it < totalPixels / 2) 0.toByte() else 100.toByte() }
        val splitB = ByteArray(totalPixels) { if (it < totalPixels / 2) 100.toByte() else 0.toByte() }
        val (lumaSplitB, deltaSplit, motionSplit) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = splitB,
            prevFrame = splitA,
            motionThreshold = 12.0
        )
        assertEquals(50.0, lumaSplitB, 0.001)
        assertEquals(100.0, deltaSplit, 0.001)
        assertTrue(motionSplit)

        // Test 6: Bright scene (luma = 220)
        val brightFrame = ByteArray(totalPixels) { 220.toByte() }
        val (lumaBright, _, _) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = brightFrame,
            prevFrame = brightFrame
        )
        assertEquals(220.0, lumaBright, 0.001)

        // Test 7: Empty frame
        val (emptyLuma, emptyDelta, emptyMotion) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = ByteArray(0),
            prevFrame = null
        )
        assertEquals(0.0, emptyLuma, 0.001)
        assertEquals(0.0, emptyDelta, 0.001)
        assertFalse(emptyMotion)

        // Test 8: Frame size mismatch ignored for motion
        val (mismatchLuma, mismatchDelta, mismatchMotion) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = darkFrame,
            prevFrame = ByteArray(10) { 100.toByte() },
            motionThreshold = 12.0
        )
        assertEquals(10.0, mismatchLuma, 0.001)
        assertEquals(0.0, mismatchDelta, 0.001)
        assertFalse(mismatchMotion)

        // Test 9: Default motionThreshold parameter verification
        val (_, deltaDefault, motionDefault) = MotionLumaMonitor.computeFrameLumaAndDelta(
            currentFrame = ByteArray(totalPixels) { (10 + MotionLumaMonitor.DEFAULT_MOTION_THRESHOLD.toInt()).toByte() },
            prevFrame = darkFrame
        )
        assertEquals(MotionLumaMonitor.DEFAULT_MOTION_THRESHOLD, deltaDefault, 0.001)
        assertTrue(motionDefault)
    }

    @Test
    fun testShouldResetIdleOnTouchAction() {
        assertTrue(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_DOWN))
        assertTrue(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_UP))
        assertTrue(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_CANCEL))
        assertFalse(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_MOVE))
        assertFalse(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_POINTER_DOWN))
        assertFalse(MainActivity.shouldResetIdleOnTouchAction(MotionEvent.ACTION_POINTER_UP))
    }

    @Test
    fun testShouldEnableWebContentsDebugging() {
        assertTrue(MainActivity.shouldEnableWebContentsDebugging(ApplicationInfo.FLAG_DEBUGGABLE))
        assertTrue(
            MainActivity.shouldEnableWebContentsDebugging(
                ApplicationInfo.FLAG_DEBUGGABLE or ApplicationInfo.FLAG_HAS_CODE
            )
        )
        assertFalse(MainActivity.shouldEnableWebContentsDebugging(0))
        assertFalse(MainActivity.shouldEnableWebContentsDebugging(ApplicationInfo.FLAG_HAS_CODE))
    }

    @Test
    fun testVoiceConfigPrefsPersistenceAndDefaults() {
        val keywords = "▁HE LL O ▁WORLD @hello_world\n▁O K ▁FRAME @ok_frame"
        val keywordsB64 = Base64.getEncoder().encodeToString(keywords.toByteArray(StandardCharsets.UTF_8))

        val fakePrefs = InMemorySharedPreferences()
        fakePrefs.edit()
            .putBoolean(VoiceConfig.KEY_VOICE_ENABLED, false)
            .putString(VoiceConfig.KEY_VOICE_NODE_ID, "saved-node")
            .putString(VoiceConfig.KEY_VOICE_HUB_URL, "https://voice.example.org:8443/")
            .putString(VoiceConfig.KEY_VOICE_KEYWORDS_B64, keywordsB64)
            .apply()

        val resolvedFromPrefs = VoiceConfig.resolveAndPersist(
            intent = null,
            prefs = fakePrefs,
            startUrl = "https://hearth.local/display?node=url-node"
        )
        assertFalse(resolvedFromPrefs.enabled)
        assertEquals("saved-node", resolvedFromPrefs.nodeId)
        assertEquals("https://voice.example.org:8443", resolvedFromPrefs.hubBaseUrl)
        assertEquals(keywords, resolvedFromPrefs.keywordsText)

        // With empty prefs, defaults derive cleanly from start_url
        val emptyResolved = VoiceConfig.resolveAndPersist(
            intent = null,
            prefs = InMemorySharedPreferences(),
            startUrl = "https://frame.example.com:8080/display?node=hallway"
        )
        assertTrue(emptyResolved.enabled)
        assertEquals("hallway", emptyResolved.nodeId)
        assertEquals("https://frame.example.com:8080", emptyResolved.hubBaseUrl)
        assertNull(emptyResolved.keywordsText)
    }

    @Test
    fun testDefaultNoSleepPolicyAndConstants() {
        assertEquals("none", MainActivity.DEFAULT_DISPLAY_MODE)
        assertEquals("", MainActivity.DEFAULT_NIGHT_START)
        assertEquals("", MainActivity.DEFAULT_NIGHT_END)
        assertEquals(0, MainActivity.DEFAULT_IDLE_TIMEOUT_SECONDS)
        assertEquals(0L, MainActivity.IDLE_TIMEOUT_MS)

        val emptyPrefs = InMemorySharedPreferences()
        val resolved = MainActivity.resolveDisplayPolicyFromPrefs(emptyPrefs)
        assertEquals(DisplayMode.NONE, resolved.mode)
        assertFalse(resolved.isActivePolicy)
        assertEquals(0, resolved.idleTimeoutSeconds)
        assertFalse(resolved.nightSchedule.isEnabled)
        assertFalse(resolved.ambientLight.enabled)
        assertFalse(MainActivity.shouldRunMotionMonitor(resolved, hasLightSensor = false))
        assertFalse(MainActivity.shouldRunMotionMonitor(resolved, hasLightSensor = true))
    }

    @Test
    fun testAmbientLightMonitorHysteresisAndDebounceAgainstFlicker() {
        val darkLux = 15.0
        val brightLux = 50.0
        val debounceMs = 5_000L

        // Initial 10 lux starts dim candidate without transitioning
        val s1 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 10.0,
            isDimmed = false,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 0L,
            candidateSinceMs = null,
            debounceMs = debounceMs
        )
        assertFalse(s1.nextIsDimmed)
        assertEquals(0L, s1.nextCandidateSinceMs)
        assertFalse(s1.transitioned)

        // Rockchip stepped flicker to 160 lux within 200ms cancels pending dim candidate
        val s2 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 160.0,
            isDimmed = s1.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 200L,
            candidateSinceMs = s1.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertFalse(s2.nextIsDimmed)
        assertNull(s2.nextCandidateSinceMs)
        assertFalse(s2.transitioned)

        // Back down to 10 lux starts a fresh dwell window at 400ms
        val s3 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 10.0,
            isDimmed = s2.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 400L,
            candidateSinceMs = s2.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertFalse(s3.nextIsDimmed)
        assertEquals(400L, s3.nextCandidateSinceMs)
        assertFalse(s3.transitioned)

        // Still dark 1ms before debounce window ends -> no transition
        val s4 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 10.0,
            isDimmed = s3.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 5_399L,
            candidateSinceMs = s3.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertFalse(s4.nextIsDimmed)
        assertEquals(400L, s4.nextCandidateSinceMs)
        assertFalse(s4.transitioned)

        // Continuous darkness for full debounceMs -> transitions to dim
        val s5 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 10.0,
            isDimmed = s4.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 5_400L,
            candidateSinceMs = s4.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertTrue(s5.nextIsDimmed)
        assertNull(s5.nextCandidateSinceMs)
        assertTrue(s5.transitioned)

        // Hysteresis deadband (30 lux between 15 and 50) keeps dimmed without starting bright timer
        val s6 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 30.0,
            isDimmed = true,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 6_000L,
            candidateSinceMs = null,
            debounceMs = debounceMs
        )
        assertTrue(s6.nextIsDimmed)
        assertNull(s6.nextCandidateSinceMs)
        assertFalse(s6.transitioned)

        // Bright spike to 160 lux followed by drop to 10 lux within 200ms cancels bright wake
        val s7 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 160.0,
            isDimmed = true,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 7_000L,
            candidateSinceMs = null,
            debounceMs = debounceMs
        )
        assertTrue(s7.nextIsDimmed)
        assertEquals(7_000L, s7.nextCandidateSinceMs)
        assertFalse(s7.transitioned)

        val s8 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 10.0,
            isDimmed = s7.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 7_200L,
            candidateSinceMs = s7.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertTrue(s8.nextIsDimmed)
        assertNull(s8.nextCandidateSinceMs)
        assertFalse(s8.transitioned)

        // Sustained bright reading completes transition back to bright
        val s9 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 160.0,
            isDimmed = true,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 8_000L,
            candidateSinceMs = null,
            debounceMs = debounceMs
        )
        val s10 = AmbientLightMonitor.evaluateAmbientTransition(
            lux = 160.0,
            isDimmed = s9.nextIsDimmed,
            darkLux = darkLux,
            brightLux = brightLux,
            nowMs = 13_000L,
            candidateSinceMs = s9.nextCandidateSinceMs,
            debounceMs = debounceMs
        )
        assertFalse(s10.nextIsDimmed)
        assertNull(s10.nextCandidateSinceMs)
        assertTrue(s10.transitioned)

        // Invalid hysteresis (darkLux >= brightLux) and negative/NaN lux never transition
        assertFalse(
            AmbientLightMonitor.evaluateAmbientTransition(
                lux = 5.0,
                isDimmed = false,
                darkLux = 50.0,
                brightLux = 50.0,
                nowMs = 10_000L,
                candidateSinceMs = 0L,
                debounceMs = 1_000L
            ).transitioned
        )
        assertFalse(
            AmbientLightMonitor.evaluateAmbientTransition(
                lux = Double.NaN,
                isDimmed = false,
                darkLux = darkLux,
                brightLux = brightLux,
                nowMs = 10_000L,
                candidateSinceMs = 0L,
                debounceMs = 1_000L
            ).transitioned
        )
        assertFalse(
            AmbientLightMonitor.evaluateAmbientTransition(
                lux = -1.0,
                isDimmed = false,
                darkLux = darkLux,
                brightLux = brightLux,
                nowMs = 10_000L,
                candidateSinceMs = 0L,
                debounceMs = 1_000L
            ).transitioned
        )
    }

    @Test
    fun testDisplayPowerConfigJsonParsingPersistenceAndDimBehavior() {
        val dimJson = """
            {
              "mode": "dim",
              "dim_brightness": 0.12,
              "overlay_opacity": 0.25,
              "idle_timeout_seconds": 0,
              "night_schedule": { "start": "23:00", "end": "07:00" },
              "ambient_light": {
                "enabled": true,
                "dark_lux": 15.0,
                "bright_lux": 80.0,
                "debounce_seconds": 8
              }
            }
        """.trimIndent()

        val parsed = DisplayPowerConfig.fromJson(dimJson)!!
        assertEquals(DisplayMode.DIM, parsed.mode)
        assertEquals(0.12f, parsed.dimBrightness, 0.0001f)
        assertEquals(0.25f, parsed.overlayOpacity, 0.0001f)
        assertEquals(0, parsed.idleTimeoutSeconds)
        assertEquals("23:00", parsed.nightSchedule.start)
        assertEquals("07:00", parsed.nightSchedule.end)
        assertTrue(parsed.nightSchedule.isEnabled)
        assertTrue(parsed.ambientLight.enabled)
        assertEquals(15.0, parsed.ambientLight.darkLux, 0.0001)
        assertEquals(80.0, parsed.ambientLight.brightLux, 0.0001)
        assertEquals(8, parsed.ambientLight.debounceSeconds)
        assertEquals(8_000L, parsed.ambientLight.debounceMs)

        // Persistence round-trip via KEY_DISPLAY_POLICY
        val prefs = InMemorySharedPreferences()
        MainActivity.persistDisplayPolicy(prefs, parsed)
        assertTrue(prefs.contains(MainActivity.KEY_DISPLAY_POLICY))
        val reloaded = MainActivity.resolveDisplayPolicyFromPrefs(prefs)
        assertEquals(parsed, reloaded)

        // Dim mode defaults overlay_opacity to 0.0 (no opaque overlay) and dim_brightness to 0.15
        val minimalDim = DisplayPowerConfig.fromJson("""{"mode":"dim"}""")!!
        assertEquals(DisplayMode.DIM, minimalDim.mode)
        assertEquals(0.15f, minimalDim.dimBrightness, 0.0001f)
        assertEquals(0.0f, minimalDim.overlayOpacity, 0.0001f)
        assertFalse(MainActivity.shouldWakeOnTouch(DisplayState.DIM, minimalDim))
        assertTrue(MainActivity.shouldWakeOnTouch(DisplayState.SLEEP, minimalDim))
        assertFalse(MainActivity.shouldRunMotionMonitor(minimalDim, hasLightSensor = true))

        // Sleep mode defaults overlay_opacity to 1.0
        val minimalSleep = DisplayPowerConfig.fromJson("""{"mode":"sleep"}""")!!
        assertEquals(DisplayMode.SLEEP, minimalSleep.mode)
        assertEquals(1.0f, minimalSleep.overlayOpacity, 0.0001f)

        // Clamping out-of-range brightness/opacity/negative timeout
        val clamped = DisplayPowerConfig.fromJson(
            """{"mode":"dim","dim_brightness":0.0,"overlay_opacity":1.5,"idle_timeout_seconds":-10}"""
        )!!
        assertEquals(0.01f, clamped.dimBrightness, 0.0001f)
        assertEquals(1.0f, clamped.overlayOpacity, 0.0001f)
        assertEquals(0, clamped.idleTimeoutSeconds)

        // Legacy night_start / night_end prefs still work when KEY_DISPLAY_POLICY is absent
        val legacyPrefs = InMemorySharedPreferences()
        legacyPrefs.edit()
            .putString(MainActivity.KEY_NIGHT_START, "22:30")
            .putString(MainActivity.KEY_NIGHT_END, "06:30")
            .apply()
        val legacyResolved = MainActivity.resolveDisplayPolicyFromPrefs(legacyPrefs)
        assertEquals(DisplayMode.SLEEP, legacyResolved.mode)
        assertEquals(1.0f, legacyResolved.overlayOpacity, 0.0001f)
        assertTrue(legacyResolved.nightSchedule.isEnabled)

        // Malformed JSON rejected cleanly
        assertNull(DisplayPowerConfig.fromJson(""))
        assertNull(DisplayPowerConfig.fromJson("not-json"))
        assertNull(DisplayPowerConfig.fromJson("[1, 2, 3]"))

        // Dim mode with idle timeout wakes on touch so it can re-dim after timeout
        val dimWithTimeout = minimalDim.copy(idleTimeoutSeconds = 300)
        assertTrue(MainActivity.shouldWakeOnTouch(DisplayState.DIM, dimWithTimeout))
    }

    @Test
    fun testResolveVersionCodeAndName() {
        assertEquals(42L, MainActivity.resolveVersionCode(originAllowed = true, rawVersionCode = 42L))
        assertEquals(
            3_000_000_000L,
            MainActivity.resolveVersionCode(originAllowed = true, rawVersionCode = 3_000_000_000L)
        )
        assertEquals(0L, MainActivity.resolveVersionCode(originAllowed = true, rawVersionCode = -5L))
        assertEquals(0L, MainActivity.resolveVersionCode(originAllowed = false, rawVersionCode = 42L))

        assertEquals("1.0.42", MainActivity.resolveVersionName(originAllowed = true, rawVersionName = "1.0.42"))
        assertEquals("", MainActivity.resolveVersionName(originAllowed = true, rawVersionName = null))
        assertEquals("", MainActivity.resolveVersionName(originAllowed = false, rawVersionName = "1.0.42"))
    }

    @Test
    fun testOtaSilentUpdateSessionConfig() {
        assertFalse(MainActivity.shouldRequestSilentOtaUpdate(Build.VERSION_CODES.Q))
        assertFalse(MainActivity.shouldRequestSilentOtaUpdate(Build.VERSION_CODES.R))
        assertTrue(MainActivity.shouldRequestSilentOtaUpdate(Build.VERSION_CODES.S))
        assertTrue(MainActivity.shouldRequestSilentOtaUpdate(Build.VERSION_CODES.UPSIDE_DOWN_CAKE))

        val preSParams = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        MainActivity.configureOtaSessionParams(preSParams, "ventures.brock.ember", Build.VERSION_CODES.R)

        val postSParams = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        MainActivity.configureOtaSessionParams(postSParams, "ventures.brock.ember", Build.VERSION_CODES.S)
    }

    @Test
    fun testDebugCaptureExtraParsingAndClamping() {
        assertEquals("voice_debug_capture_seconds", MainActivity.EXTRA_VOICE_DEBUG_CAPTURE_SECONDS)
        assertNull(MainActivity.resolveDebugCaptureSeconds(hasExtra = false, rawValue = 5))
        assertNull(MainActivity.resolveDebugCaptureSeconds(hasExtra = true, rawValue = 0))
        assertNull(MainActivity.resolveDebugCaptureSeconds(hasExtra = true, rawValue = -3))
        assertEquals(1, MainActivity.resolveDebugCaptureSeconds(hasExtra = true, rawValue = 1))
        assertEquals(5, MainActivity.resolveDebugCaptureSeconds(hasExtra = true, rawValue = 5))
        assertEquals(
            VoiceEarEngine.MAX_DEBUG_CAPTURE_SECONDS,
            MainActivity.resolveDebugCaptureSeconds(hasExtra = true, rawValue = 99)
        )

        assertNull(MainActivity.parseDebugCaptureSecondsValue(null))
        assertNull(MainActivity.parseDebugCaptureSecondsValue(0))
        assertNull(MainActivity.parseDebugCaptureSecondsValue(-4))
        assertEquals(6, MainActivity.parseDebugCaptureSecondsValue(6))
        assertEquals(15, MainActivity.parseDebugCaptureSecondsValue(42))
        assertEquals(5, MainActivity.parseDebugCaptureSecondsValue("5"))
        assertEquals(8, MainActivity.parseDebugCaptureSecondsValue("  8  "))
        assertEquals(15, MainActivity.parseDebugCaptureSecondsValue("120"))
        assertNull(MainActivity.parseDebugCaptureSecondsValue("0"))
        assertNull(MainActivity.parseDebugCaptureSecondsValue("-2"))
        assertNull(MainActivity.parseDebugCaptureSecondsValue("not-a-number"))
        assertNull(MainActivity.parseDebugCaptureSecondsValue(true))
    }

    @Test
    fun testTwaFlagAndBooleanExtraParsing() {
        assertEquals(true, MainActivity.parseBooleanExtraValue(true))
        assertEquals(false, MainActivity.parseBooleanExtraValue(false))
        assertEquals(true, MainActivity.parseBooleanExtraValue("true"))
        assertEquals(true, MainActivity.parseBooleanExtraValue(" TRUE "))
        assertEquals(true, MainActivity.parseBooleanExtraValue("1"))
        assertEquals(false, MainActivity.parseBooleanExtraValue("false"))
        assertEquals(false, MainActivity.parseBooleanExtraValue("0"))
        assertNull(MainActivity.parseBooleanExtraValue("maybe"))
        assertNull(MainActivity.parseBooleanExtraValue(null))
        assertNull(MainActivity.parseBooleanExtraValue(42))

        val (resolved1, persist1) = MainActivity.resolveTwaEnabledValue(
            extraValue = true,
            savedValue = false
        )
        assertTrue(resolved1)
        assertEquals(true, persist1)

        val (resolved2, persist2) = MainActivity.resolveTwaEnabledValue(
            extraValue = null,
            savedValue = true
        )
        assertTrue(resolved2)
        assertNull(persist2)

        assertFalse(TwaLauncherHelper.isChromeTwaAvailable("   "))
        assertTrue(TwaLauncherHelper.shouldUseTwaMode(true, "com.android.chrome"))
        assertFalse(TwaLauncherHelper.shouldUseTwaMode(false, "com.android.chrome"))
        assertFalse(TwaLauncherHelper.shouldUseTwaMode(true, null))

        assertEquals(3, EmberRuntimeService.normalizedBrightnessToSystemValue(0.01f))
        assertEquals(128, EmberRuntimeService.normalizedBrightnessToSystemValue(0.5f))
        assertEquals(255, EmberRuntimeService.normalizedBrightnessToSystemValue(1.0f))
        assertEquals(255, EmberRuntimeService.normalizedBrightnessToSystemValue(2.0f))
        assertEquals(3, EmberRuntimeService.normalizedBrightnessToSystemValue(0.0f))
    }

    @Test
    fun testForegroundServiceTypeAndTwaResumeAction() {
        val api34 = Build.VERSION_CODES.UPSIDE_DOWN_CAKE
        val api33 = Build.VERSION_CODES.TIRAMISU

        assertEquals(
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            EmberRuntimeService.resolveForegroundServiceType(api34, hasAudioPermission = false, hasCameraPermission = false)
        )
        assertEquals(
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
            EmberRuntimeService.resolveForegroundServiceType(api34, hasAudioPermission = true, hasCameraPermission = false)
        )
        assertEquals(
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
                ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA,
            EmberRuntimeService.resolveForegroundServiceType(api34, hasAudioPermission = true, hasCameraPermission = true)
        )
        assertEquals(
            0,
            EmberRuntimeService.resolveForegroundServiceType(api33, hasAudioPermission = false, hasCameraPermission = false)
        )
        assertEquals(
            ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA,
            EmberRuntimeService.resolveForegroundServiceType(api33, hasAudioPermission = false, hasCameraPermission = true)
        )

        // Initial resume before TWA launches or during permission dialogs does nothing
        assertEquals(
            Pair(TwaResumeAction.NONE, 0),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = false,
                awaitingPermissions = false,
                nowMs = 1_000L,
                lastLaunchMs = 0L,
                relaunchAttempts = 0
            )
        )
        assertEquals(
            Pair(TwaResumeAction.NONE, 1),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = true,
                awaitingPermissions = true,
                nowMs = 5_000L,
                lastLaunchMs = 4_000L,
                relaunchAttempts = 1
            )
        )

        // Returning after TWA launch relaunches up to MAX_TWA_RELAUNCH_ATTEMPTS, then falls back
        assertEquals(
            Pair(TwaResumeAction.RELAUNCH, 1),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = true,
                awaitingPermissions = false,
                nowMs = 5_000L,
                lastLaunchMs = 4_000L,
                relaunchAttempts = 0
            )
        )
        assertEquals(
            Pair(TwaResumeAction.FALLBACK_TO_WEBVIEW, MainActivity.MAX_TWA_RELAUNCH_ATTEMPTS),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = true,
                awaitingPermissions = false,
                nowMs = 5_000L,
                lastLaunchMs = 4_000L,
                relaunchAttempts = MainActivity.MAX_TWA_RELAUNCH_ATTEMPTS
            )
        )

        // Long-running stable session resets relaunch attempts before counting again
        assertEquals(
            Pair(TwaResumeAction.RELAUNCH, 1),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = true,
                awaitingPermissions = false,
                nowMs = 40_000L,
                lastLaunchMs = 1_000L,
                relaunchAttempts = MainActivity.MAX_TWA_RELAUNCH_ATTEMPTS
            )
        )

        // Resumes triggered by onNewIntent relaunches do not increment failure attempts
        assertEquals(
            Pair(TwaResumeAction.NONE, 2),
            MainActivity.decideTwaResumeAction(
                hasLaunchedTwa = true,
                awaitingPermissions = false,
                nowMs = 5_000L,
                lastLaunchMs = 5_000L,
                relaunchAttempts = 2,
                skipForNewIntent = true
            )
        )

        assertFalse(MainActivity.shouldResetTwaRelaunchAttempts(nowMs = 5_000L, lastLaunchMs = 0L))
        assertFalse(MainActivity.shouldResetTwaRelaunchAttempts(nowMs = 10_000L, lastLaunchMs = 1_000L))
        assertTrue(MainActivity.shouldResetTwaRelaunchAttempts(nowMs = 40_000L, lastLaunchMs = 1_000L))
    }

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = LinkedHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = LinkedHashMap(data)
        override fun getString(key: String?, defValue: String?): String? =
            (data[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            defValues
        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (data[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = data.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) {}
        override fun unregisterOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) {}

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = LinkedHashMap<String, Any?>()
            private val removals = HashSet<String>()
            private var clearAll = false

            override fun putString(key: String?, value: String?) = apply {
                if (key != null) pending[key] = value
            }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = apply {
                if (key != null) pending[key] = value
            }
            override fun putLong(key: String?, value: Long) = apply {
                if (key != null) pending[key] = value
            }
            override fun putFloat(key: String?, value: Float) = apply {
                if (key != null) pending[key] = value
            }
            override fun putBoolean(key: String?, value: Boolean) = apply {
                if (key != null) pending[key] = value
            }
            override fun remove(key: String?) = apply {
                if (key != null) removals.add(key)
            }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean {
                apply()
                return true
            }
            override fun apply() {
                if (clearAll) data.clear()
                removals.forEach { data.remove(it) }
                pending.forEach { (k, v) ->
                    if (v == null) data.remove(k) else data[k] = v
                }
            }
        }
    }
}
