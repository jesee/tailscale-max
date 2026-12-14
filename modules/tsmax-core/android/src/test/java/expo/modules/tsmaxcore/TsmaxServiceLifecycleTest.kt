package expo.modules.tsmaxcore

import android.app.Activity
import android.app.Application
import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxServiceLifecycleTest {

  private lateinit var app: Application

  @Before
  fun setUp() {
    app = ApplicationProvider.getApplicationContext()
    resetLifecycleFlags()
    Shadows.shadowOf(app).clearStartedServices()
  }

  @After
  fun tearDown() {
    resetLifecycleFlags()
    Shadows.shadowOf(app).clearStartedServices()
  }

  private fun resetLifecycleFlags() {
    TailscaleController.setDesiredRunning(false)
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.USERSPACE)
    TsmaxVpnService.isServiceRunning.set(false)
    TsmaxVpnService.isForegroundActive.set(false)
    TsmaxVpnService.isStartPending.set(false)
    TsmaxVpnService.isVpnTunnelActive.set(false)
    TsmaxKeepAliveService.isServiceRunning.set(false)
    TsmaxKeepAliveService.isForegroundActive.set(false)
    TsmaxKeepAliveService.isStartPending.set(false)
  }

  private fun drainStartedServiceActions(): List<String?> {
    val shadowApp = Shadows.shadowOf(app)
    val actions = mutableListOf<String?>()
    while (true) {
      val next = shadowApp.nextStartedService ?: break
      actions.add(next.action)
    }
    return actions
  }

  private fun waitUntil(timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    while (!predicate() && System.nanoTime() < deadline) {
      Thread.sleep(10)
    }
    assertTrue("Condition timed out after ${timeoutMs}ms", predicate())
  }

  @Test
  fun rapidStartThenStopBeforeServiceOnCreateDispatchesStopAndRejectsStaleKeepAliveStart() {
    assertFalse(TsmaxKeepAliveService.isServiceRunning.get())

    // Start userspace mode (enqueues startForegroundService asynchronously).
    TailscaleController.dispatchStartForMode(app, NetworkingModeValues.USERSPACE)
    assertTrue(TailscaleController.desiredRunning.get())
    assertTrue(TsmaxKeepAliveService.isStartPending.get())
    assertTrue(TailscaleController.isStartIntentValid(app, NetworkingModeValues.USERSPACE))

    // Immediately stop before Service.onCreate() has executed.
    TailscaleController.stopTailscale(app)
    assertFalse(TailscaleController.desiredRunning.get())
    assertFalse(TailscaleController.isStartIntentValid(app, NetworkingModeValues.USERSPACE))

    val actions = drainStartedServiceActions()
    assertEquals(
      listOf(
        TsmaxKeepAliveService.ACTION_START_USERSPACE,
        TsmaxKeepAliveService.ACTION_STOP_USERSPACE
      ),
      actions
    )

    // Delivering the stale ACTION_START_USERSPACE must stop the service cleanly without starting Tailscale.
    val controller = Robolectric.buildService(TsmaxKeepAliveService::class.java).create()
    val service = controller.get()
    try {
      val staleIntent = Intent(app, TsmaxKeepAliveService::class.java).apply {
        action = TsmaxKeepAliveService.ACTION_START_USERSPACE
      }
      service.onStartCommand(staleIntent, 0, 1)
      waitUntil { Shadows.shadowOf(service).isStoppedBySelf }
    } finally {
      controller.destroy()
    }
  }

  @Test
  fun rapidUserspaceToVpnToUserspaceSwitchDoesNotDropDetachAndRejectsStaleVpnStart() {
    // Begin active in userspace mode.
    TailscaleController.dispatchStartForMode(app, NetworkingModeValues.USERSPACE)
    drainStartedServiceActions()

    // Switch to VPN mode (without waiting for TsmaxVpnService.onCreate()).
    assertTrue(TailscaleController.dispatchModeSwitchForTest(app, NetworkingModeValues.VPN))
    assertTrue(TsmaxVpnService.isStartPending.get())
    assertTrue(TailscaleController.isStartIntentValid(app, NetworkingModeValues.VPN))

    // Immediately switch back to userspace before TsmaxVpnService.onCreate() runs.
    assertTrue(TailscaleController.dispatchModeSwitchForTest(app, NetworkingModeValues.USERSPACE))
    assertTrue(TailscaleController.desiredRunning.get())
    assertEquals(NetworkingModeValues.USERSPACE, TailscaleController.getPersistedNetworkingMode(app))
    assertFalse(TailscaleController.isStartIntentValid(app, NetworkingModeValues.VPN))
    assertTrue(TailscaleController.isStartIntentValid(app, NetworkingModeValues.USERSPACE))

    val actions = drainStartedServiceActions()
    assertEquals(
      listOf(
        TsmaxKeepAliveService.ACTION_STOP_FOR_HANDOFF,
        TsmaxVpnService.ACTION_START_VPN,
        TsmaxKeepAliveService.ACTION_START_USERSPACE,
        TsmaxVpnService.ACTION_DETACH_TO_USERSPACE
      ),
      actions
    )

    // Delivering the stale ACTION_START_VPN must stop TsmaxVpnService cleanly without calling requestVPN.
    val controller = Robolectric.buildService(TsmaxVpnService::class.java).create()
    val service = controller.get()
    try {
      val staleVpnIntent = Intent(app, TsmaxVpnService::class.java).apply {
        action = TsmaxVpnService.ACTION_START_VPN
      }
      service.onStartCommand(staleVpnIntent, 0, 1)
      waitUntil { Shadows.shadowOf(service).isStoppedBySelf }
      assertFalse(TsmaxVpnService.isVpnTunnelActive.get())
    } finally {
      controller.destroy()
    }
  }

  @Test
  fun launchActivityForResultSafelyClearsPendingPromiseAndReportsErrorOnThrow() {
    val activity = Mockito.mock(Activity::class.java)
    val intent = Intent("android.net.vpn.CONFIRM")
    Mockito.doThrow(ActivityNotFoundException("No VPN dialog handler"))
      .`when`(activity)
      .startActivityForResult(intent, 4109)

    var pending: String? = "active-promise"
    var failure: Throwable? = null

    val launched = TsmaxCoreModule.launchActivityForResultSafely(
      activity = activity,
      intent = intent,
      requestCode = 4109,
      clearPending = { pending = null },
      onFailure = { failure = it }
    )

    assertFalse(launched)
    assertNull(pending)
    assertNotNull(failure)
    assertTrue(failure is ActivityNotFoundException)
  }
}
