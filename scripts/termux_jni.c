#include <jni.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#include <string.h>

/*
 * 16 KB page-size aligned JNI implementation for com.termux.terminal.JNI.
 *
 * Tailscale Max bridges Termux's TerminalEmulator / TerminalView directly to
 * Go SSH streams via SshTerminalBridge (mTerminalFileDescriptor = -1) without
 * forking local PTY subprocesses, so this library only needs safe POSIX
 * implementations of the JNI methods declared in terminal-emulator:v0.118.0.
 */

JNIEXPORT jint JNICALL Java_com_termux_terminal_JNI_createSubprocess(
    JNIEnv* env,
    jclass clazz,
    jstring cmd,
    jstring cwd,
    jobjectArray args,
    jobjectArray envVars,
    jintArray processIdArray,
    jint rows,
    jint columns) {
  (void)clazz;
  (void)cmd;
  (void)cwd;
  (void)args;
  (void)envVars;
  (void)rows;
  (void)columns;
  if (processIdArray != NULL) {
    jint pid = -1;
    (*env)->SetIntArrayRegion(env, processIdArray, 0, 1, &pid);
  }
  return -1;
}

JNIEXPORT void JNICALL Java_com_termux_terminal_JNI_setPtyWindowSize(
    JNIEnv* env,
    jclass clazz,
    jint fd,
    jint rows,
    jint cols) {
  (void)env;
  (void)clazz;
  if (fd < 0) {
    return;
  }
  struct winsize sz;
  memset(&sz, 0, sizeof(sz));
  sz.ws_row = (unsigned short)rows;
  sz.ws_col = (unsigned short)cols;
  ioctl(fd, TIOCSWINSZ, &sz);
}

JNIEXPORT void JNICALL Java_com_termux_terminal_JNI_setPtyUTF8Mode(
    JNIEnv* env,
    jclass clazz,
    jint fd) {
  (void)env;
  (void)clazz;
  if (fd < 0) {
    return;
  }
  struct termios tios;
  if (tcgetattr(fd, &tios) == 0) {
    if ((tios.c_iflag & IUTF8) == 0) {
      tios.c_iflag |= IUTF8;
      tcsetattr(fd, TCSANOW, &tios);
    }
  }
}

JNIEXPORT jint JNICALL Java_com_termux_terminal_JNI_waitFor(
    JNIEnv* env,
    jclass clazz,
    jint processId) {
  (void)env;
  (void)clazz;
  if (processId <= 0) {
    return 0;
  }
  int status = 0;
  if (waitpid(processId, &status, 0) < 0) {
    return -1;
  }
  if (WIFEXITED(status)) {
    return WEXITSTATUS(status);
  } else if (WIFSIGNALED(status)) {
    return -WTERMSIG(status);
  }
  return 0;
}

JNIEXPORT void JNICALL Java_com_termux_terminal_JNI_close(
    JNIEnv* env,
    jclass clazz,
    jint fileDescriptor) {
  (void)env;
  (void)clazz;
  if (fileDescriptor >= 0) {
    close(fileDescriptor);
  }
}
