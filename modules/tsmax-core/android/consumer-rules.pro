# Keep Go gomobile bindings invoked via JNI
-keep class go.** { *; }
-keep class libtailscale.** { *; }
-keep class tsmaxcore.** { *; }
-dontwarn go.**
-dontwarn libtailscale.**
-dontwarn tsmaxcore.**

# Keep Expo native module, services, broadcast receivers, and Go callback bridges
-keep class expo.modules.tsmaxcore.** { *; }

# Keep Termux terminal classes (SshTerminalBridge reflects on mTerminalFileDescriptor,
# and com.termux.terminal.JNI binds to libtermux.so)
-keep class com.termux.** { *; }
-dontwarn com.termux.**
