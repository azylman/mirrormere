package ventures.brock.ember

import android.content.ComponentName
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.WindowManager
import androidx.browser.customtabs.CustomTabsCallback
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsServiceConnection
import androidx.browser.customtabs.CustomTabsSession
import androidx.browser.trusted.TrustedWebActivityDisplayMode
import androidx.browser.trusted.TrustedWebActivityIntentBuilder

/**
 * Helper managing Chrome Custom Tabs binding and Trusted Web Activity (TWA) launches
 * in immersive fullscreen mode.
 */
class TwaLauncherHelper(
    private val context: Context
) {
    companion object {
        private const val TAG = "TwaLauncherHelper"
        const val CHROME_PACKAGE = "com.android.chrome"
        const val BIND_TIMEOUT_MS = 5_000L

        fun isChromeTwaAvailable(resolvedPackage: String?): Boolean {
            return !resolvedPackage.isNullOrBlank()
        }

        fun shouldUseTwaMode(twaEnabled: Boolean, resolvedPackage: String?): Boolean {
            return twaEnabled && isChromeTwaAvailable(resolvedPackage)
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var customTabsClient: CustomTabsClient? = null
    private var customTabsSession: CustomTabsSession? = null
    private var isBound: Boolean = false
    private var pendingUrl: String? = null
    private var pendingOnLaunched: (() -> Unit)? = null
    private var pendingFallback: (() -> Unit)? = null

    private val bindTimeoutRunnable = Runnable {
        if (customTabsSession != null) {
            return@Runnable
        }
        val fallback = pendingFallback
        Log.w(TAG, "CustomTabsService bind timed out after ${BIND_TIMEOUT_MS}ms; falling back to WebView")
        unbind()
        fallback?.invoke()
    }

    private val connection = object : CustomTabsServiceConnection() {
        override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
            mainHandler.removeCallbacks(bindTimeoutRunnable)
            customTabsClient = client
            try {
                client.warmup(0L)
            } catch (e: Exception) {
                Log.w(TAG, "CustomTabs warmup failed", e)
            }
            val session = client.newSession(CustomTabsCallback())
            customTabsSession = session
            val targetUrl = pendingUrl
            val onLaunched = pendingOnLaunched
            val fallback = pendingFallback
            pendingUrl = null
            pendingOnLaunched = null
            pendingFallback = null
            if (session == null) {
                Log.w(TAG, "Failed to create CustomTabsSession; falling back to WebView")
                unbind()
                fallback?.invoke()
                return
            }
            if (!targetUrl.isNullOrBlank()) {
                launchWithSession(targetUrl, session, onLaunched, fallback)
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            mainHandler.removeCallbacks(bindTimeoutRunnable)
            customTabsClient = null
            customTabsSession = null
        }

        override fun onBindingDied(name: ComponentName?) {
            val fallback = pendingFallback
            Log.w(TAG, "CustomTabsService binding died for $name; unbinding and falling back if pending")
            unbind()
            fallback?.invoke()
        }

        override fun onNullBinding(name: ComponentName?) {
            val fallback = pendingFallback
            Log.w(TAG, "CustomTabsService returned null binding for $name; unbinding and falling back")
            unbind()
            fallback?.invoke()
        }
    }

    fun resolveChromePackage(targetContext: Context = context): String? {
        return try {
            CustomTabsClient.getPackageName(targetContext, listOf(CHROME_PACKAGE))
        } catch (e: Exception) {
            Log.w(TAG, "Failed to query CustomTabs provider for $CHROME_PACKAGE", e)
            null
        }
    }

    fun launch(
        url: String,
        onLaunched: (() -> Unit)? = null,
        onFallback: () -> Unit
    ) {
        val chromePkg = resolveChromePackage(context)
        if (chromePkg.isNullOrBlank()) {
            Log.w(TAG, "$CHROME_PACKAGE is unavailable for TWA; falling back to WebView")
            onFallback()
            return
        }

        val activeSession = customTabsSession
        if (isBound && activeSession != null) {
            mainHandler.removeCallbacks(bindTimeoutRunnable)
            launchWithSession(url, activeSession, onLaunched, onFallback)
            return
        }

        pendingUrl = url
        pendingOnLaunched = onLaunched
        pendingFallback = onFallback
        if (isBound) {
            return
        }

        val bound = try {
            CustomTabsClient.bindCustomTabsService(context, chromePkg, connection)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to bind CustomTabsService on $chromePkg", e)
            false
        }
        isBound = bound
        if (!bound) {
            pendingUrl = null
            pendingOnLaunched = null
            pendingFallback = null
            Log.w(TAG, "CustomTabsService bind returned false for $chromePkg; falling back to WebView")
            onFallback()
            return
        }
        mainHandler.removeCallbacks(bindTimeoutRunnable)
        mainHandler.postDelayed(bindTimeoutRunnable, BIND_TIMEOUT_MS)
    }

    private fun launchWithSession(
        url: String,
        session: CustomTabsSession,
        onLaunched: (() -> Unit)?,
        onFallback: (() -> Unit)?
    ) {
        try {
            val displayMode = TrustedWebActivityDisplayMode.ImmersiveMode(
                true,
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            )
            val twaIntent = TrustedWebActivityIntentBuilder(Uri.parse(url))
                .setDisplayMode(displayMode)
                .build(session)
            twaIntent.launchTrustedWebActivity(context)
            mainHandler.removeCallbacks(bindTimeoutRunnable)
            onLaunched?.invoke()
            Log.i(TAG, "Launched Chrome TWA for URL: $url")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to launch Chrome TWA; falling back to WebView", e)
            onFallback?.invoke()
        }
    }

    fun unbind() {
        mainHandler.removeCallbacks(bindTimeoutRunnable)
        pendingUrl = null
        pendingOnLaunched = null
        pendingFallback = null
        if (!isBound) {
            return
        }
        isBound = false
        customTabsClient = null
        customTabsSession = null
        try {
            context.unbindService(connection)
        } catch (e: IllegalArgumentException) {
            Log.w(TAG, "CustomTabsService was already unbound", e)
        }
    }
}
