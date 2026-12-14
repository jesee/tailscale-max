package expo.modules.tsmaxcore

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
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
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class TsmaxKeepAliveService : Service() {

  private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val opMutex = Mutex()
  internal val lifecycleGen = AtomicLong(0L)

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    isServiceRunning.set(true)
    TsmaxVpnService.ensureNotificationChannel(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    TsmaxVpnService.ensureNotificationChannel(this)
    when (intent?.action) {
      ACTION_START_FOREGROUND_ONLY -> {
        isStartPending.set(false)
        isOperationsOnly.set(false)
        lifecycleGen.incrementAndGet()
        startForegroundCompat(
          buildKeepAliveNotification(
            context = this,
            tailnetConnected = false,
            subtitle = "Waiting for sign-in..."
          )
        )
        return START_NOT_STICKY
      }

      ACTION_START_OPERATIONS_KEEPALIVE -> {
        isStartPending.set(false)
        isOperationsOnly.set(true)
        lifecycleGen.incrementAndGet()
        val status = TailscaleController.lastStatus
        val connected = status?.get("tailnetConnected") as? Boolean == true
        val mode = TailscaleController.getPersistedNetworkingMode(this)
        val summary = TsmaxPhase2Bridge.getActiveSummary()
        startForegroundCompat(
          buildKeepAliveNotification(
            context = this,
            tailnetConnected = connected,
            subtitle = TailscaleController.formatNotificationBody(
              status,
              mode,
              summary.activeTunnels,
              summary.activeTransfers
            ),
            operationsOnly = true
          )
        )
        return START_NOT_STICKY
      }

      ACTION_START_USERSPACE -> {
        isStartPending.set(false)
        isOperationsOnly.set(false)
        val startGen = lifecycleGen.incrementAndGet()
        val status = TailscaleController.lastStatus
        val connected = status?.get("tailnetConnected") as? Boolean == true
        val summary = TsmaxPhase2Bridge.getActiveSummary()
        startForegroundCompat(
          buildKeepAliveNotification(
            context = this,
            tailnetConnected = connected,
            subtitle = TailscaleController.formatNotificationBody(
              status,
              NetworkingModeValues.USERSPACE,
              summary.activeTunnels,
              summary.activeTransfers
            )
          )
        )
        serviceScope.launch {
          opMutex.withLock {
            if (lifecycleGen.get() != startGen) return@withLock
            if (!TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.USERSPACE)) {
              Log.i(TAG, "Ignoring stale ACTION_START_USERSPACE")
              stopForegroundCompat()
              stopSelf(startId)
              return@withLock
            }
            try {
              TailscaleController.ensureInitialized(applicationContext)
              if (lifecycleGen.get() != startGen ||
                !TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.USERSPACE)
              ) {
                stopForegroundCompat()
                stopSelf(startId)
                return@withLock
              }
              Libtailscale.setNetworkingMode(NetworkingModeValues.USERSPACE)
              TailscaleController.setWantRunning(true)
              TailscaleController.refreshStatusAsync()
            } catch (e: Throwable) {
              Log.e(TAG, "Failed to start Userspace Tailscale: ${e.message}", e)
            }
          }
        }
        return START_STICKY
      }

      ACTION_STOP_FOR_HANDOFF -> {
        isStartPending.set(false)
        isOperationsOnly.set(false)
        lifecycleGen.incrementAndGet()
        stopForegroundCompat()
        stopSelf(startId)
        return START_NOT_STICKY
      }

      ACTION_STOP_OPERATIONS_KEEPALIVE -> {
        isStartPending.set(false)
        performOperationsStop(startId)
        return START_NOT_STICKY
      }

      ACTION_STOP_USERSPACE -> {
        isStartPending.set(false)
        isOperationsOnly.set(false)
        performStop(startId)
        return START_NOT_STICKY
      }

      else -> {
        isStartPending.set(false)
        if (TailscaleController.isInitialized() &&
          TailscaleController.isStartIntentValid(this, NetworkingModeValues.USERSPACE)
        ) {
          isOperationsOnly.set(false)
          val startGen = lifecycleGen.incrementAndGet()
          val status = TailscaleController.lastStatus
          val connected = status?.get("tailnetConnected") as? Boolean == true
          val summary = TsmaxPhase2Bridge.getActiveSummary()
          startForegroundCompat(
            buildKeepAliveNotification(
              context = this,
              tailnetConnected = connected,
              subtitle = TailscaleController.formatNotificationBody(
                status,
                NetworkingModeValues.USERSPACE,
                summary.activeTunnels,
                summary.activeTransfers
              )
            )
          )
          serviceScope.launch {
            opMutex.withLock {
              if (lifecycleGen.get() != startGen ||
                !TailscaleController.isStartIntentValid(applicationContext, NetworkingModeValues.USERSPACE)
              ) {
                stopForegroundCompat()
                stopSelf(startId)
                return@withLock
              }
              runCatching {
                Libtailscale.setNetworkingMode(NetworkingModeValues.USERSPACE)
                TailscaleController.setWantRunning(true)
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
        ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
      } else {
        0
      }
      ServiceCompat.startForeground(this, NOTIFICATION_ID_KEEPALIVE, notification, type)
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

  private fun performStop(startId: Int? = null) {
    val stopGen = lifecycleGen.incrementAndGet()
    isOperationsOnly.set(false)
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
          Log.w(TAG, "setWantRunning(false) failed during userspace stop: ${e.message}")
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

  private fun performOperationsStop(startId: Int? = null) {
    val stopGen = lifecycleGen.incrementAndGet()
    serviceScope.launch {
      opMutex.withLock {
        if (lifecycleGen.get() != stopGen) {
          return@withLock
        }
        val summary = TsmaxPhase2Bridge.getActiveSummary()
        val phase3Active = TsmaxPhase3Bridge.getActiveTransferCount()
        if (summary.activeTunnels + summary.activeTransfers > 0 || phase3Active > 0) {
          return@withLock
        }
        isOperationsOnly.set(false)
        stopForegroundCompat()
        if (startId != null) {
          stopSelf(startId)
        } else {
          stopSelf()
        }
      }
    }
  }

  override fun onDestroy() {
    lifecycleGen.incrementAndGet()
    isForegroundActive.set(false)
    isServiceRunning.set(false)
    isStartPending.set(false)
    isOperationsOnly.set(false)
    serviceScope.cancel()
    super.onDestroy()
  }

  companion object {
    private const val TAG = "TsmaxKeepAliveService"
    const val NOTIFICATION_ID_KEEPALIVE = 1002

    const val ACTION_START_FOREGROUND_ONLY = "expo.modules.tsmaxcore.ACTION_KEEPALIVE_FOREGROUND_ONLY"
    const val ACTION_START_OPERATIONS_KEEPALIVE = "expo.modules.tsmaxcore.ACTION_START_OPERATIONS_KEEPALIVE"
    const val ACTION_STOP_OPERATIONS_KEEPALIVE = "expo.modules.tsmaxcore.ACTION_STOP_OPERATIONS_KEEPALIVE"
    const val ACTION_START_USERSPACE = "expo.modules.tsmaxcore.ACTION_START_USERSPACE"
    const val ACTION_STOP_USERSPACE = "expo.modules.tsmaxcore.ACTION_STOP_USERSPACE"
    const val ACTION_STOP_FOR_HANDOFF = "expo.modules.tsmaxcore.ACTION_STOP_KEEPALIVE_FOR_HANDOFF"

    internal val isServiceRunning = AtomicBoolean(false)
    internal val isForegroundActive = AtomicBoolean(false)
    internal val isStartPending = AtomicBoolean(false)
    internal val isOperationsOnly = AtomicBoolean(false)

    internal fun isServiceActiveOrPending(): Boolean =
      isServiceRunning.get() || isStartPending.get()

    fun startForegroundOnly(context: Context) {
      isStartPending.set(true)
      isOperationsOnly.set(false)
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_START_FOREGROUND_ONLY
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Throwable) {
        isStartPending.set(false)
        throw e
      }
    }

    fun startOperationsKeepAlive(context: Context) {
      isOperationsOnly.set(true)
      isStartPending.set(true)
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_START_OPERATIONS_KEEPALIVE
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Throwable) {
        isStartPending.set(false)
        isOperationsOnly.set(false)
        throw e
      }
    }

    fun stopOperationsKeepAlive(context: Context) {
      if (!isServiceActiveOrPending()) {
        isOperationsOnly.set(false)
        return
      }
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_STOP_OPERATIONS_KEEPALIVE
      }
      try {
        context.startService(intent)
      } catch (e: Throwable) {
        Log.w(TAG, "stopOperationsKeepAlive startService failed: ${e.message}")
      }
    }

    fun startUserspace(context: Context) {
      isOperationsOnly.set(false)
      isStartPending.set(true)
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_START_USERSPACE
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (e: Throwable) {
        isStartPending.set(false)
        throw e
      }
    }

    fun stopForHandoff(context: Context) {
      if (!isServiceActiveOrPending()) return
      isOperationsOnly.set(false)
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_STOP_FOR_HANDOFF
      }
      try {
        context.startService(intent)
      } catch (e: Throwable) {
        Log.w(TAG, "stopForHandoff startService failed: ${e.message}")
      }
    }

    fun stopUserspace(context: Context) {
      if (!isServiceActiveOrPending()) {
        return
      }
      isOperationsOnly.set(false)
      val intent = Intent(context, TsmaxKeepAliveService::class.java).apply {
        action = ACTION_STOP_USERSPACE
      }
      try {
        context.startService(intent)
      } catch (e: Throwable) {
        Log.w(TAG, "stopUserspace startService failed: ${e.message}")
      }
    }

    fun buildKeepAliveNotification(
      context: Context,
      tailnetConnected: Boolean,
      subtitle: String? = null,
      operationsOnly: Boolean = false
    ): Notification {
      TsmaxVpnService.ensureNotificationChannel(context)
      val title = when {
        operationsOnly && !tailnetConnected -> "Tailscale Max — Active Tunnels/Transfers"
        tailnetConnected -> "Tailscale Max (Userspace) — Connected"
        else -> "Tailscale Max (Userspace) — Connecting..."
      }
      val iconRes = context.applicationInfo.icon.takeIf { it != 0 }
        ?: android.R.drawable.ic_lock_lock
      val disconnectPendingIntent = TsmaxVpnService.createDisconnectPendingIntent(context)

      val builder = NotificationCompat.Builder(context, TsmaxVpnService.NOTIFICATION_CHANNEL_ID)
        .setSmallIcon(iconRes)
        .setContentTitle(title)
        .setContentText(
          subtitle?.takeIf { it.isNotBlank() }
            ?: if (operationsOnly) "Active tunnels/transfers" else "Coexisting with external VPNs"
        )
        .setOngoing(true)
        .setSilent(true)
        .setOnlyAlertOnce(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .addAction(0, "Disconnect", disconnectPendingIntent)

      TsmaxVpnService.getLaunchPendingIntent(context)?.let { builder.setContentIntent(it) }
      return builder.build()
    }

    fun updateNotificationIfRunning(
      context: Context,
      status: Map<String, Any?>?,
      activeTunnels: Int = TsmaxPhase2Bridge.getActiveSummary().activeTunnels,
      activeTransfers: Int = TsmaxPhase2Bridge.getActiveSummary().activeTransfers
    ) {
      if (!isServiceRunning.get() || !isForegroundActive.get()) return
      val opsOnly = isOperationsOnly.get()
      val mode = TailscaleController.getPersistedNetworkingMode(context)
      if (!opsOnly && mode != NetworkingModeValues.USERSPACE) {
        return
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        val granted = ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) return
      }
      val connected = status?.get("tailnetConnected") as? Boolean == true
      val body = TailscaleController.formatNotificationBody(
        status,
        mode,
        activeTunnels,
        activeTransfers
      )
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.notify(
        NOTIFICATION_ID_KEEPALIVE,
        buildKeepAliveNotification(context, connected, body, operationsOnly = opsOnly)
      )
    }
  }
}
