package ventures.brock.ember

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * BroadcastReceiver triggered by BOOT_COMPLETED and MY_PACKAGE_REPLACED.
 * Auto-launches MainActivity after system boot or silent OTA self-update
 * to maintain continuous kiosk operation.
 *
 * Enforces zero Wi-Fi dependencies and lightweight native platform APIs.
 */
class BootReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "BootReceiver"

        fun shouldAutoLaunch(action: String?): Boolean {
            return action == Intent.ACTION_BOOT_COMPLETED ||
                action == Intent.ACTION_MY_PACKAGE_REPLACED
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action
        if (!shouldAutoLaunch(action)) {
            return
        }
        Log.i(TAG, "$action received - auto-starting EMBER MainActivity")

        val launchIntent = context.packageManager?.getLaunchIntentForPackage(context.packageName)
            ?: Intent().apply {
                setClassName(context.packageName, "ventures.brock.ember.MainActivity")
            }

        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(launchIntent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to launch MainActivity on $action", e)
        }
    }
}
