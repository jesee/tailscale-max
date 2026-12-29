package expo.modules.tsmaxcore

import android.content.Context
import android.view.KeyEvent
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxRdpBridgeAndViewTest {

  @Test
  fun keyMapAndRgbaToArgbWorkCorrectly() {
    assertEquals(RdpScancode(0x1C, false), RdpKeyMap.fromAndroidKeyCode(KeyEvent.KEYCODE_ENTER))
    assertEquals(RdpScancode(0x48, true), RdpKeyMap.fromAndroidKeyCode(KeyEvent.KEYCODE_DPAD_UP))
    assertEquals(RdpScancode(0x5B, true), RdpKeyMap.fromName("super"))
    assertTrue(RdpKeyMap.isNonPrintableAndroidKey(KeyEvent.KEYCODE_ESCAPE))
    assertFalse(RdpKeyMap.isNonPrintableAndroidKey(KeyEvent.KEYCODE_A))

    val rgba = byteArrayOf(
      0x11, 0x22, 0x33, 0x00,
      0xFF.toByte(), 0x80.toByte(), 0x00, 0xAA.toByte()
    )
    val dst = IntArray(2)
    RdpKeyMap.rgbaBytesToArgbInts(rgba, dst, 2)
    assertEquals(0xFF112233.toInt(), dst[0])
    assertEquals(0xFFFF8000.toInt(), dst[1])
  }

  @Test
  fun viewportTransformFitZoomPanAndCoordinateMapping() {
    val vp = RdpViewportTransform()
    vp.updateDimensions(1000f, 1000f, 1000, 500)
    assertEquals(1f, vp.baseScale(), 0.001f)
    val rect = vp.computeDrawRect()
    assertEquals(0f, rect.left, 0.1f)
    assertEquals(250f, rect.top, 0.1f)
    assertEquals(1000f, rect.right, 0.1f)
    assertEquals(750f, rect.bottom, 0.1f)

    assertEquals(500 to 250, vp.screenToDesktop(500f, 500f))
    assertEquals(0 to 0, vp.screenToDesktop(-100f, 0f))
    assertEquals(999 to 499, vp.screenToDesktop(1500f, 1200f))

    vp.setZoomAndPan(2f, 5000f, -5000f)
    assertEquals(2f, vp.zoomScale, 0.001f)
    // Scaled size is 2000x1000 on 1000x1000 view -> maxPanX=500, maxPanY=0.
    assertEquals(500f, vp.panX, 0.1f)
    assertEquals(0f, vp.panY, 0.1f)

    vp.resetZoom()
    assertEquals(1f, vp.zoomScale, 0.001f)
    assertEquals(0f, vp.panX, 0.001f)
    assertEquals(0f, vp.panY, 0.001f)
  }

  @Test
  fun secureStoreIsolatesRdpProfilePasswords() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val prefs = context.getSharedPreferences("rdp_test_main", Context.MODE_PRIVATE)
    val profilesPrefs = context.getSharedPreferences("rdp_test_profiles", Context.MODE_PRIVATE)
    prefs.edit().clear().commit()
    profilesPrefs.edit().clear().commit()

    val identityCipher = object : CipherEngine {
      override fun encrypt(plaintext: ByteArray): ByteArray = plaintext.copyOf()
      override fun decrypt(ciphertext: ByteArray): ByteArray = ciphertext.copyOf()
    }
    val store = TsmaxSecureStore(prefs, profilesPrefs, identityCipher)

    val profile = JSONObject()
      .put("id", "rdp-prof-1")
      .put("name", "GNOME Box")
      .put("host", "100.64.0.7")
      .put("port", 3389)
      .put("username", "baby")
      .put("width", 1280)
      .put("height", 720)
      .put("hasSavedPassword", true)

    val savedJson = store.saveRdpProfile(profile.toString(), "super-secret-pw")
    val arr = JSONArray(savedJson)
    assertEquals(1, arr.length())
    assertTrue(arr.getJSONObject(0).getBoolean("hasSavedPassword"))
    assertFalse(savedJson.contains("super-secret-pw"))
    assertEquals("super-secret-pw", store.loadRdpProfileSecret("rdp-prof-1"))

    val deletedJson = store.deleteRdpProfile("rdp-prof-1")
    assertEquals(0, JSONArray(deletedJson).length())
    assertEquals("", store.loadRdpProfileSecret("rdp-prof-1"))
  }

  @Test
  fun frameBufferAppliesDirtyRectAndResizes() {
    val buf = TsmaxRdpBridge.RdpFrameBuffer()
    val red = byteArrayOf(
      0xFF.toByte(), 0x00, 0x00, 0xFF.toByte(),
      0xFF.toByte(), 0x00, 0x00, 0xFF.toByte()
    )
    assertTrue(buf.applyDirtyRect(4, 4, 1, 1, 2, 1, red))
    assertEquals(4 to 4, buf.getSize())

    var sampledColor = 0
    buf.withBitmapLocked { bmp, w, h ->
      assertEquals(4, w)
      assertEquals(4, h)
      sampledColor = bmp.getPixel(1, 1)
    }
    assertEquals(0xFFFF0000.toInt(), sampledColor)

    // Out-of-bounds dirty rect is rejected safely.
    assertFalse(buf.applyDirtyRect(4, 4, 3, 0, 2, 1, red))

    // Resize allocates fresh bitmap.
    assertTrue(buf.applyDirtyRect(8, 6, 0, 0, 2, 1, red))
    assertEquals(8 to 6, buf.getSize())

    buf.recycle()
    var invokedAfterRecycle = false
    buf.withBitmapLocked { _, _, _ -> invokedAfterRecycle = true }
    assertFalse(invokedAfterRecycle)
    assertNotNull(buf.getSize())
  }
}
