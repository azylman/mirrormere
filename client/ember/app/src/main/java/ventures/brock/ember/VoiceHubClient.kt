package ventures.brock.ember

import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.math.BigDecimal
import java.math.RoundingMode
import java.net.HttpURLConnection
import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.UUID

/**
 * Edge-measured timing metadata forwarded to mirrormere-core on /api/voice/interact.
 */
data class VoiceEdgeTimings(
    val wakeEvalMs: Long = 0L,
    val speechDurationMs: Long = 0L,
    val silenceDurationMs: Long = 0L
)

/**
 * Decoded raw PCM audio chunk emitted via SSE event: audio_chunk.
 */
data class VoiceAudioChunk(
    val chunkIndex: Int,
    val format: String,
    val sampleRate: Int,
    val channels: Int,
    val isFinal: Boolean,
    val pcmBytes: ByteArray
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is VoiceAudioChunk) return false
        return chunkIndex == other.chunkIndex &&
            format == other.format &&
            sampleRate == other.sampleRate &&
            channels == other.channels &&
            isFinal == other.isFinal &&
            pcmBytes.contentEquals(other.pcmBytes)
    }

    override fun hashCode(): Int {
        var result = chunkIndex
        result = 31 * result + format.hashCode()
        result = 31 * result + sampleRate
        result = 31 * result + channels
        result = 31 * result + isFinal.hashCode()
        result = 31 * result + pcmBytes.contentHashCode()
        return result
    }
}

/**
 * Callback interface receiving parsed SSE events from POST /api/voice/interact.
 */
interface VoiceInteractListener {
    fun onState(state: String) {}
    fun onTranscript(transcript: String, speaker: String?) {}
    fun onStatus(status: String) {}
    fun onReply(reply: String, ttsEngine: String?) {}
    fun onAudioChunk(chunk: VoiceAudioChunk) {}
    fun onError(errorType: String, message: String) {}
    fun onDone(durationMs: Long) {}
}

/**
 * Zero-dependency HttpURLConnection client for mirrormere-core voice endpoints:
 * - POST <hubBaseUrl>/api/voice/state
 * - POST <hubBaseUrl>/api/voice/heartbeat
 * - POST <hubBaseUrl>/api/voice/interact (multipart upload + text/event-stream SSE)
 */
class VoiceHubClient(
    hubBaseUrl: String,
    private val connectTimeoutMs: Int = DEFAULT_CONNECT_TIMEOUT_MS,
    private val readTimeoutMs: Int = DEFAULT_READ_TIMEOUT_MS,
    private val stateTimeoutMs: Int = DEFAULT_STATE_TIMEOUT_MS
) {
    private val normalizedBaseUrl: String = hubBaseUrl.trim().trimEnd('/')

    companion object {
        const val DEFAULT_CONNECT_TIMEOUT_MS = 10_000
        const val DEFAULT_READ_TIMEOUT_MS = 90_000
        const val DEFAULT_STATE_TIMEOUT_MS = 2_000
        private const val MAX_ERROR_BODY_BYTES = 4096

        internal fun hasRiffHeader(wavBytes: ByteArray): Boolean {
            return wavBytes.size >= WavEncoder.HEADER_SIZE_BYTES &&
                wavBytes[0] == 'R'.code.toByte() &&
                wavBytes[1] == 'I'.code.toByte() &&
                wavBytes[2] == 'F'.code.toByte() &&
                wavBytes[3] == 'F'.code.toByte()
        }

        internal fun roundToScale(value: Double, scale: Int, fallback: Double): Double {
            if (!value.isFinite()) return fallback
            val rounded = BigDecimal.valueOf(value)
                .setScale(scale, RoundingMode.HALF_UP)
                .toDouble()
            return if (rounded == 0.0) 0.0 else rounded
        }

        internal fun encodeHeartbeatJson(
            nodeId: String,
            ambientRmsDbfs: Double,
            falseWakes: Int,
            lastPlaybackSec: Double
        ): String {
            val rmsRounded = roundToScale(ambientRmsDbfs, 1, fallback = -100.0)
            val playbackRounded = roundToScale(lastPlaybackSec.coerceAtLeast(0.0), 2, fallback = 0.0)
            val safeFalseWakes = falseWakes.coerceAtLeast(0)
            val sb = StringBuilder()
            sb.append('{')
            appendJsonString(sb, "node_id")
            sb.append(':')
            appendJsonString(sb, nodeId)
            sb.append(',')
            appendJsonString(sb, "ambient_rms_dbfs")
            sb.append(':')
            sb.append(rmsRounded)
            sb.append(',')
            appendJsonString(sb, "false_wakes")
            sb.append(':')
            sb.append(safeFalseWakes)
            sb.append(',')
            appendJsonString(sb, "last_playback_sec")
            sb.append(':')
            sb.append(playbackRounded)
            sb.append('}')
            return sb.toString()
        }

        internal fun encodeJsonObject(fields: Map<String, String>): String {
            val sb = StringBuilder()
            sb.append('{')
            var first = true
            for ((key, value) in fields) {
                if (!first) sb.append(',')
                first = false
                appendJsonString(sb, key)
                sb.append(':')
                appendJsonString(sb, value)
            }
            sb.append('}')
            return sb.toString()
        }

        private fun appendJsonString(sb: StringBuilder, value: String) {
            sb.append('"')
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
            sb.append('"')
        }

        internal fun parseJsonObject(raw: String): Map<String, Any?> {
            val parser = JsonObjectParser(raw)
            val result = parser.parseObject()
            parser.ensureEnd()
            return result
        }

        private class JsonObjectParser(private val src: String) {
            private var pos = 0

            fun ensureEnd() {
                skipWhitespace()
                if (pos != src.length) {
                    throw IllegalArgumentException("Unexpected trailing content at position $pos")
                }
            }

            fun parseObject(): Map<String, Any?> {
                val result = LinkedHashMap<String, Any?>()
                skipWhitespace()
                if (pos >= src.length || src[pos] != '{') {
                    throw IllegalArgumentException("Expected '{' at position $pos")
                }
                pos++
                skipWhitespace()
                if (pos < src.length && src[pos] == '}') {
                    pos++
                    return result
                }
                while (true) {
                    skipWhitespace()
                    val key = parseString()
                    skipWhitespace()
                    expect(':')
                    skipWhitespace()
                    result[key] = parseValue()
                    skipWhitespace()
                    if (pos >= src.length) {
                        throw IllegalArgumentException("Unterminated JSON object")
                    }
                    when (src[pos]) {
                        ',' -> pos++
                        '}' -> {
                            pos++
                            return result
                        }
                        else -> throw IllegalArgumentException("Expected ',' or '}' at position $pos")
                    }
                }
            }

            private fun parseValue(): Any? {
                skipWhitespace()
                if (pos >= src.length) {
                    throw IllegalArgumentException("Unexpected end of JSON input")
                }
                return when (src[pos]) {
                    '"' -> parseString()
                    't' -> parseLiteral("true", true)
                    'f' -> parseLiteral("false", false)
                    'n' -> parseLiteral("null", null)
                    '{' -> parseObject()
                    '[' -> parseArray()
                    else -> parseNumber()
                }
            }

            private fun parseArray(): List<Any?> {
                val items = ArrayList<Any?>()
                expect('[')
                skipWhitespace()
                if (pos < src.length && src[pos] == ']') {
                    pos++
                    return items
                }
                while (true) {
                    items.add(parseValue())
                    skipWhitespace()
                    if (pos >= src.length) {
                        throw IllegalArgumentException("Unterminated JSON array")
                    }
                    when (src[pos]) {
                        ',' -> pos++
                        ']' -> {
                            pos++
                            return items
                        }
                        else -> throw IllegalArgumentException("Expected ',' or ']' at position $pos")
                    }
                }
            }

            private fun parseString(): String {
                expect('"')
                val sb = StringBuilder()
                while (pos < src.length) {
                    val ch = src[pos++]
                    if (ch == '"') {
                        return sb.toString()
                    }
                    if (ch == '\\') {
                        if (pos >= src.length) {
                            throw IllegalArgumentException("Unterminated escape sequence")
                        }
                        val esc = src[pos++]
                        when (esc) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > src.length) {
                                    throw IllegalArgumentException("Incomplete unicode escape at position $pos")
                                }
                                val hex = src.substring(pos, pos + 4)
                                pos += 4
                                sb.append(hex.toInt(16).toChar())
                            }
                            else -> throw IllegalArgumentException("Invalid escape '\\$esc'")
                        }
                    } else {
                        sb.append(ch)
                    }
                }
                throw IllegalArgumentException("Unterminated JSON string")
            }

            private fun parseLiteral(literal: String, value: Any?): Any? {
                if (!src.startsWith(literal, pos)) {
                    throw IllegalArgumentException("Expected '$literal' at position $pos")
                }
                pos += literal.length
                return value
            }

            private fun parseNumber(): Number {
                val start = pos
                if (pos < src.length && src[pos] == '-') pos++
                while (pos < src.length && src[pos].isDigit()) pos++
                var isFloat = false
                if (pos < src.length && src[pos] == '.') {
                    isFloat = true
                    pos++
                    while (pos < src.length && src[pos].isDigit()) pos++
                }
                if (pos < src.length && (src[pos] == 'e' || src[pos] == 'E')) {
                    isFloat = true
                    pos++
                    if (pos < src.length && (src[pos] == '+' || src[pos] == '-')) pos++
                    while (pos < src.length && src[pos].isDigit()) pos++
                }
                val token = src.substring(start, pos)
                if (token.isEmpty() || token == "-") {
                    throw IllegalArgumentException("Invalid number at position $start")
                }
                return if (isFloat) token.toDouble() else token.toLong()
            }

            private fun expect(expected: Char) {
                if (pos >= src.length || src[pos] != expected) {
                    throw IllegalArgumentException("Expected '$expected' at position $pos")
                }
                pos++
            }

            private fun skipWhitespace() {
                while (pos < src.length && src[pos].isWhitespace()) pos++
            }
        }
    }

    fun postState(
        state: String,
        transcript: String? = null,
        reply: String? = null,
        ttsEngine: String? = null
    ): Boolean {
        if (normalizedBaseUrl.isEmpty() || state.isBlank()) {
            return false
        }
        val fields = LinkedHashMap<String, String>()
        fields["state"] = state
        if (transcript != null) fields["transcript"] = transcript
        if (reply != null) fields["reply"] = reply
        if (ttsEngine != null) fields["tts_engine"] = ttsEngine
        val bodyBytes = encodeJsonObject(fields).toByteArray(StandardCharsets.UTF_8)
        val code = postJson("/api/voice/state", bodyBytes)
        return code in 200..299
    }

    fun postHeartbeat(
        nodeId: String,
        ambientRmsDbfs: Double,
        falseWakes: Int,
        lastPlaybackSec: Double
    ): Boolean {
        if (normalizedBaseUrl.isEmpty() || nodeId.isBlank()) {
            return false
        }
        val bodyBytes = encodeHeartbeatJson(
            nodeId = nodeId,
            ambientRmsDbfs = ambientRmsDbfs,
            falseWakes = falseWakes,
            lastPlaybackSec = lastPlaybackSec
        ).toByteArray(StandardCharsets.UTF_8)
        val code = postJson("/api/voice/heartbeat", bodyBytes)
        return code == HttpURLConnection.HTTP_OK
    }

    private fun postJson(path: String, bodyBytes: ByteArray): Int {
        var connection: HttpURLConnection? = null
        return try {
            val url = URI("$normalizedBaseUrl$path").toURL()
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = minOf(connectTimeoutMs, stateTimeoutMs)
                readTimeout = stateTimeoutMs
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "application/json")
                setFixedLengthStreamingMode(bodyBytes.size)
            }
            connection.outputStream.use { out ->
                out.write(bodyBytes)
            }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            stream?.use { drainStream(it) }
            code
        } catch (_: IOException) {
            -1
        } catch (_: IllegalArgumentException) {
            -1
        } finally {
            connection?.disconnect()
        }
    }

    fun interact(
        wavBytes: ByteArray,
        nodeId: String,
        timings: VoiceEdgeTimings = VoiceEdgeTimings(),
        listener: VoiceInteractListener,
        sessionId: String? = null
    ) {
        if (normalizedBaseUrl.isEmpty()) {
            listener.onError("invalid_config", "Voice hub URL is empty")
            return
        }
        if (!hasRiffHeader(wavBytes)) {
            listener.onError("invalid_audio", "Audio payload must be a RIFF WAV >= 44 bytes")
            return
        }

        val boundary = "----EmberVoice${UUID.randomUUID().toString().replace("-", "")}"
        val multipartBody = buildMultipartBody(boundary, wavBytes, nodeId, timings, sessionId)

        var connection: HttpURLConnection? = null
        try {
            val url = URI("$normalizedBaseUrl/api/voice/interact").toURL()
            connection = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                connectTimeout = connectTimeoutMs
                readTimeout = readTimeoutMs
                setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
                setRequestProperty("Accept", "text/event-stream")
                setFixedLengthStreamingMode(multipartBody.size)
            }
            connection.outputStream.use { out ->
                out.write(multipartBody)
            }

            val code = connection.responseCode
            if (code != HttpURLConnection.HTTP_OK) {
                val errBody = connection.errorStream?.use { readBoundedUtf8(it) }.orEmpty()
                val errMessage = extractErrorMessage(errBody) ?: "HTTP $code"
                listener.onError("http_error", errMessage)
                return
            }

            BufferedReader(InputStreamReader(connection.inputStream, StandardCharsets.UTF_8)).use { reader ->
                parseSseStream(reader, listener)
            }
        } catch (e: IOException) {
            listener.onError("network_error", e.message ?: "Voice hub interaction failed")
        } catch (e: IllegalArgumentException) {
            listener.onError("invalid_config", e.message ?: "Invalid voice hub URL")
        } finally {
            connection?.disconnect()
        }
    }

    private fun buildMultipartBody(
        boundary: String,
        wavBytes: ByteArray,
        nodeId: String,
        timings: VoiceEdgeTimings,
        sessionId: String?
    ): ByteArray {
        val out = ByteArrayOutputStream(wavBytes.size + 512)
        writeFormField(out, boundary, "node_id", nodeId)
        if (!sessionId.isNullOrBlank()) {
            writeFormField(out, boundary, "session_id", sessionId.trim())
        }
        if (timings.wakeEvalMs > 0L) {
            writeFormField(out, boundary, "wake_eval_ms", timings.wakeEvalMs.toString())
        }
        if (timings.speechDurationMs > 0L) {
            writeFormField(out, boundary, "speech_duration_ms", timings.speechDurationMs.toString())
        }
        if (timings.silenceDurationMs > 0L) {
            writeFormField(out, boundary, "silence_duration_ms", timings.silenceDurationMs.toString())
        }
        writeFileField(out, boundary, "audio", "utterance.wav", "audio/wav", wavBytes)
        out.write("--$boundary--\r\n".toByteArray(StandardCharsets.UTF_8))
        return out.toByteArray()
    }

    private fun writeFormField(out: OutputStream, boundary: String, name: String, value: String) {
        val header = buildString {
            append("--").append(boundary).append("\r\n")
            append("Content-Disposition: form-data; name=\"").append(name).append("\"\r\n")
            append("Content-Type: text/plain; charset=utf-8\r\n")
            append("\r\n")
            append(value)
            append("\r\n")
        }
        out.write(header.toByteArray(StandardCharsets.UTF_8))
    }

    private fun writeFileField(
        out: OutputStream,
        boundary: String,
        fieldName: String,
        fileName: String,
        contentType: String,
        bytes: ByteArray
    ) {
        val header = buildString {
            append("--").append(boundary).append("\r\n")
            append("Content-Disposition: form-data; name=\"").append(fieldName)
            append("\"; filename=\"").append(fileName).append("\"\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            append("\r\n")
        }
        out.write(header.toByteArray(StandardCharsets.UTF_8))
        out.write(bytes)
        out.write("\r\n".toByteArray(StandardCharsets.UTF_8))
    }

    private fun parseSseStream(reader: BufferedReader, listener: VoiceInteractListener) {
        var currentEvent: String? = null
        val dataLines = ArrayList<String>()

        while (true) {
            val line = reader.readLine() ?: break
            if (line.isEmpty()) {
                if (dataLines.isNotEmpty()) {
                    dispatchSseEvent(currentEvent ?: "message", dataLines.joinToString("\n"), listener)
                    dataLines.clear()
                }
                currentEvent = null
                continue
            }
            if (line.startsWith(":")) {
                continue
            }
            when {
                line.startsWith("event:") -> {
                    currentEvent = line.substring("event:".length).trimStart(' ').trimEnd()
                }
                line.startsWith("data:") -> {
                    val rawData = line.substring("data:".length)
                    dataLines.add(if (rawData.startsWith(" ")) rawData.substring(1) else rawData)
                }
            }
        }
        if (dataLines.isNotEmpty()) {
            dispatchSseEvent(currentEvent ?: "message", dataLines.joinToString("\n"), listener)
        }
    }

    private fun dispatchSseEvent(event: String, rawData: String, listener: VoiceInteractListener) {
        val payload = try {
            parseJsonObject(rawData)
        } catch (e: IllegalArgumentException) {
            listener.onError("protocol_error", "Malformed JSON for SSE event '$event': ${e.message}")
            return
        }

        when (event) {
            "state" -> {
                val state = payload["state"] as? String ?: return
                listener.onState(state)
            }
            "transcript" -> {
                val transcript = payload["transcript"] as? String ?: ""
                val speaker = (payload["speaker"] as? String)?.ifEmpty { null }
                listener.onTranscript(transcript, speaker)
            }
            "status" -> {
                val status = payload["status"] as? String ?: return
                listener.onStatus(status)
            }
            "reply" -> {
                val reply = payload["reply"] as? String ?: ""
                val ttsEngine = (payload["tts_engine"] as? String)?.ifEmpty { null }
                listener.onReply(reply, ttsEngine)
            }
            "audio_chunk" -> {
                val chunkIndex = (payload["chunk_index"] as? Number)?.toInt() ?: 0
                val format = payload["format"] as? String ?: "pcm"
                val sampleRate = (payload["sample_rate"] as? Number)?.toInt() ?: 24_000
                val channels = (payload["channels"] as? Number)?.toInt() ?: 1
                val isFinal = payload["is_final"] as? Boolean ?: false
                val dataB64 = payload["data"] as? String ?: ""
                val pcmBytes = if (dataB64.isEmpty()) {
                    ByteArray(0)
                } else {
                    try {
                        Base64.getDecoder().decode(dataB64)
                    } catch (_: IllegalArgumentException) {
                        listener.onError("protocol_error", "Invalid base64 data in audio_chunk $chunkIndex")
                        return
                    }
                }
                listener.onAudioChunk(
                    VoiceAudioChunk(
                        chunkIndex = chunkIndex,
                        format = format,
                        sampleRate = sampleRate,
                        channels = channels,
                        isFinal = isFinal,
                        pcmBytes = pcmBytes
                    )
                )
            }
            "error" -> {
                val errorType = payload["error"] as? String ?: "voice_error"
                val message = payload["message"] as? String ?: errorType
                listener.onError(errorType, message)
            }
            "done" -> {
                val durationMs = (payload["duration_ms"] as? Number)?.toLong() ?: 0L
                listener.onDone(durationMs)
            }
        }
    }

    private fun extractErrorMessage(body: String): String? {
        if (body.isBlank()) return null
        return try {
            val parsed = parseJsonObject(body)
            (parsed["error"] as? String) ?: (parsed["message"] as? String) ?: body.trim()
        } catch (_: IllegalArgumentException) {
            body.trim()
        }
    }

    private fun drainStream(input: InputStream) {
        val buf = ByteArray(1024)
        while (input.read(buf) != -1) {
            // discard
        }
    }

    private fun readBoundedUtf8(input: InputStream): String {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(512)
        while (out.size() < MAX_ERROR_BODY_BYTES) {
            val remaining = MAX_ERROR_BODY_BYTES - out.size()
            val n = input.read(buf, 0, minOf(buf.size, remaining))
            if (n == -1) break
            out.write(buf, 0, n)
        }
        return out.toString(StandardCharsets.UTF_8.name())
    }
}
