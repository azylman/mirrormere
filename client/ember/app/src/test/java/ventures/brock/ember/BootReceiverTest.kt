package ventures.brock.ember

import android.content.Intent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Unit tests for BootReceiver intent action filtering.
 */
class BootReceiverTest {

    @Test
    fun testShouldAutoLaunch() {
        assertTrue(BootReceiver.shouldAutoLaunch(Intent.ACTION_BOOT_COMPLETED))
        assertTrue(BootReceiver.shouldAutoLaunch(Intent.ACTION_MY_PACKAGE_REPLACED))

        assertFalse(BootReceiver.shouldAutoLaunch(Intent.ACTION_PACKAGE_REPLACED))
        assertFalse(BootReceiver.shouldAutoLaunch(Intent.ACTION_MAIN))
        assertFalse(BootReceiver.shouldAutoLaunch(""))
        assertFalse(BootReceiver.shouldAutoLaunch(null))
    }
}
