package expo.modules.tsmaxcore

import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.inputmethod.InputMethodManager
import android.widget.LinearLayout
import com.termux.terminal.TerminalSession
import com.termux.view.TerminalView
import com.termux.view.TerminalViewClient
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class TsmaxTerminalView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext), TerminalSessionListener {

  override val shouldUseAndroidLayout: Boolean = true

  private val onTerminalBell by EventDispatcher<Unit>()
  private val onTerminalTitleChanged by EventDispatcher<Map<String, Any?>>()
  private val onModifiersConsumed by EventDispatcher<Unit>()

  private val mainHandler = Handler(Looper.getMainLooper())
  internal val terminalView: TerminalView = TerminalView(context, null)

  private var attachedSessionId: String? = null
  internal var ctrlActiveState: Boolean = false
    private set
  internal var altActiveState: Boolean = false
    private set
  private var currentFontSizeSp: Float = 10f

  @Volatile
  internal var modifiersConsumedTestHook: (() -> Unit)? = null

  private fun isBareModifierKey(keyCode: Int): Boolean {
    return when (keyCode) {
      KeyEvent.KEYCODE_CTRL_LEFT,
      KeyEvent.KEYCODE_CTRL_RIGHT,
      KeyEvent.KEYCODE_ALT_LEFT,
      KeyEvent.KEYCODE_ALT_RIGHT,
      KeyEvent.KEYCODE_SHIFT_LEFT,
      KeyEvent.KEYCODE_SHIFT_RIGHT,
      KeyEvent.KEYCODE_META_LEFT,
      KeyEvent.KEYCODE_META_RIGHT,
      KeyEvent.KEYCODE_CAPS_LOCK,
      KeyEvent.KEYCODE_NUM_LOCK,
      KeyEvent.KEYCODE_FUNCTION -> true
      else -> false
    }
  }

  internal fun consumeStickyModifiersIfActive() {
    if (ctrlActiveState || altActiveState) {
      ctrlActiveState = false
      altActiveState = false
      modifiersConsumedTestHook?.invoke() ?: run {
        onModifiersConsumed(Unit)
      }
    }
  }

  internal val viewClient = object : TerminalViewClient {
    override fun onScale(scale: Float): Float {
      return scale
    }

    override fun onSingleTapUp(e: MotionEvent?) {
      terminalView.requestFocus()
      val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
      imm?.showSoftInput(terminalView, InputMethodManager.SHOW_IMPLICIT)
    }

    override fun shouldBackButtonBeMappedToEscape(): Boolean = false

    override fun shouldEnforceCharBasedInput(): Boolean = true

    override fun shouldUseCtrlSpaceWorkaround(): Boolean = false

    override fun isTerminalViewSelected(): Boolean = attachedSessionId != null

    override fun copyModeChanged(copyMode: Boolean) {}

    override fun onKeyDown(keyCode: Int, e: KeyEvent?, session: TerminalSession?): Boolean {
      if ((ctrlActiveState || altActiveState) && !isBareModifierKey(keyCode)) {
        // Post to the main Looper so TerminalView.handleKeyCode (invoked right after onKeyDown)
        // still reads readControlKey()/readAltKey() for this single keystroke, then resets
        // regardless of whether the view is currently attached to a window.
        mainHandler.post { consumeStickyModifiersIfActive() }
      }
      return false
    }

    override fun onKeyUp(keyCode: Int, e: KeyEvent?): Boolean {
      return false
    }

    override fun onLongPress(event: MotionEvent?): Boolean = false

    override fun readControlKey(): Boolean = ctrlActiveState

    override fun readAltKey(): Boolean = altActiveState

    override fun readShiftKey(): Boolean = false

    override fun readFnKey(): Boolean = false

    override fun onCodePoint(codePoint: Int, ctrlDown: Boolean, session: TerminalSession?): Boolean {
      consumeStickyModifiersIfActive()
      return false
    }

    override fun onEmulatorSet() {
      syncTerminalSize()
    }

    override fun logError(tag: String?, message: String?) {}
    override fun logWarn(tag: String?, message: String?) {}
    override fun logInfo(tag: String?, message: String?) {}
    override fun logDebug(tag: String?, message: String?) {}
    override fun logVerbose(tag: String?, message: String?) {}
    override fun logStackTraceWithMessage(tag: String?, message: String?, e: Exception?) {}
    override fun logStackTrace(tag: String?, e: Exception?) {}
  }

  init {
    setBackgroundColor(Color.parseColor("#0B1120"))
    terminalView.setBackgroundColor(Color.parseColor("#0B1120"))
    terminalView.isFocusable = true
    terminalView.isFocusableInTouchMode = true
    terminalView.setTerminalViewClient(viewClient)
    applyFontSize(currentFontSizeSp)
    terminalView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
      syncTerminalSize()
    }

    addView(
      terminalView,
      LinearLayout.LayoutParams(
        LayoutParams.MATCH_PARENT,
        LayoutParams.MATCH_PARENT
      )
    )
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    TsmaxSshManagerBridge.registerViewListener(this)
    attachSessionById(attachedSessionId)
  }

  override fun onDetachedFromWindow() {
    TsmaxSshManagerBridge.unregisterViewListener(this)
    super.onDetachedFromWindow()
  }

  fun setSessionId(sessionId: String?) {
    val targetSession = TsmaxSshManagerBridge.getTerminalSession(sessionId)
    if (attachedSessionId == sessionId && terminalView.currentSession === targetSession) {
      return
    }
    attachedSessionId = sessionId
    attachSessionById(sessionId)
  }

  fun setFontSize(fontSize: Double) {
    val clamped = fontSize.toFloat().coerceIn(8f, 32f)
    if (clamped != currentFontSizeSp) {
      currentFontSizeSp = clamped
      applyFontSize(clamped)
      syncTerminalSize()
    }
  }

  fun setCtrlActive(active: Boolean) {
    ctrlActiveState = active
  }

  fun setAltActive(active: Boolean) {
    altActiveState = active
  }

  fun updateModifiersFromModule(sessionId: String, ctrl: Boolean, alt: Boolean) {
    if (attachedSessionId == sessionId) {
      ctrlActiveState = ctrl
      altActiveState = alt
    }
  }

  private fun applyFontSize(sp: Float) {
    val px = TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_SP,
      sp,
      resources.displayMetrics
    ).toInt().coerceAtLeast(12)
    terminalView.setTextSize(px)
  }

  private fun attachSessionById(sessionId: String?) {
    val session = TsmaxSshManagerBridge.getTerminalSession(sessionId)
    if (session == null) {
      if (terminalView.currentSession != null) {
        terminalView.attachSession(null)
        terminalView.invalidate()
      }
      return
    }
    if (terminalView.currentSession !== session) {
      terminalView.attachSession(session)
      terminalView.onScreenUpdated()
      post { syncTerminalSize() }
    }
  }

  private fun syncTerminalSize() {
    val sessionId = attachedSessionId ?: return
    val emulator = terminalView.currentSession?.emulator ?: return
    val cols = emulator.mColumns
    val rows = emulator.mRows
    if (cols > 0 && rows > 0) {
      TsmaxSshManagerBridge.notifyViewResized(sessionId, cols, rows)
    }
  }

  override fun onScreenUpdated(sessionId: String) {
    if (attachedSessionId == sessionId) {
      terminalView.onScreenUpdated()
    }
  }

  override fun onBell(sessionId: String) {
    if (attachedSessionId == sessionId) {
      onTerminalBell(Unit)
    }
  }

  override fun onTitleChanged(sessionId: String, title: String) {
    if (attachedSessionId == sessionId) {
      onTerminalTitleChanged(mapOf("title" to title))
    }
  }
}
