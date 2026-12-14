package expo.modules.tsmaxcore

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.VpnService
import android.os.Build
import android.system.OsConstants
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import libtailscale.Libtailscale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class TsmaxVpnService : VpnService(), libtailscale.IPNService {

  private val instanceId: String = UUID.randomUUID().toString()
  private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val opMutex = Mutex()
  internal val lifecycleGen = AtomicLong(0L)

  override fun id(): String = instanceId

  override fun protect(fd: Int): Boolean {
    return super.protect(fd)
  }

  override fun onCreate() {
    super.onCreate()
    isServiceRunning.set(true)
    ensureNotificationChannel(this)
    TsmaxNetworkMonitor.setUnderlyingNetworkListener { network ->
      if (!isServiceRunning.get()) return@setUnderlyingNetworkListener
      try {
        val networks = network?.let { arrayOf(it) } ?: emptyArray()
        setUnderlyingNetworks(networks)
      } catch (e: Throwable) {
        Log.w(TAG, "setUnderlyingNetworks failed: ${e.message}")
      }
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureNotificationChannel(this)
    val action = intent?.action
    when (action) {
      ACTION_START_FOREGROUND_ONLY -> {
        lifecycleGen.incrementAndGet()
        startForegroundCompat(
          buildStatusNotification(
            context = this,
            vpnActive = false,
            subtitle = "Waiting for sign-in..."
          )
        )
        return START_NOT_STICKY
      }

      ACTION_START_VPN, "android.net.VpnService" -> {
        isStartPending.set(false)
        val startGen = lifecycleGen.incrementAndGet()
        val isAlwaysOn = action == "android.net.VpnService"
        val summary = TsmaxPhase2Bridge.getActiveSummary()
        startForegroundCompat(
          buildStatusNotification(
            context = this,
            vpnActive = isVpnTunnelActive.get(),
            subtitle = TailscaleController.formatNotificationBody(
              TailscaleController.lastStatus,
              NetworkingModeValues.VPN,
              summary.activeTunnels,
              summary.activeTransfers
            )
          )
        )
        serviceScope.launch {
          opMutex.withLock {
            if (lifecycleGen.get() != startGen) return@withLock
            if (isAlwaysOn) {
              TailscaleController.persistNetworkingMode(applicationContext, NetworkingModeValues.VPN)
              TailscaleController.setDesiredRunning(true)
            } else if (!TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.VPN)) {
              Log.i(TAG, "Ignoring stale ACTION_START_VPN")
              stopForegroundCompat()
              stopSelf(startId)
              return@withLock
            }
            try {
              TailscaleController.ensureInitialized(applicationContext)
              if (lifecycleGen.get() != startGen ||
                !TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.VPN)
              ) {
                stopForegroundCompat()
                stopSelf(startId)
                return@withLock
              }
              Libtailscale.setNetworkingMode(NetworkingModeValues.VPN)
              TailscaleController.setWantRunning(true)
              if (lifecycleGen.get() != startGen ||
                !TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.VPN)
              ) {
                return@withLock
              }
              Libtailscale.requestVPN(this@TsmaxVpnService)
              if (isAlwaysOn) {
                TailscaleController.refreshStatusAsync()
              }
            } catch (e: Throwable) {
              Log.e(TAG, "Failed to start VPN: ${e.message}", e)
            }
          }
        }
        return START_STICKY
      }

      ACTION_DETACH_TO_USERSPACE -> {
        isStartPending.set(false)
        performDetachToUserspace(startId)
        return START_NOT_STICKY
      }

      ACTION_STOP_VPN -> {
        isStartPending.set(false)
        performStop(startId)
        return START_NOT_STICKY
      }

      else -> {
        isStartPending.set(false)
        if (TailscaleController.isInitialized() &&
          TailscaleController.isStartIntentValid(this, NetworkingModeValues.VPN) &&
          isVpnTunnelActive.get()
        ) {
          val startGen = lifecycleGen.incrementAndGet()
          val summary = TsmaxPhase2Bridge.getActiveSummary()
          startForegroundCompat(
            buildStatusNotification(
              context = this,
              vpnActive = true,
              subtitle = TailscaleController.formatNotificationBody(
                TailscaleController.lastStatus,
                NetworkingModeValues.VPN,
                summary.activeTunnels,
                summary.activeTransfers
              )
            )
          )
          serviceScope.launch {
            opMutex.withLock {
              if (lifecycleGen.get() != startGen ||
                !TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.VPN)
              ) {
                stopForegroundCompat()
                stopSelf(startId)
                return@withLock
              }
              try {
                Libtailscale.setNetworkingMode(NetworkingModeValues.VPN)
                Libtailscale.requestVPN(this@TsmaxVpnService)
              } catch (e: Throwable) {
                Log.e(TAG, "Failed to restore VPN: ${e.message}", e)
              }
            }
          }
          return START_STICKY
        }
        stopSelf(startId)
        return START_NOT_STICKY
      }
    }
  }

  private fun startForegroundCompat(notification: Notification) {
    try {
      val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED
      } else {
        0
      }
      ServiceCompat.startForeground(this, NOTIFICATION_ID_VPN, notification, type)
      isForegroundActive.set(true)
    } catch (e: Throwable) {
      isForegroundActive.set(false)
      Log.e(TAG, "startForeground failed: ${e.message}", e)
    }
  }

  private fun stopForegroundCompat() {
    isForegroundActive.set(false)
    try {
      ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    } catch (_: Throwable) {
    }
  }

  private fun performDetachToUserspace(startId: Int? = null) {
    val detachGen = lifecycleGen.incrementAndGet()
    isVpnTunnelActive.set(false)
    serviceScope.launch {
      opMutex.withLock {
        if (lifecycleGen.get() != detachGen) {
          return@withLock
        }
        try {
          Libtailscale.detachVPN(this@TsmaxVpnService)
        } catch (e: Throwable) {
          Log.w(TAG, "detachVPN failed: ${e.message}")
        }
        if (lifecycleGen.get() != detachGen) {
          return@withLock
        }
        stopForegroundCompat()
        if (startId != null) {
          stopSelf(startId)
        } else {
          stopSelf()
        }
        TailscaleController.refreshStatusAsync()
      }
    }
  }

  private fun performStop(startId: Int? = null) {
    val stopGen = lifecycleGen.incrementAndGet()
    isVpnTunnelActive.set(false)
    serviceScope.launch {
      opMutex.withLock {
        if (lifecycleGen.get() != stopGen) {
          return@withLock
        }
        TsmaxPhase2Bridge.stopAllOnDisconnect()
        try {
          if (TailscaleController.isInitialized()) {
            TailscaleController.setWantRunning(false)
          }
        } catch (e: Throwable) {
          Log.w(TAG, "setWantRunning(false) failed during stop: ${e.message}")
        }
        try {
          Libtailscale.serviceDisconnect(this@TsmaxVpnService)
        } catch (e: Throwable) {
          Log.w(TAG, "serviceDisconnect failed: ${e.message}")
        }
        if (lifecycleGen.get() != stopGen) {
          return@withLock
        }
        TailscaleController.notifyLocalVpnStopped()
        stopForegroundCompat()
        if (startId != null) {
          stopSelf(startId)
        } else {
          stopSelf()
        }
      }
    }
  }

  override fun close() {
    performStop()
  }

  override fun disconnectVPN() {
    val stopGen = lifecycleGen.incrementAndGet()
    isVpnTunnelActive.set(false)
    if (lifecycleGen.get() == stopGen) {
      TsmaxPhase2Bridge.stopAllOnDisconnect()
      TailscaleController.notifyLocalVpnStopped()
      isForegroundActive.set(false)
      try {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
      } catch (_: Throwable) {
      }
      stopSelf()
    }
  }

  override fun updateVpnStatus(status: Boolean) {
    isVpnTunnelActive.set(status)
    updateNotificationIfRunning(this, TailscaleController.lastStatus)
    TailscaleController.refreshStatusAsync()
  }

  override fun newBuilder(): libtailscale.VPNServiceBuilder {
    val builder = Builder()
      .allowFamily(OsConstants.AF_INET)
      .allowFamily(OsConstants.AF_INET6)

    getLaunchPendingIntent(this)?.let { builder.setConfigureIntent(it) }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      builder.setMetered(false)
    }

    val underlying = TsmaxNetworkMonitor.cachedDefaultNetwork
    builder.setUnderlyingNetworks(underlying?.let { arrayOf(it) } ?: emptyArray())

    return TsmaxVpnServiceBuilder(builder)
  }

  override fun onRevoke() {
    isVpnTunnelActive.set(false)
    performStop()
    super.onRevoke()
  }

  override fun onDestroy() {
    lifecycleGen.incrementAndGet()
    isForegroundActive.set(false)
    isServiceRunning.set(false)
    isStartPending.set(false)
    isVpnTunnelActive.set(false)
    TsmaxNetworkMonitor.setUnderlyingNetworkListener(null)
    serviceScope.cancel()
    super.onDestroy()
  }

  companion object {
    private const val TAG = "TsmaxVpnService"
    const val NOTIFICATION_CHANNEL_ID = "tsmax_vpn_status"
    const val NOTIFICATION_ID_VPN = 1001
    private const val REQUEST_CODE_OPEN_APP = 100
    private const val REQUEST_CODE_DISCONNECT = 101

    const val ACTION_START_FOREGROUND_ONLY = "expo.modules.tsmaxcore.ACTION_START_FOREGROUND_ONLY"
    const val ACTION_START_VPN = "expo.modules.tsmaxcore.ACTION_START_VPN"
    const val ACTION_STOP_VPN = "expo.modules.tsmaxcore.ACTION_STOP_VPN"
    const val ACTION_DETACH_TO_USERSPACE = "expo.modules.tsmaxcore.ACTION_DETACH_TO_USERSPACE"

    internal val isServiceRunning = AtomicBoolean(false)
    internal val isForegroundActive = AtomicBoolean(false)
    internal val isStartPending = AtomicBoolean(false)
    internal val isVpnTunnelActive = AtomicBoolean(false)

    internal fun isServiceActiveOrPending(): Boolean =
      isServiceRunning.get() || isStartPending.get()

    fun startVpn(context: Context) {
      isStartPending.set(true)
      val intent = Intent(context, TsmaxVpnService::class.java).apply {
        action = ACTION_START_VPN
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Throwable) {
        isStartPending.set(false)
        throw e
      }
    }

    fun detachToUserspace(context: Context) {
      if (!isServiceActiveOrPending()) {
        return
      }
      val intent = Intent(context, TsmaxVpnService::class.java).apply {
        action = ACTION_DETACH_TO_USERSPACE
      }
      try {
        context.startService(intent)
      } catch (e: Throwable) {
        Log.w(TAG, "startService(ACTION_DETACH_TO_USERSPACE) failed: ${e.message}")
      }
    }

    fun stopVpn(context: Context) {
      if (!isServiceActiveOrPending()) {
        return
      }
      val intent = Intent(context, TsmaxVpnService::class.java).apply {
        action = ACTION_STOP_VPN
      }
      try {
        context.startService(intent)
      } catch (e: Throwable) {
        Log.w(TAG, "startService(ACTION_STOP_VPN) failed: ${e.message}")
      }
    }

    fun ensureNotificationChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(NOTIFICATION_CHANNEL_ID) == null) {
          val channel = NotificationChannel(
            NOTIFICATION_CHANNEL_ID,
            "Tailscale VPN Status",
            NotificationManager.IMPORTANCE_LOW
          ).apply {
            description = "Displays active Tailscale status and Disconnect control"
            setShowBadge(false)
          }
          manager.createNotificationChannel(channel)
        }
      }
    }

    fun createDisconnectPendingIntent(context: Context): PendingIntent {
      val stopIntent = Intent(context, TsmaxVpnBroadcastReceiver::class.java).apply {
        action = TsmaxVpnBroadcastReceiver.ACTION_DISCONNECT_TAILSCALE
      }
      return PendingIntent.getBroadcast(
        context,
        REQUEST_CODE_DISCONNECT,
        stopIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    internal fun getLaunchPendingIntent(context: Context): PendingIntent? {
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
        ?: return null
      launchIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      return PendingIntent.getActivity(
        context,
        REQUEST_CODE_OPEN_APP,
        launchIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    fun buildStatusNotification(
      context: Context,
      vpnActive: Boolean,
      subtitle: String? = null
    ): Notification {
      ensureNotificationChannel(context)
      val title = if (vpnActive) {
        "Tailscale Max (System VPN) — Connected"
      } else {
        "Tailscale Max (System VPN) — Connecting..."
      }
      val iconRes = context.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.ic_lock_lock
      val disconnectPendingIntent = createDisconnectPendingIntent(context)

      val builder = NotificationCompat.Builder(context, NOTIFICATION_CHANNEL_ID)
        .setSmallIcon(iconRes)
        .setContentTitle(title)
        .setContentText(
          subtitle?.takeIf { it.isNotBlank() }
            ?: if (vpnActive) "Tailscale tunnel active" else "Starting tunnel..."
        )
        .setOngoing(true)
        .setSilent(true)
        .setOnlyAlertOnce(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .addAction(0, "Disconnect", disconnectPendingIntent)

      getLaunchPendingIntent(context)?.let { builder.setContentIntent(it) }
      return builder.build()
    }

    fun updateNotificationIfRunning(
      context: Context,
      status: Map<String, Any?>?,
      activeTunnels: Int = TsmaxPhase2Bridge.getActiveSummary().activeTunnels,
      activeTransfers: Int = TsmaxPhase2Bridge.getActiveSummary().activeTransfers
    ) {
      if (!isServiceRunning.get() || !isForegroundActive.get()) return
      if (TailscaleController.getPersistedNetworkingMode(context) != NetworkingModeValues.VPN) {
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val granted = ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) return
      }
      val vpnActive = isVpnTunnelActive.get() || (status?.get("vpnActive") as? Boolean == true)
      val body = TailscaleController.formatNotificationBody(
        status,
        NetworkingModeValues.VPN,
        activeTunnels,
        activeTransfers
      )
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.notify(NOTIFICATION_ID_VPN, buildStatusNotification(context, vpnActive, body))
    }
  }
}
