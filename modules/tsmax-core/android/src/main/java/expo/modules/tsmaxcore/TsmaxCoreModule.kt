package expo.modules.tsmaxcore

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.net.VpnService
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import tsmaxcore.Tsmaxcore
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CopyOnWriteArraySet

class TsmaxCoreModule : Module() {

  private var pendingVpnPermissionPromise: Promise? = null
  private var pendingModeSwitchPromise: Promise? = null
  private var pendingPickFilePromise: Promise? = null
  private var pendingSaveFilePromise: Promise? = null
  private var pendingSaveFileSourcePath: String? = null
  private var pendingExportBackupPromise: Promise? = null
  private var pendingExportBackupData: PreparedBackupExport? = null
  private var pendingPickBackupPromise: Promise? = null
  private var pendingPickSshKeyPromise: Promise? = null
  private val moduleScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val activeTerminalViews = CopyOnWriteArraySet<WeakReference<TsmaxTerminalView>>()

  override fun definition() = ModuleDefinition {
    Name("TsmaxCore")

    Events(
      "onTailscaleStatusChanged",
      "onSshStateChanged",
      "onSshAuthPrompt",
      "onSshHostKeyEvent",
      "onSftpStateChanged",
      "onSftpAuthPrompt",
      "onSftpHostKeyEvent",
      "onSftpTransferProgress",
      "onPortForwardStatusChanged",
      "onPortForwardAuthPrompt",
      "onPortForwardHostKeyEvent",
      "onTaildropTransferProgress",
      "onRdpStateChanged",
      "onRdpClipboard",
      "onRdpCertEvent"
    )

    OnCreate {
      val context = appContext.reactContext ?: return@OnCreate
      TailscaleController.setStatusListener { status ->
        sendEvent("onTailscaleStatusChanged", status)
      }
      TsmaxSshManagerBridge.setModuleContext(context) { eventName, payload ->
        sendEvent(eventName, payload)
      }
      TsmaxPhase2Bridge.setModuleContext(context) { eventName, payload ->
        sendEvent(eventName, payload)
      }
      TsmaxPhase3Bridge.setModuleContext(context) { eventName, payload ->
        sendEvent(eventName, payload)
      }
      TsmaxRdpBridge.setModuleContext(context) { eventName, payload ->
        sendEvent(eventName, payload)
      }
    }

    OnDestroy {
      TailscaleController.setStatusListener(null)
      TsmaxSshManagerBridge.setModuleContext(null, null)
      TsmaxPhase2Bridge.setModuleContext(null, null)
      TsmaxPhase3Bridge.setModuleContext(null, null)
      TsmaxRdpBridge.setModuleContext(null, null)
      appContext.reactContext?.let { TailscaleController.shutdown(it) }
      pendingVpnPermissionPromise?.resolve(false)
      pendingVpnPermissionPromise = null
      pendingModeSwitchPromise?.reject(
        CodedException("ERR_MODULE_DESTROYED", "Module destroyed before VPN mode switch completed", null)
      )
      pendingModeSwitchPromise = null
      pendingPickFilePromise?.resolve(null)
      pendingPickFilePromise = null
      pendingSaveFilePromise?.resolve(false)
      pendingSaveFilePromise = null
      pendingSaveFileSourcePath = null
      val canceledBackup = pendingExportBackupData
      pendingExportBackupPromise?.resolve(
        mapOf(
          "exported" to false,
          "profileCount" to (canceledBackup?.profileCount ?: 0),
          "keyCount" to (canceledBackup?.keyCount ?: 0),
          "ruleCount" to (canceledBackup?.ruleCount ?: 0),
          "tailnetCount" to (canceledBackup?.tailnetCount ?: 0)
        )
      )
      pendingExportBackupPromise = null
      pendingExportBackupData = null
      pendingPickBackupPromise?.resolve(null)
      pendingPickBackupPromise = null
      pendingPickSshKeyPromise?.resolve(null)
      pendingPickSshKeyPromise = null
      moduleScope.cancel()
    }

    OnActivityResult { _, payload ->
      when (payload.requestCode) {
        REQUEST_CODE_VPN_PREPARE_PERMISSION -> {
          val promise = pendingVpnPermissionPromise
          pendingVpnPermissionPromise = null
          promise?.resolve(payload.resultCode == Activity.RESULT_OK)
        }

        REQUEST_CODE_VPN_PREPARE_MODE_SWITCH -> {
          val promise = pendingModeSwitchPromise
          pendingModeSwitchPromise = null
          if (promise == null) return@OnActivityResult
          if (payload.resultCode != Activity.RESULT_OK) {
            promise.reject(
              CodedException(
                "ERR_VPN_PERMISSION_DENIED",
                "Android VPN permission was denied by user",
                null
              )
            )
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch {
            try {
              val status = TailscaleController.setNetworkingMode(context, NetworkingModeValues.VPN)
              promise.resolve(status)
            } catch (e: Throwable) {
              promise.reject(CodedException("ERR_SET_MODE_FAILED", e.message ?: "Failed to switch mode", e))
            }
          }
        }

        REQUEST_CODE_PICK_LOCAL_FILE -> {
          val promise = pendingPickFilePromise
          pendingPickFilePromise = null
          if (promise == null) return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch(Dispatchers.IO) {
            try {
              val staged = stagePickedUriToCache(context, uri)
              promise.resolve(staged)
            } catch (e: Throwable) {
              promise.reject(
                CodedException(
                  "ERR_SFTP_PICK_FILE_FAILED",
                  e.message ?: "Failed to stage selected file",
                  e
                )
              )
            }
          }
        }

        REQUEST_CODE_SAVE_DOWNLOADED_FILE -> {
          val promise = pendingSaveFilePromise
          val sourcePath = pendingSaveFileSourcePath
          pendingSaveFilePromise = null
          pendingSaveFileSourcePath = null
          if (promise == null) return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null || sourcePath.isNullOrBlank()) {
            promise.resolve(false)
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch(Dispatchers.IO) {
            try {
              copyFileToContentUri(context, File(sourcePath), uri)
              promise.resolve(true)
            } catch (e: Throwable) {
              promise.reject(
                CodedException(
                  "ERR_SFTP_SAVE_FILE_FAILED",
                  e.message ?: "Failed to save downloaded file",
                  e
                )
              )
            }
          }
        }

        REQUEST_CODE_EXPORT_BACKUP -> {
          val promise = pendingExportBackupPromise
          val prepared = pendingExportBackupData
          pendingExportBackupPromise = null
          pendingExportBackupData = null
          if (promise == null) return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null || prepared == null) {
            promise.resolve(
              mapOf(
                "exported" to false,
                "profileCount" to (prepared?.profileCount ?: 0),
                "keyCount" to (prepared?.keyCount ?: 0),
                "ruleCount" to (prepared?.ruleCount ?: 0),
                "tailnetCount" to (prepared?.tailnetCount ?: 0)
              )
            )
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch(Dispatchers.IO) {
            try {
              writeTextToContentUri(context, uri, prepared.envelopeJson)
              val fileName = queryDisplayName(context, uri)
              promise.resolve(
                mapOf(
                  "exported" to true,
                  "fileName" to fileName,
                  "profileCount" to prepared.profileCount,
                  "keyCount" to prepared.keyCount,
                  "ruleCount" to prepared.ruleCount,
                  "tailnetCount" to prepared.tailnetCount
                )
              )
            } catch (e: Throwable) {
              promise.reject(
                CodedException(
                  "ERR_BACKUP_EXPORT_FAILED",
                  e.message ?: "Failed to write backup file",
                  e
                )
              )
            }
          }
        }

        REQUEST_CODE_PICK_BACKUP -> {
          val promise = pendingPickBackupPromise
          pendingPickBackupPromise = null
          if (promise == null) return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch(Dispatchers.IO) {
            try {
              val picked = readBackupFromContentUri(context, uri)
              promise.resolve(picked)
            } catch (e: Throwable) {
              promise.reject(
                CodedException(
                  "ERR_BACKUP_PICK_FAILED",
                  e.message ?: "Failed to read backup file",
                  e
                )
              )
            }
          }
        }

        REQUEST_CODE_PICK_SSH_KEY_FILE -> {
          val promise = pendingPickSshKeyPromise
          pendingPickSshKeyPromise = null
          if (promise == null) return@OnActivityResult
          val uri = payload.data?.data
          if (payload.resultCode != Activity.RESULT_OK || uri == null) {
            promise.resolve(null)
            return@OnActivityResult
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
            return@OnActivityResult
          }
          moduleScope.launch(Dispatchers.IO) {
            try {
              val picked = readSshKeyFromContentUri(context, uri)
              promise.resolve(picked)
            } catch (e: Throwable) {
              promise.reject(toCodedException(e))
            }
          }
        }
      }
    }

    AsyncFunction("initCore") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
      }
    }

    AsyncFunction("getNetworkingMode") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getPersistedNetworkingMode(context)
      }
    }

    AsyncFunction("setNetworkingMode") { mode: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
        return@AsyncFunction
      }
      if (mode != NetworkingModeValues.USERSPACE && mode != NetworkingModeValues.VPN) {
        promise.reject(CodedException("ERR_INVALID_MODE", "Invalid networking mode: $mode", null))
        return@AsyncFunction
      }
      if (mode == NetworkingModeValues.VPN) {
        val prepareIntent = VpnService.prepare(context)
        if (prepareIntent != null) {
          val activity = appContext.currentActivity
          if (activity == null) {
            promise.reject(
              CodedException(
                "ERR_VPN_PERMISSION_DENIED",
                "Current Activity unavailable for VpnService.prepare",
                null
              )
            )
            return@AsyncFunction
          }
          pendingModeSwitchPromise?.reject(
            CodedException("ERR_VPN_PERMISSION_DENIED", "Superseded by another mode switch", null)
          )
          pendingModeSwitchPromise = promise
          launchActivityForResultSafely(
            activity = activity,
            intent = prepareIntent,
            requestCode = REQUEST_CODE_VPN_PREPARE_MODE_SWITCH,
            clearPending = {
              if (pendingModeSwitchPromise === promise) {
                pendingModeSwitchPromise = null
              }
            },
            onFailure = { t ->
              promise.reject(
                CodedException(
                  "ERR_VPN_PERMISSION_DENIED",
                  "Failed to launch Android VPN permission dialog: ${t.message}",
                  t
                )
              )
            }
          )
          return@AsyncFunction
        }
      }

      moduleScope.launch {
        try {
          val status = TailscaleController.setNetworkingMode(context, mode)
          promise.resolve(status)
        } catch (e: VpnPermissionDeniedException) {
          promise.reject(CodedException("ERR_VPN_PERMISSION_DENIED", e.message ?: "VPN permission denied", e))
        } catch (e: Throwable) {
          promise.reject(CodedException("ERR_SET_MODE_FAILED", e.message ?: "Failed to set networking mode", e))
        }
      }
    }

    AsyncFunction("requestVpnPermission") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
        return@AsyncFunction
      }
      val prepareIntent: Intent? = VpnService.prepare(context)
      if (prepareIntent == null) {
        promise.resolve(true)
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for VpnService.prepare", null))
        return@AsyncFunction
      }
      pendingVpnPermissionPromise?.resolve(false)
      pendingVpnPermissionPromise = promise
      launchActivityForResultSafely(
        activity = activity,
        intent = prepareIntent,
        requestCode = REQUEST_CODE_VPN_PREPARE_PERMISSION,
        clearPending = {
          if (pendingVpnPermissionPromise === promise) {
            pendingVpnPermissionPromise = null
          }
        },
        onFailure = { t ->
          promise.reject(
            CodedException(
              "ERR_VPN_PERMISSION_FAILED",
              "Failed to launch Android VPN permission dialog: ${t.message}",
              t
            )
          )
        }
      )
    }

    AsyncFunction("startTailscale") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.startTailscale(context)
        } catch (e: VpnPermissionDeniedException) {
          throw CodedException("ERR_VPN_PERMISSION_DENIED", e.message ?: "VPN permission denied", e)
        }
      }
    }

    AsyncFunction("stopTailscale") Coroutine { ->
      val context = requireAndroidContext()
      TailscaleController.stopTailscale(context)
    }

    AsyncFunction("getTailscaleStatus") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TailscaleController.getTailscaleStatus()
      }
    }

    AsyncFunction("startInteractiveLogin") Coroutine { controlUrl: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.startInteractiveLogin(context, controlUrl)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("logoutTailscale") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TailscaleController.logoutTailscale()
      }
    }

    AsyncFunction("switchProfile") Coroutine { profileId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TailscaleController.switchProfile(profileId)
      }
    }

    AsyncFunction("addProfile") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TailscaleController.addProfile(context)
      }
    }

    AsyncFunction("addTailnetProfile") Coroutine { controlUrl: String?, authKey: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.addTailnetProfile(context, controlUrl, authKey)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("loginWithAuthKey") Coroutine { controlUrl: String?, authKey: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.loginWithAuthKey(context, controlUrl, authKey)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("deleteTailnetProfile") Coroutine { profileId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TailscaleController.deleteTailnetProfile(profileId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("closeAllSshSessions") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxSshManagerBridge.closeAllSessions()
      }
    }

    AsyncFunction("setExitNode") Coroutine { nodeId: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TailscaleController.setExitNode(nodeId)
      }
    }

    AsyncFunction("connectSsh") Coroutine { configJson: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxSshManagerBridge.connectSsh(configJson)
      }
    }

    AsyncFunction("writeSsh") Coroutine { sessionId: String, dataBase64: String ->
      withContext(Dispatchers.IO) {
        TsmaxSshManagerBridge.writeSsh(sessionId, dataBase64)
      }
    }

    AsyncFunction("resizeSsh") Coroutine { sessionId: String, cols: Int, rows: Int ->
      withContext(Dispatchers.IO) {
        TsmaxSshManagerBridge.resizeSsh(sessionId, cols, rows)
      }
    }

    AsyncFunction("closeSsh") Coroutine { sessionId: String ->
      withContext(Dispatchers.IO) {
        TsmaxSshManagerBridge.closeSsh(sessionId)
      }
    }

    AsyncFunction("sendTerminalKey") Coroutine { sessionId: String, key: String, ctrl: Boolean, alt: Boolean ->
      if (ctrl || alt) {
        updateActiveTerminalModifiers(sessionId, false, false)
      }
      withContext(Dispatchers.IO) {
        TsmaxSshManagerBridge.sendTerminalKey(sessionId, key, ctrl, alt)
      }
    }

    AsyncFunction("pasteTerminalText") Coroutine { sessionId: String, text: String ->
      withContext(Dispatchers.IO) {
        TsmaxSshManagerBridge.pasteTerminalText(sessionId, text)
      }
    }

    AsyncFunction("trustHostKey") Coroutine { hostPort: String, fingerprint: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.trustHostKey(hostPort, fingerprint)
      }
    }

    AsyncFunction("listSshKeys") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.listSSHKeys()
      }
    }

    AsyncFunction("generateSshKey") Coroutine { algorithm: String, name: String, passphrase: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.generateSSHKey(algorithm, name, passphrase)
      }
    }

    AsyncFunction("importSshKey") Coroutine { privateKeyPem: String, passphrase: String, name: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.importSSHKey(privateKeyPem, passphrase, name)
      }
    }

    AsyncFunction("pickSshKeyFile") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for SSH key picker", null))
        return@AsyncFunction
      }
      pendingPickSshKeyPromise?.resolve(null)
      pendingPickSshKeyPromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
      }
      launchActivityForResultSafely(
        activity = activity,
        intent = intent,
        requestCode = REQUEST_CODE_PICK_SSH_KEY_FILE,
        clearPending = {
          if (pendingPickSshKeyPromise === promise) {
            pendingPickSshKeyPromise = null
          }
        },
        onFailure = { t ->
          promise.reject(
            CodedException(
              "ERR_SSH_KEY_PICK_FAILED",
              "Failed to launch SSH key file picker: ${t.message}",
              t
            )
          )
        }
      )
    }

    AsyncFunction("deleteSshKey") Coroutine { keyId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.deleteSSHKey(keyId)
      }
    }

    AsyncFunction("listConnectionProfiles") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).listConnectionProfilesJson()
      }
    }

    AsyncFunction("saveConnectionProfile") Coroutine { profileJson: String, password: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).saveConnectionProfile(profileJson, password)
      }
    }

    AsyncFunction("deleteConnectionProfile") Coroutine { profileId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).deleteConnectionProfile(profileId)
      }
    }

    AsyncFunction("setTerminalModifiers") { sessionId: String, ctrl: Boolean, alt: Boolean ->
      updateActiveTerminalModifiers(sessionId, ctrl, alt)
    }

    AsyncFunction("sftpConnect") Coroutine { configJson: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxPhase2Bridge.sftpConnect(configJson)
      }
    }

    AsyncFunction("sftpDisconnect") Coroutine { connId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpDisconnect(connId)
      }
    }

    AsyncFunction("sftpGetSnapshot") Coroutine { connId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpGetSnapshot(connId)
      }
    }

    AsyncFunction("sftpListDir") Coroutine { connId: String, remotePath: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpListDir(connId, remotePath)
      }
    }

    AsyncFunction("sftpMkdir") Coroutine { connId: String, remotePath: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpMkdir(connId, remotePath)
      }
    }

    AsyncFunction("sftpRename") Coroutine { connId: String, oldPath: String, newPath: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpRename(connId, oldPath, newPath)
      }
    }

    AsyncFunction("sftpDelete") Coroutine { connId: String, remotePath: String, recursive: Boolean ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpDelete(connId, remotePath, recursive)
      }
    }

    AsyncFunction("sftpReadTextFile") Coroutine { connId: String, remotePath: String, maxBytes: Int ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpReadTextFile(connId, remotePath, maxBytes.toLong())
      }
    }

    AsyncFunction("sftpWriteTextFile") Coroutine { connId: String, remotePath: String, content: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpWriteTextFile(connId, remotePath, content)
      }
    }

    AsyncFunction("sftpUpload") Coroutine { connId: String, localPath: String, remotePath: String, transferId: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxPhase2Bridge.sftpUpload(connId, localPath, remotePath, transferId)
      }
    }

    AsyncFunction("sftpDownload") Coroutine { connId: String, remotePath: String, localPath: String?, transferId: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxPhase2Bridge.sftpDownload(context, connId, remotePath, localPath, transferId)
      }
    }

    AsyncFunction("sftpCancelTransfer") Coroutine { transferId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.sftpCancelTransfer(transferId)
      }
    }

    AsyncFunction("pickLocalFile") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for file picker", null))
        return@AsyncFunction
      }
      pendingPickFilePromise?.resolve(null)
      pendingPickFilePromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
      }
      launchActivityForResultSafely(
        activity = activity,
        intent = intent,
        requestCode = REQUEST_CODE_PICK_LOCAL_FILE,
        clearPending = {
          if (pendingPickFilePromise === promise) {
            pendingPickFilePromise = null
          }
        },
        onFailure = { t ->
          promise.reject(
            CodedException(
              "ERR_SFTP_PICK_FILE_FAILED",
              "Failed to launch file picker: ${t.message}",
              t
            )
          )
        }
      )
    }

    AsyncFunction("saveDownloadedFileAs") { localPath: String, suggestedName: String, promise: Promise ->
      val sourceFile = File(localPath)
      if (!sourceFile.exists() || !sourceFile.isFile) {
        promise.reject(
          CodedException(
            "ERR_SFTP_NOT_FOUND",
            "Downloaded file not found at $localPath",
            null
          )
        )
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for Save As", null))
        return@AsyncFunction
      }
      pendingSaveFilePromise?.resolve(false)
      pendingSaveFilePromise = promise
      pendingSaveFileSourcePath = localPath
      val safeTitle = TsmaxPhase2Bridge.sanitizeFilename(suggestedName.ifBlank { sourceFile.name })
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
        putExtra(Intent.EXTRA_TITLE, safeTitle)
      }
      launchActivityForResultSafely(
        activity = activity,
        intent = intent,
        requestCode = REQUEST_CODE_SAVE_DOWNLOADED_FILE,
        clearPending = {
          if (pendingSaveFilePromise === promise) {
            pendingSaveFilePromise = null
            pendingSaveFileSourcePath = null
          }
        },
        onFailure = { t ->
          promise.reject(
            CodedException(
              "ERR_SFTP_SAVE_FILE_FAILED",
              "Failed to launch Save As dialog: ${t.message}",
              t
            )
          )
        }
      )
    }

    AsyncFunction("startPortForward") Coroutine { configJson: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        TsmaxPhase2Bridge.startPortForward(configJson)
      }
    }

    AsyncFunction("stopPortForward") Coroutine { ruleId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.stopPortForward(ruleId)
      }
    }

    AsyncFunction("stopAllPortForwards") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.stopAllPortForwards()
      }
    }

    AsyncFunction("listActivePortForwards") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.ensureInitialized(context)
        Tsmaxcore.listActivePortForwards()
      }
    }

    AsyncFunction("listPortForwardRules") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).listPortForwardRulesJson()
      }
    }

    AsyncFunction("savePortForwardRule") Coroutine { ruleJson: String, password: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).savePortForwardRule(ruleJson, password)
      }
    }

    AsyncFunction("deletePortForwardRule") Coroutine { ruleId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).deletePortForwardRule(ruleId)
      }
    }

    AsyncFunction("copyToClipboard") Coroutine { text: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.Main) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        cm?.setPrimaryClip(ClipData.newPlainText("tsmax", text))
      }
    }

    AsyncFunction("taildropListTargets") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.taildropListTargets()
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("taildropSendFile") Coroutine { peerId: String, localPath: String, fileName: String, transferId: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.taildropSendFile(peerId, localPath, fileName, transferId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("taildropCancelSend") Coroutine { transferId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.taildropCancelSend(transferId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("taildropListReceived") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.taildropListReceived(context)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("taildropDeleteReceived") Coroutine { idOrPath: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.taildropDeleteReceived(context, idOrPath)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("openLocalFile") Coroutine { localPath: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.Main) {
        try {
          TsmaxPhase3Bridge.openLocalFile(context, localPath)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("shareLocalFile") Coroutine { localPath: String, fileName: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.Main) {
        try {
          TsmaxPhase3Bridge.shareLocalFile(context, localPath, fileName)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("openNotificationSettings") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.Main) {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          }
        } else {
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.fromParts("package", context.packageName, null)
          }
        }
        val activity = appContext.currentActivity
        val fallbackIntent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
          data = Uri.fromParts("package", context.packageName, null)
        }
        val launched = runCatching {
          if (activity != null) {
            activity.startActivity(intent)
          } else {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent)
          }
          true
        }.getOrElse {
          runCatching {
            if (activity != null) {
              activity.startActivity(fallbackIntent)
            } else {
              fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
              context.startActivity(fallbackIntent)
            }
            true
          }.getOrDefault(false)
        }
        launched
      }
    }

    AsyncFunction("getSecuritySettings") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TsmaxBiometricManager.getSecuritySettings(context).toJson()
      }
    }

    AsyncFunction("getAppPreferencesJson") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).loadAppPreferencesJson()
      }
    }

    AsyncFunction("saveAppPreferencesJson") Coroutine { prefsJson: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).saveAppPreferencesJson(prefsJson)
      }
    }

    AsyncFunction("setSecuritySettings") Coroutine { launchLockEnabled: Boolean, keyProtectEnabled: Boolean ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TsmaxBiometricManager.setSecuritySettings(context, launchLockEnabled, keyProtectEnabled).toJson()
      }
    }

    AsyncFunction("authenticateBiometric") Coroutine { reason: String ->
      val context = requireAndroidContext()
      val activity = appContext.currentActivity
      TsmaxBiometricManager.authenticate(context, activity, reason).toJson()
    }

    AsyncFunction("exportSshPrivateKey") Coroutine { keyId: String ->
      val context = requireAndroidContext()
      val settings = withContext(Dispatchers.IO) { TsmaxBiometricManager.getSecuritySettings(context) }
      if (settings.keyProtectEnabled && settings.biometricAvailable) {
        val auth = TsmaxBiometricManager.authenticate(
          context = context,
          activity = appContext.currentActivity,
          reason = "Authenticate to access SSH private key"
        )
        if (!auth.success) {
          throw CodedException(
            auth.errorCode ?: "ERR_BIOMETRIC_FAILED",
            auth.errorMessage ?: "Biometric authentication failed",
            null
          )
        }
      }
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.exportSshPrivateKeyHook(keyId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("exportEncryptedBackup") { optionsJson: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject(CodedException("ERR_NO_CONTEXT", "Android context unavailable", null))
        return@AsyncFunction
      }
      moduleScope.launch {
        try {
          val opts = JSONObject(optionsJson)
          val includePrivateKeys = opts.optBoolean("includePrivateKeys", false)
          if (includePrivateKeys) {
            val settings = TsmaxBiometricManager.getSecuritySettings(context)
            if (settings.keyProtectEnabled && settings.biometricAvailable) {
              val auth = TsmaxBiometricManager.authenticate(
                context = context,
                activity = appContext.currentActivity,
                reason = "Authenticate to include SSH private keys in backup"
              )
              if (!auth.success) {
                promise.reject(
                  CodedException(
                    auth.errorCode ?: "ERR_BIOMETRIC_FAILED",
                    auth.errorMessage ?: "Biometric authentication failed",
                    null
                  )
                )
                return@launch
              }
            }
          }

          TailscaleController.ensureInitialized(context)
          val prepared = TsmaxPhase3Bridge.prepareEncryptedBackup(context, optionsJson)
          val activity = appContext.currentActivity
          if (activity == null) {
            promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for backup export", null))
            return@launch
          }
          withContext(Dispatchers.Main) {
            pendingExportBackupPromise?.resolve(
              mapOf(
                "exported" to false,
                "profileCount" to (pendingExportBackupData?.profileCount ?: 0),
                "keyCount" to (pendingExportBackupData?.keyCount ?: 0),
                "ruleCount" to (pendingExportBackupData?.ruleCount ?: 0),
                "tailnetCount" to (pendingExportBackupData?.tailnetCount ?: 0)
              )
            )
            pendingExportBackupPromise = promise
            pendingExportBackupData = prepared

            val stamp = SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(Date())
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
              addCategory(Intent.CATEGORY_OPENABLE)
              type = "*/*"
              putExtra(Intent.EXTRA_TITLE, "tailscale-max-$stamp.tsmaxbackup")
            }
            launchActivityForResultSafely(
              activity = activity,
              intent = intent,
              requestCode = REQUEST_CODE_EXPORT_BACKUP,
              clearPending = {
                if (pendingExportBackupPromise === promise) {
                  pendingExportBackupPromise = null
                  pendingExportBackupData = null
                }
              },
              onFailure = { t ->
                promise.reject(
                  CodedException(
                    "ERR_BACKUP_EXPORT_FAILED",
                    "Failed to launch backup save dialog: ${t.message}",
                    t
                  )
                )
              }
            )
          }
        } catch (t: Throwable) {
          val coded = toCodedException(t)
          promise.reject(coded)
        }
      }
    }

    AsyncFunction("pickBackupFile") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("ERR_NO_ACTIVITY", "Current Activity unavailable for backup picker", null))
        return@AsyncFunction
      }
      pendingPickBackupPromise?.resolve(null)
      pendingPickBackupPromise = promise
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "*/*"
      }
      launchActivityForResultSafely(
        activity = activity,
        intent = intent,
        requestCode = REQUEST_CODE_PICK_BACKUP,
        clearPending = {
          if (pendingPickBackupPromise === promise) {
            pendingPickBackupPromise = null
          }
        },
        onFailure = { t ->
          promise.reject(
            CodedException(
              "ERR_BACKUP_PICK_FAILED",
              "Failed to launch backup file picker: ${t.message}",
              t
            )
          )
        }
      )
    }

    AsyncFunction("inspectEncryptedBackup") Coroutine { content: String, passphrase: String ->
      withContext(Dispatchers.IO) {
        try {
          TsmaxPhase3Bridge.inspectEncryptedBackup(content, passphrase)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("importEncryptedBackupFromContent") Coroutine { content: String, passphrase: String, strategy: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxPhase3Bridge.importEncryptedBackupFromContent(context, content, passphrase, strategy)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("rdpConnect") Coroutine { configJson: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          TsmaxRdpBridge.connectRdp(configJson)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("rdpDisconnect") Coroutine { sessionId: String ->
      withContext(Dispatchers.IO) {
        try {
          TsmaxRdpBridge.disconnectRdp(sessionId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("rdpDisconnectAll") Coroutine { ->
      withContext(Dispatchers.IO) {
        try {
          TsmaxRdpBridge.disconnectAllRdp()
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("rdpGetSnapshot") Coroutine { sessionId: String ->
      withContext(Dispatchers.IO) {
        try {
          Tsmaxcore.rdpGetSnapshot(sessionId)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("rdpSendMouseMove") Coroutine { sessionId: String, x: Int, y: Int ->
      TsmaxRdpBridge.sendMouseMove(sessionId, x, y)
    }

    AsyncFunction("rdpSendMouseButton") Coroutine { sessionId: String, button: Int, down: Boolean, x: Int, y: Int ->
      TsmaxRdpBridge.sendMouseButton(sessionId, button, down, x, y)
    }

    AsyncFunction("rdpSendMouseWheel") Coroutine { sessionId: String, x: Int, y: Int, delta: Int ->
      TsmaxRdpBridge.sendMouseWheel(sessionId, x, y, delta)
    }

    AsyncFunction("rdpSendKeyScancode") Coroutine { sessionId: String, code: Int, down: Boolean, extended: Boolean ->
      TsmaxRdpBridge.sendKeyScancode(sessionId, code, down, extended)
    }

    AsyncFunction("rdpSendUnicodeText") Coroutine { sessionId: String, text: String ->
      TsmaxRdpBridge.sendUnicodeText(sessionId, text)
    }

    AsyncFunction("rdpResize") Coroutine { sessionId: String, width: Int, height: Int ->
      TsmaxRdpBridge.resizeSession(sessionId, width, height)
    }

    AsyncFunction("rdpSetClipboard") Coroutine { sessionId: String, text: String ->
      TsmaxRdpBridge.setClipboard(sessionId, text)
    }

    AsyncFunction("rdpTrustCert") Coroutine { hostPort: String, fingerprint: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        try {
          TailscaleController.ensureInitialized(context)
          Tsmaxcore.rdpTrustCert(hostPort, fingerprint)
        } catch (t: Throwable) {
          rethrowCoded(t)
        }
      }
    }

    AsyncFunction("listRdpProfiles") Coroutine { ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).listRdpProfilesJson()
      }
    }

    AsyncFunction("saveRdpProfile") Coroutine { profileJson: String, password: String? ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).saveRdpProfile(profileJson, password)
      }
    }

    AsyncFunction("deleteRdpProfile") Coroutine { profileId: String ->
      val context = requireAndroidContext()
      withContext(Dispatchers.IO) {
        TailscaleController.getSecureStore(context).deleteRdpProfile(profileId)
      }
    }

    AsyncFunction("setScreenOrientation") Coroutine { orientation: String ->
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity ?: return@withContext
        activity.requestedOrientation = when (orientation.trim().lowercase()) {
          "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          "auto" -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
          else -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
      }
    }

    View(TsmaxTerminalView::class) {
      Events(
        "onTerminalBell",
        "onTerminalTitleChanged",
        "onModifiersConsumed"
      )

      Prop("sessionId") { view: TsmaxTerminalView, sessionId: String? ->
        registerTerminalViewRef(activeTerminalViews, view)
        view.setSessionId(sessionId)
      }

      Prop("fontSize") { view: TsmaxTerminalView, fontSize: Double ->
        view.setFontSize(fontSize)
      }

      Prop("ctrlActive") { view: TsmaxTerminalView, ctrlActive: Boolean? ->
        view.setCtrlActive(ctrlActive ?: false)
      }

      Prop("altActive") { view: TsmaxTerminalView, altActive: Boolean? ->
        view.setAltActive(altActive ?: false)
      }

      OnViewDestroys { view: TsmaxTerminalView ->
        unregisterTerminalViewRef(activeTerminalViews, view)
      }
    }

    View(TsmaxRdpView::class) {
      Events("onDesktopResolutionChanged")

      Prop("sessionId") { view: TsmaxRdpView, sessionId: String? ->
        view.setSessionId(sessionId)
      }

      Prop("inputMode") { view: TsmaxRdpView, inputMode: String? ->
        view.setInputMode(inputMode)
      }

      Prop("keyboardRequestToken") { view: TsmaxRdpView, token: Int? ->
        view.setKeyboardRequestToken(token ?: 0)
      }

      Prop("resetZoomToken") { view: TsmaxRdpView, token: Int? ->
        view.setResetZoomToken(token ?: 0)
      }
    }
  }

  private fun updateActiveTerminalModifiers(sessionId: String, ctrl: Boolean, alt: Boolean) {
    pruneClearedTerminalViewRefs(activeTerminalViews)
    for (ref in activeTerminalViews) {
      val view = ref.get() ?: continue
      view.post { view.updateModifiersFromModule(sessionId, ctrl, alt) }
    }
  }

  private fun requireAndroidContext(): Context =
    requireNotNull(appContext.reactContext ?: appContext.currentActivity?.applicationContext) {
      "Android React context is unavailable"
    }

  private fun rethrowCoded(t: Throwable): Nothing {
    throw toCodedException(t)
  }

  private fun toCodedException(t: Throwable): CodedException {
    return when (t) {
      is CodedException -> t
      is TsmaxCodedException -> CodedException(t.code, t.message, t)
      else -> {
        val msg = t.message.orEmpty()
        val match = ERR_CODE_REGEX.find(msg)
        if (match != null) {
          CodedException(match.value, msg, t)
        } else {
          CodedException("ERR_TSMAX_NATIVE", msg.ifBlank { t.javaClass.simpleName }, t)
        }
      }
    }
  }

  companion object {
    private const val REQUEST_CODE_VPN_PREPARE_PERMISSION = 4109
    private const val REQUEST_CODE_VPN_PREPARE_MODE_SWITCH = 4110
    internal const val REQUEST_CODE_PICK_LOCAL_FILE = 4111
    internal const val REQUEST_CODE_SAVE_DOWNLOADED_FILE = 4112
    internal const val REQUEST_CODE_EXPORT_BACKUP = 4113
    internal const val REQUEST_CODE_PICK_BACKUP = 4114
    internal const val REQUEST_CODE_PICK_SSH_KEY_FILE = 4115
    internal const val MAX_SSH_KEY_FILE_BYTES = 256 * 1024
    private val ERR_CODE_REGEX = Regex("ERR_[A-Z0-9_]+")

    internal fun stagePickedUriToCache(context: Context, uri: Uri): Map<String, Any?> {
      val resolver = context.contentResolver
      var displayName = "upload"
      var reportedSize = -1L

      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst()) {
            val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (nameIdx >= 0) {
              cursor.getString(nameIdx)?.takeIf { it.isNotBlank() }?.let { displayName = it }
            }
            val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
              reportedSize = cursor.getLong(sizeIdx)
            }
          }
        }

      val safeName = TsmaxPhase2Bridge.sanitizeFilename(displayName)
      val stagingDir = File(context.cacheDir, TsmaxPhase2Bridge.UPLOAD_STAGING_DIR).apply { mkdirs() }
      val destFile = File(stagingDir, "${UUID.randomUUID()}-$safeName")
      var copiedBytes = 0L

      try {
        val inputStream = resolver.openInputStream(uri)
          ?: throw IllegalStateException("Unable to open selected file URI: $uri")
        inputStream.use { input ->
          FileOutputStream(destFile).use { out ->
            copiedBytes = input.copyTo(out)
            out.flush()
          }
        }
        TsmaxPhase2Bridge.registerStagedUploadPath(destFile.absolutePath)
      } catch (t: Throwable) {
        destFile.delete()
        throw t
      }

      val finalSize = if (reportedSize >= 0L) reportedSize else copiedBytes
      return mapOf(
        "uri" to uri.toString(),
        "name" to displayName,
        "size" to finalSize,
        "localPath" to destFile.absolutePath
      )
    }

    internal fun copyFileToContentUri(context: Context, sourceFile: File, targetUri: Uri) {
      if (!sourceFile.exists() || !sourceFile.isFile) {
        throw IllegalStateException("Source file does not exist: ${sourceFile.absolutePath}")
      }
      val outStream = context.contentResolver.openOutputStream(targetUri)
        ?: throw IllegalStateException("Unable to open destination URI: $targetUri")
      outStream.use { out ->
        FileInputStream(sourceFile).use { input ->
          input.copyTo(out)
        }
        out.flush()
      }
    }

    internal fun writeTextToContentUri(context: Context, targetUri: Uri, content: String) {
      val outStream = context.contentResolver.openOutputStream(targetUri)
        ?: throw IllegalStateException("Unable to open destination URI: $targetUri")
      outStream.use { out ->
        out.write(content.toByteArray(Charsets.UTF_8))
        out.flush()
      }
    }

    internal fun queryDisplayName(context: Context, uri: Uri): String {
      var displayName = uri.lastPathSegment ?: "backup.tsmaxbackup"
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
        ?.use { cursor ->
          if (cursor.moveToFirst()) {
            val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (idx >= 0) {
              cursor.getString(idx)?.takeIf { it.isNotBlank() }?.let { displayName = it }
            }
          }
        }
      return displayName
    }

    internal fun readBackupFromContentUri(context: Context, uri: Uri): Map<String, Any?> {
      val name = queryDisplayName(context, uri)
      val inputStream = context.contentResolver.openInputStream(uri)
        ?: throw IllegalStateException("Unable to open selected backup URI: $uri")
      val content = inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
      return mapOf(
        "uri" to uri.toString(),
        "name" to name,
        "content" to content
      )
    }

    internal fun readSshKeyFromContentUri(context: Context, uri: Uri): Map<String, Any?> {
      val name = queryDisplayName(context, uri)
      val inputStream = context.contentResolver.openInputStream(uri)
        ?: throw IllegalStateException("Unable to open selected SSH key URI: $uri")
      val bytes = inputStream.use { stream ->
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
          val n = stream.read(buf)
          if (n <= 0) break
          total += n
          if (total > MAX_SSH_KEY_FILE_BYTES) {
            throw TsmaxCodedException(
              "ERR_SSH_KEY_FILE_TOO_LARGE",
              "Selected file exceeds 256 KB limit and does not look like an SSH private key."
            )
          }
          out.write(buf, 0, n)
        }
        out.toByteArray()
      }
      val content = bytes.toString(Charsets.UTF_8)
      return mapOf(
        "uri" to uri.toString(),
        "name" to name,
        "content" to content
      )
    }

    internal fun pruneClearedTerminalViewRefs(
      views: CopyOnWriteArraySet<WeakReference<TsmaxTerminalView>>
    ) {
      views.removeIf { it.get() == null }
    }

    internal fun registerTerminalViewRef(
      views: CopyOnWriteArraySet<WeakReference<TsmaxTerminalView>>,
      view: TsmaxTerminalView
    ) {
      pruneClearedTerminalViewRefs(views)
      if (views.none { it.get() === view }) {
        views.add(WeakReference(view))
      }
    }

    internal fun unregisterTerminalViewRef(
      views: CopyOnWriteArraySet<WeakReference<TsmaxTerminalView>>,
      view: TsmaxTerminalView
    ) {
      views.removeIf { it.get() == null || it.get() === view }
    }

    internal fun launchActivityForResultSafely(
      activity: Activity,
      intent: Intent,
      requestCode: Int,
      clearPending: () -> Unit,
      onFailure: (Throwable) -> Unit
    ): Boolean {
      return try {
        activity.startActivityForResult(intent, requestCode)
        true
      } catch (t: Throwable) {
        clearPending()
        onFailure(t)
        false
      }
    }
  }
}
