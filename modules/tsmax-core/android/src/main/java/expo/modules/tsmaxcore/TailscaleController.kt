package expo.modules.tsmaxcore

import android.content.Context
import android.net.VpnService
import android.util.Log
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import libtailscale.Libtailscale
import libtailscale.NotificationCallback
import libtailscale.NotificationManager
import org.json.JSONArray
import org.json.JSONObject
import tsmaxcore.Tsmaxcore
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object NetworkingModeValues {
  const val USERSPACE = "userspace"
  const val VPN = "vpn"

  fun normalize(raw: String?): String {
    return if (raw == VPN) VPN else USERSPACE
  }
}

class VpnPermissionDeniedException(
  message: String = "Android VPN permission was denied or not yet granted"
) : SecurityException(message)

object TailscaleController {
  private const val TAG = "TailscaleController"
  private const val SETTINGS_PREFS_NAME = "tsmax_settings_prefs"
  private const val KEY_NETWORKING_MODE = "networking_mode"
  private const val WATCH_MASK = 24582L // NotifyInitialState(2) | NotifyInitialPrefs(4) | NotifyNoNetMap(8192) | NotifyInitialStatus(16384)

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val initialized = AtomicBoolean(false)
  private val initLock = Any()
  private val watcherLock = Any()
  private val lifecycleLock = Any()
  internal val keepAliveStartedForLoginOnly = AtomicBoolean(false)
  internal val desiredRunning = AtomicBoolean(false)

  @Volatile
  private var appContextRef: Context? = null

  @Volatile
  private var libApp: libtailscale.Application? = null

  @Volatile
  private var localApiClient: LocalAPIClient? = null

  @Volatile
  private var secureStore: TsmaxSecureStore? = null

  @Volatile
  private var notificationManager: NotificationManager? = null

  @Volatile
  private var statusListener: ((Map<String, Any?>) -> Unit)? = null

  @Volatile
  var lastStatus: Map<String, Any?>? = null
    private set

  private val latestBrowseToUrl = AtomicReference<String?>(null)
  private val pendingAuthUrl = AtomicReference<CompletableDeferred<String?>?>(null)

  @Volatile
  internal var validateControlUrlHook: (String) -> String = { rawUrl ->
    Tsmaxcore.validateControlURL(rawUrl)
  }

  @Volatile
  internal var startProfileWithAuthKeyHook: (String, String, Boolean) -> Unit = { controlUrl, authKey, createNew ->
    Libtailscale.startProfileWithAuthKey(controlUrl, authKey, createNew)
  }

  @Volatile
  internal var beginInteractiveLoginHook: (String, Boolean) -> Unit = { controlUrl, applyControlUrl ->
    Libtailscale.beginInteractiveLogin(controlUrl, applyControlUrl)
  }

  fun setStatusListener(listener: ((Map<String, Any?>) -> Unit)?) {
    statusListener = listener
  }

  fun isInitialized(): Boolean = initialized.get()

  internal fun setAppContextForTest(context: Context?) {
    appContextRef = context?.applicationContext
  }

  internal fun setLocalApiClientForTest(client: LocalAPIClient?) {
    localApiClient = client
    initialized.set(client != null)
  }

  internal fun setSecureStoreForTest(store: TsmaxSecureStore?) {
    secureStore = store
  }

  internal fun setDesiredRunning(running: Boolean) {
    desiredRunning.set(running)
  }

  internal fun isStartIntentValid(context: Context, expectedMode: String): Boolean {
    return desiredRunning.get() && getPersistedNetworkingMode(context) == expectedMode
  }

  fun getPersistedNetworkingMode(context: Context): String {
    val prefs = context.applicationContext.getSharedPreferences(SETTINGS_PREFS_NAME, Context.MODE_PRIVATE)
    return NetworkingModeValues.normalize(prefs.getString(KEY_NETWORKING_MODE, NetworkingModeValues.USERSPACE))
  }

  internal fun persistNetworkingMode(context: Context, mode: String) {
    val normalized = NetworkingModeValues.normalize(mode)
    context.applicationContext
      .getSharedPreferences(SETTINGS_PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_NETWORKING_MODE, normalized)
      .commit()
  }

  fun getSecureStore(context: Context): TsmaxSecureStore {
    secureStore?.let { return it }
    synchronized(initLock) {
      secureStore?.let { return it }
      val created = TsmaxSecureStore(context.applicationContext)
      secureStore = created
      return created
    }
  }

  fun ensureInitialized(context: Context) {
    val appCtx = context.applicationContext
    synchronized(initLock) {
      appContextRef = appCtx
      if (initialized.get()) {
        // Re-ensure monitor & notification watcher after JS/Activity reload.
        TsmaxNetworkMonitor.register(appCtx)
        libApp?.let { existingApp ->
          if (notificationManager == null) {
            startNotificationWatcher(existingApp)
          }
        }
        return
      }

      val store = getSecureStore(appCtx)
      val dataDir = File(appCtx.filesDir, "tsmax").apply { mkdirs() }.absolutePath

      val mode = getPersistedNetworkingMode(appCtx)
      Libtailscale.setNetworkingMode(mode)

      TsmaxNetworkMonitor.register(appCtx)

      val tailscaleAppCtx = TsmaxAppContext(appCtx, store)
      val startedApp = Libtailscale.start(dataDir, dataDir, false, tailscaleAppCtx)
      libApp = startedApp
      localApiClient = LocalAPIClient({ requireNotNull(libApp) { "Tailscale core not initialized" } })

      TsmaxSshManagerBridge.init(dataDir, store)

      initialized.set(true)
      startNotificationWatcher(startedApp)
      refreshStatusAsync()
    }
  }

  private fun startNotificationWatcher(app: libtailscale.Application) {
    synchronized(watcherLock) {
      if (notificationManager != null) return
      scope.launch {
        try {
          val mgr = app.watchNotifications(WATCH_MASK, object : NotificationCallback {
            override fun onNotify(payload: ByteArray?) {
              if (payload == null || payload.isEmpty()) return
              try {
                val json = JSONObject(payload.toString(Charsets.UTF_8))
                handleNotifyJson(json)
              } catch (e: Throwable) {
                Log.w(TAG, "Failed to parse ipn.Notify JSON: ${e.message}")
              }
              refreshStatusAsync()
            }
          })
          synchronized(watcherLock) {
            notificationManager = mgr
          }
        } catch (e: Throwable) {
          Log.e(TAG, "watchNotifications failed: ${e.message}", e)
        }
      }
    }
  }

  internal fun cleanupLoginKeepAliveIfVpnMode() {
    val ctx = appContextRef ?: return
    if (getPersistedNetworkingMode(ctx) == NetworkingModeValues.VPN &&
      keepAliveStartedForLoginOnly.compareAndSet(true, false)
    ) {
      val summary = TsmaxPhase2Bridge.getActiveSummary()
      if (summary.activeTunnels + summary.activeTransfers > 0) {
        TsmaxKeepAliveService.isOperationsOnly.set(true)
        TsmaxKeepAliveService.updateNotificationIfRunning(
          ctx,
          lastStatus,
          summary.activeTunnels,
          summary.activeTransfers
        )
      } else {
        TsmaxKeepAliveService.stopForHandoff(ctx)
      }
    }
  }

  fun onPhase3ActivityChanged(context: Context) {
    val summary = TsmaxPhase2Bridge.getActiveSummary()
    onPhase2ActivityChanged(context, summary.activeTunnels, summary.activeTransfers)
  }

  fun onPhase2ActivityChanged(context: Context, activeTunnels: Int, activeTransfers: Int) {
    val appCtx = context.applicationContext
    val totalActive = activeTunnels + activeTransfers
    synchronized(lifecycleLock) {
      if (totalActive > 0) {
        val keepAliveNeedsStart = !TsmaxKeepAliveService.isServiceActiveOrPending() ||
          (TsmaxKeepAliveService.isOperationsOnly.get() &&
            !TsmaxKeepAliveService.isForegroundActive.get() &&
            !TsmaxKeepAliveService.isStartPending.get()) ||
          (!TsmaxKeepAliveService.isStartPending.get() &&
            !TsmaxKeepAliveService.isForegroundActive.get() &&
            !desiredRunning.get() &&
            !keepAliveStartedForLoginOnly.get())
        if (!TsmaxVpnService.isServiceActiveOrPending() && keepAliveNeedsStart) {
          runCatching {
            TsmaxKeepAliveService.startOperationsKeepAlive(appCtx)
          }.onFailure {
            Log.w(TAG, "Failed to start operations keepalive: ${it.message}")
          }
        } else {
          if (TsmaxVpnService.isServiceRunning.get()) {
            TsmaxVpnService.updateNotificationIfRunning(appCtx, lastStatus, activeTunnels, activeTransfers)
          }
          if (TsmaxKeepAliveService.isServiceRunning.get()) {
            TsmaxKeepAliveService.updateNotificationIfRunning(appCtx, lastStatus, activeTunnels, activeTransfers)
          }
        }
      } else {
        if (TsmaxKeepAliveService.isOperationsOnly.get() &&
          TsmaxKeepAliveService.isServiceActiveOrPending() &&
          !desiredRunning.get() &&
          !keepAliveStartedForLoginOnly.get()
        ) {
          TsmaxKeepAliveService.stopOperationsKeepAlive(appCtx)
        } else {
          if (TsmaxVpnService.isServiceRunning.get()) {
            TsmaxVpnService.updateNotificationIfRunning(appCtx, lastStatus, 0, 0)
          }
          if (TsmaxKeepAliveService.isServiceRunning.get()) {
            TsmaxKeepAliveService.updateNotificationIfRunning(appCtx, lastStatus, 0, 0)
          }
        }
      }
    }
  }

  fun shutdown(context: Context) {
    synchronized(watcherLock) {
      try {
        notificationManager?.stop()
      } catch (_: Throwable) {
      }
      notificationManager = null
    }
    val hasActiveForegroundService =
      TsmaxVpnService.isServiceActiveOrPending() || TsmaxKeepAliveService.isServiceActiveOrPending()
    if (!hasActiveForegroundService) {
      TsmaxNetworkMonitor.unregister(context)
    }
  }

  private fun requireClient(): LocalAPIClient {
    return localApiClient ?: throw IllegalStateException("Tailscale core is not initialized; call initCore() first")
  }

  suspend fun setWantRunning(wantRunning: Boolean) {
    val payload = JSONObject().apply {
      put("WantRunning", wantRunning)
      put("WantRunningSet", true)
    }.toString().toByteArray(Charsets.UTF_8)
    requireClient().patch("prefs", payload)
  }

  fun startTailscale(context: Context) {
    val appCtx = context.applicationContext
    ensureInitialized(appCtx)
    synchronized(lifecycleLock) {
      val mode = getPersistedNetworkingMode(appCtx)
      dispatchStartForModeLocked(appCtx, mode)
    }
  }

  internal fun dispatchStartForMode(context: Context, mode: String) {
    val appCtx = context.applicationContext
    synchronized(lifecycleLock) {
      dispatchStartForModeLocked(appCtx, NetworkingModeValues.normalize(mode))
    }
  }

  private fun dispatchStartForModeLocked(appCtx: Context, mode: String) {
    if (mode == NetworkingModeValues.VPN && VpnService.prepare(appCtx) != null) {
      throw VpnPermissionDeniedException()
    }
    keepAliveStartedForLoginOnly.set(false)
    desiredRunning.set(true)
    if (mode == NetworkingModeValues.VPN) {
      TsmaxKeepAliveService.stopForHandoff(appCtx)
      TsmaxVpnService.startVpn(appCtx)
    } else {
      TsmaxVpnService.detachToUserspace(appCtx)
      TsmaxKeepAliveService.startUserspace(appCtx)
    }
  }

  fun stopTailscale(context: Context) {
    val appCtx = context.applicationContext
    TsmaxPhase2Bridge.stopAllOnDisconnect()
    synchronized(lifecycleLock) {
      desiredRunning.set(false)
      keepAliveStartedForLoginOnly.set(false)
      val vpnActive = TsmaxVpnService.isServiceActiveOrPending()
      val keepAliveActive = TsmaxKeepAliveService.isServiceActiveOrPending()

      if (vpnActive) {
        TsmaxVpnService.stopVpn(appCtx)
      }
      if (keepAliveActive) {
        TsmaxKeepAliveService.stopUserspace(appCtx)
      }
      if (!vpnActive && !keepAliveActive) {
        stopWithoutRunningService(appCtx)
      }
    }
  }

  suspend fun setNetworkingMode(context: Context, rawMode: String): Map<String, Any?> {
    if (rawMode != NetworkingModeValues.USERSPACE && rawMode != NetworkingModeValues.VPN) {
      throw IllegalArgumentException("Invalid networkingMode: $rawMode")
    }
    val appCtx = context.applicationContext
    ensureInitialized(appCtx)

    if (rawMode == NetworkingModeValues.VPN && VpnService.prepare(appCtx) != null) {
      throw VpnPermissionDeniedException()
    }

    val switchedWhileActive: Boolean
    synchronized(lifecycleLock) {
      val prevMode = getPersistedNetworkingMode(appCtx)
      persistNetworkingMode(appCtx, rawMode)
      Libtailscale.setNetworkingMode(rawMode)
      switchedWhileActive = dispatchModeHandoffLocked(appCtx, prevMode, rawMode)
    }
    if (switchedWhileActive) {
      val hint = if (rawMode == NetworkingModeValues.VPN) "mode_vpn" else "mode_userspace"
      runCatching { Tsmaxcore.notifyNetworkChanged(hint) }
    }

    return runCatching { getTailscaleStatus() }.getOrElse {
      val fallback = (lastStatus?.toMutableMap() ?: mutableMapOf()).apply {
        this["networkingMode"] = rawMode
        if (rawMode == NetworkingModeValues.USERSPACE) {
          this["vpnActive"] = false
        }
      }
      lastStatus = fallback
      statusListener?.invoke(fallback)
      fallback
    }
  }

  internal fun dispatchModeSwitchForTest(context: Context, rawMode: String): Boolean {
    val appCtx = context.applicationContext
    synchronized(lifecycleLock) {
      val prevMode = getPersistedNetworkingMode(appCtx)
      persistNetworkingMode(appCtx, rawMode)
      return dispatchModeHandoffLocked(appCtx, prevMode, NetworkingModeValues.normalize(rawMode))
    }
  }

  private fun dispatchModeHandoffLocked(appCtx: Context, prevMode: String, rawMode: String): Boolean {
    val wasActive = desiredRunning.get() ||
      TsmaxKeepAliveService.isServiceActiveOrPending() ||
      TsmaxVpnService.isServiceActiveOrPending() ||
      (lastStatus?.get("tailnetConnected") as? Boolean == true)

    if (wasActive && prevMode != rawMode) {
      desiredRunning.set(true)
      keepAliveStartedForLoginOnly.set(false)
      if (rawMode == NetworkingModeValues.VPN) {
        TsmaxKeepAliveService.stopForHandoff(appCtx)
        TsmaxVpnService.startVpn(appCtx)
      } else {
        TsmaxKeepAliveService.startUserspace(appCtx)
        TsmaxVpnService.detachToUserspace(appCtx)
      }
      return true
    } else if (rawMode == NetworkingModeValues.VPN) {
      cleanupLoginKeepAliveIfVpnMode()
    }
    return false
  }

  suspend fun getTailscaleStatus(): Map<String, Any?> {
    val client = requireClient()
    val statusResp = client.get("status")
    val statusJson = JSONObject(statusResp.bodyAsString())

    val prefsJson = runCatching {
      JSONObject(client.get("prefs").bodyAsString())
    }.getOrNull()

    val profilesArr = runCatching {
      JSONArray(client.get("profiles/").bodyAsString())
    }.getOrNull()

    val currentProfileJson = runCatching {
      JSONObject(client.get("profiles/current").bodyAsString())
    }.getOrNull()

    val mode = appContextRef?.let { getPersistedNetworkingMode(it) } ?: NetworkingModeValues.USERSPACE
    val customControlUrls = appContextRef?.let {
      runCatching { getSecureStore(it).listCustomControlUrls() }.getOrDefault(emptyList())
    } ?: emptyList()
    val aggregated = aggregateTailscaleStatus(
      statusJson = statusJson,
      prefsJson = prefsJson,
      profilesJson = profilesArr,
      currentProfileJson = currentProfileJson,
      networkingMode = mode,
      vpnTunnelActive = TsmaxVpnService.isVpnTunnelActive.get(),
      fallbackAuthUrl = latestBrowseToUrl.get(),
      customControlUrls = customControlUrls
    )
    lastStatus = aggregated
    appContextRef?.let { updateActiveNotificationIfRunning(it, aggregated) }
    statusListener?.invoke(aggregated)
    return aggregated
  }

  fun refreshStatusAsync() {
    if (!initialized.get()) return
    scope.launch {
      try {
        getTailscaleStatus()
      } catch (e: Throwable) {
        Log.d(TAG, "refreshStatusAsync skipped/failed: ${e.message}")
      }
    }
  }

  private fun updateActiveNotificationIfRunning(context: Context, status: Map<String, Any?>) {
    val summary = TsmaxPhase2Bridge.getActiveSummary()
    when (getPersistedNetworkingMode(context)) {
      NetworkingModeValues.VPN -> {
        if (status["backendState"] != "NeedsLogin") {
          cleanupLoginKeepAliveIfVpnMode()
        }
        TsmaxVpnService.updateNotificationIfRunning(
          context,
          status,
          summary.activeTunnels,
          summary.activeTransfers
        )
        if (TsmaxKeepAliveService.isOperationsOnly.get() && TsmaxKeepAliveService.isServiceRunning.get()) {
          TsmaxKeepAliveService.updateNotificationIfRunning(
            context,
            status,
            summary.activeTunnels,
            summary.activeTransfers
          )
        }
      }
      else -> TsmaxKeepAliveService.updateNotificationIfRunning(
        context,
        status,
        summary.activeTunnels,
        summary.activeTransfers
      )
    }
  }

  fun notifyLocalVpnStopped(context: Context? = appContextRef) {
    desiredRunning.set(false)
    keepAliveStartedForLoginOnly.set(false)
    val mode = context?.let { getPersistedNetworkingMode(it) }
      ?: (lastStatus?.get("networkingMode") as? String)
      ?: NetworkingModeValues.USERSPACE
    val prev = lastStatus?.toMutableMap() ?: mutableMapOf(
      "backendState" to "Stopped",
      "networkingMode" to mode,
      "vpnActive" to false,
      "tailnetConnected" to false,
      "authUrl" to null,
      "selfNode" to null,
      "tailnetName" to null,
      "currentAccount" to null,
      "controlUrl" to null,
      "customControlUrls" to (context?.let {
        runCatching { getSecureStore(it).listCustomControlUrls() }.getOrDefault(emptyList())
      } ?: emptyList<String>()),
      "exitNodeId" to null,
      "peers" to emptyList<Map<String, Any?>>(),
      "profiles" to emptyList<Map<String, Any?>>(),
      "error" to null
    )
    prev["backendState"] = "Stopped"
    prev["networkingMode"] = mode
    prev["vpnActive"] = false
    prev["tailnetConnected"] = false
    lastStatus = prev
    statusListener?.invoke(prev)
  }

  fun stopWithoutRunningService(context: Context? = appContextRef) {
    scope.launch {
      runCatching {
        if (initialized.get()) {
          setWantRunning(false)
        }
      }
      notifyLocalVpnStopped(context)
    }
  }

  suspend fun startInteractiveLogin(context: Context, controlUrl: String?): String? {
    val normalizedUrl = validateControlUrlHook(controlUrl.orEmpty())
    val appCtx = context.applicationContext
    ensureInitialized(appCtx)

    // Ensure the Tailscale runtime and keepalive/VPN service are active so
    // tapping Sign In works directly on first install without flipping the toggle first.
    val mode = getPersistedNetworkingMode(appCtx)
    synchronized(lifecycleLock) {
      if (mode == NetworkingModeValues.VPN) {
        if (VpnService.prepare(appCtx) == null) {
          keepAliveStartedForLoginOnly.set(false)
          desiredRunning.set(true)
          TsmaxKeepAliveService.stopForHandoff(appCtx)
          TsmaxVpnService.startVpn(appCtx)
        } else {
          if (!TsmaxKeepAliveService.isServiceRunning.get()) {
            keepAliveStartedForLoginOnly.set(true)
          }
          TsmaxKeepAliveService.startForegroundOnly(appCtx)
        }
      } else {
        keepAliveStartedForLoginOnly.set(false)
        desiredRunning.set(true)
        TsmaxVpnService.detachToUserspace(appCtx)
        TsmaxKeepAliveService.startUserspace(appCtx)
      }
    }

    if (controlUrl != null && normalizedUrl.isNotEmpty()) {
      runCatching { getSecureStore(appCtx).addCustomControlUrl(normalizedUrl) }
    }

    val deferred = CompletableDeferred<String?>()
    pendingAuthUrl.set(deferred)
    latestBrowseToUrl.set(null)

    try {
      beginInteractiveLoginHook(normalizedUrl, controlUrl != null)
    } catch (t: Throwable) {
      pendingAuthUrl.set(null)
      throw t
    }

    val statusImmediate = runCatching { getTailscaleStatus() }.getOrNull()
    val immediateUrl = statusImmediate?.get("authUrl") as? String
    if (!immediateUrl.isNullOrBlank()) {
      pendingAuthUrl.set(null)
      return immediateUrl
    }

    val awaited = withTimeoutOrNull(5_000L) { deferred.await() }
    pendingAuthUrl.set(null)
    if (!awaited.isNullOrBlank()) {
      runCatching { getTailscaleStatus() }
      return awaited
    }

    val refreshed = runCatching { getTailscaleStatus() }.getOrNull()
    return refreshed?.get("authUrl") as? String ?: latestBrowseToUrl.get()
  }

  suspend fun logoutTailscale() {
    requireClient().post("logout")
    latestBrowseToUrl.set(null)
    runCatching { getTailscaleStatus() }
  }

  suspend fun switchProfile(profileId: String) {
    requireClient().post("profiles/${profileId.trim()}")
    runCatching { getTailscaleStatus() }
  }

  suspend fun addProfile(context: Context) {
    addTailnetProfile(context, null, null)
  }

  suspend fun addTailnetProfile(
    context: Context,
    controlUrl: String?,
    authKey: String?
  ): String? {
    val normalizedUrl = validateControlUrlHook(controlUrl.orEmpty())
    val trimmedKey = authKey?.trim().orEmpty()
    val appCtx = context.applicationContext
    ensureInitialized(appCtx)

    if (trimmedKey.isNotEmpty()) {
      startProfileWithAuthKeyHook(normalizedUrl, trimmedKey, true)
      if (normalizedUrl.isNotEmpty()) {
        runCatching { getSecureStore(appCtx).addCustomControlUrl(normalizedUrl) }
      }
      syncRunningServiceAfterAuthKeyLogin(appCtx)
      runCatching { getTailscaleStatus() }
      return null
    }

    val client = requireClient()
    val prevProfileId = runCatching {
      JSONObject(client.get("profiles/current").bodyAsString()).optString("ID", "")
    }.getOrDefault("")

    client.put("profiles/")
    val newProfileId = runCatching {
      JSONObject(client.get("profiles/current").bodyAsString()).optString("ID", "")
    }.getOrDefault("")

    return try {
      startInteractiveLogin(appCtx, if (controlUrl != null) normalizedUrl else null)
    } catch (t: Throwable) {
      if (newProfileId.isNotEmpty() && newProfileId != prevProfileId) {
        runCatching { client.delete("profiles/$newProfileId") }
        if (prevProfileId.isNotEmpty()) {
          runCatching { client.post("profiles/$prevProfileId") }
        }
      }
      throw t
    }
  }

  suspend fun loginWithAuthKey(
    context: Context,
    controlUrl: String?,
    authKey: String
  ) {
    val normalizedUrl = validateControlUrlHook(controlUrl.orEmpty())
    val trimmedKey = authKey.trim()
    if (trimmedKey.isEmpty()) {
      throw TsmaxCodedException("ERR_INVALID_CONFIG", "authKey is required")
    }
    val appCtx = context.applicationContext
    ensureInitialized(appCtx)
    startProfileWithAuthKeyHook(normalizedUrl, trimmedKey, false)
    if (normalizedUrl.isNotEmpty()) {
      runCatching { getSecureStore(appCtx).addCustomControlUrl(normalizedUrl) }
    }
    syncRunningServiceAfterAuthKeyLogin(appCtx)
    runCatching { getTailscaleStatus() }
  }

  suspend fun deleteTailnetProfile(profileId: String) {
    val id = profileId.trim()
    if (id.isEmpty()) {
      throw TsmaxCodedException("ERR_INVALID_CONFIG", "profileId is required")
    }
    requireClient().delete("profiles/$id")
    runCatching { getTailscaleStatus() }
  }

  private fun syncRunningServiceAfterAuthKeyLogin(appCtx: Context) {
    synchronized(lifecycleLock) {
      keepAliveStartedForLoginOnly.set(false)
      desiredRunning.set(true)
      val mode = getPersistedNetworkingMode(appCtx)
      if (mode == NetworkingModeValues.VPN) {
        if (VpnService.prepare(appCtx) == null) {
          TsmaxKeepAliveService.stopForHandoff(appCtx)
          TsmaxVpnService.startVpn(appCtx)
        }
      } else {
        TsmaxVpnService.detachToUserspace(appCtx)
        TsmaxKeepAliveService.startUserspace(appCtx)
      }
    }
  }

  suspend fun setExitNode(nodeId: String?) {
    val payload = JSONObject().apply {
      put("ExitNodeID", nodeId ?: "")
      put("ExitNodeIDSet", true)
    }.toString().toByteArray(Charsets.UTF_8)
    requireClient().patch("prefs", payload)
    runCatching { getTailscaleStatus() }
  }

  private fun optNonNullString(obj: JSONObject?, key: String): String? {
    if (obj == null || obj.isNull(key)) return null
    val raw = obj.opt(key) ?: return null
    if (raw === JSONObject.NULL) return null
    return raw.toString().takeIf { it.isNotBlank() }
  }

  private fun optNonNullArrayString(arr: JSONArray?, index: Int): String? {
    if (arr == null || arr.isNull(index)) return null
    val raw = arr.opt(index) ?: return null
    if (raw === JSONObject.NULL) return null
    return raw.toString().takeIf { it.isNotBlank() }
  }

  internal fun handleNotifyJson(json: JSONObject) {
    // org.json.JSONObject.optString returns literal "null" when BrowseToURL is JSON null
    // (ipn.Notify.BrowseToURL is *string in Go and serializes as null when unset).
    val browseUrl = optNonNullString(json, "BrowseToURL")?.trim()
    if (browseUrl != null) {
      latestBrowseToUrl.set(browseUrl)
      pendingAuthUrl.get()?.complete(browseUrl)
    } else if (json.has("BrowseToURL") && !json.isNull("BrowseToURL")) {
      latestBrowseToUrl.set(null)
    }
    if (json.has("LoginFinished") && !json.isNull("LoginFinished")) {
      latestBrowseToUrl.set(null)
      cleanupLoginKeepAliveIfVpnMode()
    }
  }

  internal fun aggregateTailscaleStatus(
    statusJson: JSONObject,
    prefsJson: JSONObject?,
    profilesJson: JSONArray?,
    currentProfileJson: JSONObject?,
    networkingMode: String = NetworkingModeValues.USERSPACE,
    vpnTunnelActive: Boolean,
    fallbackAuthUrl: String?,
    customControlUrls: List<String> = emptyList()
  ): Map<String, Any?> {
    val normalizedMode = NetworkingModeValues.normalize(networkingMode)
    val rawBackendState = optNonNullString(statusJson, "BackendState") ?: "NoState"
    val backendState = normalizeBackendState(rawBackendState)
    val authUrl = optNonNullString(statusJson, "AuthURL")?.trim()
      ?: if (backendState == "NeedsLogin") fallbackAuthUrl?.trim()?.takeIf { it.isNotEmpty() } else null

    val selfJson = statusJson.optJSONObject("Self")
    val selfNode = selfJson?.let { parsePeer(it, isSelf = true) }

    val currentTailnetJson = statusJson.optJSONObject("CurrentTailnet")
    val tailnetName = optNonNullString(currentTailnetJson, "Name")
      ?: optNonNullString(currentTailnetJson, "MagicDNSSuffix")

    val exitNodeId = optNonNullString(prefsJson, "ExitNodeID")
      ?: optNonNullString(statusJson.optJSONObject("ExitNodeStatus"), "ID")

    val peers = mutableListOf<Map<String, Any?>>()
    val peerMap = statusJson.optJSONObject("Peer")
    if (peerMap != null) {
      val keys = peerMap.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val peerObj = peerMap.optJSONObject(key) ?: continue
        peers.add(parsePeer(peerObj, isSelf = false, activeExitNodeId = exitNodeId))
      }
    }
    peers.sortWith(compareByDescending<Map<String, Any?>> { it["online"] == true }
      .thenBy { (it["hostName"] as? String).orEmpty().lowercase() })

    val currentProfileId = optNonNullString(currentProfileJson, "ID").orEmpty()
    val currentProfileName = optNonNullString(currentProfileJson, "Name")
    val profiles = mutableListOf<Map<String, Any?>>()
    if (profilesJson != null) {
      for (i in 0 until profilesJson.length()) {
        val p = profilesJson.optJSONObject(i) ?: continue
        val pid = optNonNullString(p, "ID").orEmpty()
        val pName = optNonNullString(p, "Name").orEmpty().ifBlank {
          optNonNullString(p.optJSONObject("UserProfile"), "LoginName").orEmpty()
        }
        val networkProfileObj = p.optJSONObject("NetworkProfile")
        val pTailnet = if (networkProfileObj != null) {
          optNonNullString(networkProfileObj, "DomainName").orEmpty()
        } else {
          optNonNullString(p, "NetworkProfile").orEmpty()
        }
        val pControlUrl = optNonNullString(p, "ControlURL")?.trim().orEmpty()
        profiles.add(
          mapOf(
            "id" to pid,
            "name" to pName,
            "tailnetName" to pTailnet,
            "current" to (pid.isNotEmpty() && pid == currentProfileId),
            "controlUrl" to pControlUrl
          )
        )
      }
    }

    val userMap = statusJson.optJSONObject("User")
    val selfUserId = selfJson?.optLong("UserID", 0L)?.toString()
    val userLoginName = if (selfUserId != null && userMap != null) {
      optNonNullString(userMap.optJSONObject(selfUserId), "LoginName")
    } else {
      null
    }

    val currentAccount = currentProfileName ?: userLoginName
    val controlUrl = optNonNullString(currentProfileJson, "ControlURL")?.trim()
      ?: optNonNullString(prefsJson, "ControlURL")?.trim()
    val tailnetConnected = backendState == "Running"
    val vpnActive = normalizedMode == NetworkingModeValues.VPN && vpnTunnelActive

    return mapOf(
      "backendState" to backendState,
      "networkingMode" to normalizedMode,
      "vpnActive" to vpnActive,
      "tailnetConnected" to tailnetConnected,
      "authUrl" to authUrl,
      "selfNode" to selfNode,
      "tailnetName" to tailnetName,
      "currentAccount" to currentAccount,
      "controlUrl" to controlUrl,
      "customControlUrls" to customControlUrls,
      "exitNodeId" to exitNodeId,
      "peers" to peers,
      "profiles" to profiles,
      "error" to null
    )
  }

  private fun normalizeBackendState(raw: String): String {
    return when (raw) {
      "NoState", "NeedsLogin", "NeedsMachineAuth", "Stopped", "Starting", "Running" -> raw
      "InUseOtherUser" -> "Stopped"
      else -> "NoState"
    }
  }

  private fun parsePeer(
    obj: JSONObject,
    isSelf: Boolean,
    activeExitNodeId: String? = null
  ): Map<String, Any?> {
    val id = optNonNullString(obj, "ID").orEmpty()
    val ips = mutableListOf<String>()
    val ipArr = obj.optJSONArray("TailscaleIPs")
    if (ipArr != null) {
      for (i in 0 until ipArr.length()) {
        optNonNullArrayString(ipArr, i)?.let { ips.add(it) }
      }
    }

    val sshKeys = mutableListOf<String>()
    val sshArr = obj.optJSONArray("sshHostKeys")
    if (sshArr != null) {
      for (i in 0 until sshArr.length()) {
        optNonNullArrayString(sshArr, i)?.let { sshKeys.add(it) }
      }
    }

    val tags = mutableListOf<String>()
    val tagsArr = obj.optJSONArray("Tags")
    if (tagsArr != null) {
      for (i in 0 until tagsArr.length()) {
        optNonNullArrayString(tagsArr, i)?.let { tags.add(it) }
      }
    }

    val endpoints = mutableListOf<String>()
    val addrsArr = obj.optJSONArray("Addrs")
    if (addrsArr != null) {
      for (i in 0 until addrsArr.length()) {
        optNonNullArrayString(addrsArr, i)?.trim()?.takeIf { it.isNotEmpty() }?.let { endpoints.add(it) }
      }
    }
    val curAddr = optNonNullString(obj, "CurAddr")?.trim().orEmpty()

    val isExitNode = obj.optBoolean("ExitNode", false) ||
      (!isSelf && activeExitNodeId != null && activeExitNodeId == id)

    return mapOf(
      "id" to id,
      "hostName" to optNonNullString(obj, "HostName").orEmpty(),
      "dnsName" to optNonNullString(obj, "DNSName").orEmpty().trimEnd('.'),
      "tailscaleIPs" to ips,
      "os" to optNonNullString(obj, "OS").orEmpty(),
      "online" to obj.optBoolean("Online", false),
      "active" to obj.optBoolean("Active", false),
      "exitNode" to isExitNode,
      "exitNodeOption" to obj.optBoolean("ExitNodeOption", false),
      "sshHostKeys" to sshKeys,
      "tags" to tags,
      "curAddr" to curAddr,
      "endpoints" to endpoints
    )
  }

  internal fun formatNotificationBody(
    status: Map<String, Any?>?,
    mode: String = (status?.get("networkingMode") as? String) ?: NetworkingModeValues.USERSPACE,
    activeTunnels: Int = 0,
    activeTransfers: Int = 0
  ): String {
    val phase2Parts = mutableListOf<String>()
    if (activeTunnels > 0) {
      phase2Parts.add(if (activeTunnels == 1) "1 tunnel" else "$activeTunnels tunnels")
    }
    if (activeTransfers > 0) {
      phase2Parts.add(if (activeTransfers == 1) "1 transfer" else "$activeTransfers transfers")
    }

    if (status == null) {
      if (phase2Parts.isNotEmpty()) {
        return phase2Parts.joinToString(" • ")
      }
      return if (mode == NetworkingModeValues.USERSPACE) {
        "Coexisting with external VPNs"
      } else {
        "Starting Tailscale..."
      }
    }

    if (status["backendState"] == "Stopped" && phase2Parts.isNotEmpty()) {
      return phase2Parts.joinToString(" • ")
    }

    val tailnet = (status["tailnetName"] as? String)?.takeIf { it.isNotBlank() } ?: "Tailscale"
    @Suppress("UNCHECKED_CAST")
    val selfNode = status["selfNode"] as? Map<String, Any?>
    @Suppress("UNCHECKED_CAST")
    val selfIps = selfNode?.get("tailscaleIPs") as? List<String>
    val ip = selfIps?.firstOrNull().orEmpty()
    @Suppress("UNCHECKED_CAST")
    val peers = (status["peers"] as? List<Map<String, Any?>>).orEmpty()
    val onlineCount = peers.count { it["online"] == true }

    val parts = mutableListOf(tailnet)
    if (ip.isNotBlank()) parts.add(ip)
    parts.add("$onlineCount peers")

    if (mode == NetworkingModeValues.USERSPACE) {
      parts.add("Coexisting with external VPNs")
    } else {
      val exitNodeId = status["exitNodeId"] as? String
      val exitNodeName = if (!exitNodeId.isNullOrBlank()) {
        peers.firstOrNull { it["id"] == exitNodeId }?.get("hostName") as? String ?: exitNodeId
      } else {
        null
      }
      if (!exitNodeName.isNullOrBlank()) {
        parts.add("Exit Node: $exitNodeName")
      }
    }
    parts.addAll(phase2Parts)
    return parts.joinToString(" • ")
  }
}
