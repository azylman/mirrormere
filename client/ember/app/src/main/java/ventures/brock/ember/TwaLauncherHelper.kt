package ventures.brock.ember

import android.content.ComponentName
import android.content.Context
import android.net.Uri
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

        fun isChromeTwaAvailable(resolvedPackage: String?): Boolean {
            return !resolvedPackage.isNullOrBlank()
        }

        fun shouldUseTwaMode(twaEnabled: Boolean, resolvedPackage: String?): Boolean {
            return twaEnabled && isChromeTwaAvailable(resolvedPackage)
        }
    }

    private var customTabsClient: CustomTabsClient? = null
    private var customTabsSession: CustomTabsSession? = null
    private var isBound: Boolean = false
    private var pendingUrl: String? = null
    private var pendingFallback: (() -> Unit)? = null

    private val connection = object : CustomTabsServiceConnection() {
        override fun onCustomTabsServiceConnected(name: ComponentName, client: CustomTabsClient) {
            customTabsClient = client
            try {
                client.warmup(0L)
            } catch (e: Exception) {
                Log.w(TAG, "CustomTabs warmup failed", e)
            }
            val session = client.newSession(CustomTabsCallback())
            customTabsSession = session
            val targetUrl = pendingUrl
            val fallback = pendingFallback
            pendingUrl = null
            pendingFallback = null
            if (session == null) {
                Log.w(TAG, "Failed to create CustomTabsSession; falling back to WebView")
                fallback?.invoke()
                return
            }
            if (!targetUrl.isNullOrBlank()) {
                launchWithSession(targetUrl, session, fallback)
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            customTabsClient = null
            customTabsSession = null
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

    fun launch(url: String, onFallback: () -> Unit) {
        val chromePkg = resolveChromePackage(context)
        if (chromePkg.isNullOrBlank()) {
            Log.w(TAG, "$CHROME_PACKAGE is unavailable for TWA; falling back to WebView")
            onFallback()
            return
        }

        val activeSession = customTabsSession
        if (isBound && activeSession != null) {
            launchWithSession(url, activeSession, onFallback)
            return
        }

        pendingUrl = url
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
            pendingFallback = null
            Log.w(TAG, "CustomTabsService bind returned false for $chromePkg; falling back to WebView")
            onFallback()
        }
    }

    private fun launchWithSession(
        url: String,
        session: CustomTabsSession,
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
            Log.i(TAG, "Launched Chrome TWA for URL: $url")
        } catch (e: Exception) {
            Log.w(TAG, "Failed to launch Chrome TWA; falling back to WebView", e)
            onFallback?.invoke()
        }
    }

    fun unbind() {
        pendingUrl = null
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
