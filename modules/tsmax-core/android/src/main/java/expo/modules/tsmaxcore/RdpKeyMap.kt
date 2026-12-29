package expo.modules.tsmaxcore

import android.view.KeyEvent

data class RdpScancode(
  val code: Int,
  val extended: Boolean = false
)

object RdpKeyMap {
  // PC/XT Set 1 scancodes commonly used by RDP clients and quick-key bars.
  val SC_ESC = RdpScancode(0x01)
  val SC_BACKSPACE = RdpScancode(0x0E)
  val SC_TAB = RdpScancode(0x0F)
  val SC_ENTER = RdpScancode(0x1C)
  val SC_CTRL_LEFT = RdpScancode(0x1D)
  val SC_CTRL_RIGHT = RdpScancode(0x1D, extended = true)
  val SC_SHIFT_LEFT = RdpScancode(0x2A)
  val SC_SHIFT_RIGHT = RdpScancode(0x36)
  val SC_ALT_LEFT = RdpScancode(0x38)
  val SC_ALT_RIGHT = RdpScancode(0x38, extended = true)
  val SC_SPACE = RdpScancode(0x39)
  val SC_SUPER_LEFT = RdpScancode(0x5B, extended = true)
  val SC_HOME = RdpScancode(0x47, extended = true)
  val SC_UP = RdpScancode(0x48, extended = true)
  val SC_PAGE_UP = RdpScancode(0x49, extended = true)
  val SC_LEFT = RdpScancode(0x4B, extended = true)
  val SC_RIGHT = RdpScancode(0x4D, extended = true)
  val SC_END = RdpScancode(0x4F, extended = true)
  val SC_DOWN = RdpScancode(0x50, extended = true)
  val SC_PAGE_DOWN = RdpScancode(0x51, extended = true)
  val SC_INSERT = RdpScancode(0x52, extended = true)
  val SC_DELETE = RdpScancode(0x53, extended = true)

  private val androidKeyMap: Map<Int, RdpScancode> = mapOf(
    KeyEvent.KEYCODE_ESCAPE to SC_ESC,
    KeyEvent.KEYCODE_DEL to SC_BACKSPACE,
    KeyEvent.KEYCODE_TAB to SC_TAB,
    KeyEvent.KEYCODE_ENTER to SC_ENTER,
    KeyEvent.KEYCODE_NUMPAD_ENTER to RdpScancode(0x1C, extended = true),
    KeyEvent.KEYCODE_SPACE to SC_SPACE,
    KeyEvent.KEYCODE_CTRL_LEFT to SC_CTRL_LEFT,
    KeyEvent.KEYCODE_CTRL_RIGHT to SC_CTRL_RIGHT,
    KeyEvent.KEYCODE_ALT_LEFT to SC_ALT_LEFT,
    KeyEvent.KEYCODE_ALT_RIGHT to SC_ALT_RIGHT,
    KeyEvent.KEYCODE_SHIFT_LEFT to SC_SHIFT_LEFT,
    KeyEvent.KEYCODE_SHIFT_RIGHT to SC_SHIFT_RIGHT,
    KeyEvent.KEYCODE_META_LEFT to SC_SUPER_LEFT,
    KeyEvent.KEYCODE_META_RIGHT to RdpScancode(0x5C, extended = true),
    KeyEvent.KEYCODE_CAPS_LOCK to RdpScancode(0x3A),
    KeyEvent.KEYCODE_DPAD_UP to SC_UP,
    KeyEvent.KEYCODE_DPAD_DOWN to SC_DOWN,
    KeyEvent.KEYCODE_DPAD_LEFT to SC_LEFT,
    KeyEvent.KEYCODE_DPAD_RIGHT to SC_RIGHT,
    KeyEvent.KEYCODE_INSERT to SC_INSERT,
    KeyEvent.KEYCODE_FORWARD_DEL to SC_DELETE,
    KeyEvent.KEYCODE_MOVE_HOME to SC_HOME,
    KeyEvent.KEYCODE_MOVE_END to SC_END,
    KeyEvent.KEYCODE_PAGE_UP to SC_PAGE_UP,
    KeyEvent.KEYCODE_PAGE_DOWN to SC_PAGE_DOWN,
    KeyEvent.KEYCODE_SYSRQ to RdpScancode(0x37, extended = true),

    KeyEvent.KEYCODE_F1 to RdpScancode(0x3B),
    KeyEvent.KEYCODE_F2 to RdpScancode(0x3C),
    KeyEvent.KEYCODE_F3 to RdpScancode(0x3D),
    KeyEvent.KEYCODE_F4 to RdpScancode(0x3E),
    KeyEvent.KEYCODE_F5 to RdpScancode(0x3F),
    KeyEvent.KEYCODE_F6 to RdpScancode(0x40),
    KeyEvent.KEYCODE_F7 to RdpScancode(0x41),
    KeyEvent.KEYCODE_F8 to RdpScancode(0x42),
    KeyEvent.KEYCODE_F9 to RdpScancode(0x43),
    KeyEvent.KEYCODE_F10 to RdpScancode(0x44),
    KeyEvent.KEYCODE_F11 to RdpScancode(0x57),
    KeyEvent.KEYCODE_F12 to RdpScancode(0x58),

    KeyEvent.KEYCODE_1 to RdpScancode(0x02),
    KeyEvent.KEYCODE_2 to RdpScancode(0x03),
    KeyEvent.KEYCODE_3 to RdpScancode(0x04),
    KeyEvent.KEYCODE_4 to RdpScancode(0x05),
    KeyEvent.KEYCODE_5 to RdpScancode(0x06),
    KeyEvent.KEYCODE_6 to RdpScancode(0x07),
    KeyEvent.KEYCODE_7 to RdpScancode(0x08),
    KeyEvent.KEYCODE_8 to RdpScancode(0x09),
    KeyEvent.KEYCODE_9 to RdpScancode(0x0A),
    KeyEvent.KEYCODE_0 to RdpScancode(0x0B),
    KeyEvent.KEYCODE_MINUS to RdpScancode(0x0C),
    KeyEvent.KEYCODE_EQUALS to RdpScancode(0x0D),

    KeyEvent.KEYCODE_Q to RdpScancode(0x10),
    KeyEvent.KEYCODE_W to RdpScancode(0x11),
    KeyEvent.KEYCODE_E to RdpScancode(0x12),
    KeyEvent.KEYCODE_R to RdpScancode(0x13),
    KeyEvent.KEYCODE_T to RdpScancode(0x14),
    KeyEvent.KEYCODE_Y to RdpScancode(0x15),
    KeyEvent.KEYCODE_U to RdpScancode(0x16),
    KeyEvent.KEYCODE_I to RdpScancode(0x17),
    KeyEvent.KEYCODE_O to RdpScancode(0x18),
    KeyEvent.KEYCODE_P to RdpScancode(0x19),
    KeyEvent.KEYCODE_LEFT_BRACKET to RdpScancode(0x1A),
    KeyEvent.KEYCODE_RIGHT_BRACKET to RdpScancode(0x1B),

    KeyEvent.KEYCODE_A to RdpScancode(0x1E),
    KeyEvent.KEYCODE_S to RdpScancode(0x1F),
    KeyEvent.KEYCODE_D to RdpScancode(0x20),
    KeyEvent.KEYCODE_F to RdpScancode(0x21),
    KeyEvent.KEYCODE_G to RdpScancode(0x22),
    KeyEvent.KEYCODE_H to RdpScancode(0x23),
    KeyEvent.KEYCODE_J to RdpScancode(0x24),
    KeyEvent.KEYCODE_K to RdpScancode(0x25),
    KeyEvent.KEYCODE_L to RdpScancode(0x26),
    KeyEvent.KEYCODE_SEMICOLON to RdpScancode(0x27),
    KeyEvent.KEYCODE_APOSTROPHE to RdpScancode(0x28),
    KeyEvent.KEYCODE_GRAVE to RdpScancode(0x29),
    KeyEvent.KEYCODE_BACKSLASH to RdpScancode(0x2B),

    KeyEvent.KEYCODE_Z to RdpScancode(0x2C),
    KeyEvent.KEYCODE_X to RdpScancode(0x2D),
    KeyEvent.KEYCODE_C to RdpScancode(0x2E),
    KeyEvent.KEYCODE_V to RdpScancode(0x2F),
    KeyEvent.KEYCODE_B to RdpScancode(0x30),
    KeyEvent.KEYCODE_N to RdpScancode(0x31),
    KeyEvent.KEYCODE_M to RdpScancode(0x32),
    KeyEvent.KEYCODE_COMMA to RdpScancode(0x33),
    KeyEvent.KEYCODE_PERIOD to RdpScancode(0x34),
    KeyEvent.KEYCODE_SLASH to RdpScancode(0x35)
  )

  private val namedKeyMap: Map<String, RdpScancode> = mapOf(
    "esc" to SC_ESC,
    "escape" to SC_ESC,
    "tab" to SC_TAB,
    "enter" to SC_ENTER,
    "backspace" to SC_BACKSPACE,
    "bksp" to SC_BACKSPACE,
    "space" to SC_SPACE,
    "ctrl" to SC_CTRL_LEFT,
    "alt" to SC_ALT_LEFT,
    "shift" to SC_SHIFT_LEFT,
    "super" to SC_SUPER_LEFT,
    "meta" to SC_SUPER_LEFT,
    "up" to SC_UP,
    "down" to SC_DOWN,
    "left" to SC_LEFT,
    "right" to SC_RIGHT,
    "home" to SC_HOME,
    "end" to SC_END,
    "pageup" to SC_PAGE_UP,
    "pagedown" to SC_PAGE_DOWN,
    "insert" to SC_INSERT,
    "delete" to SC_DELETE,
    "del" to SC_DELETE,
    "f1" to RdpScancode(0x3B),
    "f2" to RdpScancode(0x3C),
    "f3" to RdpScancode(0x3D),
    "f4" to RdpScancode(0x3E),
    "f5" to RdpScancode(0x3F),
    "f6" to RdpScancode(0x40),
    "f7" to RdpScancode(0x41),
    "f8" to RdpScancode(0x42),
    "f9" to RdpScancode(0x43),
    "f10" to RdpScancode(0x44),
    "f11" to RdpScancode(0x57),
    "f12" to RdpScancode(0x58),
    "a" to RdpScancode(0x1E),
    "c" to RdpScancode(0x2E),
    "l" to RdpScancode(0x26),
    "t" to RdpScancode(0x14),
    "v" to RdpScancode(0x2F),
    "w" to RdpScancode(0x11),
    "x" to RdpScancode(0x2D),
    "z" to RdpScancode(0x2C)
  )

  fun fromAndroidKeyCode(keyCode: Int): RdpScancode? = androidKeyMap[keyCode]

  fun fromName(name: String): RdpScancode? = namedKeyMap[name.trim().lowercase()]

  fun isNonPrintableAndroidKey(keyCode: Int): Boolean {
    return when (keyCode) {
      KeyEvent.KEYCODE_ESCAPE,
      KeyEvent.KEYCODE_DEL,
      KeyEvent.KEYCODE_FORWARD_DEL,
      KeyEvent.KEYCODE_TAB,
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER,
      KeyEvent.KEYCODE_DPAD_UP,
      KeyEvent.KEYCODE_DPAD_DOWN,
      KeyEvent.KEYCODE_DPAD_LEFT,
      KeyEvent.KEYCODE_DPAD_RIGHT,
      KeyEvent.KEYCODE_MOVE_HOME,
      KeyEvent.KEYCODE_MOVE_END,
      KeyEvent.KEYCODE_PAGE_UP,
      KeyEvent.KEYCODE_PAGE_DOWN,
      KeyEvent.KEYCODE_INSERT,
      KeyEvent.KEYCODE_CTRL_LEFT,
      KeyEvent.KEYCODE_CTRL_RIGHT,
      KeyEvent.KEYCODE_ALT_LEFT,
      KeyEvent.KEYCODE_ALT_RIGHT,
      KeyEvent.KEYCODE_SHIFT_LEFT,
      KeyEvent.KEYCODE_SHIFT_RIGHT,
      KeyEvent.KEYCODE_META_LEFT,
      KeyEvent.KEYCODE_META_RIGHT,
      KeyEvent.KEYCODE_CAPS_LOCK,
      KeyEvent.KEYCODE_F1,
      KeyEvent.KEYCODE_F2,
      KeyEvent.KEYCODE_F3,
      KeyEvent.KEYCODE_F4,
      KeyEvent.KEYCODE_F5,
      KeyEvent.KEYCODE_F6,
      KeyEvent.KEYCODE_F7,
      KeyEvent.KEYCODE_F8,
      KeyEvent.KEYCODE_F9,
      KeyEvent.KEYCODE_F10,
      KeyEvent.KEYCODE_F11,
      KeyEvent.KEYCODE_F12 -> true
      else -> false
    }
  }

  /**
   * Converts tightly packed RGBA8888 bytes into Android ARGB_8888 pixel ints.
   * Always sets alpha to 0xFF for opaque desktop rendering.
   */
  fun rgbaBytesToArgbInts(rgba: ByteArray, dst: IntArray, pixelCount: Int) {
    val count = minOf(pixelCount, rgba.size / 4, dst.size)
    var i = 0
    var off = 0
    while (i < count) {
      val r = rgba[off].toInt() and 0xFF
      val g = rgba[off + 1].toInt() and 0xFF
      val b = rgba[off + 2].toInt() and 0xFF
      dst[i] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
      i++
      off += 4
    }
  }
}
