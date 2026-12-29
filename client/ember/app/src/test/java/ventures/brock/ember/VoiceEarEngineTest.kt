package ventures.brock.ember

import android.media.AudioFormat
import android.media.MediaRecorder
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets

/**
 * JUnit 4 unit tests for VoiceTurnStateMachine and pure VoiceAudioPlayer helpers.
 */
class VoiceEarEngineTest {

    @Test
    fun testPcm16ToFloat32Normalization() {
        val pcm = shortArrayOf(0, 16_384, -16_384, Short.MAX_VALUE, Short.MIN_VALUE)
        val floats = VoiceTurnStateMachine.pcm16ToFloat32(pcm)

        assertEquals(pcm.size, floats.size)
        assertEquals(0.0f, floats[0], 0.0001f)
        assertEquals(0.5f, floats[1], 0.0001f)
        assertEquals(-0.5f, floats[2], 0.0001f)
        assertEquals(32_767.0f / 32_768.0f, floats[3], 0.0001f)
        assertEquals(-1.0f, floats[4], 0.0001f)
    }

    @Test
    fun testPreRollRingBufferRetainsLatestFramesAndSeedsUtterance() {
        val sm = VoiceTurnStateMachine(
            sampleRate = 16_000,
            preRollFrames = 3,
            silenceCutoffMs = 400L,
            maxRecordMs = 10_000L
        )

        val f1 = shortArrayOf(1, 1)
        val f2 = shortArrayOf(2, 2)
        val f3 = shortArrayOf(3, 3)
        val f4 = shortArrayOf(4, 4)
        val f5 = shortArrayOf(5, 5)
        val f6 = shortArrayOf(6, 6)

        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(f1, false, null, 0L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(f2, false, null, 80L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(f3, false, null, 160L))
        assertEquals(3, sm.preRollCount())

        // Pushing f4 evicts f1; wake triggers on f4 so utterance starts with [f2, f3, f4]
        val wake = sm.onAudioFrame(f4, false, "@hello_world", 240L)
        assertTrue(wake is VoiceFrameAction.WakeDetected)
        assertEquals("@hello_world", (wake as VoiceFrameAction.WakeDetected).keyword)
        assertEquals(VoiceTurnState.LISTENING, sm.state)
        assertEquals(0, sm.preRollCount())

        // Speech then 400 ms trailing silence
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(f5, true, null, 320L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(f6, false, null, 400L))
        val complete = sm.onAudioFrame(f6, false, null, 800L)
        assertTrue(complete is VoiceFrameAction.UtteranceComplete)

        val utterance = (complete as VoiceFrameAction.UtteranceComplete).utterance
        assertFalse(utterance.timedOut)
        assertEquals(400L, utterance.silenceDurationMs)
        assertArrayEquals(shortArrayOf(2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 6, 6), utterance.samples)
    }

    @Test
    fun testTrailingSilenceCutoffAndSpeechResumeReset() {
        val sm = VoiceTurnStateMachine(
            sampleRate = 16_000,
            preRollFrames = 2,
            silenceCutoffMs = 400L,
            maxRecordMs = 10_000L
        )
        val frame = ShortArray(1_280) { 100 }

        val wake = sm.onAudioFrame(frame, false, "@hey_google", 1_000L)
        assertTrue(wake is VoiceFrameAction.WakeDetected)
        assertFalse(sm.shouldEvaluateWakeWord())
        assertTrue(sm.shouldEvaluateVad())

        // Initial speech
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, null, 1_100L))

        // Silence starts at 1200ms, reaches 399ms at 1599ms (must NOT cut off)
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 1_200L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 1_599L))

        // Speech resumes at 1650ms -> resets silence timer
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, null, 1_650L))

        // Silence restarts at 1800ms, still active at 2199ms, cuts off at 2200ms
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 1_800L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 2_199L))
        val done = sm.onAudioFrame(frame, false, null, 2_200L)
        assertTrue(done is VoiceFrameAction.UtteranceComplete)
        assertEquals(VoiceTurnState.PROCESSING, sm.state)

        val utterance = (done as VoiceFrameAction.UtteranceComplete).utterance
        assertFalse(utterance.timedOut)
        assertEquals(400L, utterance.silenceDurationMs)
        // Elapsed = 1200ms, pre-roll = 1 frame (80ms) -> total 1280ms, speech = 880ms
        assertEquals(880L, utterance.speechDurationMs)
    }

    @Test
    fun testMaxDurationCapEndsUtteranceAsTimedOut() {
        val sm = VoiceTurnStateMachine(
            sampleRate = 16_000,
            preRollFrames = 1,
            silenceCutoffMs = 400L,
            maxRecordMs = 10_000L
        )
        val frame = ShortArray(1_280) { 25 }

        assertTrue(sm.onAudioFrame(frame, false, "@hello_world", 0L) is VoiceFrameAction.WakeDetected)

        // Continuous speech up to 9999ms stays in LISTENING
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, null, 5_000L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, null, 9_999L))
        assertEquals(VoiceTurnState.LISTENING, sm.state)

        // Reaching 10000ms forces completion with timedOut = true
        val capped = sm.onAudioFrame(frame, true, null, 10_000L)
        assertTrue(capped is VoiceFrameAction.UtteranceComplete)
        assertEquals(VoiceTurnState.PROCESSING, sm.state)
        val utterance = (capped as VoiceFrameAction.UtteranceComplete).utterance
        assertTrue(utterance.timedOut)
        assertEquals(0L, utterance.silenceDurationMs)
        // Elapsed 10000ms + 80ms pre-roll
        assertEquals(10_080L, utterance.speechDurationMs)
    }

    @Test
    fun testFalseWakeAbortEntersShortCooldownThenReturnsIdle() {
        val sm = VoiceTurnStateMachine(
            silenceCutoffMs = 400L,
            maxRecordMs = 10_000L,
            falseWakeAbortMs = 3_000L,
            falseWakeCooldownMs = 1_000L
        )
        val frame = ShortArray(1_280)

        assertTrue(sm.onAudioFrame(frame, false, "@hey_siri", 0L) is VoiceFrameAction.WakeDetected)
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 2_999L))
        assertEquals(VoiceTurnState.LISTENING, sm.state)

        val aborted = sm.onAudioFrame(frame, false, null, 3_000L)
        assertEquals(VoiceFrameAction.WakeAborted, aborted)
        assertEquals(VoiceTurnState.COOLDOWN, sm.state)

        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, "@hey_siri", 3_999L))
        assertEquals(VoiceFrameAction.CooldownEnded, sm.onAudioFrame(frame, false, null, 4_000L))
        assertEquals(VoiceTurnState.IDLE, sm.state)
    }

    @Test
    fun testPostPlaybackCooldownSuppressesReTriggersFor2500Ms() {
        val sm = VoiceTurnStateMachine(
            silenceCutoffMs = 400L,
            maxRecordMs = 10_000L,
            cooldownMs = 2_500L
        )
        val frame = ShortArray(1_280) { 10 }

        assertTrue(sm.onAudioFrame(frame, false, "@hello_world", 100L) is VoiceFrameAction.WakeDetected)
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, null, 200L))
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, null, 300L))
        assertTrue(sm.onAudioFrame(frame, false, null, 700L) is VoiceFrameAction.UtteranceComplete)
        assertEquals(VoiceTurnState.PROCESSING, sm.state)

        // Frames during PROCESSING are ignored
        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, true, "@hello_world", 1_500L))
        assertEquals(VoiceTurnState.PROCESSING, sm.state)

        // Playback finishes at 2000ms -> refractory cooldown until 4500ms
        sm.finishProcessing(2_000L)
        assertEquals(VoiceTurnState.COOLDOWN, sm.state)
        assertFalse(sm.shouldEvaluateWakeWord())
        assertFalse(sm.shouldEvaluateVad())

        assertEquals(VoiceFrameAction.None, sm.onAudioFrame(frame, false, "@hello_world", 4_499L))
        assertEquals(VoiceTurnState.COOLDOWN, sm.state)

        assertEquals(VoiceFrameAction.CooldownEnded, sm.onAudioFrame(frame, false, null, 4_500L))
        assertEquals(VoiceTurnState.IDLE, sm.state)
        assertTrue(sm.shouldEvaluateWakeWord())
        assertEquals(0, sm.preRollCount())

        // Fresh wake works cleanly after cooldown expires
        val nextWake = sm.onAudioFrame(frame, false, "@hello_world", 4_580L)
        assertTrue(nextWake is VoiceFrameAction.WakeDetected)
        assertEquals(VoiceTurnState.LISTENING, sm.state)
    }

    @Test
    fun testResetClearsAllState() {
        val sm = VoiceTurnStateMachine()
        val frame = ShortArray(1_280) { 5 }

        sm.onAudioFrame(frame, false, null, 0L)
        sm.onAudioFrame(frame, false, "@hello_world", 80L)
        assertEquals(VoiceTurnState.LISTENING, sm.state)

        sm.reset()
        assertEquals(VoiceTurnState.IDLE, sm.state)
        assertEquals(0, sm.preRollCount())
        assertTrue(sm.shouldEvaluateWakeWord())
    }

    @Test
    fun testVoiceAudioPlayerPureHelpers() {
        assertEquals(AudioFormat.CHANNEL_OUT_MONO, VoiceAudioPlayer.resolveChannelMask(1))
        assertEquals(AudioFormat.CHANNEL_OUT_STEREO, VoiceAudioPlayer.resolveChannelMask(2))

        // 24 kHz mono 16-bit PCM = 48,000 bytes/sec
        assertEquals(1_000L, VoiceAudioPlayer.estimateDurationMs(48_000L, 24_000, 1))
        assertEquals(500L, VoiceAudioPlayer.estimateDurationMs(48_000L, 24_000, 2))
        assertEquals(0L, VoiceAudioPlayer.estimateDurationMs(0L, 24_000, 1))
        assertEquals(0L, VoiceAudioPlayer.estimateDurationMs(48_000L, 0, 1))

        assertEquals(24_000L, VoiceAudioPlayer.bytesToFrames(48_000L, 1))
        assertEquals(12_000L, VoiceAudioPlayer.bytesToFrames(48_000L, 2))
        assertEquals(0L, VoiceAudioPlayer.bytesToFrames(0L, 1))
    }

    @Test
    fun testStreamsMatchDetectsCompressedAndSameSizeChanges() {
        val original = "▁HE LL O ▁WORLD @hello_world\n".toByteArray(StandardCharsets.UTF_8)
        val sameSizeDifferent = "▁HE LL O ▁FRAME @hello_frame\n".toByteArray(StandardCharsets.UTF_8)
        val differentSize = "▁HE LL O ▁WORLD @hello_world\n▁O K @ok\n".toByteArray(StandardCharsets.UTF_8)

        assertTrue(
            VoiceEarEngine.streamsMatch(
                ByteArrayInputStream(original),
                ByteArrayInputStream(original.copyOf())
            )
        )
        assertFalse(
            VoiceEarEngine.streamsMatch(
                ByteArrayInputStream(original),
                ByteArrayInputStream(sameSizeDifferent)
            )
        )
        assertFalse(
            VoiceEarEngine.streamsMatch(
                ByteArrayInputStream(original),
                ByteArrayInputStream(differentSize)
            )
        )

        // Larger than the 8 KiB streaming buffer
        val largeA = ByteArray(20_000) { (it % 127).toByte() }
        val largeB = largeA.copyOf()
        assertTrue(VoiceEarEngine.streamsMatch(ByteArrayInputStream(largeA), ByteArrayInputStream(largeB)))
        largeB[19_999] = (largeB[19_999].toInt() xor 1).toByte()
        assertFalse(VoiceEarEngine.streamsMatch(ByteArrayInputStream(largeA), ByteArrayInputStream(largeB)))
    }

    @Test
    fun testComputeRmsDbfs() {
        assertEquals(-100.0, VoiceTurnStateMachine.computeRmsDbfs(ShortArray(1_280)), 0.0001)
        assertEquals(0.0, VoiceTurnStateMachine.computeRmsDbfs(ShortArray(4) { Short.MIN_VALUE }), 0.0001)
        assertEquals(-6.0206, VoiceTurnStateMachine.computeRmsDbfs(ShortArray(4) { 16_384 }), 0.001)
        assertEquals(-40.017, VoiceTurnStateMachine.computeRmsDbfs(ShortArray(1_280) { 327 }), 0.01)
    }

    @Test
    fun testDebugAudioCaptureBufferAccumulatesTruncatesAndDeactivates() {
        val buffer = DebugAudioCaptureBuffer()
        assertFalse(buffer.isActive())
        assertNull(buffer.append(shortArrayOf(1, 2, 3)))

        buffer.start(targetSamples = 5)
        assertTrue(buffer.isActive())
        assertNull(buffer.append(shortArrayOf(10, 20)))
        assertNull(buffer.append(shortArrayOf()))
        assertNull(buffer.append(shortArrayOf(30, 40)))

        val completed = buffer.append(shortArrayOf(50, 60, 70))
        assertNotNull(completed)
        assertArrayEquals(shortArrayOf(10, 20, 30, 40, 50), completed)
        assertFalse(buffer.isActive())
        assertNull(buffer.append(shortArrayOf(80, 90)))
    }

    @Test
    fun testDebugAudioCaptureBufferExactBoundaryAndReset() {
        val buffer = DebugAudioCaptureBuffer()
        buffer.start(targetSamples = 0)
        assertFalse(buffer.isActive())

        buffer.start(targetSamples = -10)
        assertFalse(buffer.isActive())

        buffer.start(targetSamples = 4)
        assertTrue(buffer.isActive())
        assertNull(buffer.append(shortArrayOf(1, 2)))
        buffer.reset()
        assertFalse(buffer.isActive())
        assertNull(buffer.append(shortArrayOf(3, 4)))

        buffer.start(targetSamples = 4)
        assertNull(buffer.append(shortArrayOf(100, 200)))
        val exact = buffer.append(shortArrayOf(300, 400))
        assertNotNull(exact)
        assertArrayEquals(shortArrayOf(100, 200, 300, 400), exact)
        assertFalse(buffer.isActive())
    }

    @Test
    fun testDebugCaptureClampingAndPeakDbfs() {
        assertEquals(VoiceEarEngine.MIN_DEBUG_CAPTURE_SECONDS, VoiceEarEngine.clampDebugCaptureSeconds(0))
        assertEquals(VoiceEarEngine.MIN_DEBUG_CAPTURE_SECONDS, VoiceEarEngine.clampDebugCaptureSeconds(-5))
        assertEquals(1, VoiceEarEngine.clampDebugCaptureSeconds(1))
        assertEquals(7, VoiceEarEngine.clampDebugCaptureSeconds(7))
        assertEquals(15, VoiceEarEngine.clampDebugCaptureSeconds(15))
        assertEquals(VoiceEarEngine.MAX_DEBUG_CAPTURE_SECONDS, VoiceEarEngine.clampDebugCaptureSeconds(60))

        assertEquals(-100.0, VoiceEarEngine.computePeakDbfs(ShortArray(0)), 0.0001)
        assertEquals(-100.0, VoiceEarEngine.computePeakDbfs(ShortArray(16)), 0.0001)
        assertEquals(0.0, VoiceEarEngine.computePeakDbfs(shortArrayOf(0, Short.MIN_VALUE, 100)), 0.0001)
        assertEquals(-6.0206, VoiceEarEngine.computePeakDbfs(shortArrayOf(0, -16_384, 8_192)), 0.001)
    }

    @Test
    fun testResolveAudioSourceCandidates() {
        val defaultOrder = listOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.VOICE_COMMUNICATION
        )

        assertEquals(defaultOrder, VoiceEarEngine.resolveAudioSourceCandidates("auto"))
        assertEquals(
            listOf(
                MediaRecorder.AudioSource.UNPROCESSED,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            ),
            VoiceEarEngine.resolveAudioSourceCandidates("unprocessed")
        )
        assertEquals(
            listOf(
                MediaRecorder.AudioSource.MIC,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            ),
            VoiceEarEngine.resolveAudioSourceCandidates("mic")
        )
        assertEquals(
            listOf(
                MediaRecorder.AudioSource.CAMCORDER,
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            ),
            VoiceEarEngine.resolveAudioSourceCandidates("camcorder")
        )
        assertEquals(
            listOf(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                MediaRecorder.AudioSource.VOICE_COMMUNICATION
            ),
            VoiceEarEngine.resolveAudioSourceCandidates("voice_recognition")
        )
        assertEquals(
            listOf(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                MediaRecorder.AudioSource.VOICE_RECOGNITION
            ),
            VoiceEarEngine.resolveAudioSourceCandidates("voice_communication")
        )
    }

    @Test
    fun testKwsSpeechGateTransitionsAndReset() {
        val gate = KwsSpeechGate()
        assertEquals(-52.0, KwsSpeechGate.DEFAULT_KWS_GATE_RMS_DBFS, 0.0001)
        assertEquals(1_500L, KwsSpeechGate.DEFAULT_KWS_GATE_HANGOVER_MS)
        assertEquals(4, KwsSpeechGate.DEFAULT_KWS_PREROLL_REPLAY_FRAMES)

        // Quiet while closed -> SKIP
        assertEquals(KwsSpeechGate.GateDecision.SKIP, gate.evaluate(-60.0, 0L))
        assertEquals(KwsSpeechGate.GateDecision.SKIP, gate.evaluate(-52.01, 80L))

        // Speech crossing threshold -> OPEN_WITH_PREROLL
        assertEquals(KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL, gate.evaluate(-52.0, 100L))

        // Sustained speech -> ACTIVE and refreshes hangover deadline
        assertEquals(KwsSpeechGate.GateDecision.ACTIVE, gate.evaluate(-45.0, 500L))

        // Brief dip within hangover (deadline is 500 + 1500 = 2000) -> ACTIVE
        assertEquals(KwsSpeechGate.GateDecision.ACTIVE, gate.evaluate(-70.0, 1_999L))

        // Hangover expiry -> CLOSE_AND_RESET, then SKIP
        assertEquals(KwsSpeechGate.GateDecision.CLOSE_AND_RESET, gate.evaluate(-70.0, 2_000L))
        assertEquals(KwsSpeechGate.GateDecision.SKIP, gate.evaluate(-70.0, 2_080L))

        // Re-opening after close uses OPEN_WITH_PREROLL again; reset() closes immediately
        assertEquals(KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL, gate.evaluate(-40.0, 3_000L))
        gate.reset()
        assertEquals(KwsSpeechGate.GateDecision.SKIP, gate.evaluate(-70.0, 3_080L))
        assertEquals(KwsSpeechGate.GateDecision.OPEN_WITH_PREROLL, gate.evaluate(-40.0, 3_160L))
    }

    @Test
    fun testRecentPreRollFramesBoundaryBehavior() {
        val sm = VoiceTurnStateMachine(preRollFrames = 6)

        // Empty ring buffer and non-positive maxFrames
        assertTrue(sm.recentPreRollFrames(4).isEmpty())
        assertTrue(sm.recentPreRollFrames(0).isEmpty())
        assertTrue(sm.recentPreRollFrames(-2).isEmpty())

        // Populate fewer frames than requested
        sm.onAudioFrame(shortArrayOf(1, 1), false, null, 0L)
        sm.onAudioFrame(shortArrayOf(2, 2), false, null, 80L)
        val fewer = sm.recentPreRollFrames(4)
        assertEquals(2, fewer.size)
        assertArrayEquals(shortArrayOf(1, 1), fewer[0])
        assertArrayEquals(shortArrayOf(2, 2), fewer[1])

        // Populate beyond requested count -> returns latest maxFrames in chronological order
        sm.onAudioFrame(shortArrayOf(3, 3), false, null, 160L)
        sm.onAudioFrame(shortArrayOf(4, 4), false, null, 240L)
        sm.onAudioFrame(shortArrayOf(5, 5), false, null, 320L)
        val latestFour = sm.recentPreRollFrames(4)
        assertEquals(4, latestFour.size)
        assertArrayEquals(shortArrayOf(2, 2), latestFour[0])
        assertArrayEquals(shortArrayOf(3, 3), latestFour[1])
        assertArrayEquals(shortArrayOf(4, 4), latestFour[2])
        assertArrayEquals(shortArrayOf(5, 5), latestFour[3])

        // Returned arrays are defensive copies
        latestFour[3][0] = 99
        assertArrayEquals(shortArrayOf(5, 5), sm.recentPreRollFrames(1)[0])
        assertTrue(sm.recentPreRollFrames(0).isEmpty())
    }

    @Test
    fun testShouldEnableEchoCancelerAcrossAllStates() {
        assertFalse(VoiceEarEngine.shouldEnableEchoCanceler(VoiceTurnState.IDLE))
        assertFalse(VoiceEarEngine.shouldEnableEchoCanceler(VoiceTurnState.LISTENING))
        assertTrue(VoiceEarEngine.shouldEnableEchoCanceler(VoiceTurnState.PROCESSING))
        assertTrue(VoiceEarEngine.shouldEnableEchoCanceler(VoiceTurnState.COOLDOWN))
    }
}
