package expo.modules.tsmaxcore

import android.app.Application
import android.os.Looper
import android.view.KeyEvent
import androidx.test.core.app.ApplicationProvider
import com.termux.terminal.SshTerminalBridge
import com.termux.terminal.TerminalSession
import com.termux.terminal.TerminalSessionClient
import expo.modules.kotlin.AppContext
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.Mockito
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.lang.ref.WeakReference
import java.util.concurrent.CopyOnWriteArraySet

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxTerminalViewTest {

  private fun noopSessionClient(): TerminalSessionClient = object : TerminalSessionClient {
    override fun onTextChanged(changedSession: TerminalSession) {}
    override fun onTitleChanged(changedSession: TerminalSession) {}
    override fun onSessionFinished(finishedSession: TerminalSession) {}
    override fun onCopyTextToClipboard(session: TerminalSession, text: String?) {}
    override fun onPasteTextFromClipboard(session: TerminalSession?) {}
    override fun onBell(session: TerminalSession) {}
    override fun onColorsChanged(session: TerminalSession) {}
    override fun onTerminalCursorStateChange(state: Boolean) {}
    override fun getTerminalCursorStyle(): Int? = 0
    override fun logError(tag: String?, message: String?) {}
    override fun logWarn(tag: String?, message: String?) {}
    override fun logInfo(tag: String?, message: String?) {}
    override fun logDebug(tag: String?, message: String?) {}
    override fun logVerbose(tag: String?, message: String?) {}
    override fun logStackTraceWithMessage(tag: String?, message: String?, e: Exception?) {}
    override fun logStackTrace(tag: String?, e: Exception?) {}
  }

  @After
  fun tearDown() {
    TsmaxSshManagerBridge.clearSessionRecordsForTest()
  }

  @Test
  fun detachesStaleSessionWhenSessionIdClearedOrSessionClosed() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val appContext = Mockito.mock(AppContext::class.java)
    val view = TsmaxTerminalView(context, appContext)

    val handle = SshTerminalBridge.createSession("sid-1", 80, 24, 500, noopSessionClient()) { _, _ -> }
    TsmaxSshManagerBridge.registerSessionRecordForTest("sid-1", handle, 80, 24)

    view.setSessionId("sid-1")
    assertSame(handle.session, view.terminalView.currentSession)

    // Clearing sessionId detaches stale session cleanly.
    view.setSessionId(null)
    assertNull(view.terminalView.currentSession)

    // Re-attaching a closed session also keeps currentSession detached.
    handle.close(0)
    assertNull(TsmaxSshManagerBridge.getTerminalSession("sid-1"))
    view.setSessionId("sid-1")
    assertNull(view.terminalView.currentSession)
  }

  @Test
  fun stickyModifiersResetAndNotifyOnCodePointAndNonModifierKeyDown() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val appContext = Mockito.mock(AppContext::class.java)
    val view = TsmaxTerminalView(context, appContext)

    var consumedCount = 0
    view.modifiersConsumedTestHook = { consumedCount++ }

    view.setCtrlActive(true)
    view.setAltActive(true)
    assertTrue(view.viewClient.readControlKey())
    assertTrue(view.viewClient.readAltKey())

    // Bare modifier press must NOT consume sticky state.
    view.viewClient.onKeyDown(KeyEvent.KEYCODE_CTRL_LEFT, null, null)
    Shadows.shadowOf(Looper.getMainLooper()).idle()
    assertTrue(view.ctrlActiveState)
    assertTrue(view.altActiveState)
    assertEquals(0, consumedCount)

    // Special non-modifier hardware/IME key consumes sticky state after key handling.
    view.viewClient.onKeyDown(KeyEvent.KEYCODE_TAB, null, null)
    Shadows.shadowOf(Looper.getMainLooper()).idle()
    assertFalse(view.ctrlActiveState)
    assertFalse(view.altActiveState)
    assertEquals(1, consumedCount)

    // CodePoint IME path also consumes sticky state.
    view.setCtrlActive(true)
    view.viewClient.onCodePoint('c'.code, true, null)
    assertFalse(view.ctrlActiveState)
    assertEquals(2, consumedCount)
    assertNotNull(view.terminalView)
  }

  @Test
  fun activeTerminalViewSetPrunesClearedRefsAndHandlesDestroyWithoutUnsupportedOperation() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val appContext = Mockito.mock(AppContext::class.java)
    val view1 = TsmaxTerminalView(context, appContext)
    val view2 = TsmaxTerminalView(context, appContext)
    val view3 = TsmaxTerminalView(context, appContext)

    val views = CopyOnWriteArraySet<WeakReference<TsmaxTerminalView>>()
    TsmaxCoreModule.registerTerminalViewRef(views, view1)
    TsmaxCoreModule.registerTerminalViewRef(views, view2)
    // Duplicate registration does not add a second reference.
    TsmaxCoreModule.registerTerminalViewRef(views, view2)
    assertEquals(2, views.size)

    // Simulate a GC'd WeakReference alongside live views.
    val clearedRef = WeakReference(view3)
    clearedRef.clear()
    views.add(clearedRef)
    assertEquals(3, views.size)

    // Pruning cleared WeakReferences in CopyOnWriteArraySet must not throw UnsupportedOperationException.
    TsmaxCoreModule.pruneClearedTerminalViewRefs(views)
    assertEquals(2, views.size)

    // OnViewDestroys removes the destroyed view and any cleared refs cleanly.
    val clearedRef2 = WeakReference(view3)
    clearedRef2.clear()
    views.add(clearedRef2)
    TsmaxCoreModule.unregisterTerminalViewRef(views, view1)
    assertEquals(1, views.size)
    assertSame(view2, views.first().get())
  }
}
