package ventures.brock.ember

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log

/**
 * Pure state-transition outcome returned by [AmbientLightMonitor.evaluateAmbientTransition].
 */
data class AmbientTransitionDecision(
    val nextIsDimmed: Boolean,
    val nextCandidateSinceMs: Long?,
    val transitioned: Boolean
)

/**
 * Hardware ambient-light monitor backed by [Sensor.TYPE_LIGHT].
 *
 * Uses hysteresis (`darkLux < brightLux`) and a continuous dwell debounce window (`debounceMs`)
 * to prevent display strobing on coarse stepped light sensors (for example, sensors that flicker
 * between 10.0 and 160.0 lux within 200 ms).
 *
 * Because `Sensor.TYPE_LIGHT` is typically an on-change sensor, a main-thread timer is scheduled
 * whenever a candidate transition begins so the transition still completes if the sensor emits a
 * single reading and then stays silent.
 *
 * Enforces zero Wi-Fi dependencies and requires no runtime permissions.
 */
class AmbientLightMonitor(
    private val context: Context,
    var listener: Listener? = null,
    private val clockMs: () -> Long = { SystemClock.elapsedRealtime() },
    private val mainHandlerProvider: () -> Handler? = {
        try {
            Looper.getMainLooper()?.let { Handler(it) }
        } catch (_: Exception) {
            null
        }
    }
) : SensorEventListener {

    interface Listener {
        fun onAmbientStateChanged(isDark: Boolean, lux: Double)
    }

    companion object {
        private const val TAG = "AmbientLightMonitor"

        /**
         * Pure hysteresis + dwell-debounce transition evaluator for ambient lux readings.
         *
         * - Transitions `false -> true` (dim) only after `lux <= darkLux` continuously for
         *   at least `debounceMs`.
         * - Transitions `true -> false` (bright) only after `lux >= brightLux` continuously for
         *   at least `debounceMs`.
         * - Any reading leaving the candidate side resets `candidateSinceMs` to `null`.
         * - Rejects non-finite readings, negative lux values, and invalid hysteresis
         *   (`darkLux >= brightLux`) without transitioning.
         */
        fun evaluateAmbientTransition(
            lux: Double,
            isDimmed: Boolean,
            darkLux: Double,
            brightLux: Double,
            nowMs: Long,
            candidateSinceMs: Long?,
            debounceMs: Long
        ): AmbientTransitionDecision {
            if (!lux.isFinite() || lux < 0.0) {
                return AmbientTransitionDecision(
                    nextIsDimmed = isDimmed,
                    nextCandidateSinceMs = null,
                    transitioned = false
                )
            }
            if (!darkLux.isFinite() || !brightLux.isFinite() || darkLux < 0.0 || darkLux >= brightLux) {
                return AmbientTransitionDecision(
                    nextIsDimmed = isDimmed,
                    nextCandidateSinceMs = null,
                    transitioned = false
                )
            }
            val effectiveDebounceMs = debounceMs.coerceAtLeast(0L)

            return if (!isDimmed) {
                if (lux <= darkLux) {
                    val since = candidateSinceMs ?: nowMs
                    if (nowMs - since >= effectiveDebounceMs) {
                        AmbientTransitionDecision(
                            nextIsDimmed = true,
                            nextCandidateSinceMs = null,
                            transitioned = true
                        )
                    } else {
                        AmbientTransitionDecision(
                            nextIsDimmed = false,
                            nextCandidateSinceMs = since,
                            transitioned = false
                        )
                    }
                } else {
                    AmbientTransitionDecision(
                        nextIsDimmed = false,
                        nextCandidateSinceMs = null,
                        transitioned = false
                    )
                }
            } else {
                if (lux >= brightLux) {
                    val since = candidateSinceMs ?: nowMs
                    if (nowMs - since >= effectiveDebounceMs) {
                        AmbientTransitionDecision(
                            nextIsDimmed = false,
                            nextCandidateSinceMs = null,
                            transitioned = true
                        )
                    } else {
                        AmbientTransitionDecision(
                            nextIsDimmed = true,
                            nextCandidateSinceMs = since,
                            transitioned = false
                        )
                    }
                } else {
                    AmbientTransitionDecision(
                        nextIsDimmed = true,
                        nextCandidateSinceMs = null,
                        transitioned = false
                    )
                }
            }
        }
    }

    private val sensorManager: SensorManager? by lazy {
        try {
            context.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        } catch (_: Exception) {
            null
        }
    }

    private val lightSensor: Sensor? by lazy {
        sensorManager?.getDefaultSensor(Sensor.TYPE_LIGHT)
    }

    private var config: AmbientLightConfig = AmbientLightConfig()
    private var handler: Handler? = null

    @Volatile
    var isRunning: Boolean = false
        private set

    @Volatile
    var isDimmed: Boolean = false
        private set

    @Volatile
    var lastLux: Double? = null
        private set

    private var candidateSinceMs: Long? = null

    private val pendingTransitionRunnable = Runnable {
        val currentLux = lastLux ?: return@Runnable
        if (!isRunning) return@Runnable
        processLuxReading(currentLux, clockMs())
    }

    val hasLightSensor: Boolean
        get() = lightSensor != null

    @Synchronized
    fun start(ambientConfig: AmbientLightConfig) {
        config = ambientConfig
        if (!ambientConfig.enabled) {
            stop()
            return
        }
        val sensor = lightSensor
        val manager = sensorManager
        if (sensor == null || manager == null) {
            Log.i(TAG, "No Sensor.TYPE_LIGHT available; ambient light monitor inactive")
            stop()
            return
        }

        if (isRunning) {
            cancelPendingTransition()
            candidateSinceMs = null
            lastLux?.let { processLuxReading(it, clockMs()) }
            return
        }

        handler = mainHandlerProvider()
        val registered = try {
            manager.registerListener(this, sensor, SensorManager.SENSOR_DELAY_NORMAL)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to register Sensor.TYPE_LIGHT listener", e)
            false
        }
        if (registered) {
            isRunning = true
            candidateSinceMs = null
            Log.i(
                TAG,
                "AmbientLightMonitor started (darkLux=${ambientConfig.darkLux}, " +
                    "brightLux=${ambientConfig.brightLux}, debounceMs=${ambientConfig.debounceMs})"
            )
        } else {
            Log.w(TAG, "SensorManager declined Sensor.TYPE_LIGHT registration")
        }
    }

    @Synchronized
    fun stop() {
        cancelPendingTransition()
        candidateSinceMs = null
        if (!isRunning) return
        isRunning = false
        try {
            sensorManager?.unregisterListener(this)
        } catch (e: Exception) {
            Log.w(TAG, "Error unregistering Sensor.TYPE_LIGHT listener", e)
        }
        Log.i(TAG, "AmbientLightMonitor stopped")
    }

    @Synchronized
    fun resetDimState() {
        cancelPendingTransition()
        candidateSinceMs = null
        isDimmed = false
    }

    override fun onSensorChanged(event: SensorEvent?) {
        if (event?.sensor?.type != Sensor.TYPE_LIGHT) return
        val values = event.values
        if (values == null || values.isEmpty()) return
        val lux = values[0].toDouble()
        processLuxReading(lux, clockMs())
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        // No-op: accuracy changes do not represent lux transitions.
    }

    @Synchronized
    internal fun processLuxReading(lux: Double, nowMs: Long) {
        if (!isRunning || !config.enabled) return
        cancelPendingTransition()
        lastLux = lux

        val decision = evaluateAmbientTransition(
            lux = lux,
            isDimmed = isDimmed,
            darkLux = config.darkLux,
            brightLux = config.brightLux,
            nowMs = nowMs,
            candidateSinceMs = candidateSinceMs,
            debounceMs = config.debounceMs
        )

        isDimmed = decision.nextIsDimmed
        candidateSinceMs = decision.nextCandidateSinceMs

        if (decision.transitioned) {
            val targetDark = decision.nextIsDimmed
            dispatchAmbientStateChanged(targetDark, lux)
        } else if (decision.nextCandidateSinceMs != null) {
            val remainingMs = (config.debounceMs - (nowMs - decision.nextCandidateSinceMs)).coerceAtLeast(0L)
            handler?.postDelayed(pendingTransitionRunnable, remainingMs)
        }
    }

    private fun cancelPendingTransition() {
        handler?.removeCallbacks(pendingTransitionRunnable)
    }

    private fun dispatchAmbientStateChanged(isDark: Boolean, lux: Double) {
        val activeHandler = handler
        if (activeHandler != null && Looper.myLooper() != activeHandler.looper) {
            activeHandler.post { listener?.onAmbientStateChanged(isDark, lux) }
        } else {
            listener?.onAmbientStateChanged(isDark, lux)
        }
    }
}
