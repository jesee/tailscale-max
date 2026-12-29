package expo.modules.tsmaxcore

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.min

/**
 * Pure viewport transform helper computing fit-center scaling, zoom clamping,
 * pan clamping, and screen-to-desktop coordinate mapping.
 */
class RdpViewportTransform {
  var viewWidth: Float = 0f
    private set
  var viewHeight: Float = 0f
    private set
  var desktopWidth: Int = 0
    private set
  var desktopHeight: Int = 0
    private set
  var zoomScale: Float = 1f
    private set
  var panX: Float = 0f
    private set
  var panY: Float = 0f
    private set

  fun updateDimensions(viewW: Float, viewH: Float, desktopW: Int, desktopH: Int) {
    viewWidth = viewW.coerceAtLeast(0f)
    viewHeight = viewH.coerceAtLeast(0f)
    desktopWidth = desktopW.coerceAtLeast(0)
    desktopHeight = desktopH.coerceAtLeast(0)
    clampPan()
  }

  fun baseScale(): Float {
    if (viewWidth <= 0f || viewHeight <= 0f || desktopWidth <= 0 || desktopHeight <= 0) {
      return 1f
    }
    return min(viewWidth / desktopWidth.toFloat(), viewHeight / desktopHeight.toFloat())
  }

  fun effectiveScale(): Float = baseScale() * zoomScale

  fun setZoomAndPan(newZoom: Float, newPanX: Float, newPanY: Float) {
    zoomScale = newZoom.coerceIn(MIN_ZOOM, MAX_ZOOM)
    panX = newPanX
    panY = newPanY
    clampPan()
  }

  fun panBy(dx: Float, dy: Float) {
    panX += dx
    panY += dy
    clampPan()
  }

  fun resetZoom() {
    zoomScale = 1f
    panX = 0f
    panY = 0f
  }

  private fun clampPan() {
    if (viewWidth <= 0f || viewHeight <= 0f || desktopWidth <= 0 || desktopHeight <= 0) {
      panX = 0f
      panY = 0f
      return
    }
    val scaledW = desktopWidth * effectiveScale()
    val scaledH = desktopHeight * effectiveScale()
    val maxPanX = ((scaledW - viewWidth) / 2f).coerceAtLeast(0f)
    val maxPanY = ((scaledH - viewHeight) / 2f).coerceAtLeast(0f)
    panX = panX.coerceIn(-maxPanX, maxPanX)
    panY = panY.coerceIn(-maxPanY, maxPanY)
  }

  fun computeDrawRect(out: RectF = RectF()): RectF {
    if (viewWidth <= 0f || viewHeight <= 0f || desktopWidth <= 0 || desktopHeight <= 0) {
      out.setEmpty()
      return out
    }
    val scale = effectiveScale()
    val scaledW = desktopWidth * scale
    val scaledH = desktopHeight * scale
    val left = (viewWidth - scaledW) / 2f + panX
    val top = (viewHeight - scaledH) / 2f + panY
    out.set(left, top, left + scaledW, top + scaledH)
    return out
  }

  fun screenToDesktop(sx: Float, sy: Float): Pair<Int, Int> {
    if (desktopWidth <= 0 || desktopHeight <= 0 || viewWidth <= 0f || viewHeight <= 0f) {
      return 0 to 0
    }
    val rect = computeDrawRect()
    val scale = effectiveScale()
    if (scale <= 0f || rect.isEmpty) {
      return 0 to 0
    }
    val dx = ((sx - rect.left) / scale).toInt().coerceIn(0, desktopWidth - 1)
    val dy = ((sy - rect.top) / scale).toInt().coerceIn(0, desktopHeight - 1)
    return dx to dy
  }

  fun desktopToScreen(dx: Float, dy: Float): Pair<Float, Float> {
    val rect = computeDrawRect()
    val scale = effectiveScale()
    return (rect.left + dx * scale) to (rect.top + dy * scale)
  }

  companion object {
    const val MIN_ZOOM = 1f
    const val MAX_ZOOM = 4f
  }
}

class TsmaxRdpView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext), RdpViewListener {

  override val shouldUseAndroidLayout: Boolean = true

  private val onDesktopResolutionChanged by EventDispatcher<Map<String, Any?>>()

  private val canvasView = RdpCanvasView(context)
  private var attachedSessionId: String? = null
  private var inputMode: String = MODE_TRACKPAD
  private var lastKeyboardToken: Int = 0
  private var lastResetZoomToken: Int = 0
  private var lastReportedWidth: Int = 0
  private var lastReportedHeight: Int = 0

  init {
    setBackgroundColor(Color.BLACK)
    addView(
      canvasView,
      FrameLayout.LayoutParams(
        LayoutParams.MATCH_PARENT,
        LayoutParams.MATCH_PARENT
      )
    )
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    TsmaxRdpBridge.registerViewListener(this)
    canvasView.invalidate()
  }

  override fun onDetachedFromWindow() {
    TsmaxRdpBridge.unregisterViewListener(this)
    super.onDetachedFromWindow()
  }

  fun setSessionId(sessionId: String?) {
    if (attachedSessionId != sessionId) {
      attachedSessionId = sessionId
      lastReportedWidth = 0
      lastReportedHeight = 0
      canvasView.onSessionChanged(sessionId)
    }
  }

  fun setInputMode(mode: String?) {
    inputMode = if (mode == MODE_TOUCH) MODE_TOUCH else MODE_TRACKPAD
    canvasView.invalidate()
  }

  fun setKeyboardRequestToken(token: Int) {
    if (token > 0 && token != lastKeyboardToken) {
      lastKeyboardToken = token
      canvasView.post {
        canvasView.requestFocus()
        val imm = context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.showSoftInput(canvasView, InputMethodManager.SHOW_IMPLICIT)
      }
    }
  }

  fun setResetZoomToken(token: Int) {
    if (token > 0 && token != lastResetZoomToken) {
      lastResetZoomToken = token
      canvasView.resetViewport()
    }
  }

  override fun onFrameUpdated(sessionId: String, desktopWidth: Int, desktopHeight: Int) {
    if (attachedSessionId != sessionId) {
      return
    }
    if (desktopWidth != lastReportedWidth || desktopHeight != lastReportedHeight) {
      lastReportedWidth = desktopWidth
      lastReportedHeight = desktopHeight
      onDesktopResolutionChanged(mapOf("width" to desktopWidth, "height" to desktopHeight))
    }
    canvasView.invalidate()
  }

  private inner class RdpCanvasView(context: Context) : View(context) {
    private val transform = RdpViewportTransform()
    private val drawRect = RectF()
    private val bitmapPaint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val cursorFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(220, 255, 255, 255)
      style = Paint.Style.FILL
    }
    private val cursorStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(230, 15, 23, 42)
      style = Paint.Style.STROKE
      strokeWidth = 3f
    }
    private val mainHandler = Handler(Looper.getMainLooper())

    private var cursorX: Float = 0f
    private var cursorY: Float = 0f
    private var cursorInitialized: Boolean = false

    private var activeDraggingLeft: Boolean = false
    private var twoFingerActive: Boolean = false
    private var twoFingerMoved: Boolean = false
    private var twoFingerLastY: Float = 0f
    private var twoFingerDownTime: Long = 0L
    private var lastTouchX: Float = 0f
    private var lastTouchY: Float = 0f
    private var singleTouchDragging: Boolean = false
    private var touchMovedPastSlop: Boolean = false
    private var lastDoubleTapTime: Long = 0L

    private val scaleDetector = ScaleGestureDetector(
      context,
      object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
        override fun onScale(detector: ScaleGestureDetector): Boolean {
          val nextZoom = transform.zoomScale * detector.scaleFactor
          transform.setZoomAndPan(nextZoom, transform.panX, transform.panY)
          invalidate()
          return true
        }
      }
    )

    private val gestureDetector = GestureDetector(
      context,
      object : GestureDetector.SimpleOnGestureListener() {
        override fun onDown(e: MotionEvent): Boolean = true

        override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
          val sid = attachedSessionId ?: return true
          if (inputMode == MODE_TOUCH) {
            val (dx, dy) = transform.screenToDesktop(e.x, e.y)
            cursorX = dx.toFloat()
            cursorY = dy.toFloat()
            cursorInitialized = true
            TsmaxRdpBridge.sendMouseMove(sid, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 0, true, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 0, false, dx, dy)
          } else {
            val dx = cursorX.toInt()
            val dy = cursorY.toInt()
            TsmaxRdpBridge.sendMouseButton(sid, 0, true, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 0, false, dx, dy)
          }
          invalidate()
          return true
        }

        override fun onDoubleTap(e: MotionEvent): Boolean {
          val sid = attachedSessionId ?: return true
          lastDoubleTapTime = System.currentTimeMillis()
          val (dx, dy) = if (inputMode == MODE_TOUCH) {
            transform.screenToDesktop(e.x, e.y).also {
              cursorX = it.first.toFloat()
              cursorY = it.second.toFloat()
              cursorInitialized = true
            }
          } else {
            cursorX.toInt() to cursorY.toInt()
          }
          TsmaxRdpBridge.sendMouseMove(sid, dx, dy)
          TsmaxRdpBridge.sendMouseButton(sid, 0, true, dx, dy)
          TsmaxRdpBridge.sendMouseButton(sid, 0, false, dx, dy)
          TsmaxRdpBridge.sendMouseButton(sid, 0, true, dx, dy)
          TsmaxRdpBridge.sendMouseButton(sid, 0, false, dx, dy)
          invalidate()
          return true
        }

        override fun onLongPress(e: MotionEvent) {
          val sid = attachedSessionId ?: return
          if (twoFingerActive || touchMovedPastSlop) return
          if (inputMode == MODE_TOUCH) {
            val (dx, dy) = transform.screenToDesktop(e.x, e.y)
            cursorX = dx.toFloat()
            cursorY = dy.toFloat()
            cursorInitialized = true
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            TsmaxRdpBridge.sendMouseMove(sid, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 1, true, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 1, false, dx, dy)
            invalidate()
          } else if (System.currentTimeMillis() - lastDoubleTapTime < 450L) {
            activeDraggingLeft = true
            performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            TsmaxRdpBridge.sendMouseButton(sid, 0, true, cursorX.toInt(), cursorY.toInt())
          }
        }
      }
    )

    init {
      isFocusable = true
      isFocusableInTouchMode = true
      setBackgroundColor(Color.BLACK)
    }

    fun onSessionChanged(sessionId: String?) {
      cursorInitialized = false
      transform.resetZoom()
      if (sessionId != null) {
        TsmaxRdpBridge.getFrameBuffer(sessionId)?.getSize()?.let { (w, h) ->
          if (w > 0 && h > 0) {
            cursorX = w / 2f
            cursorY = h / 2f
            cursorInitialized = true
          }
        }
      }
      invalidate()
    }

    fun resetViewport() {
      transform.resetZoom()
      invalidate()
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      canvas.drawColor(Color.BLACK)
      val buf = TsmaxRdpBridge.getFrameBuffer(attachedSessionId) ?: return
      buf.withBitmapLocked { bmp, deskW, deskH ->
        transform.updateDimensions(width.toFloat(), height.toFloat(), deskW, deskH)
        if (!cursorInitialized) {
          cursorX = deskW / 2f
          cursorY = deskH / 2f
          cursorInitialized = true
        } else {
          cursorX = cursorX.coerceIn(0f, (deskW - 1).toFloat())
          cursorY = cursorY.coerceIn(0f, (deskH - 1).toFloat())
        }
        transform.computeDrawRect(drawRect)
        canvas.drawBitmap(bmp, null, drawRect, bitmapPaint)

        if (inputMode == MODE_TRACKPAD) {
          val (sx, sy) = transform.desktopToScreen(cursorX, cursorY)
          canvas.drawCircle(sx, sy, 8f, cursorFillPaint)
          canvas.drawCircle(sx, sy, 8f, cursorStrokePaint)
        }
      }
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
      scaleDetector.onTouchEvent(event)
      if (event.pointerCount <= 1 && !twoFingerActive) {
        gestureDetector.onTouchEvent(event)
      }

      val sid = attachedSessionId ?: return true

      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          requestFocus()
          lastTouchX = event.x
          lastTouchY = event.y
          touchMovedPastSlop = false
          singleTouchDragging = false
          twoFingerActive = false
          twoFingerMoved = false
        }

        MotionEvent.ACTION_POINTER_DOWN -> {
          if (event.pointerCount == 2) {
            twoFingerActive = true
            twoFingerMoved = false
            twoFingerDownTime = System.currentTimeMillis()
            twoFingerLastY = (event.getY(0) + event.getY(1)) / 2f
          }
        }

        MotionEvent.ACTION_MOVE -> {
          if (event.pointerCount >= 2 && twoFingerActive) {
            val avgY = (event.getY(0) + event.getY(1)) / 2f
            val dy = avgY - twoFingerLastY
            if (abs(dy) > 6f && !scaleDetector.isInProgress) {
              twoFingerMoved = true
              val wheelDelta = (dy * 1.8f).toInt().coerceIn(-120, 120)
              if (wheelDelta != 0) {
                TsmaxRdpBridge.sendMouseWheel(sid, cursorX.toInt(), cursorY.toInt(), wheelDelta)
                twoFingerLastY = avgY
              }
            }
          } else if (event.pointerCount == 1 && !twoFingerActive) {
            val dx = event.x - lastTouchX
            val dy = event.y - lastTouchY
            if (abs(dx) > 2f || abs(dy) > 2f) {
              touchMovedPastSlop = true
              if (inputMode == MODE_TRACKPAD) {
                val scale = transform.effectiveScale().coerceAtLeast(0.1f)
                val deskW = transform.desktopWidth.coerceAtLeast(1)
                val deskH = transform.desktopHeight.coerceAtLeast(1)
                cursorX = (cursorX + dx / scale * TRACKPAD_SENSITIVITY).coerceIn(0f, (deskW - 1).toFloat())
                cursorY = (cursorY + dy / scale * TRACKPAD_SENSITIVITY).coerceIn(0f, (deskH - 1).toFloat())
                TsmaxRdpBridge.sendMouseMove(sid, cursorX.toInt(), cursorY.toInt())
                invalidate()
              } else {
                if (transform.zoomScale > 1.05f) {
                  transform.panBy(dx, dy)
                  invalidate()
                } else {
                  val (deskX, deskY) = transform.screenToDesktop(event.x, event.y)
                  if (!singleTouchDragging) {
                    singleTouchDragging = true
                    TsmaxRdpBridge.sendMouseButton(sid, 0, true, deskX, deskY)
                  }
                  cursorX = deskX.toFloat()
                  cursorY = deskY.toFloat()
                  TsmaxRdpBridge.sendMouseMove(sid, deskX, deskY)
                }
              }
              lastTouchX = event.x
              lastTouchY = event.y
            }
          }
        }

        MotionEvent.ACTION_POINTER_UP -> {
          if (twoFingerActive && !twoFingerMoved &&
            !scaleDetector.isInProgress &&
            System.currentTimeMillis() - twoFingerDownTime < 350L
          ) {
            val dx = cursorX.toInt()
            val dy = cursorY.toInt()
            TsmaxRdpBridge.sendMouseButton(sid, 1, true, dx, dy)
            TsmaxRdpBridge.sendMouseButton(sid, 1, false, dx, dy)
          }
        }

        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          if (activeDraggingLeft) {
            activeDraggingLeft = false
            TsmaxRdpBridge.sendMouseButton(sid, 0, false, cursorX.toInt(), cursorY.toInt())
          }
          if (singleTouchDragging) {
            singleTouchDragging = false
            TsmaxRdpBridge.sendMouseButton(sid, 0, false, cursorX.toInt(), cursorY.toInt())
          }
          twoFingerActive = false
          twoFingerMoved = false
        }
      }
      return true
    }

    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection {
      outAttrs.inputType = EditorInfo.TYPE_CLASS_TEXT or EditorInfo.TYPE_TEXT_FLAG_NO_SUGGESTIONS
      outAttrs.imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_ACTION_NONE
      return object : BaseInputConnection(this, false) {
        override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean {
          val sid = attachedSessionId ?: return false
          val str = text?.toString().orEmpty()
          if (str.isNotEmpty()) {
            TsmaxRdpBridge.sendUnicodeText(sid, str)
          }
          return true
        }

        override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean {
          val sid = attachedSessionId ?: return false
          val count = beforeLength.coerceIn(0, 16)
          repeat(count) {
            TsmaxRdpBridge.sendKeyScancode(sid, RdpKeyMap.SC_BACKSPACE.code, true, false)
            TsmaxRdpBridge.sendKeyScancode(sid, RdpKeyMap.SC_BACKSPACE.code, false, false)
          }
          return true
        }
      }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
      val sid = attachedSessionId ?: return super.onKeyDown(keyCode, event)
      if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
        return super.onKeyDown(keyCode, event)
      }
      val hasModifier = event.isCtrlPressed || event.isAltPressed || event.isMetaPressed
      if (!RdpKeyMap.isNonPrintableAndroidKey(keyCode) && !hasModifier) {
        val unicode = event.unicodeChar
        if (unicode > 0) {
          TsmaxRdpBridge.sendUnicodeText(sid, String(Character.toChars(unicode)))
          return true
        }
      }
      val sc = RdpKeyMap.fromAndroidKeyCode(keyCode)
      if (sc != null) {
        TsmaxRdpBridge.sendKeyScancode(sid, sc.code, true, sc.extended)
        return true
      }
      return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
      val sid = attachedSessionId ?: return super.onKeyUp(keyCode, event)
      if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
        return super.onKeyUp(keyCode, event)
      }
      val hasModifier = event.isCtrlPressed || event.isAltPressed || event.isMetaPressed
      if (!RdpKeyMap.isNonPrintableAndroidKey(keyCode) && !hasModifier && event.unicodeChar > 0) {
        return true
      }
      val sc = RdpKeyMap.fromAndroidKeyCode(keyCode)
      if (sc != null) {
        TsmaxRdpBridge.sendKeyScancode(sid, sc.code, false, sc.extended)
        return true
      }
      return super.onKeyUp(keyCode, event)
    }
  }

  companion object {
    const val MODE_TRACKPAD = "trackpad"
    const val MODE_TOUCH = "touch"
    private const val TRACKPAD_SENSITIVITY = 1.35f
  }
}
