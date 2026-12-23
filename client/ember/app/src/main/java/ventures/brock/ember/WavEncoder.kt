package ventures.brock.ember

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.StandardCharsets

/**
 * Pure-Kotlin 16-bit mono little-endian RIFF/WAV encoder.
 */
object WavEncoder {
    const val HEADER_SIZE_BYTES = 44
    const val DEFAULT_SAMPLE_RATE = 16_000
    const val CHANNELS = 1
    const val BITS_PER_SAMPLE = 16

    fun encodePcm16Mono(samples: ShortArray, sampleRate: Int = DEFAULT_SAMPLE_RATE): ByteArray {
        require(sampleRate > 0) { "sampleRate must be positive: $sampleRate" }
        val bytesPerSample = BITS_PER_SAMPLE / 8
        val dataSize = samples.size * bytesPerSample
        val byteRate = sampleRate * CHANNELS * bytesPerSample
        val blockAlign = (CHANNELS * bytesPerSample).toShort()

        val buffer = ByteBuffer.allocate(HEADER_SIZE_BYTES + dataSize)
            .order(ByteOrder.LITTLE_ENDIAN)

        buffer.put("RIFF".toByteArray(StandardCharsets.US_ASCII))
        buffer.putInt(36 + dataSize)
        buffer.put("WAVE".toByteArray(StandardCharsets.US_ASCII))
        buffer.put("fmt ".toByteArray(StandardCharsets.US_ASCII))
        buffer.putInt(16)
        buffer.putShort(1.toShort())
        buffer.putShort(CHANNELS.toShort())
        buffer.putInt(sampleRate)
        buffer.putInt(byteRate)
        buffer.putShort(blockAlign)
        buffer.putShort(BITS_PER_SAMPLE.toShort())
        buffer.put("data".toByteArray(StandardCharsets.US_ASCII))
        buffer.putInt(dataSize)

        for (sample in samples) {
            buffer.putShort(sample)
        }
        return buffer.array()
    }
}
