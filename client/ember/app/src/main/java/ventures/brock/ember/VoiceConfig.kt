package ventures.brock.ember

import android.content.Intent
import android.content.SharedPreferences
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.Locale

/**
 * Runtime voice configuration resolved from ADB intent extras, SharedPreferences,
 * and start_url defaults.
 */
data class VoiceConfig(
    val enabled: Boolean = DEFAULT_VOICE_ENABLED,
    val nodeId: String = DEFAULT_NODE_ID,
    val hubBaseUrl: String = DEFAULT_HUB_BASE_URL,
    val keywordsText: String? = null,
    val keywordsScore: Float = VoiceEarEngine.DEFAULT_KEYWORDS_SCORE,
    val keywordsThreshold: Float = VoiceEarEngine.DEFAULT_KEYWORDS_THRESHOLD,
    val audioSource: String = DEFAULT_AUDIO_SOURCE
) {
    companion object {
        const val EXTRA_VOICE_ENABLED = "voice_enabled"
        const val EXTRA_VOICE_NODE_ID = "voice_node_id"
        const val EXTRA_VOICE_HUB_URL = "voice_hub_url"
        const val EXTRA_VOICE_KEYWORDS_B64 = "voice_keywords_b64"
        const val EXTRA_VOICE_KEYWORDS_SCORE = "voice_keywords_score"
        const val EXTRA_VOICE_KEYWORDS_THRESHOLD = "voice_keywords_threshold"
        const val EXTRA_VOICE_AUDIO_SOURCE = "voice_audio_source"

        const val KEY_VOICE_ENABLED = "voice_enabled"
        const val KEY_VOICE_NODE_ID = "voice_node_id"
        const val KEY_VOICE_HUB_URL = "voice_hub_url"
        const val KEY_VOICE_KEYWORDS_B64 = "voice_keywords_b64"
        const val KEY_VOICE_KEYWORDS_SCORE = "voice_keywords_score"
        const val KEY_VOICE_KEYWORDS_THRESHOLD = "voice_keywords_threshold"
        const val KEY_VOICE_AUDIO_SOURCE = "voice_audio_source"

        const val DEFAULT_VOICE_ENABLED = true
        const val DEFAULT_NODE_ID = "ember"
        const val DEFAULT_HUB_BASE_URL = "https://hearth.local"
        const val DEFAULT_AUDIO_SOURCE = "auto"

        private val SUPPORTED_AUDIO_SOURCES = setOf(
            "auto",
            "voice_recognition",
            "unprocessed",
            "mic",
            "camcorder",
            "voice_communication"
        )

        fun deriveHubBaseUrl(startUrl: String?): String? {
            return MainActivity.extractOrigin(startUrl)
        }

        fun deriveNodeId(startUrl: String?): String? {
            if (startUrl.isNullOrBlank()) return null
            return try {
                val uri = URI(startUrl.trim())
                val rawQuery = uri.rawQuery ?: return null
                for (pair in rawQuery.split("&")) {
                    if (pair.isEmpty()) continue
                    val idx = pair.indexOf('=')
                    if (idx <= 0) continue
                    val key = URLDecoder.decode(pair.substring(0, idx), StandardCharsets.UTF_8.name())
                    if (key == "node") {
                        val decoded = URLDecoder.decode(
                            pair.substring(idx + 1),
                            StandardCharsets.UTF_8.name()
                        ).trim()
                        if (decoded.isNotEmpty()) {
                            return decoded
                        }
                    }
                }
                null
            } catch (_: Exception) {
                null
            }
        }

        fun normalizeHubBaseUrl(hubUrl: String?): String? {
            if (hubUrl.isNullOrBlank()) return null
            val trimmed = hubUrl.trim().trimEnd('/')
            return if (MainActivity.extractOrigin(trimmed) != null) trimmed else null
        }

        fun decodeKeywordsBase64(keywordsB64: String?): String? {
            if (keywordsB64.isNullOrBlank()) return null
            return try {
                val normalized = keywordsB64.trim().replace(Regex("\\s+"), "")
                if (normalized.isEmpty()) return null
                val bytes = Base64.getDecoder().decode(normalized)
                val decoded = String(bytes, StandardCharsets.UTF_8)
                if (decoded.isBlank()) null else decoded
            } catch (_: IllegalArgumentException) {
                null
            }
        }

        fun validatePositiveFloat(value: Float?): Float? {
            return if (value != null && value.isFinite() && value > 0.0f) value else null
        }

        fun normalizeAudioSource(raw: String?): String? {
            if (raw.isNullOrBlank()) return null
            val normalized = raw.trim().lowercase(Locale.ROOT)
            return if (normalized in SUPPORTED_AUDIO_SOURCES) normalized else null
        }

        fun resolve(
            startUrl: String?,
            intentEnabled: Boolean? = null,
            intentNodeId: String? = null,
            intentHubUrl: String? = null,
            intentKeywordsB64: String? = null,
            savedEnabled: Boolean? = null,
            savedNodeId: String? = null,
            savedHubUrl: String? = null,
            savedKeywordsB64: String? = null,
            intentKeywordsScore: Float? = null,
            intentKeywordsThreshold: Float? = null,
            savedKeywordsScore: Float? = null,
            savedKeywordsThreshold: Float? = null,
            intentAudioSource: String? = null,
            savedAudioSource: String? = null
        ): VoiceConfig {
            val enabled = intentEnabled ?: savedEnabled ?: DEFAULT_VOICE_ENABLED

            val nodeId = sequenceOf(
                intentNodeId?.trim(),
                savedNodeId?.trim(),
                deriveNodeId(startUrl),
                DEFAULT_NODE_ID
            ).firstOrNull { !it.isNullOrEmpty() } ?: DEFAULT_NODE_ID

            val hubBaseUrl = sequenceOf(
                normalizeHubBaseUrl(intentHubUrl),
                normalizeHubBaseUrl(savedHubUrl),
                deriveHubBaseUrl(startUrl),
                DEFAULT_HUB_BASE_URL
            ).firstOrNull { !it.isNullOrEmpty() } ?: DEFAULT_HUB_BASE_URL

            val keywordsText = decodeKeywordsBase64(intentKeywordsB64)
                ?: decodeKeywordsBase64(savedKeywordsB64)

            val keywordsScore = validatePositiveFloat(intentKeywordsScore)
                ?: validatePositiveFloat(savedKeywordsScore)
                ?: VoiceEarEngine.DEFAULT_KEYWORDS_SCORE

            val keywordsThreshold = validatePositiveFloat(intentKeywordsThreshold)
                ?: validatePositiveFloat(savedKeywordsThreshold)
                ?: VoiceEarEngine.DEFAULT_KEYWORDS_THRESHOLD

            val audioSource = normalizeAudioSource(intentAudioSource)
                ?: normalizeAudioSource(savedAudioSource)
                ?: DEFAULT_AUDIO_SOURCE

            return VoiceConfig(
                enabled = enabled,
                nodeId = nodeId,
                hubBaseUrl = hubBaseUrl,
                keywordsText = keywordsText,
                keywordsScore = keywordsScore,
                keywordsThreshold = keywordsThreshold,
                audioSource = audioSource
            )
        }

        fun resolveAndPersist(
            intent: Intent?,
            prefs: SharedPreferences,
            startUrl: String?
        ): VoiceConfig {
            val editor = prefs.edit()
            var dirty = false

            val intentEnabled: Boolean? = if (intent != null && intent.hasExtra(EXTRA_VOICE_ENABLED)) {
                val value = intent.getBooleanExtra(EXTRA_VOICE_ENABLED, DEFAULT_VOICE_ENABLED)
                editor.putBoolean(KEY_VOICE_ENABLED, value)
                dirty = true
                value
            } else {
                null
            }

            val intentNodeId = intent?.getStringExtra(EXTRA_VOICE_NODE_ID)?.trim()
            if (!intentNodeId.isNullOrEmpty()) {
                editor.putString(KEY_VOICE_NODE_ID, intentNodeId)
                dirty = true
            }

            val intentHubUrl = normalizeHubBaseUrl(intent?.getStringExtra(EXTRA_VOICE_HUB_URL))
            if (intentHubUrl != null) {
                editor.putString(KEY_VOICE_HUB_URL, intentHubUrl)
                dirty = true
            }

            val rawIntentKeywordsB64 = intent?.getStringExtra(EXTRA_VOICE_KEYWORDS_B64)?.trim()
            val intentKeywordsB64 = if (decodeKeywordsBase64(rawIntentKeywordsB64) != null) {
                editor.putString(KEY_VOICE_KEYWORDS_B64, rawIntentKeywordsB64)
                dirty = true
                rawIntentKeywordsB64
            } else {
                null
            }

            val intentKeywordsScore: Float? = if (intent != null && intent.hasExtra(EXTRA_VOICE_KEYWORDS_SCORE)) {
                val valid = validatePositiveFloat(intent.getFloatExtra(EXTRA_VOICE_KEYWORDS_SCORE, Float.NaN))
                if (valid != null) {
                    editor.putFloat(KEY_VOICE_KEYWORDS_SCORE, valid)
                    dirty = true
                }
                valid
            } else {
                null
            }

            val intentKeywordsThreshold: Float? = if (intent != null && intent.hasExtra(EXTRA_VOICE_KEYWORDS_THRESHOLD)) {
                val valid = validatePositiveFloat(intent.getFloatExtra(EXTRA_VOICE_KEYWORDS_THRESHOLD, Float.NaN))
                if (valid != null) {
                    editor.putFloat(KEY_VOICE_KEYWORDS_THRESHOLD, valid)
                    dirty = true
                }
                valid
            } else {
                null
            }

            val intentAudioSource = normalizeAudioSource(intent?.getStringExtra(EXTRA_VOICE_AUDIO_SOURCE))
            if (intentAudioSource != null) {
                editor.putString(KEY_VOICE_AUDIO_SOURCE, intentAudioSource)
                dirty = true
            }

            if (dirty) {
                editor.apply()
            }

            val savedEnabled = if (prefs.contains(KEY_VOICE_ENABLED)) {
                prefs.getBoolean(KEY_VOICE_ENABLED, DEFAULT_VOICE_ENABLED)
            } else {
                null
            }

            val savedKeywordsScore = if (prefs.contains(KEY_VOICE_KEYWORDS_SCORE)) {
                validatePositiveFloat(prefs.getFloat(KEY_VOICE_KEYWORDS_SCORE, Float.NaN))
            } else {
                null
            }

            val savedKeywordsThreshold = if (prefs.contains(KEY_VOICE_KEYWORDS_THRESHOLD)) {
                validatePositiveFloat(prefs.getFloat(KEY_VOICE_KEYWORDS_THRESHOLD, Float.NaN))
            } else {
                null
            }

            return resolve(
                startUrl = startUrl,
                intentEnabled = intentEnabled,
                intentNodeId = intentNodeId,
                intentHubUrl = intentHubUrl,
                intentKeywordsB64 = intentKeywordsB64,
                savedEnabled = savedEnabled,
                savedNodeId = prefs.getString(KEY_VOICE_NODE_ID, null),
                savedHubUrl = prefs.getString(KEY_VOICE_HUB_URL, null),
                savedKeywordsB64 = prefs.getString(KEY_VOICE_KEYWORDS_B64, null),
                intentKeywordsScore = intentKeywordsScore,
                intentKeywordsThreshold = intentKeywordsThreshold,
                savedKeywordsScore = savedKeywordsScore,
                savedKeywordsThreshold = savedKeywordsThreshold,
                intentAudioSource = intentAudioSource,
                savedAudioSource = prefs.getString(KEY_VOICE_AUDIO_SOURCE, null)
            )
        }
    }
}
