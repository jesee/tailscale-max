package expo.modules.tsmaxcore

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import tsmaxcore.RdpEventCallback
import tsmaxcore.Tsmaxcore
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.Executors

interface RdpViewListener {
  fun onFrameUpdated(sessionId: String, desktopWidth: Int, desktopHeight: Int)
}

object TsmaxRdpBridge : RdpEventCallback {
  private const val TAG = "TsmaxRdpBridge"

  class RdpFrameBuffer {
    private val lock = Any()
    private var width: Int = 0
    private var height: Int = 0
    private var bitmap: Bitmap? = null
    private var scratch: IntArray = IntArray(0)
    private var recycled: Boolean = false

    fun applyDirtyRect(
      desktopW: Int,
      desktopH: Int,
      x: Int,
      y: Int,
      w: Int,
      h: Int,
      rgba: ByteArray
    ): Boolean {
      if (desktopW <= 0 || desktopH <= 0 || w <= 0 || h <= 0) {
        return false
      }
      val pixelCount = w * h
      if (rgba.size < pixelCount * 4) {
        return false
      }
      if (x < 0 || y < 0 || x + w > desktopW || y + h > desktopH) {
        return false
      }
      synchronized(lock) {
        if (recycled) {
          return false
        }
        if (bitmap == null || bitmap?.isRecycled == true || width != desktopW || height != desktopH) {
          bitmap?.recycle()
          val created = Bitmap.createBitmap(desktopW, desktopH, Bitmap.Config.ARGB_8888)
          created.eraseColor(Color.BLACK)
          bitmap = created
          width = desktopW
          height = desktopH
        }
        if (scratch.size < pixelCount) {
          scratch = IntArray(pixelCount)
        }
        RdpKeyMap.rgbaBytesToArgbInts(rgba, scratch, pixelCount)
        bitmap?.setPixels(scratch, 0, w, x, y, w, h)
        return true
      }
    }

    fun withBitmapLocked(block: (Bitmap, Int, Int) -> Unit) {
      synchronized(lock) {
        val bmp = bitmap
        if (!recycled && bmp != null && !bmp.isRecycled && width > 0 && height > 0) {
          block(bmp, width, height)
        }
      }
    }

    fun getSize(): Pair<Int, Int> {
      synchronized(lock) {
        return width to height
      }
    }

    fun recycle() {
      synchronized(lock) {
        recycled = true
        bitmap?.recycle()
        bitmap = null
        width = 0
        height = 0
        scratch = IntArray(0)
      }
    }
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val inputExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "tsmax-rdp-input").apply { isDaemon = true }
  }
  private val buffers = ConcurrentHashMap<String, RdpFrameBuffer>()
  private val viewListeners = CopyOnWriteArraySet<RdpViewListener>()

  @Volatile
  private var appContext: Context? = null

  @Volatile
  private var secureStore: TsmaxSecureStore? = null

  @Volatile
  private var eventEmitter: ((String, Map<String, Any?>) -> Unit)? = null

  fun init(store: TsmaxSecureStore) {
    secureStore = store
  }

  fun setModuleContext(context: Context?, emitter: ((String, Map<String, Any?>) -> Unit)?) {
    if (context != null) {
      appContext = context.applicationContext
    }
    eventEmitter = emitter
  }

  fun registerViewListener(listener: RdpViewListener) {
    viewListeners.add(listener)
  }

  fun unregisterViewListener(listener: RdpViewListener) {
    viewListeners.remove(listener)
  }

  fun getFrameBuffer(sessionId: String?): RdpFrameBuffer? {
    if (sessionId.isNullOrBlank()) return null
    return buffers[sessionId]
  }

  fun connectRdp(configJson: String): String {
    val json = JSONObject(configJson)
    val sessionId = json.optString("sessionId", "").ifBlank {
      "rdp-" + UUID.randomUUID().toString().replace("-", "").take(16)
    }
    json.put("sessionId", sessionId)

    val profileId = json.optString("profileId", "")
    if (profileId.isNotBlank() && json.optString("password", "").isEmpty()) {
      val savedPassword = secureStore?.loadRdpProfileSecret(profileId).orEmpty()
      if (savedPassword.isNotEmpty()) {
        json.put("password", savedPassword)
      }
    }

    buffers.put(sessionId, RdpFrameBuffer())?.recycle()
    return try {
      Tsmaxcore.rdpConnect(json.toString())
    } catch (t: Throwable) {
      buffers.remove(sessionId)?.recycle()
      throw t
    }
  }

  fun disconnectRdp(sessionId: String) {
    try {
      Tsmaxcore.rdpDisconnect(sessionId)
    } finally {
      buffers.remove(sessionId)?.recycle()
    }
  }

  fun disconnectAllRdp() {
    try {
      if (TailscaleController.isInitialized()) {
        Tsmaxcore.rdpDisconnectAll()
      }
    } finally {
      val snapshot = buffers.values.toList()
      buffers.clear()
      snapshot.forEach { it.recycle() }
    }
  }

  fun sendMouseMove(sessionId: String, x: Int, y: Int) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSendMouseMove(sessionId, x, y) }
        .onFailure { Log.w(TAG, "rdpSendMouseMove failed: ${it.message}") }
    }
  }

  fun sendMouseButton(sessionId: String, button: Int, down: Boolean, x: Int, y: Int) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSendMouseButton(sessionId, button, down, x, y) }
        .onFailure { Log.w(TAG, "rdpSendMouseButton failed: ${it.message}") }
    }
  }

  fun sendMouseWheel(sessionId: String, x: Int, y: Int, delta: Int) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSendMouseWheel(sessionId, x, y, delta) }
        .onFailure { Log.w(TAG, "rdpSendMouseWheel failed: ${it.message}") }
    }
  }

  fun sendKeyScancode(sessionId: String, code: Int, down: Boolean, extended: Boolean) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSendKeyScancode(sessionId, code, down, extended) }
        .onFailure { Log.w(TAG, "rdpSendKeyScancode failed: ${it.message}") }
    }
  }

  fun sendUnicodeText(sessionId: String, text: String) {
    if (text.isEmpty()) return
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSendUnicodeText(sessionId, text) }
        .onFailure { Log.w(TAG, "rdpSendUnicodeText failed: ${it.message}") }
    }
  }

  fun resizeSession(sessionId: String, width: Int, height: Int) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpResize(sessionId, width, height) }
        .onFailure { Log.w(TAG, "rdpResize failed: ${it.message}") }
    }
  }

  fun setClipboard(sessionId: String, text: String) {
    inputExecutor.execute {
      runCatching { Tsmaxcore.rdpSetClipboard(sessionId, text) }
        .onFailure { Log.w(TAG, "rdpSetClipboard failed: ${it.message}") }
    }
  }

  private fun emit(eventName: String, payload: Map<String, Any?>) {
    val emitter = eventEmitter ?: return
    mainHandler.post {
      runCatching { emitter(eventName, payload) }
        .onFailure { Log.w(TAG, "emit $eventName failed: ${it.message}") }
    }
  }

  override fun onRdpStateChanged(sessionID: String, state: String, detail: String) {
    if (state == "disconnected") {
      buffers.remove(sessionID)?.recycle()
    }
    emit(
      "onRdpStateChanged",
      mapOf(
        "sessionId" to sessionID,
        "state" to state,
        "detail" to detail.ifEmpty { null }
      )
    )
  }

  override fun onRdpFrame(
    sessionID: String,
    width: Int,
    height: Int,
    x: Int,
    y: Int,
    w: Int,
    h: Int,
    rgba: ByteArray
  ) {
    val buf = buffers.getOrPut(sessionID) { RdpFrameBuffer() }
    val updated = buf.applyDirtyRect(width, height, x, y, w, h, rgba)
    if (!updated) {
      return
    }
    mainHandler.post {
      for (listener in viewListeners) {
        listener.onFrameUpdated(sessionID, width, height)
      }
    }
  }

  override fun onRdpClipboard(sessionID: String, text: String) {
    emit(
      "onRdpClipboard",
      mapOf(
        "sessionId" to sessionID,
        "text" to text
      )
    )
  }

  override fun onRdpCertEvent(
    sessionID: String,
    hostPort: String,
    fingerprint: String,
    status: String
  ) {
    emit(
      "onRdpCertEvent",
      mapOf(
        "sessionId" to sessionID,
        "hostPort" to hostPort,
        "fingerprint" to fingerprint,
        "status" to status
      )
    )
  }
}
