package expo.modules.tsmaxcore

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import android.webkit.MimeTypeMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONObject
import tsmaxcore.Phase2EventCallback
import tsmaxcore.Tsmaxcore
import java.io.File
import java.io.FileInputStream
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

data class Phase2ActivitySummary(
  val activeTunnels: Int,
  val activeTransfers: Int
)

data class DownloadTarget(
  val localPath: String,
  val suggestedName: String,
  val autoExport: Boolean
)

data class MediaStoreExportResult(
  val savedPath: String?,
  val exportedUri: String?
)

object TsmaxPhase2Bridge : Phase2EventCallback {
  private const val TAG = "TsmaxPhase2Bridge"
  internal const val UPLOAD_STAGING_DIR = "sftp-upload"
  internal const val DOWNLOAD_STAGING_DIR = "tsmax-sftp"

  private val NON_TERMINAL_PF_STATES = setOf("starting", "active", "awaiting_check", "reconnecting")
  private val NON_TERMINAL_SFTP_STATES = setOf("connecting", "awaiting_check", "connected", "reconnecting")

  @OptIn(ExperimentalCoroutinesApi::class)
  private val orderedIoDispatcher = Dispatchers.IO.limitedParallelism(1)
  private val exportScope = CoroutineScope(SupervisorJob() + orderedIoDispatcher)

  internal val activeTransferIds = ConcurrentHashMap<String, Boolean>()
  internal val activeExportIds = ConcurrentHashMap<String, Boolean>()
  internal val activeTunnelIds = ConcurrentHashMap<String, String>()
  internal val activeSftpConnIds = ConcurrentHashMap<String, String>()
  internal val uploadStagingPaths = ConcurrentHashMap<String, String>()
  internal val pendingUploadStagingPaths = ConcurrentHashMap<String, Boolean>()
  internal val downloadStagingTargets = ConcurrentHashMap<String, DownloadTarget>()
  internal val stoppingAllOnDisconnect = AtomicBoolean(false)
  private val pendingExportJobs = ConcurrentHashMap.newKeySet<Job>()

  private val activityLock = Any()
  private var lastReportedTunnels = 0
  private var lastReportedTransfers = 0

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var secureStore: TsmaxSecureStore? = null

  @Volatile
  private var eventEmitter: ((String, Map<String, Any?>) -> Unit)? = null

  @Volatile
  internal var activityChangeNotifier: (Context, Int, Int) -> Unit = { ctx, tunnels, transfers ->
    TailscaleController.onPhase2ActivityChanged(ctx, tunnels, transfers)
  }

  @Volatile
  internal var stopAllPortForwardsHook: () -> Unit = {
    if (TailscaleController.isInitialized()) {
      Tsmaxcore.stopAllPortForwards()
    }
  }

  @Volatile
  internal var cancelAllSftpTransfersHook: () -> Unit = {
    if (TailscaleController.isInitialized()) {
      Tsmaxcore.cancelAllSftpTransfers()
    }
  }

  @Volatile
  internal var disconnectAllSftpHook: () -> Unit = {
    if (TailscaleController.isInitialized()) {
      Tsmaxcore.disconnectAllSftp()
    }
  }

  @Volatile
  internal var sftpDownloadHook: (String, String, String, String) -> String = { connId, remotePath, localPath, xferId ->
    Tsmaxcore.sftpDownload(connId, remotePath, localPath, xferId)
  }

  @Volatile
  internal var mediaStoreExporter: (Context, DownloadTarget) -> MediaStoreExportResult? = { ctx, target ->
    exportDownloadToMediaStore(ctx, target)
  }

  fun init(store: TsmaxSecureStore) {
    secureStore = store
    appContext?.let { pruneStaleUploadStaging(it) }
  }

  fun setModuleContext(context: Context?, emitter: ((String, Map<String, Any?>) -> Unit)?) {
    if (context != null) {
      val appCtx = context.applicationContext
      appContext = appCtx
      pruneStaleUploadStaging(appCtx)
    }
    eventEmitter = emitter
  }

  fun getActiveSummary(): Phase2ActivitySummary {
    return Phase2ActivitySummary(
      activeTunnels = activeTunnelIds.size,
      activeTransfers = activeTransferIds.size + activeExportIds.size + TsmaxPhase3Bridge.getActiveTransferCount()
    )
  }

  fun registerStagedUploadPath(localPath: String) {
    if (localPath.isNotBlank()) {
      pendingUploadStagingPaths[localPath] = true
    }
  }

  fun discardStagedUploadPath(localPath: String?) {
    if (localPath.isNullOrBlank()) return
    pendingUploadStagingPaths.remove(localPath)
    if (isStagedUploadPath(localPath)) {
      runCatching { File(localPath).delete() }
    }
  }

  internal fun isStagedUploadPath(localPath: String): Boolean {
    val ctx = appContext ?: return localPath.contains("${File.separator}$UPLOAD_STAGING_DIR${File.separator}")
    val stagingDir = File(ctx.cacheDir, UPLOAD_STAGING_DIR).absolutePath
    return localPath.startsWith("$stagingDir${File.separator}")
  }

  internal fun pruneStaleUploadStaging(context: Context) {
    val stagingDir = File(context.cacheDir, UPLOAD_STAGING_DIR)
    if (!stagingDir.exists() || !stagingDir.isDirectory) return
    val activePaths = HashSet<String>()
    activePaths.addAll(uploadStagingPaths.values)
    activePaths.addAll(pendingUploadStagingPaths.keys)
    stagingDir.listFiles()?.forEach { file ->
      if (file.isFile && !activePaths.contains(file.absolutePath)) {
        runCatching { file.delete() }
      }
    }
  }

  internal fun cleanupStagedUpload(transferId: String, localPath: String) {
    val trackedPath = uploadStagingPaths.remove(transferId)
    if (!trackedPath.isNullOrBlank()) {
      pendingUploadStagingPaths.remove(trackedPath)
      if (isStagedUploadPath(trackedPath)) {
        runCatching { File(trackedPath).delete() }
      }
    }
    if (localPath.isNotBlank()) {
      pendingUploadStagingPaths.remove(localPath)
      if (isStagedUploadPath(localPath)) {
        runCatching { File(localPath).delete() }
      }
    }
  }

  internal fun notifyActivityChangedFromPhase3() {
    notifyActivityChangedIfNeeded()
  }

  private fun notifyActivityChangedIfNeeded() {
    if (stoppingAllOnDisconnect.get()) return
    val ctx = appContext ?: return
    synchronized(activityLock) {
      if (stoppingAllOnDisconnect.get()) return
      val tunnels = activeTunnelIds.size
      val transfers = activeTransferIds.size + activeExportIds.size + TsmaxPhase3Bridge.getActiveTransferCount()
      if (tunnels == lastReportedTunnels && transfers == lastReportedTransfers) {
        return
      }
      lastReportedTunnels = tunnels
      lastReportedTransfers = transfers
      try {
        activityChangeNotifier(ctx, tunnels, transfers)
      } catch (e: Throwable) {
        Log.w(TAG, "activityChangeNotifier failed: ${e.message}")
      }
    }
  }

  fun sftpConnect(configJson: String): String {
    val json = JSONObject(configJson)
    val connId = json.optString("connId", "").ifBlank {
      "sftp-" + UUID.randomUUID().toString().replace("-", "").take(16)
    }
    json.put("connId", connId)

    val profileId = json.optString("profileId", "")
    val authMode = json.optString("authMode", "auto")
    if (profileId.isNotBlank() &&
      json.optString("password", "").isEmpty() &&
      (authMode == "password" || authMode == "auto")
    ) {
      val savedPassword = secureStore?.loadProfileSecret(profileId).orEmpty()
      if (savedPassword.isNotEmpty()) {
        json.put("password", savedPassword)
      }
    }

    return Tsmaxcore.sftpConnect(json.toString())
  }

  fun sftpUpload(
    connId: String,
    localPath: String,
    remotePath: String,
    transferId: String?
  ): String {
    val xferId = transferId?.takeIf { it.isNotBlank() }
      ?: ("xfer-" + UUID.randomUUID().toString().replace("-", "").take(16))

    if (isStagedUploadPath(localPath)) {
      uploadStagingPaths[xferId] = localPath
      pendingUploadStagingPaths.remove(localPath)
    }

    return try {
      Tsmaxcore.sftpUpload(connId, localPath, remotePath, xferId)
    } catch (t: Throwable) {
      cleanupStagedUpload(xferId, localPath)
      throw t
    }
  }

  fun sftpDownload(
    context: Context,
    connId: String,
    remotePath: String,
    localPath: String?,
    transferId: String?
  ): String {
    val xferId = transferId?.takeIf { it.isNotBlank() }
      ?: ("xfer-" + UUID.randomUUID().toString().replace("-", "").take(16))

    if (!localPath.isNullOrBlank()) {
      return Tsmaxcore.sftpDownload(connId, remotePath, localPath, xferId)
    }

    val downloadsBase = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
      ?: File(context.filesDir, "downloads")
    val stagingDir = File(downloadsBase, DOWNLOAD_STAGING_DIR).apply { mkdirs() }
    val rawName = remotePath.trimEnd('/').substringAfterLast('/').ifBlank { "download" }
    val safeName = sanitizeFilename(rawName)
    val stagingFile = File(stagingDir, "${xferId}_$safeName")

    downloadStagingTargets[xferId] = DownloadTarget(
      localPath = stagingFile.absolutePath,
      suggestedName = safeName,
      autoExport = true
    )

    return try {
      sftpDownloadHook(connId, remotePath, stagingFile.absolutePath, xferId)
    } catch (t: Throwable) {
      downloadStagingTargets.remove(xferId)
      throw t
    }
  }

  fun startPortForward(configJson: String): String {
    val json = JSONObject(configJson)
    val ruleId = json.optString("id", "").ifBlank {
      "pf-" + UUID.randomUUID().toString().replace("-", "").take(16)
    }
    json.put("id", ruleId)

    val profileId = json.optString("profileId", "")
    val authMode = json.optString("authMode", "auto")
    if (json.optString("password", "").isEmpty() &&
      (authMode == "password" || authMode == "auto")
    ) {
      var savedPassword = ""
      if (profileId.isNotBlank()) {
        savedPassword = secureStore?.loadProfileSecret(profileId).orEmpty()
      }
      if (savedPassword.isEmpty()) {
        savedPassword = secureStore?.loadPortForwardSecret(ruleId).orEmpty()
      }
      if (savedPassword.isNotEmpty()) {
        json.put("password", savedPassword)
      }
    }

    return Tsmaxcore.startPortForward(json.toString())
  }

  fun stopAllOnDisconnect() {
    if (!stoppingAllOnDisconnect.compareAndSet(false, true)) {
      return
    }
    try {
      val stagedPaths = mutableListOf<String>()
      stagedPaths.addAll(uploadStagingPaths.values)
      stagedPaths.addAll(pendingUploadStagingPaths.keys)

      synchronized(activityLock) {
        pendingExportJobs.forEach { it.cancel() }
        pendingExportJobs.clear()
        activeTunnelIds.clear()
        activeTransferIds.clear()
        activeExportIds.clear()
        activeSftpConnIds.clear()
        uploadStagingPaths.clear()
        pendingUploadStagingPaths.clear()
        downloadStagingTargets.clear()
        lastReportedTunnels = 0
        lastReportedTransfers = 0
      }

      TsmaxPhase3Bridge.stopAllOnDisconnect()

      for (path in stagedPaths) {
        runCatching { File(path).delete() }
      }

      runCatching { stopAllPortForwardsHook() }
        .onFailure { Log.w(TAG, "stopAllPortForwards failed: ${it.message}") }
      runCatching { cancelAllSftpTransfersHook() }
        .onFailure { Log.w(TAG, "cancelAllSftpTransfers failed: ${it.message}") }
      runCatching { disconnectAllSftpHook() }
        .onFailure { Log.w(TAG, "disconnectAllSftp failed: ${it.message}") }
      runCatching { TsmaxRdpBridge.disconnectAllRdp() }
        .onFailure { Log.w(TAG, "disconnectAllRdp failed: ${it.message}") }
    } finally {
      stoppingAllOnDisconnect.set(false)
    }
  }

  override fun onSftpStateChanged(connID: String, state: String, detail: String?) {
    if (!stoppingAllOnDisconnect.get()) {
      if (state in NON_TERMINAL_SFTP_STATES) {
        activeSftpConnIds[connID] = state
      } else {
        activeSftpConnIds.remove(connID)
      }
    }
    eventEmitter?.invoke(
      "onSftpStateChanged",
      mapOf(
        "connId" to connID,
        "state" to state,
        "detail" to detail?.takeIf { it.isNotEmpty() }
      )
    )
  }

  override fun onSftpAuthPrompt(connID: String, banner: String, authURL: String?) {
    eventEmitter?.invoke(
      "onSftpAuthPrompt",
      mapOf(
        "connId" to connID,
        "banner" to banner,
        "authUrl" to authURL?.takeIf { it.isNotEmpty() }
      )
    )
  }

  override fun onSftpHostKeyEvent(
    connID: String,
    hostPort: String,
    keyType: String,
    fingerprint: String,
    status: String
  ) {
    eventEmitter?.invoke(
      "onSftpHostKeyEvent",
      mapOf(
        "connId" to connID,
        "hostPort" to hostPort,
        "keyType" to keyType,
        "fingerprint" to fingerprint,
        "status" to status
      )
    )
  }

  override fun onSftpTransferProgress(
    transferID: String,
    connID: String,
    direction: String,
    remotePath: String,
    localPath: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String?
  ) {
    val isTerminal = state != "running"

    if (isTerminal && direction == "upload") {
      cleanupStagedUpload(transferID, localPath)
    }

    val target = if (direction == "download") {
      if (isTerminal) {
        downloadStagingTargets.remove(transferID)
      } else {
        downloadStagingTargets[transferID]
      }
    } else {
      null
    }

    val effectiveLocalPath = target?.localPath ?: localPath
    val ctx = appContext
    val willAutoExport = direction == "download" &&
      state == "completed" &&
      target != null &&
      target.autoExport &&
      ctx != null &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    if (!stoppingAllOnDisconnect.get()) {
      when {
        !isTerminal -> {
          activeTransferIds[transferID] = true
        }
        willAutoExport -> {
          activeExportIds[transferID] = true
          activeTransferIds.remove(transferID)
        }
        else -> {
          activeTransferIds.remove(transferID)
        }
      }
      notifyActivityChangedIfNeeded()
    }

    if (willAutoExport) {
      val exportCtx = checkNotNull(ctx)
      val exportTarget = checkNotNull(target)
      val job = exportScope.launch(start = CoroutineStart.LAZY) {
        try {
          val exported = runCatching { mediaStoreExporter(exportCtx, exportTarget) }
            .onFailure { Log.w(TAG, "MediaStore export failed: ${it.message}") }
            .getOrNull()
          emitTransferProgress(
            transferID = transferID,
            connID = connID,
            direction = direction,
            remotePath = remotePath,
            localPath = effectiveLocalPath,
            bytesTransferred = bytesTransferred,
            totalBytes = totalBytes,
            state = state,
            detail = detail,
            savedPath = exported?.savedPath,
            exportedUri = exported?.exportedUri
          )
        } finally {
          activeExportIds.remove(transferID)
          notifyActivityChangedIfNeeded()
        }
      }
      pendingExportJobs.add(job)
      job.invokeOnCompletion { pendingExportJobs.remove(job) }
      job.start()
      return
    }

    emitTransferProgress(
      transferID = transferID,
      connID = connID,
      direction = direction,
      remotePath = remotePath,
      localPath = effectiveLocalPath,
      bytesTransferred = bytesTransferred,
      totalBytes = totalBytes,
      state = state,
      detail = detail,
      savedPath = null,
      exportedUri = null
    )
  }

  private fun emitTransferProgress(
    transferID: String,
    connID: String,
    direction: String,
    remotePath: String,
    localPath: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String?,
    savedPath: String?,
    exportedUri: String?
  ) {
    val payload = HashMap<String, Any?>(12).apply {
      put("transferId", transferID)
      put("connId", connID)
      put("direction", direction)
      put("remotePath", remotePath)
      put("localPath", localPath)
      put("bytesTransferred", bytesTransferred)
      put("totalBytes", totalBytes)
      put("state", state)
      put("detail", detail?.takeIf { it.isNotEmpty() })
      if (savedPath != null) {
        put("savedPath", savedPath)
      }
      if (exportedUri != null) {
        put("exportedUri", exportedUri)
      }
    }
    eventEmitter?.invoke("onSftpTransferProgress", payload)
  }

  override fun onPortForwardStatusChanged(statusJSON: String) {
    val parsed = parsePortForwardStatus(statusJSON)
    val ruleId = parsed["ruleId"] as? String ?: ""
    val state = parsed["state"] as? String ?: ""

    if (!stoppingAllOnDisconnect.get() && ruleId.isNotEmpty()) {
      if (state in NON_TERMINAL_PF_STATES) {
        activeTunnelIds[ruleId] = state
      } else {
        activeTunnelIds.remove(ruleId)
      }
      notifyActivityChangedIfNeeded()
    }

    eventEmitter?.invoke("onPortForwardStatusChanged", parsed)
  }

  override fun onPortForwardAuthPrompt(ruleID: String, banner: String, authURL: String?) {
    eventEmitter?.invoke(
      "onPortForwardAuthPrompt",
      mapOf(
        "ruleId" to ruleID,
        "banner" to banner,
        "authUrl" to authURL?.takeIf { it.isNotEmpty() }
      )
    )
  }

  override fun onPortForwardHostKeyEvent(
    ruleID: String,
    hostPort: String,
    keyType: String,
    fingerprint: String,
    status: String
  ) {
    eventEmitter?.invoke(
      "onPortForwardHostKeyEvent",
      mapOf(
        "ruleId" to ruleID,
        "hostPort" to hostPort,
        "keyType" to keyType,
        "fingerprint" to fingerprint,
        "status" to status
      )
    )
  }

  internal fun parsePortForwardStatus(statusJSON: String): Map<String, Any?> {
    val json = JSONObject(statusJSON)
    return mapOf(
      "ruleId" to json.optString("ruleId", ""),
      "direction" to json.optString("direction", "local"),
      "state" to json.optString("state", "starting"),
      "detail" to json.optString("detail", "").takeIf { it.isNotEmpty() },
      "boundLocalPort" to json.optInt("boundLocalPort", 0),
      "boundRemotePort" to json.optInt("boundRemotePort", 0),
      "activeConnections" to json.optInt("activeConnections", 0),
      "totalConnections" to json.optLong("totalConnections", 0L),
      "bytesTx" to json.optLong("bytesTx", 0L),
      "bytesRx" to json.optLong("bytesRx", 0L),
      "checkAuthUrl" to json.optString("checkAuthUrl", "").takeIf { it.isNotEmpty() },
      "lastHostKeyFingerprint" to json.optString("lastHostKeyFingerprint", "").takeIf { it.isNotEmpty() }
    )
  }

  internal fun exportDownloadToMediaStore(
    context: Context,
    target: DownloadTarget
  ): MediaStoreExportResult? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
    val sourceFile = File(target.localPath)
    if (!sourceFile.exists() || !sourceFile.isFile) return null

    val relativePath = Environment.DIRECTORY_DOWNLOADS + File.separator + "TailscaleMax"
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, target.suggestedName)
      put(MediaStore.Downloads.MIME_TYPE, guessMimeType(target.suggestedName))
      put(MediaStore.Downloads.RELATIVE_PATH, relativePath)
      put(MediaStore.Downloads.IS_PENDING, 1)
    }

    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
    try {
      val outStream = resolver.openOutputStream(uri)
        ?: throw IllegalStateException("ContentResolver.openOutputStream returned null for $uri")
      outStream.use { out ->
        FileInputStream(sourceFile).use { input ->
          input.copyTo(out)
        }
        out.flush()
      }
      val doneValues = ContentValues().apply {
        put(MediaStore.Downloads.IS_PENDING, 0)
      }
      resolver.update(uri, doneValues, null, null)
      return MediaStoreExportResult(
        savedPath = "Downloads/TailscaleMax/${target.suggestedName}",
        exportedUri = uri.toString()
      )
    } catch (t: Throwable) {
      runCatching { resolver.delete(uri, null, null) }
      throw t
    }
  }

  internal fun sanitizeFilename(rawName: String): String {
    val cleaned = rawName.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").trim()
    return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") "file" else cleaned
  }

  private fun guessMimeType(fileName: String): String {
    val ext = fileName.substringAfterLast('.', "").lowercase()
    if (ext.isNotEmpty()) {
      MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { return it }
    }
    return "application/octet-stream"
  }

  internal fun hasPendingExportsForTest(): Boolean = pendingExportJobs.isNotEmpty()

  internal fun resetForTest() {
    synchronized(activityLock) {
      pendingExportJobs.forEach { it.cancel() }
      pendingExportJobs.clear()
      activeTransferIds.clear()
      activeExportIds.clear()
      activeTunnelIds.clear()
      activeSftpConnIds.clear()
      uploadStagingPaths.clear()
      pendingUploadStagingPaths.clear()
      downloadStagingTargets.clear()
      TsmaxPhase3Bridge.activeSendIds.clear()
      TsmaxPhase3Bridge.activeReceiveIds.clear()
      TsmaxPhase3Bridge.activeExportIds.clear()
      lastReportedTunnels = 0
      lastReportedTransfers = 0
    }
    stoppingAllOnDisconnect.set(false)
    appContext = null
    secureStore = null
    eventEmitter = null
    activityChangeNotifier = { ctx, tunnels, transfers ->
      TailscaleController.onPhase2ActivityChanged(ctx, tunnels, transfers)
    }
    stopAllPortForwardsHook = {
      if (TailscaleController.isInitialized()) Tsmaxcore.stopAllPortForwards()
    }
    cancelAllSftpTransfersHook = {
      if (TailscaleController.isInitialized()) Tsmaxcore.cancelAllSftpTransfers()
    }
    disconnectAllSftpHook = {
      if (TailscaleController.isInitialized()) Tsmaxcore.disconnectAllSftp()
    }
    sftpDownloadHook = { connId, remotePath, localPath, xferId ->
      Tsmaxcore.sftpDownload(connId, remotePath, localPath, xferId)
    }
    mediaStoreExporter = { ctx, target ->
      exportDownloadToMediaStore(ctx, target)
    }
  }
}
