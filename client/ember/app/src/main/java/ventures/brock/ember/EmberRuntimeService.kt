package ventures.brock.ember

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.Log
import java.util.Calendar
import kotlin.math.roundToInt

/**
 * Foreground service hosting EMBER's background runtime while Chrome owns the foreground window
 * in Trusted Web Activity (TWA) mode:
 * - [VoiceEarEngine] wake-word detection and voice interaction loop
 * - [AmbientLightMonitor] (with [MotionLumaMonitor] fallback when no light sensor exists)
 * - [EmberLocalBridgeServer] on 127.0.0.1:8766
 * - System brightness dimming/wake via [Settings.System] when WRITE_SETTINGS is granted
 * - OTA APK installation via [MainActivity.performOtaInstall]
 *
 * The web client (sibling PR in this build) calls `/ember-bridge/` endpoints over loopback when
 * `window.EmberBridge` is absent; touch-based wake and idle-timer reset in TWA mode rely on the
 * web client posting to `/ember-bridge/wake`.
 */
class EmberRuntimeService : Service() {

    companion object {
        private const val TAG = "EmberRuntimeService"
        private const val NOTIFICATION_CHANNEL_ID = "ember_runtime"
        private const val NOTIFICATION_ID = 1001
        private const val DEFAULT_SYSTEM_BRIGHTNESS = 255
        private const val MIN_SYSTEM_BRIGHTNESS = 1
        private const val MAX_SYSTEM_BRIGHTNESS = 255

        const val ACTION_START = "ventures.brock.ember.action.START_RUNTIME"
        const val ACTION_STOP = "ventures.brock.ember.action.STOP_RUNTIME"
        const val KEY_SAVED_SYSTEM_BRIGHTNESS = "twa_saved_system_brightness"
        const val KEY_SAVED_SYSTEM_BRIGHTNESS_MODE = "twa_saved_system_brightness_mode"
        const val WRITE_SETTINGS_GRANT_HINT =
            "adb shell appops set ventures.brock.ember WRITE_SETTINGS allow"

        internal fun normalizedBrightnessToSystemValue(brightness: Float): Int {
            val clamped = brightness.coerceIn(
                DisplayPowerConfig.MIN_BRIGHTNESS,
                DisplayPowerConfig.MAX_BRIGHTNESS
            )
            return (clamped * MAX_SYSTEM_BRIGHTNESS.toFloat())
                .roundToInt()
                .coerceIn(MIN_SYSTEM_BRIGHTNESS, MAX_SYSTEM_BRIGHTNESS)
        }

        internal fun resolveForegroundServiceType(
            sdkInt: Int,
            hasAudioPermission: Boolean,
            hasCameraPermission: Boolean
        ): Int {
            var type = if (sdkInt >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            } else {
                0
            }
            if (hasAudioPermission) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            if (hasCameraPermission) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            }
            return type
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var bridgeServer: EmberLocalBridgeServer? = null
    private var voiceEarEngine: VoiceEarEngine? = null
    private var ambientLightMonitor: AmbientLightMonitor? = null
    private var motionLumaMonitor: MotionLumaMonitor? = null

    @Volatile
    private var activeStartUrl: String = MainActivity.DEFAULT_START_URL

    @Volatile
    private var activeVoiceConfig: VoiceConfig = VoiceConfig()

    @Volatile
    private var activeDisplayPolicy: DisplayPowerConfig = DisplayPowerConfig()

    @Volatile
    private var displayState: DisplayState = DisplayState.AWAKE

    private var lastWakeTime: Long = 0L
    private var lastTouchOrWakeTime: Long = 0L
    private var wasInNightWindow: Boolean = false
    private var pendingVoiceStops: Int = 0
    private var startVoiceWhenStopped: Boolean = false
    private var isStopping: Boolean = false

    private val idleRunnable = Runnable {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || policy.idleTimeoutMs <= 0L) return@Runnable
        val now = System.currentTimeMillis()
        if (displayState == DisplayState.AWAKE && (now - lastTouchOrWakeTime) >= policy.idleTimeoutMs) {
            Log.i(TAG, "Idle timeout reached (${policy.idleTimeoutMs} ms) - applying ${policy.mode.wireValue}")
            applyPolicyTargetState()
        }
    }

    private val nightScheduleRunnable = object : Runnable {
        override fun run() {
            evaluateNightSchedule()
            mainHandler.postDelayed(this, MainActivity.NIGHT_CHECK_INTERVAL_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        restoreSystemBrightnessIfSaved()
        ensureNotificationChannel()

        ambientLightMonitor = AmbientLightMonitor(
            context = this,
            listener = object : AmbientLightMonitor.Listener {
                override fun onAmbientStateChanged(isDark: Boolean, lux: Double) {
                    handleAmbientLightTransition(isDark, lux)
                }
            }
        )

        motionLumaMonitor = MotionLumaMonitor(
            context = this,
            listener = object : MotionLumaMonitor.Listener {
                override fun onMotionDetected() {
                    if (MainActivity.shouldWakeOnTouch(displayState, activeDisplayPolicy)) {
                        wake()
                    }
                }

                override fun onAmbientLuma(avgLuma: Double) {
                    handleAmbientLuma(avgLuma)
                }
            }
        )

        bridgeServer = EmberLocalBridgeServer(
            handler = object : EmberLocalBridgeServer.Handler {
                override fun getVersion(): EmberBridgeVersion = readAppVersion()

                override fun setDisplayPolicy(policyJson: String): Boolean {
                    val parsed = DisplayPowerConfig.fromJson(policyJson) ?: return false
                    mainHandler.post {
                        if (!isStopping) {
                            applyDisplayPolicy(parsed, persist = true)
                        }
                    }
                    return true
                }

                override fun installOta(apkUrl: String): Boolean {
                    val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
                    val startUrl = activeStartUrl
                    val extraOrigins = prefs.getString(MainActivity.KEY_BRIDGE_ORIGINS, null)
                    val otaEnabled = prefs.getBoolean(MainActivity.KEY_OTA_ENABLED, MainActivity.DEFAULT_OTA_ENABLED)
                    if (!MainActivity.isOtaUrlAllowed(apkUrl, startUrl, extraOrigins, otaEnabled)) {
                        Log.w(TAG, "Blocked OTA APK install request via HTTP bridge: url=$apkUrl, otaEnabled=$otaEnabled")
                        return false
                    }
                    MainActivity.performOtaInstall(
                        context = applicationContext,
                        apkUrl = apkUrl,
                        startUrl = startUrl,
                        extraOrigins = extraOrigins,
                        otaEnabled = otaEnabled
                    )
                    return true
                }

                override fun setBrightness(brightness: Float): Boolean {
                    if (!Settings.System.canWrite(this@EmberRuntimeService)) {
                        Log.w(
                            TAG,
                            "WRITE_SETTINGS not granted; rejecting /ember-bridge/brightness. Grant via: $WRITE_SETTINGS_GRANT_HINT"
                        )
                        return false
                    }
                    mainHandler.post {
                        if (!isStopping) {
                            applySystemBrightness(brightness)
                        }
                    }
                    return true
                }

                override fun wake() {
                    mainHandler.post {
                        if (!isStopping) {
                            this@EmberRuntimeService.wake()
                        }
                    }
                }

                override fun sleep() {
                    mainHandler.post {
                        if (!isStopping) {
                            this@EmberRuntimeService.sleep()
                        }
                    }
                }
            },
            startUrlProvider = { activeStartUrl },
            extraOriginsProvider = {
                getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
                    .getString(MainActivity.KEY_BRIDGE_ORIGINS, null)
            },
            requestedPort = EmberLocalBridgeServer.DEFAULT_PORT,
            logger = { msg -> Log.i(TAG, msg) }
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopRuntimeAndSelf()
            return START_NOT_STICKY
        }

        isStopping = false
        if (!startForegroundCompat()) {
            stopSelf()
            return START_NOT_STICKY
        }

        val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val savedStartUrl = prefs.getString(MainActivity.KEY_START_URL, null)
        val (resolvedUrl, urlToPersist) = MainActivity.resolveStartUrlValue(
            intentUrl = intent?.getStringExtra(MainActivity.EXTRA_START_URL),
            savedUrl = savedStartUrl,
            defaultUrl = MainActivity.DEFAULT_START_URL
        )
        if (urlToPersist != null) {
            prefs.edit().putString(MainActivity.KEY_START_URL, urlToPersist).apply()
        }
        activeStartUrl = resolvedUrl

        if (intent != null && intent.hasExtra(MainActivity.EXTRA_BRIDGE_ORIGINS)) {
            intent.getStringExtra(MainActivity.EXTRA_BRIDGE_ORIGINS)?.let { origins ->
                prefs.edit().putString(MainActivity.KEY_BRIDGE_ORIGINS, origins.trim()).apply()
            }
        }
        if (intent != null && intent.hasExtra(MainActivity.EXTRA_OTA_ENABLED)) {
            val rawOta = MainActivity.readBooleanExtra(intent, MainActivity.EXTRA_OTA_ENABLED, MainActivity.DEFAULT_OTA_ENABLED)
            if (rawOta != null) {
                prefs.edit().putBoolean(MainActivity.KEY_OTA_ENABLED, rawOta).apply()
            }
        }

        val previousVoiceConfig = activeVoiceConfig
        val updatedVoiceConfig = VoiceConfig.resolveAndPersist(intent, prefs, resolvedUrl)
        activeVoiceConfig = updatedVoiceConfig

        activeDisplayPolicy = MainActivity.resolveDisplayPolicyFromPrefs(prefs)
        startPolicyMonitorsAndTimers()
        startBridgeServer()

        if (previousVoiceConfig != updatedVoiceConfig) {
            restartVoiceEngine()
        } else {
            startVoiceEngine()
        }

        return START_STICKY
    }

    override fun onDestroy() {
        isStopping = true
        stopBridgeServer()
        stopMotionMonitor()
        stopAmbientLightMonitor(resetState = false)
        stopVoiceEngine(restartAfterStop = false)
        stopNightScheduleCheck()
        restoreSystemBrightnessIfSaved()
        mainHandler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    private fun stopRuntimeAndSelf() {
        isStopping = true
        stopBridgeServer()
        stopMotionMonitor()
        stopAmbientLightMonitor(resetState = false)
        stopVoiceEngine(restartAfterStop = false)
        stopNightScheduleCheck()
        restoreSystemBrightnessIfSaved()
        mainHandler.removeCallbacksAndMessages(null)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun startForegroundCompat(): Boolean {
        val notification = buildNotification()
        val hasAudioPermission =
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        val hasCameraPermission =
            checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        val fgsType = resolveForegroundServiceType(
            sdkInt = Build.VERSION.SDK_INT,
            hasAudioPermission = hasAudioPermission,
            hasCameraPermission = hasCameraPermission
        )
        if (!hasAudioPermission) {
            Log.w(TAG, "RECORD_AUDIO not granted yet; omitting microphone foreground service type")
        }
        if (!hasCameraPermission) {
            Log.w(TAG, "CAMERA not granted yet; omitting camera foreground service type")
        }

        try {
            if (fgsType != 0) {
                startForeground(NOTIFICATION_ID, notification, fgsType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            return true
        } catch (e: SecurityException) {
            Log.w(TAG, "Unable to promote foreground service with type=$fgsType", e)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
                fgsType != ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            ) {
                return try {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                    )
                    Log.i(TAG, "Started foreground service with specialUse type only")
                    true
                } catch (fallbackErr: Exception) {
                    Log.e(TAG, "Failed to start foreground service even with specialUse type", fallbackErr)
                    false
                }
            }
            return false
        } catch (e: IllegalStateException) {
            Log.e(TAG, "Foreground service start disallowed in current state", e)
            return false
        }
    }

    private fun ensureNotificationChannel() {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val existing = manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID)
        if (existing != null) return
        val channel = NotificationChannel(
            NOTIFICATION_CHANNEL_ID,
            "EMBER Runtime",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps EMBER voice detection, ambient dimming, and local bridge active in TWA mode"
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        return Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
            .setContentTitle("EMBER Kiosk Runtime")
            .setContentText("Local bridge and ambient/voice services active")
            .setSmallIcon(android.R.drawable.sym_def_app_icon)
            .setOngoing(true)
            .build()
    }

    private fun startBridgeServer() {
        try {
            bridgeServer?.start()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start EmberLocalBridgeServer", e)
        }
    }

    private fun stopBridgeServer() {
        try {
            bridgeServer?.stop()
        } catch (e: Exception) {
            Log.w(TAG, "Failed to stop EmberLocalBridgeServer", e)
        }
    }

    private fun readAppVersion(): EmberBridgeVersion {
        return try {
            @Suppress("DEPRECATION")
            val info = packageManager.getPackageInfo(packageName, 0)
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.longVersionCode
            } else {
                @Suppress("DEPRECATION")
                info.versionCode.toLong()
            }
            EmberBridgeVersion(
                versionCode = code.coerceAtLeast(0L),
                versionName = info.versionName ?: ""
            )
        } catch (e: Exception) {
            Log.w(TAG, "Failed to read package version info", e)
            EmberBridgeVersion(0L, "")
        }
    }

    private fun applySystemBrightness(brightness: Float) {
        if (!Settings.System.canWrite(this)) {
            Log.w(
                TAG,
                "WRITE_SETTINGS permission not granted; skipping system brightness change ($brightness). Grant via: $WRITE_SETTINGS_GRANT_HINT"
            )
            return
        }
        if (brightness < 0f) {
            restoreSystemBrightnessIfSaved()
            return
        }
        val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        val resolver = contentResolver
        try {
            if (!prefs.contains(KEY_SAVED_SYSTEM_BRIGHTNESS) || !prefs.contains(KEY_SAVED_SYSTEM_BRIGHTNESS_MODE)) {
                val origBrightness = try {
                    Settings.System.getInt(resolver, Settings.System.SCREEN_BRIGHTNESS)
                } catch (_: Settings.SettingNotFoundException) {
                    DEFAULT_SYSTEM_BRIGHTNESS
                }
                val origMode = try {
                    Settings.System.getInt(resolver, Settings.System.SCREEN_BRIGHTNESS_MODE)
                } catch (_: Settings.SettingNotFoundException) {
                    Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
                }
                prefs.edit()
                    .putInt(KEY_SAVED_SYSTEM_BRIGHTNESS, origBrightness)
                    .putInt(KEY_SAVED_SYSTEM_BRIGHTNESS_MODE, origMode)
                    .apply()
            }
            val systemValue = normalizedBrightnessToSystemValue(brightness)
            Settings.System.putInt(
                resolver,
                Settings.System.SCREEN_BRIGHTNESS_MODE,
                Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
            )
            Settings.System.putInt(
                resolver,
                Settings.System.SCREEN_BRIGHTNESS,
                systemValue
            )
            Log.i(TAG, "Applied system brightness (normalized=$brightness, system=$systemValue)")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to write system brightness ($brightness)", e)
        }
    }

    private fun restoreSystemBrightnessIfSaved() {
        val prefs = getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE)
        if (!prefs.contains(KEY_SAVED_SYSTEM_BRIGHTNESS) && !prefs.contains(KEY_SAVED_SYSTEM_BRIGHTNESS_MODE)) {
            return
        }
        if (!Settings.System.canWrite(this)) {
            Log.w(TAG, "WRITE_SETTINGS not granted; cannot restore saved system brightness")
            return
        }
        val restoreValue = prefs.getInt(KEY_SAVED_SYSTEM_BRIGHTNESS, DEFAULT_SYSTEM_BRIGHTNESS)
        val restoreMode = prefs.getInt(
            KEY_SAVED_SYSTEM_BRIGHTNESS_MODE,
            Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
        )
        try {
            val resolver = contentResolver
            Settings.System.putInt(resolver, Settings.System.SCREEN_BRIGHTNESS, restoreValue)
            Settings.System.putInt(resolver, Settings.System.SCREEN_BRIGHTNESS_MODE, restoreMode)
            prefs.edit()
                .remove(KEY_SAVED_SYSTEM_BRIGHTNESS)
                .remove(KEY_SAVED_SYSTEM_BRIGHTNESS_MODE)
                .apply()
            Log.i(TAG, "Restored system brightness (value=$restoreValue, mode=$restoreMode)")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to restore system brightness", e)
        }
    }

    private fun applyPolicyTargetState() {
        when (activeDisplayPolicy.mode) {
            DisplayMode.DIM -> dim()
            DisplayMode.SLEEP -> sleep()
            DisplayMode.NONE -> wake()
        }
    }

    private fun dim() {
        displayState = DisplayState.DIM
        applySystemBrightness(activeDisplayPolicy.dimBrightness)
    }

    private fun sleep() {
        if (displayState == DisplayState.SLEEP) return
        displayState = DisplayState.SLEEP
        applySystemBrightness(MainActivity.SLEEP_BRIGHTNESS)
    }

    private fun wake() {
        val now = System.currentTimeMillis()
        lastWakeTime = now
        lastTouchOrWakeTime = now
        resetIdleTimer()
        if (displayState == DisplayState.AWAKE) return
        displayState = DisplayState.AWAKE
        applySystemBrightness(MainActivity.AWAKE_BRIGHTNESS)
    }

    private fun applyDisplayPolicy(policy: DisplayPowerConfig, persist: Boolean) {
        activeDisplayPolicy = policy
        if (persist) {
            MainActivity.persistDisplayPolicy(
                getSharedPreferences(MainActivity.PREFS_NAME, Context.MODE_PRIVATE),
                policy
            )
        }
        if (!policy.isActivePolicy) {
            stopAmbientLightMonitor(resetState = true)
            stopMotionMonitor()
            stopNightScheduleCheck()
            mainHandler.removeCallbacks(idleRunnable)
            wasInNightWindow = false
            wake()
            return
        }

        startPolicyMonitorsAndTimers()
        val (startMin, endMin) = resolveNightSchedule()
        val cal = Calendar.getInstance()
        val inNight = MainActivity.isNightQuietHours(
            cal.get(Calendar.HOUR_OF_DAY),
            cal.get(Calendar.MINUTE),
            startMin,
            endMin
        )
        val ambientDark = policy.ambientLight.enabled && (ambientLightMonitor?.isDimmed == true)
        if (inNight || ambientDark) {
            applyPolicyTargetState()
        } else if (displayState != DisplayState.AWAKE &&
            !policy.nightSchedule.isEnabled &&
            !policy.ambientLight.enabled &&
            policy.idleTimeoutSeconds <= 0
        ) {
            wake()
        } else if (displayState == DisplayState.DIM && policy.mode == DisplayMode.SLEEP) {
            sleep()
        } else if (displayState == DisplayState.SLEEP && policy.mode == DisplayMode.DIM) {
            dim()
        } else if (displayState == DisplayState.DIM) {
            dim()
        }
    }

    private fun startPolicyMonitorsAndTimers() {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy) {
            stopAmbientLightMonitor(resetState = true)
            stopMotionMonitor()
            stopNightScheduleCheck()
            mainHandler.removeCallbacks(idleRunnable)
            return
        }
        if (policy.ambientLight.enabled) {
            ambientLightMonitor?.start(policy.ambientLight)
        } else {
            stopAmbientLightMonitor(resetState = true)
        }
        val hasLightSensor = ambientLightMonitor?.hasLightSensor == true
        val hasCamera = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (hasCamera && MainActivity.shouldRunMotionMonitor(policy, hasLightSensor)) {
            startMotionMonitor()
        } else {
            stopMotionMonitor()
        }
        resetIdleTimer()
        if (policy.nightSchedule.isEnabled) {
            startNightScheduleCheck()
        } else {
            stopNightScheduleCheck()
            wasInNightWindow = false
        }
    }

    private fun stopAmbientLightMonitor(resetState: Boolean) {
        try {
            ambientLightMonitor?.stop()
            if (resetState) {
                ambientLightMonitor?.resetDimState()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop AmbientLightMonitor", e)
        }
    }

    private fun startMotionMonitor() {
        try {
            val monitor = motionLumaMonitor ?: return
            if (!monitor.running) {
                monitor.start()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start MotionLumaMonitor", e)
        }
    }

    private fun stopMotionMonitor() {
        try {
            val monitor = motionLumaMonitor ?: return
            if (monitor.running) {
                monitor.stop()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to stop MotionLumaMonitor", e)
        }
    }

    private fun resetIdleTimer() {
        mainHandler.removeCallbacks(idleRunnable)
        val policy = activeDisplayPolicy
        if (policy.isActivePolicy && policy.idleTimeoutMs > 0L) {
            mainHandler.postDelayed(idleRunnable, policy.idleTimeoutMs)
        }
    }

    private fun startNightScheduleCheck() {
        mainHandler.removeCallbacks(nightScheduleRunnable)
        evaluateNightSchedule()
        mainHandler.postDelayed(nightScheduleRunnable, MainActivity.NIGHT_CHECK_INTERVAL_MS)
    }

    private fun stopNightScheduleCheck() {
        mainHandler.removeCallbacks(nightScheduleRunnable)
    }

    private fun resolveNightSchedule(): Pair<Int, Int> {
        val schedule = activeDisplayPolicy.nightSchedule
        return Pair(schedule.startMinutes ?: -1, schedule.endMinutes ?: -1)
    }

    private fun evaluateNightSchedule() {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.nightSchedule.isEnabled) {
            wasInNightWindow = false
            return
        }
        val cal = Calendar.getInstance()
        val (startMin, endMin) = resolveNightSchedule()
        val decision = MainActivity.decideNightSchedule(
            hour = cal.get(Calendar.HOUR_OF_DAY),
            minute = cal.get(Calendar.MINUTE),
            startMinutes = startMin,
            endMinutes = endMin,
            wasInNightWindow = wasInNightWindow,
            isAsleep = displayState != DisplayState.AWAKE,
            nowMs = System.currentTimeMillis(),
            lastTouchOrWakeTimeMs = lastTouchOrWakeTime,
            idleTimeoutMs = policy.idleTimeoutMs
        )
        when (decision.action) {
            NightScheduleAction.WAKE -> {
                val ambientStillDark = policy.ambientLight.enabled && (ambientLightMonitor?.isDimmed == true)
                if (!ambientStillDark) {
                    wake()
                }
            }
            NightScheduleAction.SLEEP -> applyPolicyTargetState()
            NightScheduleAction.NONE -> {}
        }
        wasInNightWindow = decision.inNightWindow
    }

    private fun handleAmbientLightTransition(isDark: Boolean, lux: Double) {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.ambientLight.enabled) return
        if (isDark) {
            Log.i(TAG, "Ambient light dark (lux=$lux) - applying ${policy.mode.wireValue}")
            applyPolicyTargetState()
        } else {
            val cal = Calendar.getInstance()
            val (startMin, endMin) = resolveNightSchedule()
            val inNight = MainActivity.isNightQuietHours(
                cal.get(Calendar.HOUR_OF_DAY),
                cal.get(Calendar.MINUTE),
                startMin,
                endMin
            )
            if (!inNight) {
                Log.i(TAG, "Ambient light bright (lux=$lux) - waking")
                wake()
            }
        }
    }

    private fun handleAmbientLuma(avgLuma: Double) {
        val policy = activeDisplayPolicy
        if (!policy.isActivePolicy || !policy.ambientLight.enabled || ambientLightMonitor?.hasLightSensor == true) {
            return
        }
        if (MainActivity.shouldSleepOnAmbientLuma(
                avgLuma = avgLuma,
                isAsleep = displayState != DisplayState.AWAKE,
                nowMs = System.currentTimeMillis(),
                lastWakeTimeMs = lastWakeTime,
                threshold = MainActivity.DARKNESS_LUMA_THRESHOLD,
                gracePeriodMs = MainActivity.WAKE_GRACE_PERIOD_MS
            )
        ) {
            applyPolicyTargetState()
        }
    }

    private fun startVoiceEngine() {
        val hasAudioPermission =
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (!activeVoiceConfig.enabled || !hasAudioPermission) {
            startVoiceWhenStopped = false
            return
        }
        if (pendingVoiceStops > 0) {
            startVoiceWhenStopped = true
            return
        }
        try {
            val existing = voiceEarEngine
            if (existing != null && existing.isRunning) {
                return
            }
            if (existing != null) {
                stopVoiceEngine(restartAfterStop = true)
                return
            }
            val engine = VoiceEarEngine(
                context = applicationContext,
                voiceConfig = activeVoiceConfig,
                onWakeWordDetected = { keyword ->
                    Log.i(TAG, "Voice wake detected ($keyword) - waking display")
                    mainHandler.post { wake() }
                }
            )
            voiceEarEngine = engine
            engine.start()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start VoiceEarEngine in service", e)
        }
    }

    private fun stopVoiceEngine(restartAfterStop: Boolean) {
        val engine = voiceEarEngine
        voiceEarEngine = null
        startVoiceWhenStopped = restartAfterStop
        if (engine == null) {
            if (pendingVoiceStops == 0 && restartAfterStop && !isStopping) {
                startVoiceWhenStopped = false
                startVoiceEngine()
            }
            return
        }
        pendingVoiceStops += 1
        try {
            engine.stop {
                mainHandler.post {
                    pendingVoiceStops = (pendingVoiceStops - 1).coerceAtLeast(0)
                    if (pendingVoiceStops > 0) {
                        return@post
                    }
                    val shouldStart = startVoiceWhenStopped
                    startVoiceWhenStopped = false
                    if (shouldStart && !isStopping) {
                        startVoiceEngine()
                    }
                }
            }
        } catch (e: Exception) {
            pendingVoiceStops = (pendingVoiceStops - 1).coerceAtLeast(0)
            Log.e(TAG, "Failed to stop VoiceEarEngine in service", e)
            if (pendingVoiceStops == 0 && startVoiceWhenStopped && !isStopping) {
                startVoiceWhenStopped = false
                startVoiceEngine()
            }
        }
    }

    private fun restartVoiceEngine() {
        stopVoiceEngine(restartAfterStop = true)
    }
}
