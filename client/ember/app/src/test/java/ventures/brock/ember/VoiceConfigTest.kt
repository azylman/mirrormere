package ventures.brock.ember

import android.content.Intent
import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * JUnit 4 unit tests for VoiceConfig audioSource normalization, resolution, and persistence.
 */
class VoiceConfigTest {

    @Test
    fun testNormalizeAudioSource() {
        assertEquals("auto", VoiceConfig.normalizeAudioSource("auto"))
        assertEquals("auto", VoiceConfig.normalizeAudioSource("  AUTO  "))
        assertEquals("voice_recognition", VoiceConfig.normalizeAudioSource("VOICE_RECOGNITION"))
        assertEquals("unprocessed", VoiceConfig.normalizeAudioSource("Unprocessed"))
        assertEquals("mic", VoiceConfig.normalizeAudioSource("MIC"))
        assertEquals("camcorder", VoiceConfig.normalizeAudioSource(" CamCorder "))
        assertEquals("voice_communication", VoiceConfig.normalizeAudioSource("voice_communication"))

        assertNull(VoiceConfig.normalizeAudioSource(null))
        assertNull(VoiceConfig.normalizeAudioSource(""))
        assertNull(VoiceConfig.normalizeAudioSource("   "))
        assertNull(VoiceConfig.normalizeAudioSource("default"))
        assertNull(VoiceConfig.normalizeAudioSource("invalid_source"))
    }

    @Test
    fun testResolveAudioSourcePriorityAndFallback() {
        val defaultConfig = VoiceConfig.resolve(startUrl = "https://hearth.local/display")
        assertEquals(VoiceConfig.DEFAULT_AUDIO_SOURCE, defaultConfig.audioSource)

        val intentOverridesSaved = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentAudioSource = "  UNPROCESSED  ",
            savedAudioSource = "mic"
        )
        assertEquals("unprocessed", intentOverridesSaved.audioSource)

        val invalidIntentFallsBackToSaved = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentAudioSource = "bogus",
            savedAudioSource = "CAMCORDER"
        )
        assertEquals("camcorder", invalidIntentFallsBackToSaved.audioSource)

        val invalidBothFallsBackToDefault = VoiceConfig.resolve(
            startUrl = "https://hearth.local/display",
            intentAudioSource = "   ",
            savedAudioSource = "bogus"
        )
        assertEquals("auto", invalidBothFallsBackToDefault.audioSource)
    }

    @Test
    fun testResolveAndPersistAudioSource() {
        val prefs = InMemorySharedPreferences()

        // Empty intent & prefs -> default "auto", nothing persisted.
        val initial = VoiceConfig.resolveAndPersist(
            intent = null,
            prefs = prefs,
            startUrl = "https://hearth.local/display"
        )
        assertEquals("auto", initial.audioSource)
        assertNull(prefs.getString(VoiceConfig.KEY_VOICE_AUDIO_SOURCE, null))

        // Valid intent extra persists canonical lowercase value.
        val setUnprocessed = VoiceConfig.resolveAndPersist(
            intent = FakeStringIntent(mapOf(VoiceConfig.EXTRA_VOICE_AUDIO_SOURCE to "  UNPROCESSED ")),
            prefs = prefs,
            startUrl = "https://hearth.local/display"
        )
        assertEquals("unprocessed", setUnprocessed.audioSource)
        assertEquals("unprocessed", prefs.getString(VoiceConfig.KEY_VOICE_AUDIO_SOURCE, null))

        // Invalid intent extra is ignored and preserves previously persisted value.
        val invalidIntent = VoiceConfig.resolveAndPersist(
            intent = FakeStringIntent(mapOf(VoiceConfig.EXTRA_VOICE_AUDIO_SOURCE to "not_a_source")),
            prefs = prefs,
            startUrl = "https://hearth.local/display"
        )
        assertEquals("unprocessed", invalidIntent.audioSource)
        assertEquals("unprocessed", prefs.getString(VoiceConfig.KEY_VOICE_AUDIO_SOURCE, null))

        // Absent intent extra reads back persisted value.
        val fromPrefs = VoiceConfig.resolveAndPersist(
            intent = null,
            prefs = prefs,
            startUrl = "https://hearth.local/display"
        )
        assertEquals("unprocessed", fromPrefs.audioSource)

        // Setting back to "auto" explicitly persists it.
        val resetAuto = VoiceConfig.resolveAndPersist(
            intent = FakeStringIntent(mapOf(VoiceConfig.EXTRA_VOICE_AUDIO_SOURCE to "auto")),
            prefs = prefs,
            startUrl = "https://hearth.local/display"
        )
        assertEquals("auto", resetAuto.audioSource)
        assertEquals("auto", prefs.getString(VoiceConfig.KEY_VOICE_AUDIO_SOURCE, null))
    }

    private class FakeStringIntent(
        private val stringExtras: Map<String, String?>
    ) : Intent() {
        override fun hasExtra(name: String?): Boolean = stringExtras.containsKey(name)
        override fun getStringExtra(name: String?): String? = stringExtras[name]
    }

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = LinkedHashMap<String, Any?>()

        override fun getAll(): MutableMap<String, *> = LinkedHashMap(data)
        override fun getString(key: String?, defValue: String?): String? =
            (data[key] as? String) ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            defValues
        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (data[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = data.containsKey(key)
        override fun registerOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) {}
        override fun unregisterOnSharedPreferenceChangeListener(
            listener: SharedPreferences.OnSharedPreferenceChangeListener?
        ) {}

        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val pending = LinkedHashMap<String, Any?>()
            private val removals = HashSet<String>()
            private var clearAll = false

            override fun putString(key: String?, value: String?) = apply {
                if (key != null) pending[key] = value
            }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = apply {
                if (key != null) pending[key] = value
            }
            override fun putLong(key: String?, value: Long) = apply {
                if (key != null) pending[key] = value
            }
            override fun putFloat(key: String?, value: Float) = apply {
                if (key != null) pending[key] = value
            }
            override fun putBoolean(key: String?, value: Boolean) = apply {
                if (key != null) pending[key] = value
            }
            override fun remove(key: String?) = apply {
                if (key != null) removals.add(key)
            }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean {
                apply()
                return true
            }
            override fun apply() {
                if (clearAll) data.clear()
                removals.forEach { data.remove(it) }
                pending.forEach { (k, v) ->
                    if (v == null) data.remove(k) else data[k] = v
                }
            }
        }
    }
}
