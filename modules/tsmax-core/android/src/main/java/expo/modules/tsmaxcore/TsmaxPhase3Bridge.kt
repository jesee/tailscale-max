package expo.modules.tsmaxcore

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Log
import android.webkit.MimeTypeMap
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import tsmaxcore.Phase3EventCallback
import tsmaxcore.Tsmaxcore
import java.io.File
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

class TsmaxCodedException(
  val code: String,
  override val message: String,
  cause: Throwable? = null
) : Exception(message, cause)

data class PreparedBackupExport(
  val envelopeJson: String,
  val profileCount: Int,
  val keyCount: Int,
  val ruleCount: Int,
  val tailnetCount: Int
)

object TsmaxPhase3Bridge : Phase3EventCallback {
  private const val TAG = "TsmaxPhase3Bridge"
  private const val TAILDROP_NOTIFICATION_CHANNEL_ID = "tsmax_taildrop"
  private const val NOTIFICATION_ID_TAILDROP_BASE = 2000

  @OptIn(ExperimentalCoroutinesApi::class)
  private val orderedIoDispatcher = Dispatchers.IO.limitedParallelism(1)
  private val exportScope = CoroutineScope(SupervisorJob() + orderedIoDispatcher)

  internal val activeSendIds = ConcurrentHashMap<String, Boolean>()
  internal val activeReceiveIds = ConcurrentHashMap<String, Boolean>()
  internal val activeExportIds = ConcurrentHashMap<String, Boolean>()
  private val pendingExportJobs = ConcurrentHashMap.newKeySet<Job>()
  internal val stoppingAllOnDisconnect = AtomicBoolean(false)
  private val metaLock = Any()

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var secureStore: TsmaxSecureStore? = null

  @Volatile
  private var eventEmitter: ((String, Map<String, Any?>) -> Unit)? = null

  // Injectable hooks for Robolectric unit tests.
  @Volatile
  internal var listTargetsHook: () -> String = { Tsmaxcore.taildropListTargets() }

  @Volatile
  internal var sendFileHook: (String, String, String, String) -> String = { peerId, localPath, fileName, transferId ->
    Tsmaxcore.taildropSendFile(peerId, localPath, fileName, transferId)
  }

  @Volatile
  internal var cancelSendHook: (String) -> Unit = { transferId ->
    Tsmaxcore.taildropCancelSend(transferId)
  }

  @Volatile
  internal var cancelAllSendsHook: () -> Unit = {
    if (TailscaleController.isInitialized()) {
      Tsmaxcore.taildropCancelAllSends()
    }
  }

  @Volatile
  internal var listReceivedFilesHook: () -> String = { Tsmaxcore.taildropListReceivedFiles() }

  @Volatile
  internal var deleteReceivedFileHook: (String) -> Unit = { fileName ->
    Tsmaxcore.taildropDeleteReceivedFile(fileName)
  }

  @Volatile
  internal var listSshKeysHook: () -> String = { Tsmaxcore.listSSHKeys() }

  @Volatile
  internal var exportSshPrivateKeyHook: (String) -> String = { keyId -> Tsmaxcore.exportSSHPrivateKey(keyId) }

  @Volatile
  internal var importSshKeyHook: (String, String, String) -> String = { pem, pass, name ->
    Tsmaxcore.importSSHKey(pem, pass, name)
  }

  @Volatile
  internal var deleteSshKeyHook: (String) -> Unit = { keyId -> Tsmaxcore.deleteSSHKey(keyId) }

  @Volatile
  internal var encryptBackupHook: (String, String) -> String = { payload, pass ->
    Tsmaxcore.encryptBackupBundle(payload, pass)
  }

  @Volatile
  internal var decryptBackupHook: (String, String) -> String = { bundle, pass ->
    Tsmaxcore.decryptBackupBundle(bundle, pass)
  }

  @Volatile
  internal var validateControlUrlHook: (String) -> String = { rawUrl ->
    Tsmaxcore.validateControlURL(rawUrl)
  }

  @Volatile
  internal var mediaStoreExporter: (Context, DownloadTarget) -> MediaStoreExportResult? = { ctx, target ->
    TsmaxPhase2Bridge.exportDownloadToMediaStore(ctx, target)
  }

  @Volatile
  internal var notificationPoster: (Context, Int, android.app.Notification) -> Unit = { ctx, id, notification ->
    val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    mgr.notify(id, notification)
  }

  @Volatile
  internal var activityStarter: (Context, Intent) -> Unit = { ctx, intent ->
    ctx.startActivity(intent)
  }

  fun init(store: TsmaxSecureStore) {
    secureStore = store
  }

  fun setModuleContext(context: Context?, emitter: ((String, Map<String, Any?>) -> Unit)?) {
    if (context != null) {
      appContext = context.applicationContext
    }
    eventEmitter = emitter
  }

  fun getActiveTransferCount(): Int =
    activeSendIds.size + activeReceiveIds.size + activeExportIds.size

  fun taildropListTargets(): String = listTargetsHook()

  fun taildropSendFile(
    peerId: String,
    localPath: String,
    fileName: String,
    transferId: String?
  ): String {
    val xferId = transferId?.takeIf { it.isNotBlank() }
      ?: ("td-tx-" + UUID.randomUUID().toString().replace("-", "").take(16))

    if (TsmaxPhase2Bridge.isStagedUploadPath(localPath)) {
      TsmaxPhase2Bridge.uploadStagingPaths[xferId] = localPath
      TsmaxPhase2Bridge.pendingUploadStagingPaths.remove(localPath)
    }

    return try {
      sendFileHook(peerId, localPath, fileName, xferId)
    } catch (t: Throwable) {
      TsmaxPhase2Bridge.cleanupStagedUpload(xferId, localPath)
      throw t
    }
  }

  fun taildropCancelSend(transferId: String) {
    cancelSendHook(transferId)
  }

  fun stopAllOnDisconnect() {
    if (!stoppingAllOnDisconnect.compareAndSet(false, true)) {
      return
    }
    try {
      pendingExportJobs.forEach { it.cancel() }
      pendingExportJobs.clear()
      activeSendIds.clear()
      activeReceiveIds.clear()
      activeExportIds.clear()
      runCatching { cancelAllSendsHook() }
        .onFailure { Log.w(TAG, "taildropCancelAllSends failed: ${it.message}") }
    } finally {
      stoppingAllOnDisconnect.set(false)
    }
  }

  override fun onTaildropSendProgress(
    transferID: String,
    peerID: String,
    peerName: String,
    fileName: String,
    localPath: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String
  ) {
    val isTerminal = state != "running"
    if (!stoppingAllOnDisconnect.get()) {
      if (!isTerminal) {
        activeSendIds[transferID] = true
      } else {
        activeSendIds.remove(transferID)
      }
      TsmaxPhase2Bridge.notifyActivityChangedFromPhase3()
    }

    if (isTerminal) {
      TsmaxPhase2Bridge.cleanupStagedUpload(transferID, localPath)
    }

    emitTaildropTransferEvent(
      transferId = transferID,
      direction = "send",
      peerId = peerID.takeIf { it.isNotEmpty() },
      peerName = peerName.takeIf { it.isNotEmpty() },
      fileName = fileName,
      localPath = localPath,
      bytesTransferred = bytesTransferred,
      totalBytes = totalBytes,
      state = state,
      detail = detail.takeIf { it.isNotEmpty() },
      savedPath = null,
      exportedUri = null
    )
  }

  override fun onTaildropReceiveProgress(
    transferID: String,
    fileName: String,
    senderName: String,
    senderID: String,
    localPath: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String
  ) {
    val ctx = appContext
    val store = secureStore ?: ctx?.let { TailscaleController.getSecureStore(it) }
    val resolvedName = if (state == "completed" && localPath.isNotBlank()) {
      File(localPath).name.ifBlank { fileName }
    } else {
      fileName
    }
    val willAutoExport = state == "completed" &&
      localPath.isNotBlank() &&
      ctx != null &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    if (!stoppingAllOnDisconnect.get()) {
      when {
        state == "receiving" || state == "running" -> {
          activeReceiveIds[transferID] = true
        }
        willAutoExport -> {
          activeExportIds[transferID] = true
          activeReceiveIds.remove(transferID)
        }
        else -> {
          activeReceiveIds.remove(transferID)
        }
      }
      TsmaxPhase2Bridge.notifyActivityChangedFromPhase3()
    }

    if (ctx != null && state != "completed") {
      postTaildropNotification(
        context = ctx,
        transferId = transferID,
        fileName = resolvedName,
        senderName = senderName,
        bytesTransferred = bytesTransferred,
        totalBytes = totalBytes,
        state = state,
        detail = detail,
        savedPath = null
      )
    }

    if (state == "completed" && localPath.isNotBlank()) {
      val job = exportScope.launch(start = CoroutineStart.LAZY) {
        try {
          val safeSuggested = TsmaxPhase2Bridge.sanitizeFilename(resolvedName)
          val exported = if (willAutoExport) {
            val exportCtx = checkNotNull(ctx)
            runCatching {
              mediaStoreExporter(
                exportCtx,
                DownloadTarget(
                  localPath = localPath,
                  suggestedName = safeSuggested,
                  autoExport = true
                )
              )
            }.onFailure {
              Log.w(TAG, "Taildrop MediaStore export failed: ${it.message}")
            }.getOrNull()
          } else {
            null
          }

          val finalSize = if (bytesTransferred > 0L) {
            bytesTransferred
          } else {
            runCatching { File(localPath).length() }.getOrDefault(0L)
          }

          if (store != null) {
            recordCompletedReceiveMetadata(
              store = store,
              id = transferID.ifBlank { safeSuggested },
              fileName = resolvedName,
              senderName = senderName,
              senderId = senderID,
              localPath = localPath,
              size = finalSize,
              receivedAt = Instant.now().toString(),
              savedPath = exported?.savedPath,
              exportedUri = exported?.exportedUri
            )
          }

          if (ctx != null) {
            postTaildropNotification(
              context = ctx,
              transferId = transferID,
              fileName = resolvedName,
              senderName = senderName,
              bytesTransferred = finalSize,
              totalBytes = if (totalBytes > 0L) totalBytes else finalSize,
              state = "completed",
              detail = detail,
              savedPath = exported?.savedPath
            )
          }

          emitTaildropTransferEvent(
            transferId = transferID,
            direction = "receive",
            peerId = senderID.takeIf { it.isNotEmpty() },
            peerName = senderName.takeIf { it.isNotEmpty() },
            fileName = resolvedName,
            localPath = localPath,
            bytesTransferred = finalSize,
            totalBytes = if (totalBytes > 0L) totalBytes else finalSize,
            state = "completed",
            detail = detail.takeIf { it.isNotEmpty() },
            savedPath = exported?.savedPath,
            exportedUri = exported?.exportedUri
          )
        } finally {
          activeExportIds.remove(transferID)
          TsmaxPhase2Bridge.notifyActivityChangedFromPhase3()
        }
      }
      pendingExportJobs.add(job)
      job.invokeOnCompletion { pendingExportJobs.remove(job) }
      job.start()
      return
    }

    emitTaildropTransferEvent(
      transferId = transferID,
      direction = "receive",
      peerId = senderID.takeIf { it.isNotEmpty() },
      peerName = senderName.takeIf { it.isNotEmpty() },
      fileName = resolvedName,
      localPath = localPath,
      bytesTransferred = bytesTransferred,
      totalBytes = totalBytes,
      state = state,
      detail = detail.takeIf { it.isNotEmpty() },
      savedPath = null,
      exportedUri = null
    )
  }

  private fun emitTaildropTransferEvent(
    transferId: String,
    direction: String,
    peerId: String?,
    peerName: String?,
    fileName: String,
    localPath: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String?,
    savedPath: String?,
    exportedUri: String?
  ) {
    val payload = HashMap<String, Any?>(14).apply {
      put("transferId", transferId)
      put("direction", direction)
      if (peerId != null) put("peerId", peerId)
      if (peerName != null) put("peerName", peerName)
      put("fileName", fileName)
      put("localPath", localPath)
      put("bytesTransferred", bytesTransferred)
      put("totalBytes", totalBytes)
      put("state", state)
      put("detail", detail)
      if (savedPath != null) put("savedPath", savedPath)
      if (exportedUri != null) put("exportedUri", exportedUri)
      put("createdAt", System.currentTimeMillis())
    }
    eventEmitter?.invoke("onTaildropTransferProgress", payload)
  }

  internal fun recordCompletedReceiveMetadata(
    store: TsmaxSecureStore,
    id: String,
    fileName: String,
    senderName: String,
    senderId: String,
    localPath: String,
    size: Long,
    receivedAt: String,
    savedPath: String?,
    exportedUri: String?
  ) {
    synchronized(metaLock) {
      val arr = JSONArray(store.loadTaildropReceivedMetaJson())
      val updated = JSONArray()
      val entry = JSONObject().apply {
        put("id", id)
        put("fileName", fileName)
        put("senderName", senderName)
        put("senderId", senderId)
        put("localPath", localPath)
        put("size", size)
        put("receivedAt", receivedAt)
        if (!savedPath.isNullOrBlank()) put("savedPath", savedPath)
        if (!exportedUri.isNullOrBlank()) put("exportedUri", exportedUri)
      }
      updated.put(entry)
      for (i in 0 until arr.length()) {
        val existing = arr.optJSONObject(i) ?: continue
        val samePath = existing.optString("localPath") == localPath && localPath.isNotBlank()
        val sameName = existing.optString("fileName") == fileName && fileName.isNotBlank()
        val sameId = existing.optString("id") == id && id.isNotBlank()
        if (!samePath && !sameName && !sameId) {
          updated.put(existing)
        }
      }
      store.saveTaildropReceivedMetaJson(updated.toString())
    }
  }

  fun taildropListReceived(
    context: Context,
    store: TsmaxSecureStore = TailscaleController.getSecureStore(context)
  ): String {
    val diskRaw = listReceivedFilesHook()
    val diskArr = JSONArray(diskRaw)
    synchronized(metaLock) {
      val metaArr = JSONArray(store.loadTaildropReceivedMetaJson())
      val metaByPath = HashMap<String, JSONObject>()
      val metaByName = HashMap<String, JSONObject>()
      for (i in 0 until metaArr.length()) {
        val obj = metaArr.optJSONObject(i) ?: continue
        obj.optString("localPath", "").takeIf { it.isNotEmpty() }?.let { metaByPath[it] = obj }
        obj.optString("fileName", "").takeIf { it.isNotEmpty() }?.let { metaByName[it] = obj }
      }

      val reconciled = JSONArray()
      for (i in 0 until diskArr.length()) {
        val disk = diskArr.optJSONObject(i) ?: continue
        val name = disk.optString("name", "")
        val path = disk.optString("path", "")
        val size = disk.optLong("size", 0L)
        val modTime = disk.optString("modTime", "")
        val meta = metaByPath[path] ?: metaByName[name]

        val item = JSONObject().apply {
          put("id", meta?.optString("id", "")?.takeIf { it.isNotEmpty() } ?: name)
          put("fileName", name)
          put("senderName", meta?.optString("senderName", "") ?: "")
          put("senderId", meta?.optString("senderId", "") ?: "")
          put("localPath", path)
          put("size", size)
          put("receivedAt", meta?.optString("receivedAt", "")?.takeIf { it.isNotEmpty() } ?: modTime)
          meta?.optString("savedPath", "")?.takeIf { it.isNotEmpty() }?.let { put("savedPath", it) }
          meta?.optString("exportedUri", "")?.takeIf { it.isNotEmpty() }?.let { put("exportedUri", it) }
        }
        reconciled.put(item)
      }

      val reconciledStr = reconciled.toString()
      if (reconciledStr != metaArr.toString()) {
        store.saveTaildropReceivedMetaJson(reconciledStr)
      }
      return reconciledStr
    }
  }

  fun taildropDeleteReceived(
    context: Context,
    idOrPath: String,
    store: TsmaxSecureStore = TailscaleController.getSecureStore(context)
  ) {
    val target = idOrPath.trim()
    var resolvedFileName = target

    synchronized(metaLock) {
      val metaArr = JSONArray(store.loadTaildropReceivedMetaJson())
      for (i in 0 until metaArr.length()) {
        val obj = metaArr.optJSONObject(i) ?: continue
        if (obj.optString("id") == target ||
          obj.optString("localPath") == target ||
          obj.optString("fileName") == target
        ) {
          val candidate = obj.optString("fileName", "")
          if (candidate.isNotBlank()) {
            resolvedFileName = candidate
          }
          break
        }
      }
    }

    // If caller passed an absolute path inside the active Taildrop directory without a metadata match,
    // resolve to its basename only when its parent equals the Taildrop directory; otherwise pass as-is
    // so Go's path traversal check rejects unsafe inputs.
    if (resolvedFileName == target && (target.contains('/') || target.contains('\\'))) {
      val taildropDir = runCatching { libtailscale.Libtailscale.getTaildropDir() }.getOrDefault("")
      val f = File(target)
      if (taildropDir.isNotBlank() && f.parentFile?.absolutePath == File(taildropDir).absolutePath) {
        resolvedFileName = f.name
      }
    }

    deleteReceivedFileHook(resolvedFileName)

    synchronized(metaLock) {
      val metaArr = JSONArray(store.loadTaildropReceivedMetaJson())
      val remaining = JSONArray()
      for (i in 0 until metaArr.length()) {
        val obj = metaArr.optJSONObject(i) ?: continue
        val matches = obj.optString("id") == target ||
          obj.optString("localPath") == target ||
          obj.optString("fileName") == target ||
          obj.optString("fileName") == resolvedFileName
        if (!matches) {
          remaining.put(obj)
        }
      }
      store.saveTaildropReceivedMetaJson(remaining.toString())
    }
  }

  fun openLocalFile(context: Context, localPath: String) {
    val uri = resolveShareableUri(context, localPath)
    val mimeType = resolveMimeType(context, uri, localPath, defaultMime = "*/*")
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(uri, mimeType)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try {
      activityStarter(context, intent)
    } catch (e: ActivityNotFoundException) {
      throw TsmaxCodedException("ERR_NO_APP_FOR_FILE", "No installed app can open this file", e)
    }
  }

  fun shareLocalFile(context: Context, localPath: String, fileName: String) {
    val uri = resolveShareableUri(context, localPath)
    val mimeType = resolveMimeType(context, uri, fileName.ifBlank { localPath }, defaultMime = "application/octet-stream")
    val sendIntent = Intent(Intent.ACTION_SEND).apply {
      type = mimeType
      putExtra(Intent.EXTRA_STREAM, uri)
      if (fileName.isNotBlank()) {
        putExtra(Intent.EXTRA_SUBJECT, fileName)
      }
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    val chooser = Intent.createChooser(sendIntent, fileName.ifBlank { "Share file" }).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      activityStarter(context, chooser)
    } catch (e: ActivityNotFoundException) {
      throw TsmaxCodedException("ERR_NO_APP_FOR_FILE", "No installed app can share this file", e)
    }
  }

  internal fun resolveShareableUri(context: Context, localPath: String): Uri {
    val trimmed = localPath.trim()
    if (trimmed.isEmpty()) {
      throw TsmaxCodedException("ERR_SFTP_NOT_FOUND", "Local file path is empty")
    }
    if (trimmed.startsWith("content://")) {
      return Uri.parse(trimmed)
    }
    val file = File(trimmed)
    if (!file.exists() || !file.isFile) {
      throw TsmaxCodedException("ERR_SFTP_NOT_FOUND", "File does not exist: $trimmed")
    }
    return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
  }

  private fun resolveMimeType(
    context: Context,
    uri: Uri,
    nameOrPath: String,
    defaultMime: String
  ): String {
    if (uri.scheme == "content") {
      runCatching { context.contentResolver.getType(uri) }.getOrNull()
        ?.takeIf { it.isNotBlank() }
        ?.let { return it }
    }
    val ext = nameOrPath.substringAfterLast('.', "").lowercase()
    if (ext.isNotEmpty()) {
      MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { return it }
    }
    return defaultMime
  }

  private fun ensureTaildropNotificationChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (manager.getNotificationChannel(TAILDROP_NOTIFICATION_CHANNEL_ID) == null) {
        val channel = NotificationChannel(
          TAILDROP_NOTIFICATION_CHANNEL_ID,
          "Taildrop Transfers",
          NotificationManager.IMPORTANCE_LOW
        ).apply {
          description = "Displays incoming Taildrop file transfer progress and completion"
          setShowBadge(true)
        }
        manager.createNotificationChannel(channel)
      }
    }
  }

  private fun postTaildropNotification(
    context: Context,
    transferId: String,
    fileName: String,
    senderName: String,
    bytesTransferred: Long,
    totalBytes: Long,
    state: String,
    detail: String?,
    savedPath: String?
  ) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return
    }
    ensureTaildropNotificationChannel(context)
    val iconRes = context.applicationInfo.icon.takeIf { it != 0 }
      ?: android.R.drawable.stat_sys_download
    val fromLabel = senderName.ifBlank { "Tailnet device" }
    val notifId = NOTIFICATION_ID_TAILDROP_BASE + (transferId.hashCode() and 0x7FFF)

    val builder = NotificationCompat.Builder(context, TAILDROP_NOTIFICATION_CHANNEL_ID)
      .setSmallIcon(iconRes)
      .setOnlyAlertOnce(true)
      .setPriority(NotificationCompat.PRIORITY_LOW)

    TsmaxVpnService.getLaunchPendingIntent(context)?.let { builder.setContentIntent(it) }

    when (state) {
      "completed" -> {
        builder
          .setContentTitle("Taildrop received: $fileName")
          .setContentText(
            if (!savedPath.isNullOrBlank()) "From $fromLabel • Saved to $savedPath"
            else "From $fromLabel"
          )
          .setOngoing(false)
          .setAutoCancel(true)
          .setProgress(0, 0, false)
      }
      "error", "cancelled" -> {
        builder
          .setContentTitle("Taildrop failed: $fileName")
          .setContentText(detail?.takeIf { it.isNotBlank() } ?: "From $fromLabel")
          .setOngoing(false)
          .setAutoCancel(true)
          .setProgress(0, 0, false)
      }
      else -> {
        val indeterminate = totalBytes <= 0L
        val max = if (indeterminate) 0 else 100
        val progress = if (indeterminate) 0 else ((bytesTransferred * 100L) / totalBytes).toInt().coerceIn(0, 100)
        builder
          .setContentTitle("Receiving $fileName")
          .setContentText("From $fromLabel")
          .setOngoing(true)
          .setSilent(true)
          .setProgress(max, progress, indeterminate)
      }
    }

    runCatching { notificationPoster(context, notifId, builder.build()) }
      .onFailure { Log.w(TAG, "postTaildropNotification failed: ${it.message}") }
  }

  fun prepareEncryptedBackup(
    context: Context,
    optionsJson: String,
    store: TsmaxSecureStore = TailscaleController.getSecureStore(context),
    lastStatus: Map<String, Any?>? = TailscaleController.lastStatus
  ): PreparedBackupExport {
    val opts = JSONObject(optionsJson)
    val passphrase = opts.optString("passphrase", "")
    if (passphrase.isBlank()) {
      throw TsmaxCodedException("ERR_INVALID_CONFIG", "Backup passphrase cannot be empty")
    }
    val includePrivateKeys = opts.optBoolean("includePrivateKeys", false)
    val settingsSnapshotJson = opts.optString("settingsSnapshotJson", "").trim()

    val profilesArr = JSONArray(store.listConnectionProfilesJson())
    val exportProfiles = JSONArray()
    for (i in 0 until profilesArr.length()) {
      val item = JSONObject(profilesArr.getJSONObject(i).toString())
      val id = item.optString("id", "")
      if (id.isNotEmpty()) {
        val secret = store.loadProfileSecret(id)
        if (secret.isNotEmpty()) {
          item.put("password", secret)
        }
      }
      exportProfiles.put(item)
    }

    val rulesArr = JSONArray(store.listPortForwardRulesJson())
    val exportRules = JSONArray()
    for (i in 0 until rulesArr.length()) {
      val item = JSONObject(rulesArr.getJSONObject(i).toString())
      val id = item.optString("id", "")
      if (id.isNotEmpty()) {
        val secret = store.loadPortForwardSecret(id)
        if (secret.isNotEmpty()) {
          item.put("password", secret)
        }
      }
      exportRules.put(item)
    }

    val keysArr = JSONArray(runCatching { listSshKeysHook() }.getOrDefault("[]"))
    val exportKeys = JSONArray()
    for (i in 0 until keysArr.length()) {
      val item = JSONObject(keysArr.getJSONObject(i).toString())
      if (includePrivateKeys) {
        val keyId = item.optString("id", "")
        if (keyId.isNotEmpty()) {
          val pem = runCatching { exportSshPrivateKeyHook(keyId) }.getOrNull()
          if (!pem.isNullOrBlank()) {
            item.put("privateKeyPem", pem)
          }
        }
      }
      exportKeys.put(item)
    }

    val tailnetSet = LinkedHashSet<String>()
    store.listCustomControlUrls().forEach { url ->
      if (url.isNotBlank()) tailnetSet.add(url)
    }
    (lastStatus?.get("controlUrl") as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let {
      tailnetSet.add(it)
    }
    @Suppress("UNCHECKED_CAST")
    val statusProfiles = lastStatus?.get("profiles") as? List<Map<String, Any?>>
    statusProfiles?.forEach { p ->
      (p["controlUrl"] as? String)?.trim()?.takeIf { it.isNotEmpty() }?.let {
        tailnetSet.add(it)
      }
    }

    val payload = JSONObject().apply {
      put("version", 1)
      put("exportedAt", Instant.now().toString())
      put("includePrivateKeys", includePrivateKeys)
      put("connectionProfiles", exportProfiles)
      put("portForwardRules", exportRules)
      put("sshKeys", exportKeys)
      put("tailnetServers", JSONArray(tailnetSet.toList()))
      if (settingsSnapshotJson.isNotEmpty()) {
        val parsedSettings = runCatching { JSONObject(settingsSnapshotJson) }.getOrNull()
        if (parsedSettings != null) {
          put("settings", parsedSettings)
        } else {
          put("settings", settingsSnapshotJson)
        }
      }
    }

    val envelopeJson = encryptBackupHook(payload.toString(), passphrase)
    return PreparedBackupExport(
      envelopeJson = envelopeJson,
      profileCount = exportProfiles.length(),
      keyCount = exportKeys.length(),
      ruleCount = exportRules.length(),
      tailnetCount = tailnetSet.size
    )
  }

  fun inspectEncryptedBackup(content: String, passphrase: String): String {
    val decrypted = decryptBackupHook(content, passphrase)
    val payload = parseValidatedBackupPayload(decrypted)
    val tailnetServers = extractTailnetServers(payload)
    val hasSettings = payload.has("settings") && !payload.isNull("settings")

    return JSONObject().apply {
      put("version", payload.optInt("version", 1))
      put("exportedAt", payload.optString("exportedAt", ""))
      put("includePrivateKeys", payload.optBoolean("includePrivateKeys", false))
      put("profileCount", payload.optJSONArray("connectionProfiles")?.length() ?: 0)
      put("keyCount", payload.optJSONArray("sshKeys")?.length() ?: 0)
      put("ruleCount", payload.optJSONArray("portForwardRules")?.length() ?: 0)
      put("tailnetServers", JSONArray(tailnetServers))
      put("hasSettings", hasSettings)
    }.toString()
  }

  fun importEncryptedBackupFromContent(
    context: Context,
    content: String,
    passphrase: String,
    strategy: String,
    store: TsmaxSecureStore = TailscaleController.getSecureStore(context)
  ): String {
    if (strategy != "merge" && strategy != "overwrite") {
      throw TsmaxCodedException("ERR_INVALID_CONFIG", "Invalid backup import strategy: $strategy")
    }
    val decrypted = decryptBackupHook(content, passphrase)
    val payload = parseValidatedBackupPayload(decrypted)
    val includePrivateKeys = payload.optBoolean("includePrivateKeys", false)

    val backupProfiles = payload.optJSONArray("connectionProfiles") ?: JSONArray()
    val backupRules = payload.optJSONArray("portForwardRules") ?: JSONArray()
    val backupKeys = payload.optJSONArray("sshKeys") ?: JSONArray()
    val tailnetServers = extractTailnetServers(payload)

    val existingKeysArr = JSONArray(runCatching { listSshKeysHook() }.getOrDefault("[]"))
    if (strategy == "overwrite") {
      store.clearAllConnectionProfiles()
      store.clearAllPortForwardRules()
      if (includePrivateKeys) {
        for (i in 0 until existingKeysArr.length()) {
          val id = existingKeysArr.optJSONObject(i)?.optString("id", "").orEmpty()
          if (id.isNotEmpty()) {
            runCatching { deleteSshKeyHook(id) }
          }
        }
      }
    }

    val existingByFingerprint = HashMap<String, String>()
    if (!(strategy == "overwrite" && includePrivateKeys)) {
      for (i in 0 until existingKeysArr.length()) {
        val obj = existingKeysArr.optJSONObject(i) ?: continue
        val fp = obj.optString("fingerprint", "")
        val id = obj.optString("id", "")
        if (fp.isNotEmpty() && id.isNotEmpty()) {
          existingByFingerprint[fp] = id
        }
      }
    }

    val keyIdRemap = HashMap<String, String>()
    var keysImported = 0
    var keysSkipped = 0

    for (i in 0 until backupKeys.length()) {
      val kObj = backupKeys.optJSONObject(i) ?: continue
      val oldId = kObj.optString("id", "")
      val fp = kObj.optString("fingerprint", "")
      val name = kObj.optString("name", "imported")
      val pem = kObj.optString("privateKeyPem", "")

      if (fp.isNotEmpty() && existingByFingerprint.containsKey(fp)) {
        val targetId = existingByFingerprint.getValue(fp)
        if (oldId.isNotEmpty()) {
          keyIdRemap[oldId] = targetId
        }
        keysSkipped++
        continue
      }

      if (pem.isBlank()) {
        keysSkipped++
        continue
      }

      val importedMetaJson = try {
        importSshKeyHook(pem, "", name)
      } catch (e: Throwable) {
        val msg = e.message.orEmpty()
        if (msg.contains("ERR_KEY_PASSPHRASE_REQUIRED") &&
          kObj.optBoolean("hasPassphrase", false) &&
          pem.trimStart().startsWith("-----BEGIN ")
        ) {
          persistPassphraseProtectedImportedKey(store, kObj, pem)
        } else {
          throw e
        }
      }

      val importedMeta = JSONObject(importedMetaJson)
      val newId = importedMeta.optString("id", "")
      val newFp = importedMeta.optString("fingerprint", fp)
      if (oldId.isNotEmpty() && newId.isNotEmpty()) {
        keyIdRemap[oldId] = newId
      }
      if (newFp.isNotEmpty() && newId.isNotEmpty()) {
        existingByFingerprint[newFp] = newId
      }
      keysImported++
    }

    var profilesImported = 0
    for (i in 0 until backupProfiles.length()) {
      val rawProfile = backupProfiles.optJSONObject(i) ?: continue
      val cleanProfile = JSONObject(rawProfile.toString())
      val password = cleanProfile.optString("password", "").takeIf { it.isNotEmpty() }
      cleanProfile.remove("password")
      val oldKeyId = cleanProfile.optString("keyId", "")
      if (oldKeyId.isNotEmpty() && keyIdRemap.containsKey(oldKeyId)) {
        cleanProfile.put("keyId", keyIdRemap[oldKeyId])
      }
      store.saveConnectionProfile(cleanProfile.toString(), password)
      profilesImported++
    }

    var rulesImported = 0
    for (i in 0 until backupRules.length()) {
      val rawRule = backupRules.optJSONObject(i) ?: continue
      val cleanRule = JSONObject(rawRule.toString())
      val password = cleanRule.optString("password", "").takeIf { it.isNotEmpty() }
      cleanRule.remove("password")
      val oldKeyId = cleanRule.optString("keyId", "")
      if (oldKeyId.isNotEmpty() && keyIdRemap.containsKey(oldKeyId)) {
        cleanRule.put("keyId", keyIdRemap[oldKeyId])
      }
      store.savePortForwardRule(cleanRule.toString(), password)
      rulesImported++
    }

    val validTailnets = tailnetServers.mapNotNull { rawUrl ->
      runCatching { validateControlUrlHook(rawUrl) }.getOrNull()?.takeIf { it.isNotEmpty() }
    }.distinct()
    if (strategy == "overwrite") {
      store.replaceCustomControlUrls(validTailnets)
    } else {
      validTailnets.forEach { store.addCustomControlUrl(it) }
    }

    val restoredSettingsJson = when {
      !payload.has("settings") || payload.isNull("settings") -> null
      payload.optJSONObject("settings") != null -> payload.getJSONObject("settings").toString()
      else -> payload.optString("settings", "").takeIf { it.isNotBlank() }
    }

    return JSONObject().apply {
      put("strategy", strategy)
      put("profilesImported", profilesImported)
      put("keysImported", keysImported)
      put("keysSkipped", keysSkipped)
      put("rulesImported", rulesImported)
      put("tailnetServersFound", validTailnets.size)
      put("tailnetServers", JSONArray(validTailnets))
      put("settingsImported", restoredSettingsJson != null)
      if (restoredSettingsJson != null) {
        put("restoredSettingsJson", restoredSettingsJson)
      }
    }.toString()
  }

  private fun persistPassphraseProtectedImportedKey(
    store: TsmaxSecureStore,
    metaSource: JSONObject,
    pem: String
  ): String {
    val newId = "key_" + UUID.randomUUID().toString().replace("-", "").take(16)
    val meta = JSONObject().apply {
      put("id", newId)
      put("name", metaSource.optString("name", "imported-key"))
      put("algorithm", metaSource.optString("algorithm", "ed25519"))
      put("publicKey", metaSource.optString("publicKey", ""))
      put("fingerprint", metaSource.optString("fingerprint", ""))
      put("hasPassphrase", true)
      put("createdAt", metaSource.optString("createdAt", Instant.now().toString()))
    }
    store.saveSecret("ssh-key-priv-$newId", pem)
    store.saveSecret("ssh-key-meta-$newId", meta.toString())
    return meta.toString()
  }

  private fun parseValidatedBackupPayload(decryptedJson: String): JSONObject {
    val payload = runCatching { JSONObject(decryptedJson) }.getOrElse {
      throw TsmaxCodedException("ERR_BACKUP_INVALID_FORMAT", "Decrypted backup is not valid JSON", it)
    }
    if (payload.optInt("version", -1) != 1) {
      throw TsmaxCodedException("ERR_BACKUP_INVALID_FORMAT", "Unsupported backup payload version")
    }
    return payload
  }

  private fun extractTailnetServers(payload: JSONObject): List<String> {
    val arr = payload.optJSONArray("tailnetServers") ?: return emptyList()
    val out = ArrayList<String>(arr.length())
    for (i in 0 until arr.length()) {
      val s = arr.optString(i, "").trim()
      if (s.isNotEmpty() && !out.contains(s)) {
        out.add(s)
      }
    }
    return out
  }

  internal fun hasPendingExportsForTest(): Boolean = pendingExportJobs.isNotEmpty()

  internal fun resetForTest() {
    pendingExportJobs.forEach { it.cancel() }
    pendingExportJobs.clear()
    activeSendIds.clear()
    activeReceiveIds.clear()
    activeExportIds.clear()
    stoppingAllOnDisconnect.set(false)
    appContext = null
    secureStore = null
    eventEmitter = null
    listTargetsHook = { Tsmaxcore.taildropListTargets() }
    sendFileHook = { peerId, localPath, fileName, transferId ->
      Tsmaxcore.taildropSendFile(peerId, localPath, fileName, transferId)
    }
    cancelSendHook = { transferId -> Tsmaxcore.taildropCancelSend(transferId) }
    cancelAllSendsHook = {
      if (TailscaleController.isInitialized()) Tsmaxcore.taildropCancelAllSends()
    }
    listReceivedFilesHook = { Tsmaxcore.taildropListReceivedFiles() }
    deleteReceivedFileHook = { fileName -> Tsmaxcore.taildropDeleteReceivedFile(fileName) }
    listSshKeysHook = { Tsmaxcore.listSSHKeys() }
    exportSshPrivateKeyHook = { keyId -> Tsmaxcore.exportSSHPrivateKey(keyId) }
    importSshKeyHook = { pem, pass, name -> Tsmaxcore.importSSHKey(pem, pass, name) }
    deleteSshKeyHook = { keyId -> Tsmaxcore.deleteSSHKey(keyId) }
    encryptBackupHook = { payload, pass -> Tsmaxcore.encryptBackupBundle(payload, pass) }
    decryptBackupHook = { bundle, pass -> Tsmaxcore.decryptBackupBundle(bundle, pass) }
    validateControlUrlHook = { rawUrl -> Tsmaxcore.validateControlURL(rawUrl) }
    mediaStoreExporter = { ctx, target -> TsmaxPhase2Bridge.exportDownloadToMediaStore(ctx, target) }
    notificationPoster = { ctx, id, notification ->
      val mgr = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      mgr.notify(id, notification)
    }
    activityStarter = { ctx, intent -> ctx.startActivity(intent) }
  }
}
