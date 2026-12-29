import React, { useEffect, useRef } from 'react';
import { AppState, StyleSheet } from 'react-native';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BiometricLockOverlay } from '../src/components/BiometricLockOverlay';
import {
  addPortForwardAuthPromptListener,
  addPortForwardHostKeyListener,
  addPortForwardStatusListener,
  addRdpCertListener,
  addRdpClipboardListener,
  addRdpStateListener,
  addSftpAuthPromptListener,
  addSftpHostKeyListener,
  addSftpStateListener,
  addSftpTransferProgressListener,
  addSshAuthPromptListener,
  addSshHostKeyListener,
  addSshStateListener,
  addTailscaleStatusListener,
} from '../src/services/tsmaxCore';
import { portForwardActions } from '../src/state/portForwardStore';
import { rdpActions } from '../src/state/rdpStore';
import { getSecurityState, securityActions } from '../src/state/securityStore';
import { settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { taildropActions } from '../src/state/taildropStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';
import { colors } from '../src/theme';

export default function RootLayout() {
  const prevAppStateRef = useRef<string>(AppState.currentState ?? 'active');

  useEffect(() => {
    const subs = [
      addTailscaleStatusListener((status) => {
        tailscaleActions.applyStatusUpdate(status);
      }),
      addSshStateListener((event) => {
        terminalActions.handleStateChanged(event);
      }),
      addSshAuthPromptListener((event) => {
        terminalActions.handleAuthPrompt(event);
      }),
      addSshHostKeyListener((event) => {
        terminalActions.handleHostKeyEvent(event);
      }),
      addSftpStateListener((event) => {
        sftpActions.handleStateChanged(event);
      }),
      addSftpAuthPromptListener((event) => {
        sftpActions.handleAuthPrompt(event);
      }),
      addSftpHostKeyListener((event) => {
        sftpActions.handleHostKeyEvent(event);
      }),
      addSftpTransferProgressListener((event) => {
        sftpActions.handleTransferProgress(event);
      }),
      addPortForwardStatusListener((status) => {
        portForwardActions.handleStatusChanged(status);
      }),
      addPortForwardAuthPromptListener((event) => {
        portForwardActions.handleAuthPrompt(event);
      }),
      addPortForwardHostKeyListener((event) => {
        portForwardActions.handleHostKeyEvent(event);
      }),
      addRdpStateListener((event) => {
        rdpActions.handleStateChanged(event);
      }),
      addRdpClipboardListener((event) => {
        rdpActions.handleClipboard(event);
      }),
      addRdpCertListener((event) => {
        rdpActions.handleCertEvent(event);
      }),
      taildropActions.initListeners(),
    ];

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      const prevState = prevAppStateRef.current;
      prevAppStateRef.current = nextState;

      // Only lock on genuine background -> active transitions, never on inactive -> active
      // (which happens when the system BiometricPrompt sheet opens and closes).
      if (
        prevState === 'background' &&
        nextState === 'active' &&
        !getSecurityState().biometricPromptInFlight
      ) {
        securityActions.lockIfEnabled();
      }
    });

    tailscaleActions.init().catch(() => {});
    settingsActions.loadPreferences().catch(() => {});
    terminalActions.loadKeysAndProfiles().catch(() => {});
    rdpActions.loadProfiles().catch(() => {});
    portForwardActions.loadRules().catch(() => {});
    portForwardActions.refreshActiveStatuses().catch(() => {});
    securityActions.loadSettings().catch(() => {});

    return () => {
      appStateSub.remove();
      for (const sub of subs) {
        sub.remove();
      }
    };
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <StatusBar style="light" />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: colors.bg },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        </Stack>
        <BiometricLockOverlay />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
});
