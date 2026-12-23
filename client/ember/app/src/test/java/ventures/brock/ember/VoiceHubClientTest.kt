package ventures.brock.ember

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference

/**
 * JUnit 4 unit tests for VoiceConfig, WavEncoder, and VoiceHubClient.
 */
class VoiceHubClientTest {

    private lateinit var server: HttpServer
    private lateinit var baseUrl: String

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.start()
        baseUrl = "http://127.0.0.1:${server.address.port}"
    }

    @After
    fun tearDown() {
        server.stop(0)
    }

    @Test
    fun testVoiceConfigResolutionAndBase64Decoding() {
        val rawKeywords = "▁HE Y ▁WORLD @hello_world\n▁O K ▁FRAME @ok_frame"
        val keywordsB64 = Base64.getEncoder().encodeToString(rawKeywords.toByteArray(StandardCharsets.UTF_8))

        // Derive defaults from start_url when no overrides are present
        val derived = VoiceConfig.resolve(
            startUrl = "https://hearth.local:8443/display?hide_cursor=true&node=kitchen%2Dframe"
        )
        assertTrue(derived.enabled)
        assertEquals("kitchen-frame", derived.nodeId)
        assertEquals("https://hearth.local:8443", derived.hubBaseUrl)
        assertNull(derived.keywordsText)

        // Fallback to "ember" when start_url omits node query param
        val fallback = VoiceConfig.resolve(startUrl = "https://hearth.local/display")
        assertEquals("ember", fallback.nodeId)
        assertEquals("https://hearth.local", fallback.hubBaseUrl)

        // Intent extras override saved prefs and decode UTF-8 SentencePiece tokens cleanly
        val wrappedB64 = keywordsB64.chunked(12).joinToString("\n")
        val overridden = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display?node=from_url",
            intentEnabled = false,
            intentNodeId = "studio",
            intentHubUrl = "https://voice.example.org:9000/",
            intentKeywordsB64 = wrappedB64,
            savedEnabled = true,
            savedNodeId = "saved_node",
            savedHubUrl = "https://saved.example.org",
            savedKeywordsB64 = Base64.getEncoder().encodeToString("▁OLD @old".toByteArray(StandardCharsets.UTF_8))
        )
        assertFalse(overridden.enabled)
        assertEquals("studio", overridden.nodeId)
        assertEquals("https://voice.example.org:9000", overridden.hubBaseUrl)
        assertEquals(rawKeywords, overridden.keywordsText)

        // Invalid Base64 falls back cleanly to saved keywords
        val savedFallback = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentKeywordsB64 = "!!!not-valid-base64!!!",
            savedKeywordsB64 = keywordsB64
        )
        assertEquals(rawKeywords, savedFallback.keywordsText)

        assertNull(VoiceConfig.decodeKeywordsBase64(null))
        assertNull(VoiceConfig.decodeKeywordsBase64("   "))
        assertNull(VoiceConfig.decodeKeywordsBase64("!!!"))
    }

    @Test
    fun testWavEncoderRiffHeaderAndPayload() {
        val samples = shortArrayOf(0, 1000, -1000, Short.MAX_VALUE, Short.MIN_VALUE)
        val wav = WavEncoder.encodePcm16Mono(samples, sampleRate = 16_000)

        assertEquals(44 + samples.size * 2, wav.size)
        assertEquals("RIFF", String(wav, 0, 4, StandardCharsets.US_ASCII))
        assertEquals("WAVE", String(wav, 8, 4, StandardCharsets.US_ASCII))
        assertEquals("fmt ", String(wav, 12, 4, StandardCharsets.US_ASCII))
        assertEquals("data", String(wav, 36, 4, StandardCharsets.US_ASCII))

        val buf = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(36 + samples.size * 2, buf.getInt(4))
        assertEquals(16, buf.getInt(16))
        assertEquals(1.toShort(), buf.getShort(20))
        assertEquals(1.toShort(), buf.getShort(22))
        assertEquals(16_000, buf.getInt(24))
        assertEquals(32_000, buf.getInt(28))
        assertEquals(2.toShort(), buf.getShort(32))
        assertEquals(16.toShort(), buf.getShort(34))
        assertEquals(samples.size * 2, buf.getInt(40))

        for (i in samples.indices) {
            assertEquals(samples[i], buf.getShort(44 + i * 2))
        }
    }

    @Test
    fun testPostStateOmitsNullOptionalFields() {
        val capturedBody = AtomicReference<String>()
        val capturedContentType = AtomicReference<String>()

        server.createContext("/api/voice/state") { exchange: HttpExchange ->
            capturedContentType.set(exchange.requestHeaders.getFirst("Content-Type"))
            capturedBody.set(exchange.requestBody.readBytes().toString(StandardCharsets.UTF_8))
            val resp = """{"status":"ok"}""".toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }

        val client = VoiceHubClient(baseUrl)
        assertTrue(client.postState("listening"))
        assertEquals("application/json", capturedContentType.get())
        assertEquals("""{"state":"listening"}""", capturedBody.get())

        assertTrue(client.postState("idle", transcript = "hi\nthere", reply = "hello \"world\""))
        assertEquals(
            """{"state":"idle","transcript":"hi\nthere","reply":"hello \"world\""}""",
            capturedBody.get()
        )
    }

    @Test
    fun testPostStateReturnsFalseOnHttpError() {
        server.createContext("/api/voice/state") { exchange: HttpExchange ->
            val resp = """{"error":"bad state"}""".toByteArray(StandardCharsets.UTF_8)
            exchange.sendResponseHeaders(400, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }

        val client = VoiceHubClient(baseUrl)
        assertFalse(client.postState("invalid"))
    }

    @Test
    fun testInteractMultipartUploadAndSseParsing() {
        val wav = WavEncoder.encodePcm16Mono(shortArrayOf(12, -34, 56, -78))
        val pcmChunk0 = byteArrayOf(0x01, 0x02, 0x03, 0x04, 0x05, 0x06)
        val pcmChunk0B64 = Base64.getEncoder().encodeToString(pcmChunk0)

        val capturedContentType = AtomicReference<String>()
        val capturedRequestBytes = AtomicReference<ByteArray>()

        server.createContext("/api/voice/interact") { exchange: HttpExchange ->
            capturedContentType.set(exchange.requestHeaders.getFirst("Content-Type"))
            capturedRequestBytes.set(exchange.requestBody.readBytes())

            val sse = buildString {
                append(": keepalive\n\n")
                append("event: state\n")
                append("data: {\"state\":\"transcribing\"}\n\n")
                append("event: transcript\n")
                append("data: {\"transcript\":\"turn on lights\",\"speaker\":\"guest\"}\n\n")
                append("event: status\n")
                append("data: {\"status\":\"calling tool\"}\n\n")
                append("event: reply\n")
                append("data: {\"reply\":\"Done.\",\"tts_engine\":\"kokoro\"}\n\n")
                append("event: audio_chunk\n")
                append("data: {\"chunk_index\":0,\"format\":\"pcm\",\"sample_rate\":24000,\"channels\":1,\"is_final\":false,\"data\":\"$pcmChunk0B64\"}\n\n")
                append("event: audio_chunk\n")
                append("data: {\"chunk_index\":1,\"format\":\"pcm\",\"sample_rate\":24000,\"channels\":1,\"is_final\":true,\"data\":\"\"}\n\n")
                append("event: done\n")
                append("data: {\"duration_ms\":420}\n\n")
            }.toByteArray(StandardCharsets.UTF_8)

            exchange.responseHeaders.add("Content-Type", "text/event-stream")
            exchange.sendResponseHeaders(200, sse.size.toLong())
            exchange.responseBody.use { it.write(sse) }
        }

        val events = mutableListOf<String>()
        val chunks = mutableListOf<VoiceAudioChunk>()
        val client = VoiceHubClient(baseUrl)
        client.interact(
            wavBytes = wav,
            nodeId = "kitchen-frame",
            timings = VoiceEdgeTimings(
                wakeEvalMs = 45L,
                speechDurationMs = 1200L,
                silenceDurationMs = 350L
            ),
            listener = object : VoiceInteractListener {
                override fun onState(state: String) {
                    events.add("state:$state")
                }

                override fun onTranscript(transcript: String, speaker: String?) {
                    events.add("transcript:$transcript:$speaker")
                }

                override fun onStatus(status: String) {
                    events.add("status:$status")
                }

                override fun onReply(reply: String, ttsEngine: String?) {
                    events.add("reply:$reply:$ttsEngine")
                }

                override fun onAudioChunk(chunk: VoiceAudioChunk) {
                    chunks.add(chunk)
                    events.add("chunk:${chunk.chunkIndex}:${chunk.isFinal}:${chunk.pcmBytes.size}")
                }

                override fun onError(errorType: String, message: String) {
                    events.add("error:$errorType:$message")
                }

                override fun onDone(durationMs: Long) {
                    events.add("done:$durationMs")
                }
            }
        )

        val contentType = capturedContentType.get()
        assertTrue(contentType.startsWith("multipart/form-data; boundary="))
        val bodyStr = capturedRequestBytes.get().toString(StandardCharsets.ISO_8859_1)
        assertTrue(bodyStr.contains("name=\"node_id\""))
        assertTrue(bodyStr.contains("kitchen-frame"))
        assertTrue(bodyStr.contains("name=\"wake_eval_ms\""))
        assertTrue(bodyStr.contains("45"))
        assertTrue(bodyStr.contains("name=\"speech_duration_ms\""))
        assertTrue(bodyStr.contains("1200"))
        assertTrue(bodyStr.contains("name=\"silence_duration_ms\""))
        assertTrue(bodyStr.contains("350"))
        assertTrue(bodyStr.contains("name=\"audio\""))
        assertTrue(bodyStr.contains("RIFF"))

        assertEquals(
            listOf(
                "state:transcribing",
                "transcript:turn on lights:guest",
                "status:calling tool",
                "reply:Done.:kokoro",
                "chunk:0:false:6",
                "chunk:1:true:0",
                "done:420"
            ),
            events
        )
        assertEquals(2, chunks.size)
        assertEquals(24_000, chunks[0].sampleRate)
        assertEquals(1, chunks[0].channels)
        assertEquals("pcm", chunks[0].format)
        assertFalse(chunks[0].isFinal)
        assertArrayEquals(pcmChunk0, chunks[0].pcmBytes)
        assertTrue(chunks[1].isFinal)
        assertEquals(0, chunks[1].pcmBytes.size)
    }

    @Test
    fun testInteractErrorEventsAndValidation() {
        val errors = mutableListOf<Pair<String, String>>()
        val client = VoiceHubClient(baseUrl)

        // Reject invalid audio without calling network
        client.interact(
            wavBytes = "not-a-wav".toByteArray(StandardCharsets.UTF_8),
            nodeId = "ember",
            listener = object : VoiceInteractListener {
                override fun onError(errorType: String, message: String) {
                    errors.add(errorType to message)
                }
            }
        )
        assertEquals(1, errors.size)
        assertEquals("invalid_audio", errors[0].first)

        // Propagate HTTP 503 error response
        server.createContext("/api/voice/interact") { exchange: HttpExchange ->
            val err = """{"error":"voice hub is disabled"}""".toByteArray(StandardCharsets.UTF_8)
            exchange.sendResponseHeaders(503, err.size.toLong())
            exchange.responseBody.use { it.write(err) }
        }

        val validWav = WavEncoder.encodePcm16Mono(shortArrayOf(1, 2, 3))
        client.interact(
            wavBytes = validWav,
            nodeId = "ember",
            listener = object : VoiceInteractListener {
                override fun onError(errorType: String, message: String) {
                    errors.add(errorType to message)
                }
            }
        )
        assertEquals(2, errors.size)
        assertEquals("http_error", errors[1].first)
        assertEquals("voice hub is disabled", errors[1].second)

        // Propagate mid-stream SSE error event
        server.removeContext("/api/voice/interact")
        server.createContext("/api/voice/interact") { exchange: HttpExchange ->
            val sse = "event: error\ndata: {\"error\":\"stt_error\",\"message\":\"whisper down\"}\n\n"
                .toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "text/event-stream")
            exchange.sendResponseHeaders(200, sse.size.toLong())
            exchange.responseBody.use { it.write(sse) }
        }

        client.interact(
            wavBytes = validWav,
            nodeId = "ember",
            listener = object : VoiceInteractListener {
                override fun onError(errorType: String, message: String) {
                    errors.add(errorType to message)
                }
            }
        )
        assertEquals(3, errors.size)
        assertEquals("stt_error" to "whisper down", errors[2])
    }

    @Test
    fun testVoiceConfigKeywordsScoreAndThresholdValidation() {
        val defaults = VoiceConfig.resolve(startUrl = "https://hearth.local/display")
        assertEquals(1.5f, defaults.keywordsScore, 0.0001f)
        assertEquals(0.25f, defaults.keywordsThreshold, 0.0001f)

        val overridden = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentKeywordsScore = 2.0f,
            intentKeywordsThreshold = 0.3f,
            savedKeywordsScore = 1.2f,
            savedKeywordsThreshold = 0.2f
        )
        assertEquals(2.0f, overridden.keywordsScore, 0.0001f)
        assertEquals(0.3f, overridden.keywordsThreshold, 0.0001f)

        val invalidIntentFallsBackToSaved = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentKeywordsScore = Float.NaN,
            intentKeywordsThreshold = -0.1f,
            savedKeywordsScore = 1.25f,
            savedKeywordsThreshold = 0.35f
        )
        assertEquals(1.25f, invalidIntentFallsBackToSaved.keywordsScore, 0.0001f)
        assertEquals(0.35f, invalidIntentFallsBackToSaved.keywordsThreshold, 0.0001f)

        val invalidBothFallsBackToDefaults = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentKeywordsScore = 0.0f,
            intentKeywordsThreshold = Float.POSITIVE_INFINITY,
            savedKeywordsScore = Float.NEGATIVE_INFINITY,
            savedKeywordsThreshold = 0.0f
        )
        assertEquals(VoiceEarEngine.DEFAULT_KEYWORDS_SCORE, invalidBothFallsBackToDefaults.keywordsScore, 0.0001f)
        assertEquals(VoiceEarEngine.DEFAULT_KEYWORDS_THRESHOLD, invalidBothFallsBackToDefaults.keywordsThreshold, 0.0001f)

        assertNull(VoiceConfig.validatePositiveFloat(null))
        assertNull(VoiceConfig.validatePositiveFloat(0.0f))
        assertNull(VoiceConfig.validatePositiveFloat(-1.0f))
        assertNull(VoiceConfig.validatePositiveFloat(Float.NaN))
        assertNull(VoiceConfig.validatePositiveFloat(Float.POSITIVE_INFINITY))
        assertEquals(1.75f, VoiceConfig.validatePositiveFloat(1.75f)!!, 0.0001f)
    }

    @Test
    fun testPostHeartbeatPayloadRoundingAndHeaders() {
        val capturedMethod = AtomicReference<String>()
        val capturedContentType = AtomicReference<String>()
        val capturedAccept = AtomicReference<String>()
        val capturedBody = AtomicReference<String>()

        server.createContext("/api/voice/heartbeat") { exchange: HttpExchange ->
            capturedMethod.set(exchange.requestMethod)
            capturedContentType.set(exchange.requestHeaders.getFirst("Content-Type"))
            capturedAccept.set(exchange.requestHeaders.getFirst("Accept"))
            capturedBody.set(exchange.requestBody.readBytes().toString(StandardCharsets.UTF_8))
            val resp = """{"status":"ok"}""".toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, resp.size.toLong())
            exchange.responseBody.use { it.write(resp) }
        }

        val client = VoiceHubClient(baseUrl)
        assertTrue(client.postHeartbeat("kitchen-frame", -38.46, 2, 2.856))
        assertEquals("POST", capturedMethod.get())
        assertEquals("application/json", capturedContentType.get())
        assertEquals("application/json", capturedAccept.get())

        val parsed = VoiceHubClient.parseJsonObject(capturedBody.get())
        assertEquals("kitchen-frame", parsed["node_id"])
        assertEquals(-38.5, parsed["ambient_rms_dbfs"] as Double, 0.0001)
        assertEquals(2L, parsed["false_wakes"])
        assertEquals(2.86, parsed["last_playback_sec"] as Double, 0.0001)

        assertTrue(client.postHeartbeat("ember", Double.NaN, -3, Double.POSITIVE_INFINITY))
        val sanitized = VoiceHubClient.parseJsonObject(capturedBody.get())
        assertEquals("ember", sanitized["node_id"])
        assertEquals(-100.0, sanitized["ambient_rms_dbfs"] as Double, 0.0001)
        assertEquals(0L, sanitized["false_wakes"])
        assertEquals(0.0, sanitized["last_playback_sec"] as Double, 0.0001)

        assertTrue(client.postHeartbeat("ember", -0.04, 0, -1.2))
        val zeroNorm = VoiceHubClient.parseJsonObject(capturedBody.get())
        assertEquals(0.0, zeroNorm["ambient_rms_dbfs"] as Double, 0.0001)
        assertEquals(0L, zeroNorm["false_wakes"])
        assertEquals(0.0, zeroNorm["last_playback_sec"] as Double, 0.0001)
    }

    @Test
    fun testPostHeartbeatValidationAndErrors() {
        val client = VoiceHubClient(baseUrl)
        assertFalse(client.postHeartbeat("", -40.0, 0, 0.0))
        assertFalse(client.postHeartbeat("   ", -40.0, 0, 0.0))

        val emptyUrlClient = VoiceHubClient("")
        assertFalse(emptyUrlClient.postHeartbeat("ember", -40.0, 0, 0.0))

        server.createContext("/api/voice/heartbeat") { exchange: HttpExchange ->
            exchange.sendResponseHeaders(204, -1)
        }
        assertFalse(client.postHeartbeat("ember", -40.0, 0, 0.0))

        server.removeContext("/api/voice/heartbeat")
        server.createContext("/api/voice/heartbeat") { exchange: HttpExchange ->
            val err = """{"error":"boom"}""".toByteArray(StandardCharsets.UTF_8)
            exchange.sendResponseHeaders(500, err.size.toLong())
            exchange.responseBody.use { it.write(err) }
        }
        assertFalse(client.postHeartbeat("ember", -40.0, 1, 1.5))

        val unreachableServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val closedPort = unreachableServer.address.port
        unreachableServer.stop(0)
        val offlineClient = VoiceHubClient("http://127.0.0.1:$closedPort")
        assertFalse(offlineClient.postHeartbeat("ember", -40.0, 0, 0.0))
    }
}
