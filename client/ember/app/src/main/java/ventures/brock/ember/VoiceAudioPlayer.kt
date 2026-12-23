package ventures.brock.ember

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log

/**
 * Streaming s16le PCM playback engine backed by Android AudioTrack.
 *
 * Lazily initializes an AudioTrack on the first incoming audio_chunk using the
 * chunk's sampleRate (default 24000 Hz) and channels (default 1), writes decoded
 * PCM bytes in order, drains remaining playback frames on stream completion,
 * and releases native audio resources safely on stop or error.
 */
class VoiceAudioPlayer {

    companion object {
        private const val TAG = "VoiceAudioPlayer"
        const val DEFAULT_SAMPLE_RATE = 24_000
        const val DEFAULT_CHANNELS = 1
        private const val BYTES_PER_SAMPLE = 2
        private const val MAX_WRITE_CHUNK_BYTES = 4_096
        private const val DRAIN_POLL_INTERVAL_MS = 20L
        private const val DRAIN_GRACE_MS = 250L
        private const val MAX_DRAIN_WAIT_MS = 15_000L

        internal fun resolveChannelMask(channels: Int): Int {
            return if (channels >= 2) {
                AudioFormat.CHANNEL_OUT_STEREO
            } else {
                AudioFormat.CHANNEL_OUT_MONO
            }
        }

        internal fun estimateDurationMs(totalBytes: Long, sampleRate: Int, channels: Int): Long {
            if (totalBytes <= 0L || sampleRate <= 0 || channels <= 0) return 0L
            val bytesPerSecond = sampleRate.toLong() * channels.toLong() * BYTES_PER_SAMPLE.toLong()
            return (totalBytes * 1000L) / bytesPerSecond
        }

        internal fun bytesToFrames(totalBytes: Long, channels: Int): Long {
            if (totalBytes <= 0L || channels <= 0) return 0L
            return totalBytes / (channels.toLong() * BYTES_PER_SAMPLE.toLong())
        }
    }

    private val lock = Any()
    private var audioTrack: AudioTrack? = null
    private var activeSampleRate: Int = 0
    private var activeChannels: Int = 0
    private var totalBytesWritten: Long = 0L

    @Volatile
    private var stopped: Boolean = false

    fun resetForNewTurn() {
        synchronized(lock) {
            releaseTrackLocked(flush = true)
            stopped = false
        }
    }

    fun writeChunk(chunk: VoiceAudioChunk) {
        val sampleRate = if (chunk.sampleRate > 0) chunk.sampleRate else DEFAULT_SAMPLE_RATE
        val channels = if (chunk.channels > 0) chunk.channels else DEFAULT_CHANNELS

        if (chunk.pcmBytes.isNotEmpty()) {
            writePcm(chunk.pcmBytes, sampleRate, channels)
        }
        if (chunk.isFinal) {
            finish()
        }
    }

    private fun writePcm(pcmBytes: ByteArray, sampleRate: Int, channels: Int) {
        synchronized(lock) {
            if (stopped) return

            val track = ensureTrackLocked(sampleRate, channels) ?: return
            var offset = 0
            while (offset < pcmBytes.size && !stopped) {
                val chunkSize = minOf(MAX_WRITE_CHUNK_BYTES, pcmBytes.size - offset)
                val written = try {
                    track.write(
                        pcmBytes,
                        offset,
                        chunkSize,
                        AudioTrack.WRITE_BLOCKING
                    )
                } catch (e: Exception) {
                    Log.e(TAG, "AudioTrack write failed", e)
                    releaseTrackLocked(flush = true)
                    return
                }
                if (written < 0) {
                    Log.e(TAG, "AudioTrack write returned error code $written")
                    releaseTrackLocked(flush = true)
                    return
                }
                if (written == 0) {
                    break
                }
                offset += written
                totalBytesWritten += written.toLong()
            }
        }
    }

    fun finish() {
        val trackToDrain: AudioTrack
        val writtenBytes: Long
        val sampleRate: Int
        val channels: Int

        synchronized(lock) {
            val current = audioTrack ?: return
            if (stopped) {
                releaseTrackLocked(flush = true)
                return
            }
            trackToDrain = current
            writtenBytes = totalBytesWritten
            sampleRate = activeSampleRate
            channels = activeChannels
        }

        val totalFrames = bytesToFrames(writtenBytes, channels)
        val expectedMs = estimateDurationMs(writtenBytes, sampleRate, channels)
        val maxWaitMs = (expectedMs + DRAIN_GRACE_MS).coerceIn(DRAIN_GRACE_MS, MAX_DRAIN_WAIT_MS)
        val deadlineMs = System.currentTimeMillis() + maxWaitMs

        try {
            if (totalFrames > 0L) {
                while (!stopped && System.currentTimeMillis() < deadlineMs) {
                    val head = trackToDrain.playbackHeadPosition.toLong() and 0xFFFFFFFFL
                    if (head >= totalFrames) {
                        break
                    }
                    try {
                        Thread.sleep(DRAIN_POLL_INTERVAL_MS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        break
                    }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "AudioTrack drain check failed", e)
        } finally {
            synchronized(lock) {
                if (audioTrack === trackToDrain) {
                    releaseTrackLocked(flush = stopped)
                }
            }
        }
    }

    fun stop() {
        stopped = true
        synchronized(lock) {
            releaseTrackLocked(flush = true)
        }
    }

    private fun ensureTrackLocked(sampleRate: Int, channels: Int): AudioTrack? {
        val existing = audioTrack
        if (existing != null && activeSampleRate == sampleRate && activeChannels == channels) {
            return existing
        }
        if (existing != null) {
            releaseTrackLocked(flush = false)
        }

        val channelMask = resolveChannelMask(channels)
        val minBuffer = AudioTrack.getMinBufferSize(
            sampleRate,
            channelMask,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val quarterSecondBytes = sampleRate * channels * BYTES_PER_SAMPLE / 4
        val bufferSize = if (minBuffer > 0) {
            maxOf(minBuffer * 2, quarterSecondBytes)
        } else {
            quarterSecondBytes
        }

        return try {
            val attrs = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
            val format = AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(sampleRate)
                .setChannelMask(channelMask)
                .build()
            val track = AudioTrack.Builder()
                .setAudioAttributes(attrs)
                .setAudioFormat(format)
                .setBufferSizeInBytes(bufferSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()

            if (track.state != AudioTrack.STATE_INITIALIZED) {
                Log.e(TAG, "AudioTrack failed to initialize (sampleRate=$sampleRate, channels=$channels)")
                track.release()
                return null
            }

            track.play()
            audioTrack = track
            activeSampleRate = sampleRate
            activeChannels = channels
            totalBytesWritten = 0L
            Log.i(TAG, "Initialized AudioTrack (sampleRate=$sampleRate, channels=$channels, buffer=$bufferSize)")
            track
        } catch (e: Exception) {
            Log.e(TAG, "Failed to create AudioTrack (sampleRate=$sampleRate, channels=$channels)", e)
            null
        }
    }

    private fun releaseTrackLocked(flush: Boolean) {
        val track = audioTrack ?: return
        audioTrack = null
        activeSampleRate = 0
        activeChannels = 0
        totalBytesWritten = 0L

        try {
            if (flush && track.playState == AudioTrack.PLAYSTATE_PLAYING) {
                track.pause()
                track.flush()
            }
            if (track.playState != AudioTrack.PLAYSTATE_STOPPED) {
                track.stop()
            }
        } catch (e: Exception) {
            Log.w(TAG, "AudioTrack stop/flush warning", e)
        } finally {
            try {
                track.release()
            } catch (e: Exception) {
                Log.w(TAG, "AudioTrack release warning", e)
            }
        }
    }
}
