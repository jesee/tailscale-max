package expo.modules.tsmaxcore

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.view.KeyEvent
import com.termux.terminal.KeyHandler
import com.termux.terminal.SshTerminalBridge
import com.termux.terminal.TerminalSession
import com.termux.terminal.TerminalSessionClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import org.json.JSONObject
import tsmaxcore.SSHEventCallback
import tsmaxcore.Tsmaxcore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

interface TerminalSessionListener {
  fun onScreenUpdated(sessionId: String)
  fun onBell(sessionId: String)
  fun onTitleChanged(sessionId: String, title: String)
}

object TsmaxSshManagerBridge : SSHEventCallback {
  private const val TAG = "TsmaxSshManagerBridge"
  private const val DEFAULT_TRANSCRIPT_ROWS = 2000

  class SessionRecord(
    val sessionId: String,
    val handle: SshTerminalBridge.Handle,
    cols: Int,
    rows: Int
  ) {
    private val sizeLock = Any()
    private var lastCols: Int = cols
    private var lastRows: Int = rows

    fun updateDimensionsIfChanged(cols: Int, rows: Int): Boolean {
      synchronized(sizeLock) {
        if (lastCols == cols && lastRows == rows) {
          return false
        }
        lastCols = cols
        lastRows = rows
        return true
      }
    }
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val resizeDispatcher = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "tsmax-ssh-resize").apply { isDaemon = true }
  }.asCoroutineDispatcher()
  private val ioScope = CoroutineScope(SupervisorJob() + resizeDispatcher)
  private val initialized = AtomicBoolean(false)
  private val sessions = ConcurrentHashMap<String, SessionRecord>()
  private val viewListeners = CopyOnWriteArraySet<TerminalSessionListener>()

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var secureStore: TsmaxSecureStore? = null

  @Volatile
  private var eventEmitter: ((String, Map<String, Any?>) -> Unit)? = null

  @Volatile
  internal var resizeSessionDispatcher: (String, Int, Int) -> Unit = { sid, cols, rows ->
    Tsmaxcore.resizeSession(sid, cols, rows)
  }

  fun setModuleContext(context: Context?, emitter: ((String, Map<String, Any?>) -> Unit)?) {
    if (context != null) {
      appContext = context.applicationContext
    }
    eventEmitter = emitter
  }

  fun registerViewListener(listener: TerminalSessionListener) {
    viewListeners.add(listener)
  }

  fun unregisterViewListener(listener: TerminalSessionListener) {
    viewListeners.remove(listener)
  }

  fun init(dataDir: String, store: TsmaxSecureStore) {
    secureStore = store
    TsmaxPhase2Bridge.init(store)
    TsmaxPhase3Bridge.init(store)
    TsmaxRdpBridge.init(store)
    if (initialized.compareAndSet(false, true)) {
      Tsmaxcore.initSSHManager(dataDir, store, this)
      Tsmaxcore.setPhase2EventCallback(TsmaxPhase2Bridge)
      Tsmaxcore.setPhase3EventCallback(TsmaxPhase3Bridge)
      Tsmaxcore.setRdpEventCallback(TsmaxRdpBridge)
    }
  }

  fun getTerminalSession(sessionId: String?): TerminalSession? {
    if (sessionId.isNullOrBlank()) return null
    val record = sessions[sessionId] ?: return null
    if (record.handle.isClosed) return null
    return record.handle.session
  }

  fun connectSsh(configJson: String): String {
    val json = JSONObject(configJson)
    val sessionId = json.optString("sessionId", "").ifBlank {
      "ssh-" + UUID.randomUUID().toString().replace("-", "").take(16)
    }
    json.put("sessionId", sessionId)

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

    val cols = json.optInt("cols", 80).coerceAtLeast(1)
    val rows = json.optInt("rows", 24).coerceAtLeast(1)

    val sessionClient = createSessionClient(sessionId)
    val handle = SshTerminalBridge.createSession(
      sessionId,
      cols,
      rows,
      DEFAULT_TRANSCRIPT_ROWS,
      sessionClient
    ) { sid, data ->
      Tsmaxcore.writeSession(sid, data)
    }

    val record = SessionRecord(sessionId, handle, cols, rows)
    sessions[sessionId] = record

    return try {
      Tsmaxcore.connectSession(json.toString())
    } catch (e: Throwable) {
      sessions.remove(sessionId)
      handle.close(-1)
      throw e
    }
  }

  fun writeSsh(sessionId: String, dataBase64: String) {
    val bytes = Base64.decode(dataBase64, Base64.DEFAULT)
    val record = sessions[sessionId]
    if (record != null && !record.handle.isClosed) {
      SshTerminalBridge.writeInput(record.handle.session, bytes)
    } else {
      Tsmaxcore.writeSession(sessionId, bytes)
    }
  }

  fun resizeSsh(sessionId: String, cols: Int, rows: Int) {
    if (cols <= 0 || rows <= 0) return
    val record = sessions[sessionId]
    if (record != null && !record.updateDimensionsIfChanged(cols, rows)) {
      return
    }
    resizeSessionDispatcher(sessionId, cols, rows)
  }

  fun notifyViewResized(sessionId: String?, cols: Int, rows: Int) {
    if (sessionId.isNullOrBlank() || cols <= 0 || rows <= 0) return
    val record = sessions[sessionId]
    if (record != null && !record.updateDimensionsIfChanged(cols, rows)) {
      return
    }
    ioScope.launch {
      try {
        resizeSessionDispatcher(sessionId, cols, rows)
      } catch (e: Throwable) {
        Log.d(TAG, "notifyViewResized ignored for $sessionId: ${e.message}")
      }
    }
  }

  internal fun registerSessionRecordForTest(sessionId: String, handle: SshTerminalBridge.Handle, cols: Int, rows: Int) {
    sessions[sessionId] = SessionRecord(sessionId, handle, cols, rows)
  }

  internal fun clearSessionRecordsForTest() {
    sessions.clear()
  }

  fun closeSsh(sessionId: String) {
    val record = sessions.remove(sessionId)
    try {
      Tsmaxcore.closeSession(sessionId)
    } finally {
      record?.handle?.close(0)
    }
  }

  fun closeAllSessions() {
    val records = sessions.values.toList()
    sessions.clear()
    try {
      Tsmaxcore.closeAllSSHSessions()
    } finally {
      records.forEach { runCatching { it.handle.close(0) } }
    }
  }

  fun sendTerminalKey(sessionId: String, key: String, ctrl: Boolean, alt: Boolean) {
    val record = sessions[sessionId]
    val session = record?.handle?.session
    val bytes = translateTerminalKey(
      key = key,
      ctrl = ctrl,
      alt = alt,
      cursorAppMode = session?.emulator?.isCursorKeysApplicationMode == true,
      keypadAppMode = session?.emulator?.isKeypadApplicationMode == true
    )
    if (bytes.isEmpty()) return
    if (session != null && !record.handle.isClosed) {
      SshTerminalBridge.writeInput(session, bytes)
    } else {
      Tsmaxcore.writeSession(sessionId, bytes)
    }
  }

  fun pasteTerminalText(sessionId: String, text: String) {
    if (text.isEmpty()) return
    val bytes = text.toByteArray(Charsets.UTF_8)
    val record = sessions[sessionId]
    if (record != null && !record.handle.isClosed) {
      SshTerminalBridge.writeInput(record.handle.session, bytes)
    } else {
      Tsmaxcore.writeSession(sessionId, bytes)
    }
  }

  fun translateTerminalKey(
    key: String,
    ctrl: Boolean,
    alt: Boolean,
    cursorAppMode: Boolean = false,
    keypadAppMode: Boolean = false
  ): ByteArray {
    var keyMod = 0
    if (ctrl) keyMod = keyMod or KeyHandler.KEYMOD_CTRL
    if (alt) keyMod = keyMod or KeyHandler.KEYMOD_ALT

    val keyCode = when (key.uppercase()) {
      "ESC", "ESCAPE" -> KeyEvent.KEYCODE_ESCAPE
      "TAB" -> KeyEvent.KEYCODE_TAB
      "ENTER", "RETURN" -> KeyEvent.KEYCODE_ENTER
      "BACKSPACE", "DEL_BACK" -> KeyEvent.KEYCODE_DEL
      "DEL", "DELETE" -> KeyEvent.KEYCODE_FORWARD_DEL
      "UP" -> KeyEvent.KEYCODE_DPAD_UP
      "DOWN" -> KeyEvent.KEYCODE_DPAD_DOWN
      "LEFT" -> KeyEvent.KEYCODE_DPAD_LEFT
      "RIGHT" -> KeyEvent.KEYCODE_DPAD_RIGHT
      "HOME" -> KeyEvent.KEYCODE_MOVE_HOME
      "END" -> KeyEvent.KEYCODE_MOVE_END
      "PGUP", "PAGE_UP" -> KeyEvent.KEYCODE_PAGE_UP
      "PGDN", "PAGE_DOWN" -> KeyEvent.KEYCODE_PAGE_DOWN
      "F1" -> KeyEvent.KEYCODE_F1
      "F2" -> KeyEvent.KEYCODE_F2
      "F3" -> KeyEvent.KEYCODE_F3
      "F4" -> KeyEvent.KEYCODE_F4
      "F5" -> KeyEvent.KEYCODE_F5
      "F6" -> KeyEvent.KEYCODE_F6
      "F7" -> KeyEvent.KEYCODE_F7
      "F8" -> KeyEvent.KEYCODE_F8
      "F9" -> KeyEvent.KEYCODE_F9
      "F10" -> KeyEvent.KEYCODE_F10
      "F11" -> KeyEvent.KEYCODE_F11
      "F12" -> KeyEvent.KEYCODE_F12
      else -> KeyEvent.KEYCODE_UNKNOWN
    }

    if (keyCode != KeyEvent.KEYCODE_UNKNOWN) {
      val code = KeyHandler.getCode(keyCode, keyMod, cursorAppMode, keypadAppMode)
      if (!code.isNullOrEmpty()) {
        return code.toByteArray(Charsets.UTF_8)
      }
      if (keyCode == KeyEvent.KEYCODE_ESCAPE) {
        return byteArrayOf(0x1b)
      }
      if (keyCode == KeyEvent.KEYCODE_TAB) {
        return byteArrayOf(0x09)
      }
      if (keyCode == KeyEvent.KEYCODE_ENTER) {
        return byteArrayOf(0x0d)
      }
    }

    if (key.isEmpty()) return ByteArray(0)

    if (key.length == 1) {
      val ch = key[0]
      val baseBytes = if (ctrl) {
        val code = when (ch) {
          in 'a'..'z' -> ch.code - 'a'.code + 1
          in 'A'..'Z' -> ch.code - 'A'.code + 1
          ' ' -> 0
          '@', '[', '\\', ']', '^', '_' -> ch.code and 0x1f
          '?' -> 127
          else -> ch.code
        }
        byteArrayOf(code.toByte())
      } else {
        key.toByteArray(Charsets.UTF_8)
      }
      return if (alt) byteArrayOf(0x1b) + baseBytes else baseBytes
    }

    val raw = key.toByteArray(Charsets.UTF_8)
    return if (alt) byteArrayOf(0x1b) + raw else raw
  }

  private fun createSessionClient(sessionId: String): TerminalSessionClient {
    return object : TerminalSessionClient {
      override fun onTextChanged(changedSession: TerminalSession) {
        mainHandler.post {
          viewListeners.forEach { it.onScreenUpdated(sessionId) }
        }
      }

      override fun onTitleChanged(changedSession: TerminalSession) {
        val title = changedSession.title ?: return
        mainHandler.post {
          viewListeners.forEach { it.onTitleChanged(sessionId, title) }
        }
      }

      override fun onSessionFinished(finishedSession: TerminalSession) {
        // Closed state is communicated from Go via OnSessionStateChanged.
      }

      override fun onCopyTextToClipboard(session: TerminalSession, text: String?) {
        if (text.isNullOrEmpty()) return
        val ctx = appContext ?: return
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        cm.setPrimaryClip(ClipData.newPlainText("tsmax-ssh", text))
      }

      override fun onPasteTextFromClipboard(session: TerminalSession?) {
        val ctx = appContext ?: return
        val cm = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        val clip = cm.primaryClip ?: return
        if (clip.itemCount > 0) {
          val text = clip.getItemAt(0).coerceToText(ctx)?.toString().orEmpty()
          if (text.isNotEmpty()) {
            pasteTerminalText(sessionId, text)
          }
        }
      }

      override fun onBell(session: TerminalSession) {
        mainHandler.post {
          viewListeners.forEach { it.onBell(sessionId) }
        }
      }

      override fun onColorsChanged(session: TerminalSession) {
        mainHandler.post {
          viewListeners.forEach { it.onScreenUpdated(sessionId) }
        }
      }

      override fun onTerminalCursorStateChange(state: Boolean) {}

      override fun getTerminalCursorStyle(): Int? = 0

      override fun logError(tag: String?, message: String?) {
        Log.e(tag ?: TAG, message.orEmpty())
      }

      override fun logWarn(tag: String?, message: String?) {
        Log.w(tag ?: TAG, message.orEmpty())
      }

      override fun logInfo(tag: String?, message: String?) {
        Log.i(tag ?: TAG, message.orEmpty())
      }

      override fun logDebug(tag: String?, message: String?) {
        Log.d(tag ?: TAG, message.orEmpty())
      }

      override fun logVerbose(tag: String?, message: String?) {
        Log.v(tag ?: TAG, message.orEmpty())
      }

      override fun logStackTraceWithMessage(tag: String?, message: String?, e: Exception?) {
        Log.e(tag ?: TAG, message.orEmpty(), e)
      }

      override fun logStackTrace(tag: String?, e: Exception?) {
        Log.e(tag ?: TAG, "Exception", e)
      }
    }
  }

  override fun onSessionOutput(sessionID: String, data: ByteArray?) {
    if (data == null || data.isEmpty()) return
    val record = sessions[sessionID] ?: return
    val copy = data.copyOf()
    mainHandler.post {
      SshTerminalBridge.appendOutput(record.handle.session, copy)
      viewListeners.forEach { it.onScreenUpdated(sessionID) }
    }
  }

  override fun onSessionStateChanged(sessionID: String, state: String, detail: String?) {
    eventEmitter?.invoke(
      "onSshStateChanged",
      mapOf(
        "sessionId" to sessionID,
        "state" to state,
        "detail" to detail?.takeIf { it.isNotEmpty() }
      )
    )
  }

  override fun onAuthPrompt(sessionID: String, banner: String, authURL: String?) {
    eventEmitter?.invoke(
      "onSshAuthPrompt",
      mapOf(
        "sessionId" to sessionID,
        "banner" to banner,
        "authUrl" to authURL?.takeIf { it.isNotEmpty() }
      )
    )
  }

  override fun onHostKeyEvent(
    sessionID: String,
    hostPort: String,
    keyType: String,
    fingerprint: String,
    status: String
  ) {
    eventEmitter?.invoke(
      "onSshHostKeyEvent",
      mapOf(
        "sessionId" to sessionID,
        "hostPort" to hostPort,
        "keyType" to keyType,
        "fingerprint" to fingerprint,
        "status" to status
      )
    )
  }
}
