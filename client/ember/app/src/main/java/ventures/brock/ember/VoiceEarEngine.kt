package ventures.brock.ember

import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.SystemClock
import android.util.Log
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sqrt

enum class VoiceTurnState {
    IDLE,
    LISTENING,
    PROCESSING,
    COOLDOWN
}

data class CapturedUtterance(
    val samples: ShortArray,
    val speechDurationMs: Long,
    val silenceDurationMs: Long,
    val timedOut: Boolean
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is CapturedUtterance) return false
        return samples.contentEquals(other.samples) &&
            speechDurationMs == other.speechDurationMs &&
            silenceDurationMs == other.silenceDurationMs &&
            timedOut == other.timedOut
    }

    override fun hashCode(): Int {
        var result = samples.contentHashCode()
        result = 31 * result + speechDurationMs.hashCode()
        result = 31 * result + silenceDurationMs.hashCode()
        result = 31 * result + timedOut.hashCode()
        return result
    }
}

sealed class VoiceFrameAction {
    object None : VoiceFrameAction()
    data class WakeDetected(val keyword: String) : VoiceFrameAction()
    data class UtteranceComplete(val utterance: CapturedUtterance) : VoiceFrameAction()
    object WakeAborted : VoiceFrameAction()
    object CooldownEnded : VoiceFrameAction()
}

/**
 * Pure-Kotlin utterance framing and wake/cooldown state machine.
 *
 * Manages:
 * - Bounded pre-roll ring buffer so leading phonemes are preserved on wake.
 * - Silero VAD trailing-silence cutoff (default 400 ms).
 * - False-wake abort when no speech occurs within 3000 ms.
 * - Maximum recording cap (default 10000 ms).
 * - Post-playback refractory cooldown (default 2500 ms).
 */
class VoiceTurnStateMachine(
    val sampleRate: Int = DEFAULT_SAMPLE_RATE,
    val preRollFrames: Int = DEFAULT_PRE_ROLL_FRAMES,
    val silenceCutoffMs: Long = DEFAULT_SILENCE_CUTOFF_MS,
    val maxRecordMs: Long = DEFAULT_MAX_RECORD_MS,
    val falseWakeAbortMs: Long = DEFAULT_FALSE_WAKE_ABORT_MS,
    val cooldownMs: Long = DEFAULT_COOLDOWN_MS,
    val falseWakeCooldownMs: Long = DEFAULT_FALSE_WAKE_COOLDOWN_MS
) {
    companion object {
        const val DEFAULT_SAMPLE_RATE = 16_000
        const val DEFAULT_FRAME_SAMPLES = 1_280 // 80 ms @ 16 kHz
        const val DEFAULT_PRE_ROLL_FRAMES = 12 // ~960 ms @ 80 ms/frame
        const val DEFAULT_SILENCE_CUTOFF_MS = 400L
        const val DEFAULT_MAX_RECORD_MS = 10_000L
        const val DEFAULT_FALSE_WAKE_ABORT_MS = 3_000L
        const val DEFAULT_COOLDOWN_MS = 2_500L
        const val DEFAULT_FALSE_WAKE_COOLDOWN_MS = 1_000L

        fun pcm16ToFloat32(samples: ShortArray): FloatArray {
            val out = FloatArray(samples.size)
            for (i in samples.indices) {
                out[i] = samples[i].toFloat() / 32_768.0f
            }
            return out
        }

        fun computeRmsDbfs(samples: ShortArray): Double {
            var sumSq = 0.0
            for (sample in samples) {
                val value = sample.toDouble()
                sumSq += value * value
            }
            val rms = sqrt(sumSq / samples.size.toDouble())
            return if (rms > 0.0) {
                20.0 * log10(rms / 32_768.0)
            } else {
                -100.0
            }
        }

        internal fun concatFrames(frames: List<ShortArray>): ShortArray {
            var total = 0
            for (frame in frames) {
                total += frame.size
            }
            val result = ShortArray(total)
            var offset = 0
            for (frame in frames) {
                frame.copyInto(result, destinationOffset = offset)
                offset += frame.size
            }
            return result
        }
    }

    var state: VoiceTurnState = VoiceTurnState.IDLE
        private set

    private val preRoll: ArrayDeque<ShortArray> = ArrayDeque()
    private val utteranceFrames: ArrayList<ShortArray> = ArrayList()
    private var preRollSampleCount: Int = 0
    private var recordStartMs: Long = 0L
    private var silenceStartMs: Long? = null
    private var hasSpoken: Boolean = false
    private var cooldownUntilMs: Long = 0L

    fun shouldEvaluateWakeWord(): Boolean = state == VoiceTurnState.IDLE

    fun shouldEvaluateVad(): Boolean = state == VoiceTurnState.LISTENING

    fun onAudioFrame(
        frame: ShortArray,
        isSpeech: Boolean,
        detectedKeyword: String?,
        nowMs: Long
    ): VoiceFrameAction {
        return when (state) {
            VoiceTurnState.COOLDOWN -> {
                if (nowMs >= cooldownUntilMs) {
                    preRoll.clear()
                    state = VoiceTurnState.IDLE
                    VoiceFrameAction.CooldownEnded
                } else {
                    VoiceFrameAction.None
                }
            }

            VoiceTurnState.PROCESSING -> VoiceFrameAction.None

            VoiceTurnState.IDLE -> {
                appendPreRoll(frame)
                val keyword = detectedKeyword?.trim()
                if (!keyword.isNullOrEmpty()) {
                    utteranceFrames.clear()
                    var preSamples = 0
                    for (buffered in preRoll) {
                        utteranceFrames.add(buffered)
                        preSamples += buffered.size
                    }
                    preRollSampleCount = preSamples
                    preRoll.clear()
                    recordStartMs = nowMs
                    silenceStartMs = null
                    hasSpoken = false
                    state = VoiceTurnState.LISTENING
                    VoiceFrameAction.WakeDetected(keyword)
                } else {
                    VoiceFrameAction.None
                }
            }

            VoiceTurnState.LISTENING -> {
                if (frame.isNotEmpty()) {
                    utteranceFrames.add(frame.copyOf())
                }
                val elapsedMs = (nowMs - recordStartMs).coerceAtLeast(0L)
                if (isSpeech) {
                    hasSpoken = true
                    silenceStartMs = null
                } else if (silenceStartMs == null) {
                    silenceStartMs = nowMs
                }

                val silenceMs = silenceStartMs?.let { (nowMs - it).coerceAtLeast(0L) } ?: 0L

                if (!hasSpoken && elapsedMs >= falseWakeAbortMs) {
                    utteranceFrames.clear()
                    preRoll.clear()
                    preRollSampleCount = 0
                    silenceStartMs = null
                    hasSpoken = false
                    state = VoiceTurnState.COOLDOWN
                    cooldownUntilMs = nowMs + falseWakeCooldownMs
                    return VoiceFrameAction.WakeAborted
                }

                val trailingSilenceReached = hasSpoken && silenceMs >= silenceCutoffMs
                val maxDurationReached = elapsedMs >= maxRecordMs
                if (trailingSilenceReached || maxDurationReached) {
                    val combined = concatFrames(utteranceFrames)
                    val preRollDurationMs = if (sampleRate > 0) {
                        (preRollSampleCount.toLong() * 1000L) / sampleRate.toLong()
                    } else {
                        0L
                    }
                    val totalDurationMs = elapsedMs + preRollDurationMs
                    val speechDurationMs = (totalDurationMs - silenceMs).coerceAtLeast(0L)
                    val timedOut = maxDurationReached && !trailingSilenceReached

                    utteranceFrames.clear()
                    preRoll.clear()
                    preRollSampleCount = 0
                    silenceStartMs = null
                    hasSpoken = false
                    state = VoiceTurnState.PROCESSING

                    VoiceFrameAction.UtteranceComplete(
                        CapturedUtterance(
                            samples = combined,
                            speechDurationMs = speechDurationMs,
                            silenceDurationMs = silenceMs,
                            timedOut = timedOut
                        )
                    )
                } else {
                    VoiceFrameAction.None
                }
            }
        }
    }

    fun finishProcessing(nowMs: Long) {
        utteranceFrames.clear()
        preRoll.clear()
        preRollSampleCount = 0
        silenceStartMs = null
        hasSpoken = false
        state = VoiceTurnState.COOLDOWN
        cooldownUntilMs = nowMs + cooldownMs
    }

    fun reset() {
        utteranceFrames.clear()
        preRoll.clear()
        preRollSampleCount = 0
        recordStartMs = 0L
        silenceStartMs = null
        hasSpoken = false
        cooldownUntilMs = 0L
        state = VoiceTurnState.IDLE
    }

    internal fun preRollCount(): Int = preRoll.size

    internal fun recentPreRollFrames(maxFrames: Int): List<ShortArray> {
        if (maxFrames <= 0 || preRoll.isEmpty()) return emptyList()
        val count = minOf(maxFrames, preRoll.size)
        val startIndex = preRoll.size - count
        val result = ArrayList<ShortArray>(count)
        var index = 0
        for (buffered in preRoll) {
            if (index >= startIndex) {
                result.add(buffered.copyOf())
            }
            index += 1
        }
        return result
    }

    private fun appendPreRoll(frame: ShortArray) {
        if (preRollFrames <= 0 || frame.isEmpty()) return
        preRoll.addLast(frame.copyOf())
        while (preRoll.size > preRollFrames) {
            preRoll.removeFirst()
        }
    }
}

/**
 * Pure-Kotlin RMS energy gate for Sherpa-ONNX KWS evaluation during IDLE.
 *
 * Skips KWS decoding during quiet intervals, opens with pre-roll replay when
 * ambient energy crosses [thresholdRmsDbfs], holds open for [hangoverMs] across
 * brief inter-word dips, and signals a stream reset when the hangover expires.
 */
class KwsSpeechGate(
    val thresholdRmsDbfs: Double = DEFAULT_KWS_GATE_RMS_DBFS,
    val hangoverMs: Long = DEFAULT_KWS_GATE_HANGOVER_MS
) {
    enum class GateDecision {
        SKIP,
        OPEN_WITH_PREROLL,
        ACTIVE,
        CLOSE_AND_RESET
    }

    companion object {
        const val DEFAULT_KWS_GATE_RMS_DBFS = -52.0
        const val DEFAULT_KWS_GATE_HANGOVER_MS = 1_500L
        const val DEFAULT_KWS_PREROLL_REPLAY_FRAMES = 4
    }

    private var open: Boolean = false
    private var hangoverUntilMs: Long = 0L

    fun evaluate(rmsDbfs: Double, nowMs: Long): GateDecision {
        if (rmsDbfs >= thresholdRmsDbfs) {
            val wasClosed = !open
            open = true
            hangoverUntilMs = nowMs + hangoverMs
            return if (wasClosed) GateDecision.OPEN_WITH_PREROLL else GateDecision.ACTIVE
        }
        if (!open) {
            return GateDecision.SKIP
        }
        if (nowMs >= hangoverUntilMs) {
            open = false
            hangoverUntilMs = 0L
            return GateDecision.CLOSE_AND_RESET
        }
        return GateDecision.ACTIVE
    }

    fun reset() {
        open = false
        hangoverUntilMs = 0L
    }
}

/**
 * Pure-Kotlin one-shot PCM16 capture buffer for ADB-triggered debug WAV dumps.
 *
 * Accumulates incoming frames until `targetSamples` is reached, returns the
 * exact concatenated sample array truncated to `targetSamples`, and resets itself.
 */
class DebugAudioCaptureBuffer {
    private val frames: ArrayList<ShortArray> = ArrayList()
    private var targetSamples: Int = 0
    private var capturedSamples: Int = 0
    private var active: Boolean = false

    fun start(targetSamples: Int) {
        reset()
        if (targetSamples <= 0) {
            return
        }
        this.targetSamples = targetSamples
        this.active = true
    }

    fun isActive(): Boolean = active

    fun append(frame: ShortArray): ShortArray? {
        if (!active || frame.isEmpty()) {
            return null
        }
        val remaining = targetSamples - capturedSamples
        if (remaining <= 0) {
            return assembleAndReset()
        }
        val toCopy = minOf(frame.size, remaining)
        frames.add(frame.copyOf(toCopy))
        capturedSamples += toCopy
        if (capturedSamples >= targetSamples) {
            return assembleAndReset()
        }
        return null
    }

    fun reset() {
        frames.clear()
        targetSamples = 0
        capturedSamples = 0
        active = false
    }

    private fun assembleAndReset(): ShortArray {
        val result = ShortArray(capturedSamples)
        var offset = 0
        for (frame in frames) {
            frame.copyInto(result, destinationOffset = offset)
            offset += frame.size
        }
        reset()
        return result
    }
}

/**
 * On-device Sherpa-ONNX KWS + Silero VAD ear runtime for EMBER.
 *
 * Captures 16 kHz mono PCM16 audio on a dedicated background thread using
 * VOICE_RECOGNITION (falling back to VOICE_COMMUNICATION) with optional
 * AcousticEchoCanceler, spots wake words with single-thread INT8 Zipformer KWS,
 * frames utterances with single-thread Silero VAD, relays audio/state/heartbeats
 * to mirrormere-core via VoiceHubClient, and plays streamed TTS replies through
 * VoiceAudioPlayer.
 */
class VoiceEarEngine(
    private val context: Context,
    private val voiceConfig: VoiceConfig,
    private val onWakeWordDetected: (String) -> Unit
) {
    companion object {
        private const val TAG = "VoiceEarEngine"
        private const val SHERPA_ASSET_DIR = "sherpa"
        private const val MODEL_ENCODER = "encoder.int8.onnx"
        private const val MODEL_DECODER = "decoder.int8.onnx"
        private const val MODEL_JOINER = "joiner.int8.onnx"
        private const val MODEL_TOKENS = "tokens.txt"
        private const val MODEL_SILERO_VAD = "silero_vad.onnx"
        private const val MODEL_KEYWORDS = "keywords.txt"

        private val REQUIRED_MODEL_ASSETS = listOf(
            MODEL_ENCODER,
            MODEL_DECODER,
            MODEL_JOINER,
            MODEL_TOKENS,
            MODEL_SILERO_VAD
        )

        const val SAMPLE_RATE = VoiceTurnStateMachine.DEFAULT_SAMPLE_RATE
        const val FRAME_SAMPLES = VoiceTurnStateMachine.DEFAULT_FRAME_SAMPLES
        const val DEBUG_CAPTURE_FILENAME = "debug_capture.wav"
        const val MIN_DEBUG_CAPTURE_SECONDS = 1
        const val MAX_DEBUG_CAPTURE_SECONDS = 15
        const val DEFAULT_VAD_THRESHOLD = 0.5f
        const val DEFAULT_KEYWORDS_SCORE = 1.5f
        const val DEFAULT_KEYWORDS_THRESHOLD = 0.25f
        const val DEFAULT_NUM_TRAILING_BLANKS = 1
        const val HEARTBEAT_INTERVAL_MS = 10_000L
        val AUDIO_SOURCE_PREFERENCE: List<Int> = listOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.VOICE_COMMUNICATION
        )

        internal fun resolveAudioSourceCandidates(configuredSource: String): List<Int> {
            val preferred = when (VoiceConfig.normalizeAudioSource(configuredSource)) {
                "unprocessed" -> MediaRecorder.AudioSource.UNPROCESSED
                "mic" -> MediaRecorder.AudioSource.MIC
                "camcorder" -> MediaRecorder.AudioSource.CAMCORDER
                "voice_recognition" -> MediaRecorder.AudioSource.VOICE_RECOGNITION
                "voice_communication" -> MediaRecorder.AudioSource.VOICE_COMMUNICATION
                else -> null
            }
            if (preferred == null) {
                return AUDIO_SOURCE_PREFERENCE
            }
            return (listOf(preferred) + AUDIO_SOURCE_PREFERENCE).distinct()
        }
        private const val MAX_KWS_DECODE_STEPS = 10
        private const val MAX_READ_ERRORS = 10
        private const val STREAM_COMPARE_BUFFER_BYTES = 8_192

        internal fun shouldEnableEchoCanceler(state: VoiceTurnState): Boolean =
            state == VoiceTurnState.PROCESSING || state == VoiceTurnState.COOLDOWN

        internal fun clampDebugCaptureSeconds(seconds: Int): Int =
            seconds.coerceIn(MIN_DEBUG_CAPTURE_SECONDS, MAX_DEBUG_CAPTURE_SECONDS)

        internal fun computePeakDbfs(samples: ShortArray): Double {
            if (samples.isEmpty()) return -100.0
            var peak = 0.0
            for (sample in samples) {
                val magnitude = abs(sample.toDouble())
                if (magnitude > peak) {
                    peak = magnitude
                }
            }
            return if (peak > 0.0) {
                20.0 * log10(peak / 32_768.0)
            } else {
                -100.0
            }
        }

        internal fun streamsMatch(first: InputStream, second: InputStream): Boolean {
            val bufA = ByteArray(STREAM_COMPARE_BUFFER_BYTES)
            val bufB = ByteArray(STREAM_COMPARE_BUFFER_BYTES)
            while (true) {
                val readA = readChunk(first, bufA)
                val readB = readChunk(second, bufB)
                if (readA != readB) return false
                if (readA == -1) return true
                for (i in 0 until readA) {
                    if (bufA[i] != bufB[i]) return false
                }
            }
        }

        private fun readChunk(stream: InputStream, buffer: ByteArray): Int {
            var total = 0
            while (total < buffer.size) {
                val n = stream.read(buffer, total, buffer.size - total)
                if (n == -1) {
                    return if (total == 0) -1 else total
                }
                total += n
            }
            return total
        }
    }

    private val running = AtomicBoolean(false)
    private val pendingSherpaReset = AtomicBoolean(false)
    private val interactionInFlight = AtomicBoolean(false)
    private val stateLock = Any()
    private val recordLock = Any()
    private val lifecycleLock = Any()
    private val telemetryLock = Any()
    private val debugCaptureLock = Any()
    private val debugCaptureBuffer = DebugAudioCaptureBuffer()
    private val stateMachine = VoiceTurnStateMachine()
    private val kwsSpeechGate = KwsSpeechGate()
    private val hubClient = VoiceHubClient(voiceConfig.hubBaseUrl)
    private val audioPlayer = VoiceAudioPlayer()

    private var latestRmsDbfs: Double = -100.0
    private var pendingFalseWakes: Int = 0
    private var pendingLastPlaybackSec: Double = 0.0
    private var lastHeartbeatMs: Long = 0L

    @Volatile
    private var ioExecutor: ExecutorService? = null

    @Volatile
    private var heartbeatExecutor: ExecutorService? = null

    @Volatile
    private var captureThread: Thread? = null

    @Volatile
    private var teardownThread: Thread? = null

    private var activeAudioRecord: AudioRecord? = null
    private var activeEchoCanceler: AcousticEchoCanceler? = null

    @Volatile
    private var lastWakeEvalMs: Long = 0L

    val isRunning: Boolean
        get() = running.get()

    fun start() {
        if (!running.compareAndSet(false, true)) {
            return
        }
        synchronized(stateLock) {
            stateMachine.reset()
            kwsSpeechGate.reset()
        }
        setEchoCancelerEnabled(shouldEnableEchoCanceler(VoiceTurnState.IDLE))
        synchronized(telemetryLock) {
            latestRmsDbfs = -100.0
            pendingFalseWakes = 0
            pendingLastPlaybackSec = 0.0
            lastHeartbeatMs = SystemClock.elapsedRealtime()
        }
        pendingSherpaReset.set(false)
        interactionInFlight.set(false)
        val executor = Executors.newSingleThreadExecutor { runnable ->
            createDefaultPriorityThread("ember-voice-io", runnable)
        }
        val hbExecutor = Executors.newSingleThreadExecutor { runnable ->
            createDefaultPriorityThread("ember-voice-heartbeat", runnable)
        }
        val thread = Thread({ runCaptureLoop() }, "ember-voice-ear").apply {
            isDaemon = true
        }
        synchronized(lifecycleLock) {
            ioExecutor = executor
            heartbeatExecutor = hbExecutor
            captureThread = thread
        }
        thread.start()
        Log.i(
            TAG,
            "Started VoiceEarEngine (nodeId=${voiceConfig.nodeId}, hub=${voiceConfig.hubBaseUrl})"
        )
    }

    /**
     * Signals shutdown and tears down native audio/model resources off the caller thread
     * so MainActivity lifecycle callbacks never stall the UI thread.
     */
    fun stop(onStopped: (() -> Unit)? = null) {
        val wasRunning = running.compareAndSet(true, false)
        val threadToJoin: Thread?
        val executorToStop: ExecutorService?
        val hbExecutorToStop: ExecutorService?
        val previousTeardown: Thread?

        synchronized(lifecycleLock) {
            threadToJoin = captureThread
            executorToStop = ioExecutor
            hbExecutorToStop = heartbeatExecutor
            previousTeardown = teardownThread
            captureThread = null
            ioExecutor = null
            heartbeatExecutor = null
        }
        synchronized(debugCaptureLock) {
            debugCaptureBuffer.reset()
        }

        if (!wasRunning && threadToJoin == null && executorToStop == null && hbExecutorToStop == null && previousTeardown == null) {
            onStopped?.invoke()
            return
        }

        if (wasRunning) {
            Log.i(TAG, "Stopping VoiceEarEngine")
        }

        val stopper = Thread({
            try {
                try {
                    previousTeardown?.join(2_000L)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
                audioPlayer.stop()
                synchronized(recordLock) {
                    try {
                        activeAudioRecord?.stop()
                    } catch (_: Exception) {
                    }
                }
                threadToJoin?.interrupt()
                try {
                    threadToJoin?.join(1_500L)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
                executorToStop?.shutdownNow()
                hbExecutorToStop?.shutdownNow()
                try {
                    executorToStop?.awaitTermination(500L, TimeUnit.MILLISECONDS)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
                try {
                    hbExecutorToStop?.awaitTermination(500L, TimeUnit.MILLISECONDS)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
            } finally {
                synchronized(lifecycleLock) {
                    if (teardownThread === Thread.currentThread()) {
                        teardownThread = null
                    }
                }
                onStopped?.invoke()
            }
        }, "ember-voice-stop").apply {
            isDaemon = true
        }
        synchronized(lifecycleLock) {
            teardownThread = stopper
        }
        stopper.start()
    }

    private fun createDefaultPriorityThread(name: String, runnable: Runnable): Thread =
        Thread(
            {
                // Explicitly reset priority because lazy executor workers spawned from
                // processFrame() on ember-voice-ear would otherwise inherit THREAD_PRIORITY_BACKGROUND.
                try {
                    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_DEFAULT)
                } catch (e: Exception) {
                    Log.w(TAG, "Failed to set default priority for $name", e)
                }
                runnable.run()
            },
            name
        ).apply { isDaemon = true }

    private fun runCaptureLoop() {
        try {
            android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to set capture thread background priority", e)
        }
        var kws: KeywordSpotter? = null
        var kwsStream: OnlineStream? = null
        var vad: Vad? = null
        var audioRecord: AudioRecord? = null
        var echoCanceler: AcousticEchoCanceler? = null

        try {
            val modelDir = prepareSherpaAssets() ?: run {
                Log.e(TAG, "Sherpa-ONNX model assets unavailable; stopping voice ear")
                running.set(false)
                return
            }

            kws = initKeywordSpotter(modelDir)
            kwsStream = kws.createStream()
            vad = initSileroVad(modelDir)

            audioRecord = createAudioRecord() ?: run {
                Log.e(TAG, "Unable to initialize AudioRecord; stopping voice ear")
                running.set(false)
                return
            }
            if (!running.get() || Thread.currentThread().isInterrupted) {
                return
            }
            synchronized(recordLock) {
                activeAudioRecord = audioRecord
            }
            echoCanceler = attachEchoCanceler(audioRecord.audioSessionId)
            synchronized(recordLock) {
                activeEchoCanceler = echoCanceler
            }
            audioRecord.startRecording()
            synchronized(telemetryLock) {
                lastHeartbeatMs = SystemClock.elapsedRealtime()
            }

            val readBuffer = ShortArray(FRAME_SAMPLES)
            val frameBuffer = ShortArray(FRAME_SAMPLES)
            var framePos = 0
            var readErrors = 0

            while (running.get() && !Thread.currentThread().isInterrupted) {
                val readCount = audioRecord.read(readBuffer, 0, readBuffer.size)
                if (readCount < 0) {
                    readErrors += 1
                    Log.w(TAG, "AudioRecord.read returned error $readCount ($readErrors/$MAX_READ_ERRORS)")
                    if (readErrors >= MAX_READ_ERRORS) {
                        break
                    }
                    try {
                        Thread.sleep(50L)
                    } catch (_: InterruptedException) {
                        break
                    }
                    continue
                }
                if (readCount == 0) {
                    continue
                }
                readErrors = 0

                var readOffset = 0
                while (readOffset < readCount && running.get()) {
                    val toCopy = minOf(FRAME_SAMPLES - framePos, readCount - readOffset)
                    readBuffer.copyInto(
                        destination = frameBuffer,
                        destinationOffset = framePos,
                        startIndex = readOffset,
                        endIndex = readOffset + toCopy
                    )
                    framePos += toCopy
                    readOffset += toCopy

                    if (framePos == FRAME_SAMPLES) {
                        framePos = 0
                        processFrame(frameBuffer, kws, kwsStream, vad)
                    }
                }
            }
        } catch (e: UnsatisfiedLinkError) {
            Log.e(TAG, "Sherpa-ONNX native library failed to load", e)
        } catch (e: Exception) {
            Log.e(TAG, "VoiceEarEngine capture loop terminated with error", e)
        } finally {
            running.set(false)
            synchronized(recordLock) {
                activeEchoCanceler = null
                activeAudioRecord = null
                try {
                    if (audioRecord?.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                        audioRecord.stop()
                    }
                } catch (_: Exception) {
                }
            }
            try {
                echoCanceler?.release()
            } catch (_: Exception) {
            }
            try {
                audioRecord?.release()
            } catch (_: Exception) {
            }
            try {
                kwsStream?.release()
            } catch (_: Exception) {
            }
            try {
                kws?.release()
            } catch (_: Exception) {
            }
            try {
                vad?.release()
            } catch (_: Exception) {
            }
        }
    }

    /**
     * Arms a one-shot raw PCM16-to-WAV debug capture for the next [seconds] seconds
     * (clamped to [MIN_DEBUG_CAPTURE_SECONDS]..[MAX_DEBUG_CAPTURE_SECONDS]).
     * Returns false if the engine is not currently running.
     */
    fun requestDebugCapture(seconds: Int): Boolean {
        if (!running.get()) {
            return false
        }
        val clampedSeconds = clampDebugCaptureSeconds(seconds)
        val targetSamples = clampedSeconds * SAMPLE_RATE
        synchronized(debugCaptureLock) {
            debugCaptureBuffer.start(targetSamples)
        }
        Log.i(TAG, "Debug audio capture armed (${clampedSeconds}s, $targetSamples samples)")
        return true
    }

    private fun processFrame(
        frame: ShortArray,
        kws: KeywordSpotter,
        kwsStream: OnlineStream,
        vad: Vad
    ) {
        if (pendingSherpaReset.compareAndSet(true, false)) {
            flushSherpaBuffers(kws, kwsStream, vad)
        }

        val rmsDbfs = VoiceTurnStateMachine.computeRmsDbfs(frame)
        synchronized(telemetryLock) {
            latestRmsDbfs = rmsDbfs
        }

        val completedDebugCapture = synchronized(debugCaptureLock) {
            debugCaptureBuffer.append(frame)
        }
        if (completedDebugCapture != null) {
            dispatchDebugCaptureWrite(completedDebugCapture)
        }

        val gateNowMs = SystemClock.elapsedRealtime()
        val currentState: VoiceTurnState
        var gateDecision: KwsSpeechGate.GateDecision = KwsSpeechGate.GateDecision.SKIP
        var preRollReplay: List<ShortArray> = emptyList()
        synchronized(stateLock) {
            currentState = stateMachine.state
            if (currentState == VoiceTurnState.IDLE) {
                gateDecision = kwsSpeechGate.evaluate(rmsDbfs, gateNowMs)
                if (gateDecision == KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL) {
                    preRollReplay = stateMachine.recentPreRollFrames(
                        KwsSpeechGate.DEFAULT_KWS_PREROLL_REPLAY_FRAMES
                    )
                }
            }
        }

        val shouldConvertFloat = when (currentState) {
            VoiceTurnState.IDLE ->
                gateDecision == KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL ||
                    gateDecision == KwsSpeechGate.GateDecision.ACTIVE
            VoiceTurnState.LISTENING -> true
            VoiceTurnState.PROCESSING, VoiceTurnState.COOLDOWN -> false
        }
        val floatSamples = if (shouldConvertFloat) {
            VoiceTurnStateMachine.pcm16ToFloat32(frame)
        } else {
            null
        }

        var detectedKeyword: String? = null
        var wakeEvalMs = 0L
        if (currentState == VoiceTurnState.IDLE) {
            when (gateDecision) {
                KwsSpeechGate.GateDecision.SKIP -> Unit

                KwsSpeechGate.GateDecision.CLOSE_AND_RESET -> {
                    try {
                        kws.reset(kwsStream)
                    } catch (e: Exception) {
                        Log.w(TAG, "Failed resetting KWS stream on gate close", e)
                    }
                }

                KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL,
                KwsSpeechGate.GateDecision.ACTIVE -> {
                    if (floatSamples != null) {
                        val evalStart = SystemClock.elapsedRealtime()
                        for (preRollFrame in preRollReplay) {
                            kwsStream.acceptWaveform(
                                VoiceTurnStateMachine.pcm16ToFloat32(preRollFrame),
                                SAMPLE_RATE
                            )
                        }
                        kwsStream.acceptWaveform(floatSamples, SAMPLE_RATE)
                        var decodeSteps = 0
                        while (kws.isReady(kwsStream) && decodeSteps < MAX_KWS_DECODE_STEPS) {
                            kws.decode(kwsStream)
                            decodeSteps += 1
                        }
                        val kw = kws.getResult(kwsStream).keyword.trim()
                        wakeEvalMs = (SystemClock.elapsedRealtime() - evalStart).coerceAtLeast(0L)
                        if (kw.isNotEmpty()) {
                            detectedKeyword = kw
                        }
                    }
                }
            }
        }

        var isSpeech = false
        if (currentState == VoiceTurnState.LISTENING && floatSamples != null) {
            vad.acceptWaveform(floatSamples)
            isSpeech = vad.isSpeechDetected()
            while (!vad.empty()) {
                vad.pop()
            }
        }

        val nowMs = SystemClock.elapsedRealtime()
        val action = synchronized(stateLock) {
            stateMachine.onAudioFrame(
                frame = frame,
                isSpeech = isSpeech,
                detectedKeyword = detectedKeyword,
                nowMs = nowMs
            )
        }

        when (action) {
            is VoiceFrameAction.WakeDetected -> {
                lastWakeEvalMs = wakeEvalMs
                flushSherpaBuffers(kws, kwsStream, vad)
                Log.i(TAG, "Wake word detected: ${action.keyword} (eval=${wakeEvalMs}ms)")
                try {
                    onWakeWordDetected(action.keyword)
                } catch (e: Exception) {
                    Log.w(TAG, "onWakeWordDetected callback threw", e)
                }
                dispatchStateAsync("listening")
            }

            is VoiceFrameAction.WakeAborted -> {
                synchronized(telemetryLock) {
                    pendingFalseWakes += 1
                }
                flushSherpaBuffers(kws, kwsStream, vad)
                setEchoCancelerEnabled(false)
                Log.i(TAG, "False wake aborted after no speech; returning to idle")
                dispatchStateAsync("idle")
            }

            is VoiceFrameAction.CooldownEnded -> {
                flushSherpaBuffers(kws, kwsStream, vad)
                setEchoCancelerEnabled(shouldEnableEchoCanceler(VoiceTurnState.IDLE))
            }

            is VoiceFrameAction.UtteranceComplete -> {
                flushSherpaBuffers(kws, kwsStream, vad)
                setEchoCancelerEnabled(shouldEnableEchoCanceler(VoiceTurnState.PROCESSING))
                dispatchUtterance(action.utterance, lastWakeEvalMs)
            }

            is VoiceFrameAction.None -> {}
        }

        maybeDispatchHeartbeat(nowMs)
    }

    private fun maybeDispatchHeartbeat(nowMs: Long) {
        if (!running.get()) return
        val rms: Double
        val falseWakes: Int
        val playbackSec: Double
        synchronized(telemetryLock) {
            if (nowMs - lastHeartbeatMs < HEARTBEAT_INTERVAL_MS) return
            lastHeartbeatMs = nowMs
            rms = latestRmsDbfs
            falseWakes = pendingFalseWakes
            playbackSec = pendingLastPlaybackSec
            pendingFalseWakes = 0
            pendingLastPlaybackSec = 0.0
        }
        Log.i(
            TAG,
            String.format(
                Locale.US,
                "Heartbeat: rms=%.1f dBFS, falseWakes=%d, lastPlayback=%.2fs",
                rms,
                falseWakes,
                playbackSec
            )
        )
        dispatchHeartbeatAsync(rms, falseWakes, playbackSec)
    }

    private fun dispatchHeartbeatAsync(rmsDbfs: Double, falseWakes: Int, lastPlaybackSec: Double) {
        val executor = heartbeatExecutor ?: return
        if (!running.get() || executor.isShutdown) return
        try {
            executor.execute {
                if (running.get()) {
                    hubClient.postHeartbeat(
                        nodeId = voiceConfig.nodeId,
                        ambientRmsDbfs = rmsDbfs,
                        falseWakes = falseWakes,
                        lastPlaybackSec = lastPlaybackSec
                    )
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun dispatchDebugCaptureWrite(samples: ShortArray) {
        val executor = ioExecutor
        if (executor == null || executor.isShutdown) {
            Log.w(TAG, "Skipping debug capture write: IO executor unavailable")
            return
        }
        try {
            executor.execute {
                try {
                    val wavBytes = WavEncoder.encodePcm16Mono(samples, SAMPLE_RATE)
                    val baseDir = context.getExternalFilesDir(null) ?: context.filesDir
                    if (!baseDir.exists()) {
                        baseDir.mkdirs()
                    }
                    val dest = File(baseDir, DEBUG_CAPTURE_FILENAME)
                    val wrote = writeFileAtomically(dest, wavBytes)
                    if (wrote) {
                        val durationSec = samples.size.toDouble() / SAMPLE_RATE.toDouble()
                        val rmsDbfs = VoiceTurnStateMachine.computeRmsDbfs(samples)
                        val peakDbfs = computePeakDbfs(samples)
                        Log.i(
                            TAG,
                            String.format(
                                Locale.US,
                                "Debug capture written: %s (%d bytes, %.2fs, rms=%.1f dBFS, peak=%.1f dBFS)",
                                dest.absolutePath,
                                wavBytes.size,
                                durationSec,
                                rmsDbfs,
                                peakDbfs
                            )
                        )
                    } else {
                        Log.w(TAG, "Failed to write debug capture to ${dest.absolutePath}")
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Error encoding/writing debug capture WAV", e)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to dispatch debug capture write", e)
        }
    }

    private fun dispatchStateAsync(state: String) {
        val executor = ioExecutor ?: return
        if (!running.get() || executor.isShutdown) return
        try {
            executor.execute {
                hubClient.postState(state)
            }
        } catch (_: Exception) {
        }
    }

    private fun dispatchUtterance(utterance: CapturedUtterance, wakeEvalMs: Long) {
        if (!interactionInFlight.compareAndSet(false, true)) {
            synchronized(stateLock) {
                stateMachine.finishProcessing(SystemClock.elapsedRealtime())
            }
            pendingSherpaReset.set(true)
            return
        }
        val executor = ioExecutor
        if (!running.get() || executor == null || executor.isShutdown) {
            interactionInFlight.set(false)
            return
        }
        try {
            executor.execute {
                var lastTranscript: String? = null
                var lastReply: String? = null
                var lastTtsEngine: String? = null
                var playbackStartNanos = 0L
                var playbackEndNanos = 0L

                try {
                    val wavBytes = WavEncoder.encodePcm16Mono(utterance.samples, SAMPLE_RATE)
                    val timings = VoiceEdgeTimings(
                        wakeEvalMs = wakeEvalMs,
                        speechDurationMs = utterance.speechDurationMs,
                        silenceDurationMs = utterance.silenceDurationMs
                    )
                    Log.i(
                        TAG,
                        "Sending utterance (${wavBytes.size} bytes, speech=${utterance.speechDurationMs}ms, " +
                            "silence=${utterance.silenceDurationMs}ms, timedOut=${utterance.timedOut})"
                    )
                    audioPlayer.resetForNewTurn()

                    hubClient.interact(
                        wavBytes = wavBytes,
                        nodeId = voiceConfig.nodeId,
                        timings = timings,
                        listener = object : VoiceInteractListener {
                            override fun onTranscript(transcript: String, speaker: String?) {
                                lastTranscript = transcript
                            }

                            override fun onReply(reply: String, ttsEngine: String?) {
                                lastReply = reply
                                lastTtsEngine = ttsEngine
                            }

                            override fun onAudioChunk(chunk: VoiceAudioChunk) {
                                if (running.get()) {
                                    if (chunk.pcmBytes.isNotEmpty() && playbackStartNanos == 0L) {
                                        playbackStartNanos = System.nanoTime()
                                    }
                                    audioPlayer.writeChunk(chunk)
                                    if (chunk.isFinal && playbackStartNanos != 0L && playbackEndNanos == 0L) {
                                        playbackEndNanos = System.nanoTime()
                                    }
                                }
                            }

                            override fun onError(errorType: String, message: String) {
                                Log.w(TAG, "Voice hub error [$errorType]: $message")
                            }

                            override fun onDone(durationMs: Long) {
                                if (running.get()) {
                                    audioPlayer.finish()
                                    if (playbackStartNanos != 0L && playbackEndNanos == 0L) {
                                        playbackEndNanos = System.nanoTime()
                                    }
                                }
                            }
                        }
                    )
                } catch (e: Exception) {
                    Log.e(TAG, "Failed handling voice utterance turn", e)
                } finally {
                    if (running.get()) {
                        audioPlayer.finish()
                        if (playbackStartNanos != 0L && playbackEndNanos == 0L) {
                            playbackEndNanos = System.nanoTime()
                        }
                        if (playbackStartNanos != 0L && playbackEndNanos >= playbackStartNanos) {
                            val durationSec = (playbackEndNanos - playbackStartNanos) / 1_000_000_000.0
                            synchronized(telemetryLock) {
                                pendingLastPlaybackSec = durationSec
                            }
                        }
                    } else {
                        audioPlayer.stop()
                    }
                    pendingSherpaReset.set(true)
                    synchronized(stateLock) {
                        stateMachine.finishProcessing(SystemClock.elapsedRealtime())
                    }
                    interactionInFlight.set(false)
                    if (running.get()) {
                        hubClient.postState(
                            state = "idle",
                            transcript = lastTranscript,
                            reply = lastReply,
                            ttsEngine = lastTtsEngine
                        )
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to dispatch voice utterance", e)
            interactionInFlight.set(false)
            pendingSherpaReset.set(true)
            synchronized(stateLock) {
                stateMachine.finishProcessing(SystemClock.elapsedRealtime())
            }
        }
    }

    private fun flushSherpaBuffers(
        kws: KeywordSpotter,
        kwsStream: OnlineStream,
        vad: Vad
    ) {
        synchronized(stateLock) {
            kwsSpeechGate.reset()
        }
        try {
            kws.reset(kwsStream)
        } catch (e: Exception) {
            Log.w(TAG, "Failed resetting KWS stream", e)
        }
        try {
            vad.clear()
            vad.reset()
        } catch (e: Exception) {
            Log.w(TAG, "Failed resetting Silero VAD", e)
        }
    }

    private fun prepareSherpaAssets(): File? {
        val targetDir = File(context.filesDir, SHERPA_ASSET_DIR)
        if (!targetDir.exists() && !targetDir.mkdirs()) {
            Log.e(TAG, "Failed to create directory: ${targetDir.absolutePath}")
            return null
        }

        val assetNames = try {
            context.assets.list(SHERPA_ASSET_DIR)?.toSet().orEmpty()
        } catch (e: Exception) {
            Log.e(TAG, "Failed listing assets/$SHERPA_ASSET_DIR", e)
            return null
        }

        for (fileName in REQUIRED_MODEL_ASSETS) {
            if (fileName !in assetNames) {
                Log.e(TAG, "Missing bundled Sherpa asset: $SHERPA_ASSET_DIR/$fileName")
                return null
            }
            val dest = File(targetDir, fileName)
            if (!copyAssetIfNeeded("$SHERPA_ASSET_DIR/$fileName", dest)) {
                return null
            }
        }

        val keywordsDest = File(targetDir, MODEL_KEYWORDS)
        val customKeywords = voiceConfig.keywordsText?.trim()
        if (!customKeywords.isNullOrEmpty()) {
            val content = if (customKeywords.endsWith("\n")) customKeywords else "$customKeywords\n"
            val bytes = content.toByteArray(StandardCharsets.UTF_8)
            val alreadyMatches = keywordsDest.exists() && try {
                FileInputStream(keywordsDest).use { streamsMatch(it, bytes.inputStream()) }
            } catch (_: Exception) {
                false
            }
            if (!alreadyMatches && !writeFileAtomically(keywordsDest, bytes)) {
                return null
            }
            Log.i(TAG, "Wrote custom keywords.txt to ${keywordsDest.absolutePath}")
        } else {
            if (MODEL_KEYWORDS !in assetNames) {
                Log.e(TAG, "Missing bundled default $SHERPA_ASSET_DIR/$MODEL_KEYWORDS")
                return null
            }
            if (!copyAssetIfNeeded("$SHERPA_ASSET_DIR/$MODEL_KEYWORDS", keywordsDest)) {
                return null
            }
        }

        return targetDir
    }

    private fun copyAssetIfNeeded(assetPath: String, dest: File): Boolean {
        if (dest.exists() && dest.length() > 0L) {
            val upToDate = try {
                context.assets.open(assetPath).use { assetStream ->
                    FileInputStream(dest).use { fileStream ->
                        streamsMatch(assetStream, fileStream)
                    }
                }
            } catch (_: Exception) {
                false
            }
            if (upToDate) {
                return true
            }
        }

        val tmpFile = File(dest.parentFile, "${dest.name}.tmp")
        return try {
            context.assets.open(assetPath).use { input ->
                FileOutputStream(tmpFile).use { output ->
                    input.copyTo(output)
                }
            }
            moveAtomically(tmpFile, dest)
            true
        } catch (e: Exception) {
            tmpFile.delete()
            Log.e(TAG, "Failed copying asset $assetPath to ${dest.absolutePath}", e)
            false
        }
    }

    private fun writeFileAtomically(dest: File, bytes: ByteArray): Boolean {
        val tmpFile = File(dest.parentFile, "${dest.name}.tmp")
        return try {
            FileOutputStream(tmpFile).use { output ->
                output.write(bytes)
            }
            moveAtomically(tmpFile, dest)
            true
        } catch (e: Exception) {
            tmpFile.delete()
            Log.e(TAG, "Failed writing file ${dest.absolutePath}", e)
            false
        }
    }

    private fun moveAtomically(source: File, destination: File) {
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

    private fun initKeywordSpotter(modelDir: File): KeywordSpotter {
        val keywordsFile = File(modelDir, MODEL_KEYWORDS)
        val nonEmptyKeywordLines = try {
            keywordsFile.readLines(StandardCharsets.UTF_8).count { it.isNotBlank() }
        } catch (_: Exception) {
            -1
        }
        val config = KeywordSpotterConfig(
            featConfig = FeatureConfig(
                sampleRate = SAMPLE_RATE,
                featureDim = 80,
                dither = 0.0f
            ),
            modelConfig = OnlineModelConfig(
                transducer = OnlineTransducerModelConfig(
                    encoder = File(modelDir, MODEL_ENCODER).absolutePath,
                    decoder = File(modelDir, MODEL_DECODER).absolutePath,
                    joiner = File(modelDir, MODEL_JOINER).absolutePath
                ),
                tokens = File(modelDir, MODEL_TOKENS).absolutePath,
                numThreads = 1,
                debug = false,
                provider = "cpu",
                modelType = "zipformer2"
            ),
            maxActivePaths = 4,
            keywordsFile = keywordsFile.absolutePath,
            keywordsScore = voiceConfig.keywordsScore,
            keywordsThreshold = voiceConfig.keywordsThreshold,
            numTrailingBlanks = DEFAULT_NUM_TRAILING_BLANKS
        )
        Log.i(
            TAG,
            String.format(
                Locale.US,
                "Loaded KeywordSpotter (keywordsFile=%s, lines=%d, score=%.2f, threshold=%.2f, trailingBlanks=%d)",
                keywordsFile.absolutePath,
                nonEmptyKeywordLines,
                voiceConfig.keywordsScore,
                voiceConfig.keywordsThreshold,
                DEFAULT_NUM_TRAILING_BLANKS
            )
        )
        return KeywordSpotter(assetManager = null, config = config)
    }

    private fun initSileroVad(modelDir: File): Vad {
        val config = VadModelConfig(
            sileroVadModelConfig = SileroVadModelConfig(
                model = File(modelDir, MODEL_SILERO_VAD).absolutePath,
                threshold = DEFAULT_VAD_THRESHOLD,
                minSilenceDuration = 0.05f,
                minSpeechDuration = 0.1f,
                windowSize = 512,
                maxSpeechDuration = (VoiceTurnStateMachine.DEFAULT_MAX_RECORD_MS / 1000L).toFloat()
            ),
            sampleRate = SAMPLE_RATE,
            numThreads = 1,
            provider = "cpu",
            debug = false
        )
        return Vad(assetManager = null, config = config)
    }

    private fun createAudioRecord(): AudioRecord? {
        val minBuffer = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        if (minBuffer <= 0) {
            Log.e(TAG, "AudioRecord.getMinBufferSize returned invalid size: $minBuffer")
            return null
        }
        val bufferSizeBytes = maxOf(minBuffer * 2, FRAME_SAMPLES * 2 * 4)
        for (source in resolveAudioSourceCandidates(voiceConfig.audioSource)) {
            try {
                val record = AudioRecord(
                    source,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSizeBytes
                )
                if (record.state == AudioRecord.STATE_INITIALIZED) {
                    Log.i(
                        TAG,
                        "AudioRecord initialized (source=$source, configured=${voiceConfig.audioSource}, bufferBytes=$bufferSizeBytes)"
                    )
                    return record
                }
                record.release()
                Log.w(TAG, "AudioRecord failed to initialize for source=$source")
            } catch (e: Exception) {
                Log.w(TAG, "AudioRecord initialization threw for source=$source", e)
            }
        }
        return null
    }

    private fun attachEchoCanceler(audioSessionId: Int): AcousticEchoCanceler? {
        return try {
            if (!AcousticEchoCanceler.isAvailable()) {
                Log.i(TAG, "AcousticEchoCanceler is unavailable on this device")
                return null
            }
            AcousticEchoCanceler.create(audioSessionId)?.apply {
                enabled = false
                Log.i(TAG, "AcousticEchoCanceler attached (sessionId=$audioSessionId, enabled=false)")
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to attach AcousticEchoCanceler", e)
            null
        }
    }

    private fun setEchoCancelerEnabled(enabled: Boolean) {
        synchronized(recordLock) {
            val aec = activeEchoCanceler ?: return
            try {
                if (aec.enabled != enabled) {
                    aec.enabled = enabled
                    Log.i(TAG, "AcousticEchoCanceler enabled=$enabled")
                }
            } catch (e: Exception) {
                Log.w(TAG, "Failed to set AcousticEchoCanceler enabled=$enabled", e)
            }
        }
    }
}
