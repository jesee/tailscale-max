package expo.modules.tsmaxcore

import android.os.Looper
import com.termux.terminal.SshTerminalBridge
import com.termux.terminal.TerminalSession
import com.termux.terminal.TerminalSessionClient
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SshTerminalBridgeTest {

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

  @Test
  fun createsSessionWithoutLocalPtyAndPumpsInputOutputAndClosesCleanly() {
    val received = ByteArrayOutputStream()
    val latch = CountDownLatch(1)

    val handle = SshTerminalBridge.createSession(
      "ssh-test-1",
      80,
      24,
      2000,
      noopSessionClient()
    ) { _, data ->
      synchronized(received) {
        received.write(data)
      }
      latch.countDown()
    }

    val session = handle.session
    assertNotNull(session.emulator)
    assertEquals(80, session.emulator.mColumns)
    assertEquals(24, session.emulator.mRows)
    assertEquals(-1, SshTerminalBridge.getTerminalFileDescriptor(session))

    SshTerminalBridge.writeInput(session, "ls -la\n".toByteArray(Charsets.UTF_8))
    assertTrue("Expected input pump to forward bytes", latch.await(3, TimeUnit.SECONDS))
    val pumped = synchronized(received) { received.toString(Charsets.UTF_8.name()) }
    assertEquals("ls -la\n", pumped)

    SshTerminalBridge.appendOutput(session, "hello-tsmax\r\n".toByteArray(Charsets.UTF_8))
    val screenText = session.emulator.screen.getTranscriptText()
    assertTrue(screenText.contains("hello-tsmax"))

    handle.close(0)
    assertTrue(handle.isClosed)
    assertEquals(-1, SshTerminalBridge.getTerminalFileDescriptor(session))
  }

  @Test
  fun translatesShortcutKeysAndControlAltModifiers() {
    assertArrayEquals(
      byteArrayOf(0x03),
      TsmaxSshManagerBridge.translateTerminalKey("c", ctrl = true, alt = false)
    )
    assertArrayEquals(
      byteArrayOf(0x1b, 'x'.code.toByte()),
      TsmaxSshManagerBridge.translateTerminalKey("x", ctrl = false, alt = true)
    )
    assertArrayEquals(
      byteArrayOf(0x1b),
      TsmaxSshManagerBridge.translateTerminalKey("ESC", ctrl = false, alt = false)
    )
    assertArrayEquals(
      byteArrayOf(0x09),
      TsmaxSshManagerBridge.translateTerminalKey("TAB", ctrl = false, alt = false)
    )
    assertArrayEquals(
      "|".toByteArray(Charsets.UTF_8),
      TsmaxSshManagerBridge.translateTerminalKey("|", ctrl = false, alt = false)
    )
    val up = TsmaxSshManagerBridge.translateTerminalKey("UP", ctrl = false, alt = false)
    assertEquals("\u001b[A", up.toString(Charsets.UTF_8))
  }

  @Test
  fun createsSessionFromNonLooperBackgroundThreadWithoutCrash() {
    val executor = Executors.newSingleThreadExecutor()
    val future = executor.submit<SshTerminalBridge.Handle> {
      // Must have NO Looper on this background worker thread (mirrors Dispatchers.IO in Gate 1).
      assertNull(Looper.myLooper())
      SshTerminalBridge.createSession(
        "ssh-bg-thread",
        90,
        30,
        1000,
        noopSessionClient()
      ) { _, _ -> }
    }

    try {
      val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
      while (!future.isDone && System.nanoTime() < deadline) {
        Shadows.shadowOf(Looper.getMainLooper()).idle()
        Thread.sleep(10)
      }
      assertTrue("createSession on background thread timed out", future.isDone)

      val handle = future.get()
      assertNotNull(handle.session.emulator)
      assertEquals(90, handle.session.emulator.mColumns)
      assertEquals(30, handle.session.emulator.mRows)
      assertEquals(1, SshTerminalBridge.getShellPid(handle.session))
      assertEquals(-1, SshTerminalBridge.getTerminalFileDescriptor(handle.session))
      handle.close(0)
      assertTrue(handle.isClosed)
    } finally {
      executor.shutdownNow()
    }
  }

  @Test
  fun notifyViewResizedDeduplicatesAndDispatchesOffMainThread() {
    val dispatched = CopyOnWriteArrayList<Triple<String, Int, Int>>()
    val onMainThread = AtomicBoolean(true)
    val latch = CountDownLatch(2)
    val origDispatcher = TsmaxSshManagerBridge.resizeSessionDispatcher

    val handle = SshTerminalBridge.createSession("ssh-resize", 80, 24, 500, noopSessionClient()) { _, _ -> }
    TsmaxSshManagerBridge.registerSessionRecordForTest("ssh-resize", handle, 80, 24)
    TsmaxSshManagerBridge.resizeSessionDispatcher = { sid, cols, rows ->
      onMainThread.set(Looper.myLooper() == Looper.getMainLooper())
      dispatched.add(Triple(sid, cols, rows))
      latch.countDown()
    }

    try {
      // Unchanged dimensions (80x24) are deduplicated and do NOT dispatch.
      TsmaxSshManagerBridge.notifyViewResized("ssh-resize", 80, 24)
      // Changed dimensions dispatch on IO thread.
      TsmaxSshManagerBridge.notifyViewResized("ssh-resize", 100, 40)
      // Duplicate 100x40 deduplicated.
      TsmaxSshManagerBridge.notifyViewResized("ssh-resize", 100, 40)
      // Changed again -> dispatches second call.
      TsmaxSshManagerBridge.notifyViewResized("ssh-resize", 120, 42)

      assertTrue("Expected async resizeSessionDispatcher calls", latch.await(3, TimeUnit.SECONDS))
      assertEquals(false, onMainThread.get())
      assertEquals(
        listOf(Triple("ssh-resize", 100, 40), Triple("ssh-resize", 120, 42)),
        dispatched.toList()
      )
    } finally {
      TsmaxSshManagerBridge.resizeSessionDispatcher = origDispatcher
      TsmaxSshManagerBridge.clearSessionRecordsForTest()
      handle.close(0)
    }
  }
}
