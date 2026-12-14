package com.termux.terminal;

import android.os.Handler;
import android.os.Looper;

import java.lang.reflect.Field;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Bridges Termux TerminalSession & TerminalEmulator to an external SSH stream
 * without forking a local PTY subprocess.
 */
public final class SshTerminalBridge {

  public interface OutputWriter {
    void write(String sessionId, byte[] data) throws Exception;
  }

  public static final class Handle {
    private final String sessionId;
    private final TerminalSession session;
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private Thread pumpThread;

    Handle(String sessionId, TerminalSession session) {
      this.sessionId = sessionId;
      this.session = session;
    }

    public String getSessionId() {
      return sessionId;
    }

    public TerminalSession getSession() {
      return session;
    }

    public boolean isClosed() {
      return closed.get();
    }

    public void close(int exitCode) {
      if (closed.compareAndSet(false, true)) {
        closeSession(session, exitCode);
        if (pumpThread != null) {
          pumpThread.interrupt();
        }
      }
    }
  }

  private SshTerminalBridge() {}

  public static Handle createSession(
      String sessionId,
      int cols,
      int rows,
      int transcriptRows,
      TerminalSessionClient client,
      OutputWriter writer
  ) throws Exception {
    int safeCols = Math.max(cols, 1);
    int safeRows = Math.max(rows, 1);
    int safeTranscript = Math.max(transcriptRows, 100);

    // TerminalSession constructs MainThreadHandler() using new Handler() (requiring a Looper).
    // Always instantiate TerminalSession & TerminalEmulator on Android's main Looper.
    TerminalSession session = createSessionOnMainLooper(
        safeCols,
        safeRows,
        safeTranscript,
        client
    );

    final Handle handle = new Handle(sessionId, session);
    Thread pump = new Thread(() -> {
      byte[] buf = new byte[4096];
      while (!handle.isClosed() && !Thread.currentThread().isInterrupted()) {
        int read;
        try {
          read = session.mTerminalToProcessIOQueue.read(buf, true);
        } catch (Throwable t) {
          break;
        }
        if (read <= 0) {
          break;
        }
        byte[] chunk = new byte[read];
        System.arraycopy(buf, 0, chunk, 0, read);
        try {
          writer.write(sessionId, chunk);
        } catch (Throwable ignored) {
          // Transport errors are reported via SSHEventCallback.OnSessionStateChanged.
        }
      }
    }, "tsmax-ssh-in-" + sessionId);
    pump.setDaemon(true);
    handle.pumpThread = pump;
    pump.start();

    return handle;
  }

  private static TerminalSession createSessionOnMainLooper(
      int cols,
      int rows,
      int transcriptRows,
      TerminalSessionClient client
  ) throws Exception {
    Looper mainLooper = Looper.getMainLooper();
    if (mainLooper == null || Looper.myLooper() == mainLooper) {
      return instantiateSession(cols, rows, transcriptRows, client);
    }

    final AtomicReference<TerminalSession> sessionRef = new AtomicReference<>();
    final AtomicReference<Throwable> errorRef = new AtomicReference<>();
    final CountDownLatch latch = new CountDownLatch(1);

    new Handler(mainLooper).post(() -> {
      try {
        sessionRef.set(instantiateSession(cols, rows, transcriptRows, client));
      } catch (Throwable t) {
        errorRef.set(t);
      } finally {
        latch.countDown();
      }
    });

    if (!latch.await(10, TimeUnit.SECONDS)) {
      throw new IllegalStateException("Timed out creating TerminalSession on main Looper");
    }

    Throwable err = errorRef.get();
    if (err != null) {
      if (err instanceof Exception) {
        throw (Exception) err;
      }
      throw new RuntimeException(err);
    }
    return sessionRef.get();
  }

  private static TerminalSession instantiateSession(
      int cols,
      int rows,
      int transcriptRows,
      TerminalSessionClient client
  ) throws NoSuchFieldException, IllegalAccessException {
    TerminalSession session = new TerminalSession(
        "",
        "",
        new String[0],
        new String[0],
        transcriptRows,
        client
    );

    session.mEmulator = new TerminalEmulator(
        session,
        cols,
        rows,
        transcriptRows,
        client
    );
    session.mShellPid = 1;
    setTerminalFileDescriptor(session, -1);
    return session;
  }

  public static void setTerminalFileDescriptor(TerminalSession session, int fd)
      throws NoSuchFieldException, IllegalAccessException {
    Field fdField = TerminalSession.class.getDeclaredField("mTerminalFileDescriptor");
    fdField.setAccessible(true);
    fdField.setInt(session, fd);
  }

  public static int getTerminalFileDescriptor(TerminalSession session)
      throws NoSuchFieldException, IllegalAccessException {
    Field fdField = TerminalSession.class.getDeclaredField("mTerminalFileDescriptor");
    fdField.setAccessible(true);
    return fdField.getInt(session);
  }

  public static int getShellPid(TerminalSession session) {
    return session != null ? session.mShellPid : -1;
  }

  public static void appendOutput(TerminalSession session, byte[] data) {
    if (session == null || data == null || data.length == 0) {
      return;
    }
    TerminalEmulator emulator = session.mEmulator;
    if (emulator != null) {
      emulator.append(data, data.length);
    }
  }

  public static void writeInput(TerminalSession session, byte[] data) {
    if (session == null || data == null || data.length == 0) {
      return;
    }
    session.write(data, 0, data.length);
  }

  public static void closeSession(TerminalSession session, int exitCode) {
    if (session == null) {
      return;
    }
    // Never call finishIfRunning(), which sends SIGKILL to mShellPid (1).
    session.mShellPid = -1;
    try {
      session.mTerminalToProcessIOQueue.close();
    } catch (Throwable ignored) {
    }
  }
}
