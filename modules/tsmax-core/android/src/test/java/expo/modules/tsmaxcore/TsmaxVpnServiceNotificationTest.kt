package expo.modules.tsmaxcore

import android.app.Application
import android.content.Intent
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxVpnServiceNotificationTest {

  @Test
  fun distinctNotificationIdsPreventHandoffCancellation() {
    assertEquals(1001, TsmaxVpnService.NOTIFICATION_ID_VPN)
    assertEquals(1002, TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE)
    assertNotEquals(
      TsmaxVpnService.NOTIFICATION_ID_VPN,
      TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE
    )
  }

  @Test
  fun disconnectActionCreatesBroadcastPendingIntentTargetingReceiver() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val pendingIntent = TsmaxVpnService.createDisconnectPendingIntent(context)
    val shadowPendingIntent = Shadows.shadowOf(pendingIntent)

    assertTrue(shadowPendingIntent.isBroadcastIntent)
    val savedIntent = shadowPendingIntent.savedIntent
    assertEquals(TsmaxVpnBroadcastReceiver.ACTION_DISCONNECT_TAILSCALE, savedIntent.action)
    assertEquals(TsmaxVpnBroadcastReceiver::class.java.name, savedIntent.component?.className)
  }

  @Test
  fun vpnAndKeepAliveNotificationsBothIncludeDisconnectAction() {
    val context = ApplicationProvider.getApplicationContext<Application>()

    val vpnNotification = TsmaxVpnService.buildStatusNotification(
      context = context,
      vpnActive = true,
      subtitle = "tail1234.ts.net • 100.64.0.2 • 3 peers"
    )
    assertNotNull(vpnNotification)
    assertEquals(1, vpnNotification.actions?.size)
    assertEquals("Disconnect", vpnNotification.actions[0].title.toString())

    val shadowVpnPi = Shadows.shadowOf(vpnNotification.actions[0].actionIntent)
    assertTrue(shadowVpnPi.isBroadcastIntent)
    assertEquals(
      TsmaxVpnBroadcastReceiver.ACTION_DISCONNECT_TAILSCALE,
      shadowVpnPi.savedIntent.action
    )

    val keepAliveNotification = TsmaxKeepAliveService.buildKeepAliveNotification(
      context = context,
      tailnetConnected = true,
      subtitle = "tail1234.ts.net • 100.64.0.2 • 3 peers • Coexisting with external VPNs"
    )
    assertNotNull(keepAliveNotification)
    assertEquals(1, keepAliveNotification.actions?.size)
    assertEquals("Disconnect", keepAliveNotification.actions[0].title.toString())

    val shadowKeepAlivePi = Shadows.shadowOf(keepAliveNotification.actions[0].actionIntent)
    assertTrue(shadowKeepAlivePi.isBroadcastIntent)
    assertEquals(
      TsmaxVpnBroadcastReceiver.ACTION_DISCONNECT_TAILSCALE,
      shadowKeepAlivePi.savedIntent.action
    )
  }

  @Test
  fun keepAliveServiceStartsForegroundOnlyWithoutTouchingVpn() {
    val controller = Robolectric.buildService(
      TsmaxKeepAliveService::class.java,
      Intent(TsmaxKeepAliveService.ACTION_START_FOREGROUND_ONLY)
    ).create().startCommand(0, 0)

    val service = controller.get()
    assertNotNull(service)
    assertTrue(TsmaxKeepAliveService.isServiceRunning.get())
    assertFalse(TsmaxVpnService.isServiceRunning.get())
    assertFalse(TsmaxVpnService.isVpnTunnelActive.get())

    controller.destroy()
    assertFalse(TsmaxKeepAliveService.isServiceRunning.get())
  }

  @Test
  fun broadcastReceiverHandlesDisconnectActionSafelyWhenServicesNotRunning() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    TsmaxVpnService.isServiceRunning.set(false)
    TsmaxKeepAliveService.isServiceRunning.set(false)
    val receiver = TsmaxVpnBroadcastReceiver()
    receiver.onReceive(
      context,
      Intent(TsmaxVpnBroadcastReceiver.ACTION_DISCONNECT_TAILSCALE)
    )
    assertFalse(TsmaxVpnService.isVpnTunnelActive.get())
  }

  @Test
  fun keepAliveServiceStopForHandoffIncrementsGenerationAndStopsService() {
    val controller = Robolectric.buildService(
      TsmaxKeepAliveService::class.java,
      Intent(TsmaxKeepAliveService.ACTION_START_FOREGROUND_ONLY)
    ).create().startCommand(0, 0)

    val service = controller.get()
    val genAfterStart = service.lifecycleGen.get()
    assertTrue(genAfterStart > 0L)
    assertTrue(TsmaxKeepAliveService.isServiceRunning.get())

    service.onStartCommand(Intent(TsmaxKeepAliveService.ACTION_STOP_FOR_HANDOFF), 0, 1)
    assertTrue(service.lifecycleGen.get() > genAfterStart)
    assertTrue(Shadows.shadowOf(service).isStoppedBySelf)

    controller.destroy()
    assertFalse(TsmaxKeepAliveService.isServiceRunning.get())
  }

  @Test
  fun servicesStopCleanlyOnNullStartStickyIntentWhenUninitialized() {
    val keepAliveController = Robolectric.buildService(TsmaxKeepAliveService::class.java)
      .create()
    val keepAliveService = keepAliveController.get()
    val keepAliveResult = keepAliveService.onStartCommand(null, 0, 1)
    assertEquals(android.app.Service.START_NOT_STICKY, keepAliveResult)
    assertTrue(Shadows.shadowOf(keepAliveService).isStoppedBySelf)
    keepAliveController.destroy()

    val vpnController = Robolectric.buildService(TsmaxVpnService::class.java)
      .create()
    val vpnService = vpnController.get()
    val vpnResult = vpnService.onStartCommand(null, 0, 1)
    assertEquals(android.app.Service.START_NOT_STICKY, vpnResult)
    assertTrue(Shadows.shadowOf(vpnService).isStoppedBySelf)
    vpnController.destroy()
  }

  @Test
  fun vpnServiceForegroundStartIncrementsLifecycleGeneration() {
    val controller = Robolectric.buildService(
      TsmaxVpnService::class.java,
      Intent(TsmaxVpnService.ACTION_START_FOREGROUND_ONLY)
    ).create().startCommand(0, 0)

    val service = controller.get()
    val gen1 = service.lifecycleGen.get()
    assertTrue(gen1 > 0L)
    assertTrue(TsmaxVpnService.isServiceRunning.get())

    service.onStartCommand(Intent(TsmaxVpnService.ACTION_START_FOREGROUND_ONLY), 0, 1)
    assertTrue(service.lifecycleGen.get() > gen1)

    controller.destroy()
    assertFalse(TsmaxVpnService.isServiceRunning.get())
    assertFalse(TsmaxVpnService.isVpnTunnelActive.get())
  }
}
