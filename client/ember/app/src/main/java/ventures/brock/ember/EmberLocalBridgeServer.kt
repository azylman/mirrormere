package ventures.brock.ember

import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Version payload returned by GET /ember-bridge/version.
 */
data class EmberBridgeVersion(
    val versionCode: Long,
    val versionName: String
)

/**
 * Pure-JDK loopback HTTP/1.1 bridge server for Chrome Trusted Web Activity (TWA) mode.
 *
 * Binds strictly to 127.0.0.1 (port 8766 by default; configurable for JVM tests with 0 for
 * an ephemeral port). Validates request Origin headers via [MainActivity.isBridgeOriginAllowed]
 * and attaches CORS plus Private Network Access headers on responses and OPTIONS preflights.
 *
 * Uses only java.net sockets and [VoiceHubClient.parseJsonObject] so JVM unit tests run
 * directly without Android framework stubs or org.json.
 */
class EmberLocalBridgeServer(
    private val handler: Handler,
    private val startUrlProvider: () -> String,
    private val extraOriginsProvider: () -> String? = { null },
    private val requestedPort: Int = DEFAULT_PORT,
    private val logger: (String) -> Unit = {}
) {

    interface Handler {
        fun getVersion(): EmberBridgeVersion
        fun setDisplayPolicy(policyJson: String): Boolean
        fun installOta(apkUrl: String): Boolean
        fun setBrightness(brightness: Float): Boolean
        fun wake()
        fun sleep()
    }

    private data class HttpRequest(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
        val body: String
    )

    companion object {
        const val BIND_HOST = "127.0.0.1"
        const val DEFAULT_PORT = 8766
        const val PATH_VERSION = "/ember-bridge/version"
        const val PATH_DISPLAY_POLICY = "/ember-bridge/display-policy"
        const val PATH_INSTALL_OTA = "/ember-bridge/install-ota"
        const val PATH_BRIGHTNESS = "/ember-bridge/brightness"
        const val PATH_WAKE = "/ember-bridge/wake"
        const val PATH_SLEEP = "/ember-bridge/sleep"

        const val HEADER_ALLOW_ORIGIN = "Access-Control-Allow-Origin"
        const val HEADER_ALLOW_METHODS = "Access-Control-Allow-Methods"
        const val HEADER_ALLOW_HEADERS = "Access-Control-Allow-Headers"
        const val HEADER_ALLOW_PRIVATE_NETWORK = "Access-Control-Allow-Private-Network"

        const val ALLOW_METHODS_VALUE = "GET, POST, OPTIONS"
        const val ALLOW_HEADERS_VALUE = "Content-Type, Accept"

        private const val BACKLOG = 16
        private const val WORKER_THREADS = 4
        private const val SOCKET_TIMEOUT_MS = 5_000
        private const val MAX_REQUEST_LINE_BYTES = 4_096
        private const val MAX_HEADER_LINE_BYTES = 4_096
        private const val MAX_HEADER_COUNT = 64
        private const val MAX_BODY_BYTES = 64 * 1024

        private val KNOWN_PATHS = setOf(
            PATH_VERSION,
            PATH_DISPLAY_POLICY,
            PATH_INSTALL_OTA,
            PATH_BRIGHTNESS,
            PATH_WAKE,
            PATH_SLEEP
        )

        internal fun escapeJson(value: String): String {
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
                        sb.append(String.format(Locale.US, "\\u%04x", ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
            return sb.toString()
        }

        internal fun parseApkUrlPayload(rawJson: String): String? {
            val obj = try {
                VoiceHubClient.parseJsonObject(rawJson)
            } catch (_: IllegalArgumentException) {
                return null
            }
            val url = (obj["apk_url"] as? String)?.trim()
            return url?.takeIf { it.isNotEmpty() }
        }

        internal fun parseBrightnessPayload(rawJson: String): Float? {
            val obj = try {
                VoiceHubClient.parseJsonObject(rawJson)
            } catch (_: IllegalArgumentException) {
                return null
            }
            val raw = obj["brightness"] as? Number ?: return null
            val asDouble = raw.toDouble()
            if (!asDouble.isFinite()) return null
            val asFloat = asDouble.toFloat()
            return if (asFloat.isFinite()) asFloat else null
        }

        private fun statusReason(code: Int): String {
            return when (code) {
                200 -> "OK"
                202 -> "Accepted"
                204 -> "No Content"
                400 -> "Bad Request"
                403 -> "Forbidden"
                404 -> "Not Found"
                405 -> "Method Not Allowed"
                411 -> "Length Required"
                413 -> "Payload Too Large"
                500 -> "Internal Server Error"
                else -> "Status"
            }
        }
    }

    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var workerPool: ExecutorService? = null

    val isRunning: Boolean
        get() = running.get()

    val boundPort: Int
        @Synchronized get() = serverSocket?.localPort ?: -1

    val boundAddress: InetAddress?
        @Synchronized get() = serverSocket?.inetAddress

    @Synchronized
    fun start(): Int {
        if (running.get()) {
            return boundPort
        }
        val socket = ServerSocket()
        socket.reuseAddress = true
        socket.bind(InetSocketAddress(InetAddress.getByName(BIND_HOST), requestedPort), BACKLOG)

        val pool = Executors.newFixedThreadPool(WORKER_THREADS) { runnable ->
            Thread(runnable, "ember-bridge-worker").apply {
                isDaemon = true
            }
        }

        serverSocket = socket
        workerPool = pool
        running.set(true)

        val acceptor = Thread({ acceptLoop(socket, pool) }, "ember-bridge-accept").apply {
            isDaemon = true
        }
        acceptThread = acceptor
        acceptor.start()
        val port = socket.localPort
        logger("EmberLocalBridgeServer listening on http://$BIND_HOST:$port")
        return port
    }

    @Synchronized
    fun stop() {
        if (!running.getAndSet(false) && serverSocket == null) {
            return
        }
        try {
            serverSocket?.close()
        } catch (_: IOException) {
            // Ignore close errors during shutdown.
        }
        serverSocket = null
        workerPool?.shutdownNow()
        workerPool = null
        acceptThread = null
        logger("EmberLocalBridgeServer stopped")
    }

    private fun acceptLoop(socket: ServerSocket, pool: ExecutorService) {
        while (running.get() && !socket.isClosed) {
            val client = try {
                socket.accept()
            } catch (_: SocketException) {
                break
            } catch (e: IOException) {
                if (running.get()) {
                    logger("EmberLocalBridgeServer accept error: ${e.message}")
                }
                continue
            }
            try {
                pool.execute { handleClient(client) }
            } catch (_: RuntimeException) {
                closeQuietly(client)
            }
        }
    }

    private fun handleClient(client: Socket) {
        client.use { socket ->
            try {
                socket.soTimeout = SOCKET_TIMEOUT_MS
                val input = BufferedInputStream(socket.getInputStream())
                val output = socket.getOutputStream()

                val request = try {
                    readRequest(input)
                } catch (_: PayloadTooLargeException) {
                    writeResponse(
                        output = output,
                        statusCode = 413,
                        allowedOrigin = null,
                        jsonBody = """{"ok":false,"error":"payload_too_large"}"""
                    )
                    return
                } catch (_: LengthRequiredException) {
                    writeResponse(
                        output = output,
                        statusCode = 411,
                        allowedOrigin = null,
                        jsonBody = """{"ok":false,"error":"length_required"}"""
                    )
                    return
                } catch (_: BadRequestException) {
                    writeResponse(
                        output = output,
                        statusCode = 400,
                        allowedOrigin = null,
                        jsonBody = """{"ok":false,"error":"bad_request"}"""
                    )
                    return
                } ?: return

                dispatchRequest(request, output)
            } catch (_: SocketTimeoutException) {
                // Client timed out; connection closes cleanly via use{}.
            } catch (e: Exception) {
                logger("EmberLocalBridgeServer request error: ${e.message}")
                try {
                    writeResponse(
                        output = socket.getOutputStream(),
                        statusCode = 500,
                        allowedOrigin = null,
                        jsonBody = """{"ok":false,"error":"internal_error"}"""
                    )
                } catch (_: IOException) {
                    // Ignore write errors on broken sockets.
                }
            }
        }
    }

    private fun dispatchRequest(request: HttpRequest, output: OutputStream) {
        val rawOrigin = request.headers["origin"]?.trim()?.takeIf { it.isNotEmpty() }
        val validatedOrigin: String? = if (rawOrigin != null) {
            if (rawOrigin.contains('\r') || rawOrigin.contains('\n')) {
                null
            } else {
                val allowed = MainActivity.isBridgeOriginAllowed(
                    rawOrigin,
                    startUrlProvider(),
                    extraOriginsProvider()
                )
                if (allowed) MainActivity.extractOrigin(rawOrigin) else null
            }
        } else {
            null
        }

        if (rawOrigin != null) {
            if (validatedOrigin == null) {
                writeResponse(
                    output = output,
                    statusCode = 403,
                    allowedOrigin = null,
                    jsonBody = """{"ok":false,"error":"forbidden_origin"}"""
                )
                return
            }
        } else {
            // Allow Origin-less localhost curl health checks on GET /ember-bridge/version only.
            val isHealthCheck = request.method == "GET" && request.path == PATH_VERSION
            if (!isHealthCheck) {
                writeResponse(
                    output = output,
                    statusCode = 403,
                    allowedOrigin = null,
                    jsonBody = """{"ok":false,"error":"missing_origin"}"""
                )
                return
            }
        }

        if (request.method == "OPTIONS") {
            if (request.path !in KNOWN_PATHS) {
                writeResponse(
                    output = output,
                    statusCode = 404,
                    allowedOrigin = validatedOrigin,
                    jsonBody = """{"ok":false,"error":"not_found"}"""
                )
                return
            }
            writeResponse(
                output = output,
                statusCode = 204,
                allowedOrigin = validatedOrigin,
                jsonBody = null
            )
            return
        }

        when (request.path) {
            PATH_VERSION -> {
                if (request.method != "GET") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                val version = handler.getVersion()
                val body = """{"version_code":${version.versionCode},"version_name":"${escapeJson(version.versionName)}"}"""
                writeResponse(output, 200, validatedOrigin, body)
            }

            PATH_DISPLAY_POLICY -> {
                if (request.method != "POST") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                if (request.body.isBlank()) {
                    writeResponse(output, 400, validatedOrigin, """{"ok":false,"error":"empty_body"}""")
                    return
                }
                val accepted = handler.setDisplayPolicy(request.body)
                if (accepted) {
                    writeResponse(output, 200, validatedOrigin, """{"ok":true}""")
                } else {
                    writeResponse(output, 400, validatedOrigin, """{"ok":false,"error":"invalid_display_policy"}""")
                }
            }

            PATH_INSTALL_OTA -> {
                if (request.method != "POST") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                val apkUrl = parseApkUrlPayload(request.body)
                if (apkUrl == null) {
                    writeResponse(output, 400, validatedOrigin, """{"ok":false,"error":"invalid_apk_url"}""")
                    return
                }
                val accepted = handler.installOta(apkUrl)
                if (accepted) {
                    writeResponse(output, 202, validatedOrigin, """{"ok":true}""")
                } else {
                    writeResponse(output, 403, validatedOrigin, """{"ok":false,"error":"ota_url_disallowed"}""")
                }
            }

            PATH_BRIGHTNESS -> {
                if (request.method != "POST") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                val brightness = parseBrightnessPayload(request.body)
                if (brightness == null) {
                    writeResponse(output, 400, validatedOrigin, """{"ok":false,"error":"invalid_brightness"}""")
                    return
                }
                val accepted = handler.setBrightness(brightness)
                if (accepted) {
                    writeResponse(output, 200, validatedOrigin, """{"ok":true}""")
                } else {
                    writeResponse(output, 403, validatedOrigin, """{"ok":false,"error":"write_settings_not_granted"}""")
                }
            }

            PATH_WAKE -> {
                if (request.method != "POST") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                handler.wake()
                writeResponse(output, 200, validatedOrigin, """{"ok":true}""")
            }

            PATH_SLEEP -> {
                if (request.method != "POST") {
                    writeMethodNotAllowed(output, validatedOrigin)
                    return
                }
                handler.sleep()
                writeResponse(output, 200, validatedOrigin, """{"ok":true}""")
            }

            else -> {
                writeResponse(output, 404, validatedOrigin, """{"ok":false,"error":"not_found"}""")
            }
        }
    }

    private fun writeMethodNotAllowed(output: OutputStream, allowedOrigin: String?) {
        writeResponse(output, 405, allowedOrigin, """{"ok":false,"error":"method_not_allowed"}""")
    }

    private fun writeResponse(
        output: OutputStream,
        statusCode: Int,
        allowedOrigin: String?,
        jsonBody: String?
    ) {
        val bodyBytes = jsonBody?.toByteArray(StandardCharsets.UTF_8) ?: ByteArray(0)
        val headerBuilder = StringBuilder(256)
        headerBuilder.append("HTTP/1.1 ").append(statusCode).append(' ').append(statusReason(statusCode)).append("\r\n")
        if (allowedOrigin != null) {
            headerBuilder.append(HEADER_ALLOW_ORIGIN).append(": ").append(allowedOrigin).append("\r\n")
        }
        headerBuilder.append(HEADER_ALLOW_METHODS).append(": ").append(ALLOW_METHODS_VALUE).append("\r\n")
        headerBuilder.append(HEADER_ALLOW_HEADERS).append(": ").append(ALLOW_HEADERS_VALUE).append("\r\n")
        headerBuilder.append(HEADER_ALLOW_PRIVATE_NETWORK).append(": true\r\n")
        headerBuilder.append("Vary: Origin\r\n")
        if (jsonBody != null) {
            headerBuilder.append("Content-Type: application/json; charset=utf-8\r\n")
        }
        headerBuilder.append("Content-Length: ").append(bodyBytes.size).append("\r\n")
        headerBuilder.append("Connection: close\r\n")
        headerBuilder.append("\r\n")

        output.write(headerBuilder.toString().toByteArray(StandardCharsets.ISO_8859_1))
        if (bodyBytes.isNotEmpty()) {
            output.write(bodyBytes)
        }
        output.flush()
    }

    private fun readRequest(input: InputStream): HttpRequest? {
        val requestLine = readLineBounded(input, MAX_REQUEST_LINE_BYTES) ?: return null
        if (requestLine.isEmpty()) {
            return null
        }
        val parts = requestLine.split(' ')
        if (parts.size != 3) {
            throw BadRequestException()
        }
        val method = parts[0].uppercase(Locale.US)
        val rawTarget = parts[1]
        val version = parts[2]
        if (method.isEmpty() || !rawTarget.startsWith("/") || !version.startsWith("HTTP/")) {
            throw BadRequestException()
        }
        val path = rawTarget.substringBefore('?').substringBefore('#')

        val headers = LinkedHashMap<String, String>()
        var headerCount = 0
        while (true) {
            val line = readLineBounded(input, MAX_HEADER_LINE_BYTES) ?: break
            if (line.isEmpty()) {
                break
            }
            headerCount += 1
            if (headerCount > MAX_HEADER_COUNT) {
                throw BadRequestException()
            }
            val colon = line.indexOf(':')
            if (colon <= 0) {
                throw BadRequestException()
            }
            val name = line.substring(0, colon).trim().lowercase(Locale.US)
            val value = line.substring(colon + 1).trim()
            headers[name] = value
        }

        val transferEncoding = headers["transfer-encoding"]?.lowercase(Locale.US)
        if (!transferEncoding.isNullOrEmpty() && transferEncoding != "identity") {
            throw LengthRequiredException()
        }

        val contentLengthHeader = headers["content-length"]
        val contentLength = if (contentLengthHeader != null) {
            val parsed = contentLengthHeader.toIntOrNull() ?: throw BadRequestException()
            if (parsed < 0) {
                throw BadRequestException()
            }
            if (parsed > MAX_BODY_BYTES) {
                throw PayloadTooLargeException()
            }
            parsed
        } else {
            0
        }

        val bodyBytes = if (contentLength > 0) {
            readExactBytes(input, contentLength)
        } else {
            ByteArray(0)
        }

        return HttpRequest(
            method = method,
            path = path,
            headers = headers,
            body = String(bodyBytes, StandardCharsets.UTF_8)
        )
    }

    private fun readLineBounded(input: InputStream, maxBytes: Int): String? {
        val buf = ByteArrayOutputStream(128)
        var sawAny = false
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (!sawAny) null else String(buf.toByteArray(), StandardCharsets.ISO_8859_1)
            }
            sawAny = true
            if (b == '\n'.code) {
                val bytes = buf.toByteArray()
                val end = if (bytes.isNotEmpty() && bytes[bytes.size - 1] == '\r'.code.toByte()) {
                    bytes.size - 1
                } else {
                    bytes.size
                }
                return String(bytes, 0, end, StandardCharsets.ISO_8859_1)
            }
            if (buf.size() >= maxBytes) {
                throw BadRequestException()
            }
            buf.write(b)
        }
    }

    private fun readExactBytes(input: InputStream, count: Int): ByteArray {
        val out = ByteArray(count)
        var offset = 0
        while (offset < count) {
            val read = input.read(out, offset, count - offset)
            if (read == -1) {
                throw BadRequestException()
            }
            offset += read
        }
        return out
    }

    private fun closeQuietly(socket: Socket) {
        try {
            socket.close()
        } catch (_: IOException) {
            // Ignore close errors.
        }
    }

    private class BadRequestException : RuntimeException()
    private class LengthRequiredException : RuntimeException()
    private class PayloadTooLargeException : RuntimeException()
}
