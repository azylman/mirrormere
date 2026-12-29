package ventures.brock.ember

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.Socket
import java.nio.charset.StandardCharsets

/**
 * Real-socket JVM JUnit 4 tests for [EmberLocalBridgeServer].
 *
 * Uses an ephemeral loopback port (0) on 127.0.0.1 and raw HTTP/1.1 requests so
 * Origin header control, OPTIONS preflight, and Private Network Access headers
 * are verified without JDK restricted-header overrides.
 */
class EmberLocalBridgeServerTest {

    private val allowedOrigin = "https://mirrormere.example.com"
    private val startUrl = "$allowedOrigin/display?hide_cursor=true"
    private val extraOrigins = "https://extra.example.org:8443"

    private lateinit var handler: FakeBridgeHandler
    private lateinit var server: EmberLocalBridgeServer
    private var port: Int = -1

    private data class RawHttpResponse(
        val statusCode: Int,
        val headers: Map<String, String>,
        val body: String
    )

    private class FakeBridgeHandler : EmberLocalBridgeServer.Handler {
        var currentVersion = EmberBridgeVersion(versionCode = 7L, versionName = "1.2.3")
        var lastPolicyJson: String? = null
        var acceptPolicy: Boolean = true
        var lastOtaUrl: String? = null
        var acceptOta: Boolean = true
        var lastBrightness: Float? = null
        var acceptBrightness: Boolean = true
        var wakeCalls: Int = 0
        var sleepCalls: Int = 0

        override fun getVersion(): EmberBridgeVersion = currentVersion

        override fun setDisplayPolicy(policyJson: String): Boolean {
            lastPolicyJson = policyJson
            return acceptPolicy
        }

        override fun installOta(apkUrl: String): Boolean {
            lastOtaUrl = apkUrl
            return acceptOta
        }

        override fun setBrightness(brightness: Float): Boolean {
            lastBrightness = brightness
            return acceptBrightness
        }

        override fun wake() {
            wakeCalls += 1
        }

        override fun sleep() {
            sleepCalls += 1
        }
    }

    @Before
    fun setUp() {
        handler = FakeBridgeHandler()
        server = EmberLocalBridgeServer(
            handler = handler,
            startUrlProvider = { startUrl },
            extraOriginsProvider = { extraOrigins },
            requestedPort = 0
        )
        port = server.start()
        assertTrue(port > 0)
        assertTrue(server.isRunning)
        val boundAddress = server.boundAddress
        assertTrue("Expected loopback bind address, got $boundAddress", boundAddress?.isLoopbackAddress == true)
    }

    @After
    fun tearDown() {
        server.stop()
        assertFalse(server.isRunning)
    }

    private fun sendRawRequest(
        method: String,
        path: String,
        origin: String? = allowedOrigin,
        body: String? = null,
        extraHeaders: Map<String, String> = emptyMap()
    ): RawHttpResponse {
        val bodyBytes = body?.toByteArray(StandardCharsets.UTF_8) ?: ByteArray(0)
        val req = buildString {
            append(method).append(' ').append(path).append(" HTTP/1.1\r\n")
            append("Host: 127.0.0.1:").append(port).append("\r\n")
            if (origin != null) {
                append("Origin: ").append(origin).append("\r\n")
            }
            if (body != null) {
                append("Content-Type: application/json\r\n")
                append("Content-Length: ").append(bodyBytes.size).append("\r\n")
            }
            for ((k, v) in extraHeaders) {
                append(k).append(": ").append(v).append("\r\n")
            }
            append("Connection: close\r\n")
            append("\r\n")
        }

        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 5_000
            val out = socket.getOutputStream()
            out.write(req.toByteArray(StandardCharsets.ISO_8859_1))
            if (bodyBytes.isNotEmpty()) {
                out.write(bodyBytes)
            }
            out.flush()

            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))
            val statusLine = reader.readLine() ?: throw AssertionError("Empty HTTP response")
            val parts = statusLine.split(' ')
            val statusCode = parts[1].toInt()
            val headers = LinkedHashMap<String, String>()
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
                }
            }
            val bodyText = reader.readText()
            return RawHttpResponse(statusCode = statusCode, headers = headers, body = bodyText)
        }
    }

    @Test
    fun testVersionEndpointWithAllowedOriginAndHealthCheckWithoutOrigin() {
        val withOrigin = sendRawRequest("GET", EmberLocalBridgeServer.PATH_VERSION, origin = allowedOrigin)
        assertEquals(200, withOrigin.statusCode)
        assertEquals(allowedOrigin, withOrigin.headers["access-control-allow-origin"])
        assertEquals("GET, POST, OPTIONS", withOrigin.headers["access-control-allow-methods"])
        assertEquals("Content-Type, Accept", withOrigin.headers["access-control-allow-headers"])
        assertEquals("true", withOrigin.headers["access-control-allow-private-network"])
        val parsed = VoiceHubClient.parseJsonObject(withOrigin.body)
        assertEquals(7L, parsed["version_code"])
        assertEquals("1.2.3", parsed["version_name"])

        // Localhost curl health check without Origin is allowed on GET /ember-bridge/version only
        val withoutOrigin = sendRawRequest("GET", EmberLocalBridgeServer.PATH_VERSION, origin = null)
        assertEquals(200, withoutOrigin.statusCode)
        assertNull(withoutOrigin.headers["access-control-allow-origin"])
        assertEquals("true", withoutOrigin.headers["access-control-allow-private-network"])
        assertEquals(7L, VoiceHubClient.parseJsonObject(withoutOrigin.body)["version_code"])
    }

    @Test
    fun testOriginValidationRejectsDisallowedAndMissingOrigins() {
        val evil = sendRawRequest(
            "GET",
            EmberLocalBridgeServer.PATH_VERSION,
            origin = "https://evil.example.net"
        )
        assertEquals(403, evil.statusCode)
        assertNull(evil.headers["access-control-allow-origin"])

        val missingOnWake = sendRawRequest("POST", EmberLocalBridgeServer.PATH_WAKE, origin = null)
        assertEquals(403, missingOnWake.statusCode)
        assertEquals(0, handler.wakeCalls)

        val missingOnOptions = sendRawRequest("OPTIONS", EmberLocalBridgeServer.PATH_WAKE, origin = null)
        assertEquals(403, missingOnOptions.statusCode)

        // Extra configured origin is allowed
        val extra = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_WAKE,
            origin = "https://extra.example.org:8443"
        )
        assertEquals(200, extra.statusCode)
        assertEquals("https://extra.example.org:8443", extra.headers["access-control-allow-origin"])
        assertEquals(1, handler.wakeCalls)
    }

    @Test
    fun testOptionsPreflightHeaders() {
        val res = sendRawRequest(
            "OPTIONS",
            EmberLocalBridgeServer.PATH_DISPLAY_POLICY,
            origin = allowedOrigin,
            extraHeaders = mapOf(
                "Access-Control-Request-Method" to "POST",
                "Access-Control-Request-Private-Network" to "true"
            )
        )
        assertEquals(204, res.statusCode)
        assertEquals(allowedOrigin, res.headers["access-control-allow-origin"])
        assertEquals("GET, POST, OPTIONS", res.headers["access-control-allow-methods"])
        assertEquals("Content-Type, Accept", res.headers["access-control-allow-headers"])
        assertEquals("true", res.headers["access-control-allow-private-network"])
    }

    @Test
    fun testDisplayPolicyInstallOtaBrightnessWakeAndSleep() {
        val policyJson = """{"mode":"dim","dim_brightness":0.2}"""
        val policyRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_DISPLAY_POLICY,
            body = policyJson
        )
        assertEquals(200, policyRes.statusCode)
        assertEquals("""{"ok":true}""", policyRes.body)
        assertEquals(policyJson, handler.lastPolicyJson)

        handler.acceptPolicy = false
        val badPolicyRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_DISPLAY_POLICY,
            body = "not-json"
        )
        assertEquals(400, badPolicyRes.statusCode)

        val otaUrl = "$allowedOrigin/ember/ember.apk"
        val otaRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_INSTALL_OTA,
            body = """{"apk_url":"$otaUrl"}"""
        )
        assertEquals(202, otaRes.statusCode)
        assertEquals("""{"ok":true}""", otaRes.body)
        assertEquals(otaUrl, handler.lastOtaUrl)

        handler.acceptOta = false
        val blockedOtaRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_INSTALL_OTA,
            body = """{"apk_url":"https://evil.example.net/x.apk"}"""
        )
        assertEquals(403, blockedOtaRes.statusCode)

        val badOtaRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_INSTALL_OTA,
            body = """{"apk_url":""}"""
        )
        assertEquals(400, badOtaRes.statusCode)

        val brightnessRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_BRIGHTNESS,
            body = """{"brightness":0.35}"""
        )
        assertEquals(200, brightnessRes.statusCode)
        assertEquals(0.35f, handler.lastBrightness ?: -1f, 0.0001f)

        handler.acceptBrightness = false
        val deniedBrightnessRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_BRIGHTNESS,
            body = """{"brightness":0.35}"""
        )
        assertEquals(403, deniedBrightnessRes.statusCode)

        val badBrightnessRes = sendRawRequest(
            "POST",
            EmberLocalBridgeServer.PATH_BRIGHTNESS,
            body = """{"brightness":"high"}"""
        )
        assertEquals(400, badBrightnessRes.statusCode)

        val wakeRes = sendRawRequest("POST", EmberLocalBridgeServer.PATH_WAKE)
        assertEquals(200, wakeRes.statusCode)
        assertEquals(1, handler.wakeCalls)

        val sleepRes = sendRawRequest("POST", EmberLocalBridgeServer.PATH_SLEEP)
        assertEquals(200, sleepRes.statusCode)
        assertEquals(1, handler.sleepCalls)
    }

    @Test
    fun testMethodNotAllowedAndNotFound() {
        val wrongMethod = sendRawRequest("POST", EmberLocalBridgeServer.PATH_VERSION)
        assertEquals(405, wrongMethod.statusCode)

        val unknownPath = sendRawRequest("GET", "/ember-bridge/unknown")
        assertEquals(404, unknownPath.statusCode)
    }

    @Test
    fun testPayloadHelpersAndJsonEscaping() {
        assertEquals("a\\\"b\\\\c\\n", EmberLocalBridgeServer.escapeJson("a\"b\\c\n"))
        assertEquals(
            "https://mirrormere.example.com/ember.apk",
            EmberLocalBridgeServer.parseApkUrlPayload("""{"apk_url":" https://mirrormere.example.com/ember.apk "}""")
        )
        assertNull(EmberLocalBridgeServer.parseApkUrlPayload("""{"apk_url":"   "}"""))
        assertNull(EmberLocalBridgeServer.parseApkUrlPayload("""invalid"""))
    }
}
