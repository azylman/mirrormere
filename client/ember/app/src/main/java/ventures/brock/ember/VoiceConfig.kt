package ventures.brock.ember

import android.content.Intent
import android.content.SharedPreferences
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Base64

/**
 * Runtime voice configuration resolved from ADB intent extras, SharedPreferences,
 * and start_url defaults.
 */
data class VoiceConfig(
    val enabled: Boolean = DEFAULT_VOICE_ENABLED,
    val nodeId: String = DEFAULT_NODE_ID,
    val hubBaseUrl: String = DEFAULT_HUB_BASE_URL,
    val keywordsText: String? = null
) {
    companion object {
        const val EXTRA_VOICE_ENABLED = "voice_enabled"
        const val EXTRA_VOICE_NODE_ID = "voice_node_id"
        const val EXTRA_VOICE_HUB_URL = "voice_hub_url"
        const val EXTRA_VOICE_KEYWORDS_B64 = "voice_keywords_b64"

        const val KEY_VOICE_ENABLED = "voice_enabled"
        const val KEY_VOICE_NODE_ID = "voice_node_id"
        const val KEY_VOICE_HUB_URL = "voice_hub_url"
        const val KEY_VOICE_KEYWORDS_B64 = "voice_keywords_b64"

        const val DEFAULT_VOICE_ENABLED = true
        const val DEFAULT_NODE_ID = "ember"
        const val DEFAULT_HUB_BASE_URL = "https://hearth.local"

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

        fun resolve(
            startUrl: String?,
            intentEnabled: Boolean? = null,
            intentNodeId: String? = null,
            intentHubUrl: String? = null,
            intentKeywordsB64: String? = null,
            savedEnabled: Boolean? = null,
            savedNodeId: String? = null,
            savedHubUrl: String? = null,
            savedKeywordsB64: String? = null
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

            return VoiceConfig(
                enabled = enabled,
                nodeId = nodeId,
                hubBaseUrl = hubBaseUrl,
                keywordsText = keywordsText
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

            if (dirty) {
                editor.apply()
            }

            val savedEnabled = if (prefs.contains(KEY_VOICE_ENABLED)) {
                prefs.getBoolean(KEY_VOICE_ENABLED, DEFAULT_VOICE_ENABLED)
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
                savedKeywordsB64 = prefs.getString(KEY_VOICE_KEYWORDS_B64, null)
            )
        }
    }
}
