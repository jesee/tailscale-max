import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import type {
  BackupExportResult,
  BackupImportResult,
  BackupPreview,
  SecuritySettings,
  SshKeyMeta,
  TailscaleStatus,
} from 'tsmax-core';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => {
  const ReactActual = require('react');
  const Tabs = ({ children }: any) => ReactActual.createElement('View', null, children);
  Tabs.Screen = () => null;
  const Stack = ({ children }: any) => ReactActual.createElement('View', null, children);
  Stack.Screen = () => null;
  return {
    Tabs,
    Stack,
    useRouter: () => ({
      navigate: mockNavigate,
      push: mockNavigate,
    }),
  };
});

jest.mock('react-native-gesture-handler', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  return {
    GestureHandlerRootView: ({ children, style }: any) =>
      ReactActual.createElement(View, { style }, children),
  };
});

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaProvider: ({ children }: any) => ReactActual.createElement(View, null, children),
    SafeAreaView: ({ children, style }: any) =>
      ReactActual.createElement(View, { style }, children),
  };
});

const appStateListeners = new Set<(nextState: string) => void>();

jest.mock('tsmax-core', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  const api = {
    initCore: jest.fn(async () => {}),
    getNetworkingMode: jest.fn(async () => 'userspace'),
    setNetworkingMode: jest.fn(),
    requestVpnPermission: jest.fn(async () => true),
    startTailscale: jest.fn(async () => {}),
    stopTailscale: jest.fn(async () => {}),
    getTailscaleStatus: jest.fn(),
    startInteractiveLogin: jest.fn(async () => null),
    logoutTailscale: jest.fn(async () => {}),
    switchProfile: jest.fn(async () => {}),
    addProfile: jest.fn(async () => {}),
    setExitNode: jest.fn(async () => {}),
    connectSsh: jest.fn(async () => 'ssh-1'),
    writeSsh: jest.fn(async () => {}),
    resizeSsh: jest.fn(async () => {}),
    closeSsh: jest.fn(async () => {}),
    sendTerminalKey: jest.fn(async () => {}),
    pasteTerminalText: jest.fn(async () => {}),
    trustHostKey: jest.fn(async () => {}),
    listSshKeys: jest.fn(async () => []),
    generateSshKey: jest.fn(),
    importSshKey: jest.fn(),
    deleteSshKey: jest.fn(async () => {}),
    listConnectionProfiles: jest.fn(async () => []),
    saveConnectionProfile: jest.fn(async () => []),
    deleteConnectionProfile: jest.fn(async () => []),
    setTerminalModifiers: jest.fn(async () => {}),
    sftpConnect: jest.fn(async () => 'sftp-1'),
    sftpDisconnect: jest.fn(async () => {}),
    sftpGetSnapshot: jest.fn(),
    sftpListDir: jest.fn(async () => ({ path: '/', entries: [] })),
    sftpMkdir: jest.fn(async () => {}),
    sftpRename: jest.fn(async () => {}),
    sftpDelete: jest.fn(async () => {}),
    sftpReadTextFile: jest.fn(),
    sftpWriteTextFile: jest.fn(async () => {}),
    sftpUpload: jest.fn(async () => 'xfer-up-1'),
    sftpDownload: jest.fn(async () => 'xfer-down-1'),
    sftpCancelTransfer: jest.fn(async () => {}),
    pickLocalFile: jest.fn(async () => null),
    saveDownloadedFileAs: jest.fn(async () => true),
    startPortForward: jest.fn(async () => 'pf-1'),
    stopPortForward: jest.fn(async () => {}),
    stopAllPortForwards: jest.fn(async () => {}),
    listActivePortForwards: jest.fn(async () => []),
    listPortForwardRules: jest.fn(async () => []),
    savePortForwardRule: jest.fn(async () => []),
    deletePortForwardRule: jest.fn(async () => []),
    copyToClipboard: jest.fn(async () => {}),
    taildropListTargets: jest.fn(async () => []),
    taildropSendFile: jest.fn(async () => 'td-1'),
    taildropCancelSend: jest.fn(async () => {}),
    taildropListReceived: jest.fn(async () => []),
    taildropDeleteReceived: jest.fn(async () => {}),
    openLocalFile: jest.fn(async () => {}),
    shareLocalFile: jest.fn(async () => {}),
    addTailnetProfile: jest.fn(async () => null),
    loginWithAuthKey: jest.fn(async () => {}),
    deleteTailnetProfile: jest.fn(async () => {}),
    closeAllSshSessions: jest.fn(async () => {}),
    getSecuritySettings: jest.fn(async () => ({
      biometricAvailable: true,
      hasHardware: true,
      enrolled: true,
      deviceCredentialAvailable: true,
      statusCode: 'available',
      launchLockEnabled: false,
      keyProtectEnabled: false,
    })),
    setSecuritySettings: jest.fn(async (launchLockEnabled: boolean, keyProtectEnabled: boolean) => ({
      biometricAvailable: true,
      hasHardware: true,
      enrolled: true,
      deviceCredentialAvailable: true,
      statusCode: 'available',
      launchLockEnabled,
      keyProtectEnabled,
    })),
    authenticateBiometric: jest.fn(async () => ({ success: true })),
    exportSshPrivateKey: jest.fn(async () => '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----'),
    exportEncryptedBackup: jest.fn(),
    pickBackupFile: jest.fn(async () => null),
    inspectEncryptedBackup: jest.fn(),
    importEncryptedBackupFromContent: jest.fn(),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  };
  return {
    __esModule: true,
    default: api,
    TsmaxCoreModule: api,
    ...api,
    TsmaxTerminalView: () => ReactActual.createElement(View, { testID: 'mock-terminal-view' }),
  };
});

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as {
  getTailscaleStatus: jest.Mock;
  switchProfile: jest.Mock;
  addTailnetProfile: jest.Mock;
  loginWithAuthKey: jest.Mock;
  deleteTailnetProfile: jest.Mock;
  closeAllSshSessions: jest.Mock;
  stopAllPortForwards: jest.Mock;
  sftpDisconnect: jest.Mock;
  sftpConnect: jest.Mock;
  connectSsh: jest.Mock;
  startPortForward: jest.Mock;
  copyToClipboard: jest.Mock;
  taildropSendFile: jest.Mock;
  taildropCancelSend: jest.Mock;
  listSshKeys: jest.Mock;
  listPortForwardRules: jest.Mock;
  getSecuritySettings: jest.Mock;
  setSecuritySettings: jest.Mock;
  authenticateBiometric: jest.Mock;
  exportSshPrivateKey: jest.Mock;
  exportEncryptedBackup: jest.Mock;
  pickBackupFile: jest.Mock;
  inspectEncryptedBackup: jest.Mock;
  importEncryptedBackupFromContent: jest.Mock;
};

import RootLayout from '../app/_layout';
import NodesScreen from '../app/(tabs)/index';
import SettingsScreen from '../app/(tabs)/settings';
import TerminalScreen from '../app/(tabs)/terminal';
import { BackupModal } from '../src/components/BackupModal';
import { BiometricLockOverlay } from '../src/components/BiometricLockOverlay';
import { SshKeyManagerModal } from '../src/components/SshKeyManagerModal';
import { TailnetSwitcherModal } from '../src/components/TailnetSwitcherModal';
import { portForwardActions } from '../src/state/portForwardStore';
import { getSecurityState, securityActions } from '../src/state/securityStore';
import { getSettingsState, settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { getTaildropState, taildropActions } from '../src/state/taildropStore';
import {
  getTailscaleState,
  tailscaleActions,
  validateControlUrl,
} from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

function buildStatus(overrides: Partial<TailscaleStatus> = {}): TailscaleStatus {
  return {
    backendState: 'Running',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: true,
    authUrl: null,
    selfNode: null,
    tailnetName: 'tail1234.ts.net',
    currentAccount: 'alice@example.com',
    controlUrl: 'https://controlplane.tailscale.com',
    exitNodeId: null,
    peers: [],
    profiles: [
      {
        id: 'prof-official',
        name: 'alice@example.com',
        tailnetName: 'tail1234.ts.net',
        current: true,
        controlUrl: 'https://controlplane.tailscale.com',
      },
      {
        id: 'prof-hs',
        name: 'ops@headscale.internal',
        tailnetName: 'headscale.internal',
        current: false,
        controlUrl: 'https://headscale.example.com',
      },
    ],
    error: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Stage 3 Multi-Tailnet, Biometric Security, Backup & Modal Guard Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    appStateListeners.clear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type: any, handler: any) => {
      appStateListeners.add(handler);
      return {
        remove: () => {
          appStateListeners.delete(handler);
        },
      } as any;
    });

    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    taildropActions.reset();
    securityActions.reset();

    mockNative.getTailscaleStatus.mockResolvedValue(buildStatus());
    mockNative.getSecuritySettings.mockResolvedValue({
      biometricAvailable: true,
      hasHardware: true,
      enrolled: true,
      deviceCredentialAvailable: true,
      statusCode: 'available',
      launchLockEnabled: false,
      keyProtectEnabled: false,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('validateControlUrl & Multi-Tailnet / Headscale switcher', () => {
    it.each([
      { input: '', valid: true, normalized: '' },
      { input: '   ', valid: true, normalized: '' },
      { input: 'https://headscale.example.com/', valid: true, normalized: 'https://headscale.example.com' },
      { input: 'http://10.0.0.5:8080///', valid: true, normalized: 'http://10.0.0.5:8080' },
      { input: 'ftp://headscale.example.com', valid: false, normalized: '' },
      { input: 'https://bad host.example.com', valid: false, normalized: '' },
      { input: 'headscale.example.com', valid: false, normalized: '' },
      { input: 'https://', valid: false, normalized: '' },
    ])('validates Control URL %j', ({ input, valid, normalized }) => {
      const res = validateControlUrl(input);
      expect(res.valid).toBe(valid);
      expect(res.normalized).toBe(normalized);
    });

    it('adds Headscale profile via Browser OAuth and AuthKey, deletes profile, and tears down active sessions on confirmed switch', async () => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      tailscaleActions.applyStatusUpdate(buildStatus());

      // Simulate active SSH + SFTP + PortForward + Taildrop sessions
      mockNative.connectSsh.mockResolvedValueOnce('ssh-active-1');
      await terminalActions.openSession({
        host: 'node.ts.net',
        port: 22,
        username: 'root',
        authMode: 'tailscale',
      });
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-active-1');
      await sftpActions.connect({
        connId: 'sftp-active-1',
        host: 'node.ts.net',
        port: 22,
        username: 'root',
        authMode: 'tailscale',
      });
      mockNative.startPortForward.mockResolvedValueOnce('pf-active-1');
      await portForwardActions.startRule({
        id: 'pf-active-1',
        direction: 'local',
        sshHost: 'node.ts.net',
        sshPort: 22,
        sshUsername: 'root',
        authMode: 'tailscale',
        localPort: 18080,
        remoteHost: '127.0.0.1',
        remotePort: 80,
      });
      taildropActions.selectTarget('peer-1');

      const onClose = jest.fn();
      const { getByTestId, rerender } = await render(
        <TailnetSwitcherModal
          visible
          profiles={getTailscaleState().status.profiles}
          currentAccount={getTailscaleState().status.currentAccount}
          tailnetName={getTailscaleState().status.tailnetName}
          currentControlUrl={getTailscaleState().status.controlUrl}
          savedControlUrls={getTailscaleState().customControlUrls}
          hasActiveSessions={tailscaleActions.hasActiveSessions()}
          onClose={onClose}
          onSwitchProfile={(id, tearDown) =>
            tailscaleActions.switchProfileWithCleanup(id, tearDown ?? false)
          }
          onDeleteProfile={(id, tearDown) =>
            tailscaleActions.deleteProfile(id, tearDown ?? true)
          }
          onAddProfile={(url, key) => tailscaleActions.addTailnetProfile(url, key)}
          onStartLogin={(url) => tailscaleActions.startLogin(url)}
          onLoginWithAuthKey={(url, key) => tailscaleActions.loginWithAuthKey(url, key)}
          onLogout={() => tailscaleActions.logout()}
        />,
      );

      // Invalid Custom Control URL blocks OAuth login inline
      await fireEvent.press(getByTestId('server-type-custom'));
      await fireEvent.changeText(getByTestId('tailnet-control-url-input'), 'not-a-url');
      await fireEvent.press(getByTestId('tailnet-login-btn'));
      expect(getByTestId('tailnet-url-error')).toBeTruthy();
      expect(mockNative.addTailnetProfile).not.toHaveBeenCalled();

      // Valid Custom Headscale URL + Browser OAuth via Add Account
      mockNative.addTailnetProfile.mockResolvedValueOnce('https://hs.corp.local/register/abc');
      await fireEvent.changeText(
        getByTestId('tailnet-control-url-input'),
        'https://hs.corp.local/',
      );
      await fireEvent.press(getByTestId('add-tailnet-account-btn'));
      await waitFor(() => {
        expect(mockNative.addTailnetProfile).toHaveBeenCalledWith(
          'https://hs.corp.local',
          null,
        );
        expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
          'https://hs.corp.local/register/abc',
        );
        expect(getTailscaleState().customControlUrls).toContain('https://hs.corp.local');
      });

      // Re-open and add profile via AuthKey + Sign In Current via AuthKey
      await rerender(
        <TailnetSwitcherModal
          visible
          profiles={getTailscaleState().status.profiles}
          currentAccount={getTailscaleState().status.currentAccount}
          tailnetName={getTailscaleState().status.tailnetName}
          currentControlUrl={getTailscaleState().status.controlUrl}
          savedControlUrls={getTailscaleState().customControlUrls}
          hasActiveSessions={tailscaleActions.hasActiveSessions()}
          onClose={onClose}
          onSwitchProfile={(id, tearDown) =>
            tailscaleActions.switchProfileWithCleanup(id, tearDown ?? false)
          }
          onDeleteProfile={(id, tearDown) =>
            tailscaleActions.deleteProfile(id, tearDown ?? true)
          }
          onAddProfile={(url, key) => tailscaleActions.addTailnetProfile(url, key)}
          onStartLogin={(url) => tailscaleActions.startLogin(url)}
          onLoginWithAuthKey={(url, key) => tailscaleActions.loginWithAuthKey(url, key)}
          onLogout={() => tailscaleActions.logout()}
        />,
      );

      await fireEvent.press(getByTestId('login-method-authkey'));
      await fireEvent.changeText(
        getByTestId('tailnet-control-url-input'),
        'https://hs.corp.local',
      );
      await fireEvent.changeText(getByTestId('tailnet-authkey-input'), 'tskey-auth-xyz');
      await fireEvent.press(getByTestId('tailnet-authkey-add-btn'));
      await waitFor(() => {
        expect(mockNative.addTailnetProfile).toHaveBeenCalledWith(
          'https://hs.corp.local',
          'tskey-auth-xyz',
        );
      });

      await fireEvent.press(getByTestId('tailnet-authkey-login-btn'));
      await waitFor(() => {
        expect(mockNative.loginWithAuthKey).toHaveBeenCalledWith(
          'https://hs.corp.local',
          'tskey-auth-xyz',
        );
      });

      // Delete non-current profile confirms via Alert
      await fireEvent.press(getByTestId('delete-tailnet-profile-prof-hs'));
      expect(alertSpy).toHaveBeenLastCalledWith(
        'Delete Tailnet Profile?',
        expect.stringContaining('ops@headscale.internal'),
        expect.any(Array),
      );
      const delButtons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
      await act(async () => {
        delButtons[1].onPress?.();
      });
      await waitFor(() => {
        expect(mockNative.deleteTailnetProfile).toHaveBeenCalledWith('prof-hs');
      });

      // Start an active Taildrop send right before switching profile so teardownActiveSessions cancels it
      mockNative.taildropSendFile.mockResolvedValueOnce('td-active-1');
      await taildropActions.sendFileToPeer('peer-1', '/tmp/big.bin', 'big.bin', 4096);
      expect(taildropActions.hasActiveTransfers()).toBe(true);

      // Switching profile while sessions are active prompts & tears down all active sessions
      await fireEvent.press(getByTestId('tailnet-profile-prof-hs'));
      expect(alertSpy).toHaveBeenLastCalledWith(
        'Active Sessions Running',
        expect.stringContaining('close active SSH, SFTP, port-forward, and Taildrop sessions'),
        expect.any(Array),
      );
      const switchButtons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
      await act(async () => {
        switchButtons[1].onPress?.();
      });

      await waitFor(() => {
        expect(mockNative.closeAllSshSessions).toHaveBeenCalledTimes(1);
        expect(mockNative.sftpDisconnect).toHaveBeenCalledWith('sftp-active-1');
        expect(mockNative.stopAllPortForwards).toHaveBeenCalledTimes(1);
        expect(mockNative.taildropCancelSend).toHaveBeenCalledWith('td-active-1');
        expect(mockNative.switchProfile).toHaveBeenCalledWith('prof-hs');
        expect(getTaildropState().selectedTargetId).toBeNull();
        expect(
          getTaildropState().transfers.find((t) => t.transferId === 'td-active-1')?.state,
        ).toBe('cancelled');
      });

      alertSpy.mockRestore();
    });
  });

  describe('securityStore, BiometricLockOverlay & RootLayout AppState lifecycle', () => {
    it('locks on startup when launchLockEnabled && biometricAvailable, surfaces failure, and unlocks on retry', async () => {
      const enabledSettings: SecuritySettings = {
        biometricAvailable: true,
        hasHardware: true,
        enrolled: true,
        deviceCredentialAvailable: true,
        statusCode: 'available',
        launchLockEnabled: true,
        keyProtectEnabled: true,
      };
      mockNative.getSecuritySettings.mockResolvedValueOnce(enabledSettings);
      mockNative.authenticateBiometric
        .mockResolvedValueOnce({
          success: false,
          errorCode: 'ERR_BIOMETRIC_CANCELLED',
          errorMessage: 'User cancelled biometric prompt',
        })
        .mockResolvedValueOnce({ success: true });

      const view = await render(<RootLayout />);

      await waitFor(() => {
        expect(view.getByTestId('biometric-lock-overlay')).toBeTruthy();
        expect(view.getByTestId('biometric-lock-error')).toHaveTextContent(
          /User cancelled biometric prompt/,
        );
      });
      expect(getSecurityState().locked).toBe(true);

      await fireEvent.press(view.getByTestId('biometric-unlock-btn'));
      await waitFor(() => {
        expect(getSecurityState().locked).toBe(false);
        expect(view.queryByTestId('biometric-lock-overlay')).toBeNull();
      });
    });

    it('ignores inactive -> active and in-flight biometric transitions, but re-locks on genuine background -> active', async () => {
      mockNative.getSecuritySettings.mockResolvedValueOnce({
        biometricAvailable: true,
        hasHardware: true,
        enrolled: true,
        deviceCredentialAvailable: true,
        statusCode: 'available',
        launchLockEnabled: true,
        keyProtectEnabled: false,
      });
      mockNative.authenticateBiometric.mockResolvedValue({ success: true });

      await render(<RootLayout />);
      await waitFor(() => {
        expect(getSecurityState().settings?.launchLockEnabled).toBe(true);
        expect(getSecurityState().locked).toBe(false);
      });

      // System sheet transition inactive -> active must NOT re-lock
      await act(async () => {
        for (const cb of appStateListeners) cb('inactive');
        for (const cb of appStateListeners) cb('active');
      });
      expect(getSecurityState().locked).toBe(false);

      // Background -> active while biometricPromptInFlight is true must NOT re-lock
      const bioDeferred = deferred<{ success: boolean }>();
      mockNative.authenticateBiometric.mockReturnValueOnce(bioDeferred.promise);
      let unlockPromise!: Promise<boolean>;
      await act(async () => {
        unlockPromise = securityActions.unlockWithBiometric('Verify');
      });
      expect(getSecurityState().biometricPromptInFlight).toBe(true);

      await act(async () => {
        for (const cb of appStateListeners) cb('background');
        for (const cb of appStateListeners) cb('active');
      });
      expect(getSecurityState().locked).toBe(false);

      await act(async () => {
        bioDeferred.resolve({ success: true });
        await unlockPromise;
      });
      expect(getSecurityState().biometricPromptInFlight).toBe(false);

      // Genuine background -> active re-locks (and BiometricLockOverlay triggers a new prompt)
      const relockBioDeferred = deferred<{ success: boolean }>();
      mockNative.authenticateBiometric.mockReturnValueOnce(relockBioDeferred.promise);
      await act(async () => {
        for (const cb of appStateListeners) cb('background');
        for (const cb of appStateListeners) cb('active');
      });
      expect(getSecurityState().locked).toBe(true);
      await act(async () => {
        relockBioDeferred.resolve({ success: true });
      });
      await waitFor(() => {
        expect(getSecurityState().locked).toBe(false);
      });
    });

    it('degrades gracefully when biometric hardware or enrollment is missing without trapping user', async () => {
      mockNative.getSecuritySettings.mockResolvedValueOnce({
        biometricAvailable: false,
        hasHardware: false,
        enrolled: false,
        deviceCredentialAvailable: false,
        statusCode: 'no_hardware',
        launchLockEnabled: true,
        keyProtectEnabled: true,
      });

      await securityActions.loadSettings();
      expect(getSecurityState().locked).toBe(false);

      mockNative.authenticateBiometric.mockResolvedValueOnce({
        success: true,
        degraded: true,
      });
      const ok = await securityActions.unlockWithBiometric('Test');
      expect(ok).toBe(true);
      expect(getSecurityState().locked).toBe(false);

      const view = await render(<BiometricLockOverlay />);
      expect(view.queryByTestId('biometric-lock-overlay')).toBeNull();
    });
  });

  describe('SshKeyManagerModal private key export & SettingsScreen Security UI', () => {
    const keyMeta: SshKeyMeta = {
      id: 'k-ed-1',
      name: 'Ops Ed25519',
      algorithm: 'ed25519',
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:ops123',
      hasPassphrase: false,
      createdAt: '2026-01-01T00:00:00Z',
    };

    it('exports and copies SSH private key in SshKeyManagerModal and surfaces biometric cancellation error', async () => {
      const onExportPrivateKey = jest
        .fn()
        .mockRejectedValueOnce(new Error('ERR_BIOMETRIC_CANCELLED'))
        .mockResolvedValueOnce('-----BEGIN OPENSSH PRIVATE KEY-----\nABC\n-----END OPENSSH PRIVATE KEY-----');

      const { getByTestId } = await render(
        <SshKeyManagerModal
          visible
          keys={[keyMeta]}
          onClose={jest.fn()}
          onGenerateKey={jest.fn()}
          onImportKey={jest.fn()}
          onDeleteKey={jest.fn()}
          onExportPrivateKey={onExportPrivateKey}
        />,
      );

      await fireEvent.press(getByTestId('export-private-key-k-ed-1'));
      await waitFor(() => {
        expect(getByTestId('key-manager-error')).toHaveTextContent(
          /Biometric verification cancelled/,
        );
      });

      await fireEvent.press(getByTestId('export-private-key-k-ed-1'));
      await waitFor(() => {
        expect(getByTestId('private-key-pem-k-ed-1')).toHaveTextContent(
          /BEGIN OPENSSH PRIVATE KEY/,
        );
      });

      await fireEvent.press(getByTestId('copy-private-key-k-ed-1'));
      await waitFor(() => {
        expect(mockNative.copyToClipboard).toHaveBeenCalledWith(
          '-----BEGIN OPENSSH PRIVATE KEY-----\nABC\n-----END OPENSSH PRIVATE KEY-----',
        );
      });
    });

    it('toggles Security switches in SettingsScreen and opens BackupModal', async () => {
      mockNative.getSecuritySettings.mockResolvedValueOnce({
        biometricAvailable: false,
        hasHardware: false,
        enrolled: false,
        deviceCredentialAvailable: false,
        statusCode: 'no_hardware',
        launchLockEnabled: false,
        keyProtectEnabled: false,
      });

      const { getByTestId } = await render(<SettingsScreen />);
      await waitFor(() => {
        expect(getByTestId('security-biometric-status')).toHaveTextContent(
          /No biometric hardware detected/,
        );
      });

      await fireEvent(getByTestId('security-launch-lock-switch'), 'valueChange', true);
      await waitFor(() => {
        expect(mockNative.setSecuritySettings).toHaveBeenCalledWith(true, false);
      });

      await fireEvent(getByTestId('security-key-protect-switch'), 'valueChange', true);
      await waitFor(() => {
        expect(mockNative.setSecuritySettings).toHaveBeenCalledWith(true, true);
      });

      await fireEvent.press(getByTestId('settings-open-backup-btn'));
      expect(getByTestId('backup-modal')).toBeTruthy();
    });
  });

  describe('BackupModal encrypted export & import', () => {
    it('validates passphrase, exports backup with includePrivateKeys toggle, previews & imports with merge/overwrite, and shows format/passphrase errors', async () => {
      settingsActions.setFontSize(17);
      settingsActions.setDefaultUsername('deploy');

      const exportRes: BackupExportResult = {
        exported: true,
        fileName: 'tailscale-max-20261214.tsmaxbackup',
        profileCount: 2,
        keyCount: 1,
        ruleCount: 3,
        tailnetCount: 1,
      };
      mockNative.exportEncryptedBackup.mockResolvedValueOnce(exportRes);

      const { getByTestId } = await render(<BackupModal visible onClose={jest.fn()} />);

      // Empty passphrase & mismatch validation
      await fireEvent.press(getByTestId('backup-export-submit-btn'));
      expect(getByTestId('backup-modal-error')).toHaveTextContent(/Enter a passphrase/);

      await fireEvent.changeText(getByTestId('backup-export-passphrase-input'), 'secret-1');
      await fireEvent.changeText(getByTestId('backup-export-confirm-input'), 'secret-2');
      await fireEvent.press(getByTestId('backup-export-submit-btn'));
      expect(getByTestId('backup-modal-error')).toHaveTextContent(/do not match/);

      // Toggle includePrivateKeys off and export
      await fireEvent(getByTestId('backup-include-keys-switch'), 'valueChange', false);
      await fireEvent.changeText(getByTestId('backup-export-confirm-input'), 'secret-1');
      await fireEvent.press(getByTestId('backup-export-submit-btn'));

      await waitFor(() => {
        expect(mockNative.exportEncryptedBackup).toHaveBeenCalledWith(
          expect.objectContaining({
            passphrase: 'secret-1',
            includePrivateKeys: false,
            settingsSnapshotJson: expect.stringContaining('"fontSize":17'),
          }),
        );
        expect(getByTestId('backup-export-result')).toHaveTextContent(
          /tailscale-max-20261214\.tsmaxbackup/,
        );
      });

      // Switch to Import tab
      await fireEvent.press(getByTestId('backup-tab-import'));
      mockNative.pickBackupFile.mockResolvedValueOnce({
        uri: 'content://doc/backup-1',
        name: 'restore.tsmaxbackup',
        content: '{"magic":"TSMAX_BACKUP"}',
      });
      await fireEvent.press(getByTestId('backup-pick-file-btn'));
      await waitFor(() => {
        expect(getByTestId('backup-picked-filename')).toHaveTextContent(/restore\.tsmaxbackup/);
      });

      // Wrong passphrase error & invalid format error
      mockNative.inspectEncryptedBackup
        .mockRejectedValueOnce(new Error('ERR_BACKUP_WRONG_PASSPHRASE: bad tag'))
        .mockRejectedValueOnce(new Error('ERR_BACKUP_INVALID_FORMAT: bad magic'));

      await fireEvent.changeText(getByTestId('backup-import-passphrase-input'), 'wrong');
      await fireEvent.press(getByTestId('backup-inspect-btn'));
      await waitFor(() => {
        expect(getByTestId('backup-modal-error')).toHaveTextContent(
          /Incorrect backup passphrase/,
        );
      });

      await fireEvent.press(getByTestId('backup-inspect-btn'));
      await waitFor(() => {
        expect(getByTestId('backup-modal-error')).toHaveTextContent(
          /Invalid or corrupted backup file format/,
        );
      });

      // Valid preview + overwrite import restores settings & custom control URLs
      const preview: BackupPreview = {
        version: 1,
        exportedAt: '2026-12-14T05:00:00Z',
        includePrivateKeys: true,
        profileCount: 2,
        keyCount: 1,
        ruleCount: 1,
        tailnetServers: ['https://hs.restored.local'],
        hasSettings: true,
      };
      const importRes: BackupImportResult = {
        strategy: 'overwrite',
        profilesImported: 2,
        keysImported: 1,
        keysSkipped: 0,
        rulesImported: 1,
        tailnetServersFound: 1,
        tailnetServers: ['https://hs.restored.local'],
        settingsImported: true,
        restoredSettingsJson: JSON.stringify({
          fontSize: 19,
          defaultKeepaliveSec: 30,
          defaultAutoReconnect: false,
          defaultUsername: 'admin-restored',
          customControlUrls: ['https://hs.restored.local'],
        }),
      };
      mockNative.inspectEncryptedBackup.mockResolvedValueOnce(preview);
      mockNative.importEncryptedBackupFromContent.mockResolvedValueOnce(importRes);

      await fireEvent.changeText(getByTestId('backup-import-passphrase-input'), 'correct-pass');
      await fireEvent.press(getByTestId('backup-strategy-overwrite'));
      await fireEvent.press(getByTestId('backup-inspect-btn'));
      await waitFor(() => {
        expect(getByTestId('backup-preview-card')).toHaveTextContent(/with private keys/);
      });

      await fireEvent.press(getByTestId('backup-import-submit-btn'));
      await waitFor(() => {
        expect(mockNative.importEncryptedBackupFromContent).toHaveBeenCalledWith(
          '{"magic":"TSMAX_BACKUP"}',
          'correct-pass',
          'overwrite',
        );
        expect(getByTestId('backup-import-result')).toHaveTextContent(/overwrite/);
        expect(mockNative.listSshKeys).toHaveBeenCalled();
        expect(mockNative.listPortForwardRules).toHaveBeenCalled();
        expect(mockNative.getTailscaleStatus).toHaveBeenCalled();
      });

      expect(getSettingsState().fontSize).toBe(19);
      expect(getSettingsState().defaultKeepaliveSec).toBe(30);
      expect(getSettingsState().defaultAutoReconnect).toBe(false);
      expect(getSettingsState().defaultUsername).toBe('admin-restored');
      expect(getSettingsState().customControlUrls).toContain('https://hs.restored.local');
      expect(getTailscaleState().customControlUrls).toContain('https://hs.restored.local');
    });

    it('merges imported tailnetServers into tailscaleStore.customControlUrls and displays them in TailnetSwitcherModal savedControlUrls', async () => {
      mockNative.pickBackupFile.mockResolvedValueOnce({
        uri: 'content://doc/hs-backup',
        name: 'hs.tsmaxbackup',
        content: '{"magic":"TSMAX_BACKUP"}',
      });
      mockNative.importEncryptedBackupFromContent.mockResolvedValueOnce({
        strategy: 'merge',
        profilesImported: 1,
        keysImported: 0,
        keysSkipped: 0,
        rulesImported: 0,
        tailnetServersFound: 1,
        tailnetServers: ['https://headscale.example.com'],
        settingsImported: false,
      } satisfies BackupImportResult);

      const backupView = await render(<BackupModal visible onClose={jest.fn()} />);
      await fireEvent.press(backupView.getByTestId('backup-tab-import'));
      await fireEvent.press(backupView.getByTestId('backup-pick-file-btn'));
      await waitFor(() => {
        expect(backupView.getByTestId('backup-picked-filename')).toBeTruthy();
      });
      await fireEvent.changeText(
        backupView.getByTestId('backup-import-passphrase-input'),
        'hs-pass',
      );
      await fireEvent.press(backupView.getByTestId('backup-import-submit-btn'));

      await waitFor(() => {
        expect(getTailscaleState().customControlUrls).toContain(
          'https://headscale.example.com',
        );
      });

      const nodesView = await render(<NodesScreen />);
      await fireEvent.press(nodesView.getByTestId('tailnet-pill'));
      await waitFor(() => {
        expect(nodesView.getByTestId('tailnet-switcher-modal')).toBeTruthy();
        expect(nodesView.getByTestId('saved-control-url-0')).toHaveTextContent(
          'https://headscale.example.com',
        );
      });
    });
  });

  describe('BUG-07 cross-tab ConnectModal / SshKeyManagerModal guard verification', () => {
    it('prevents cross-tab modal stacking when NodesScreen, TerminalScreen, and SettingsScreen are mounted simultaneously', async () => {
      tailscaleActions.applyStatusUpdate(
        buildStatus({
          peers: [
            {
              id: 'peer-1',
              hostName: 'srv-1',
              dnsName: 'srv-1.tail1234.ts.net.',
              tailscaleIPs: ['100.64.0.21'],
              os: 'linux',
              online: true,
              active: true,
              exitNode: false,
              exitNodeOption: false,
              sshHostKeys: [],
              tags: [],
            },
          ],
        }),
      );

      const mounted = await render(
        <>
          <NodesScreen />
          <TerminalScreen />
          <SettingsScreen />
        </>,
      );

      // Opening ConnectModal from NodesScreen must render only 1 visible ConnectModal (not 3)
      await fireEvent.press(mounted.getByTestId('node-ssh-peer-1'));
      expect(mounted.getAllByTestId('connect-modal')).toHaveLength(1);
      await fireEvent.press(mounted.getByTestId('connect-modal-close'));
      expect(mounted.queryAllByTestId('connect-modal')).toHaveLength(0);

      // Opening SshKeyManagerModal from SettingsScreen must render only 1 visible SshKeyManagerModal
      await fireEvent.press(mounted.getByTestId('settings-open-key-manager'));
      expect(mounted.getAllByTestId('ssh-key-manager-modal')).toHaveLength(1);
      await fireEvent.press(mounted.getByTestId('key-manager-close'));
      expect(mounted.queryAllByTestId('ssh-key-manager-modal')).toHaveLength(0);
    });
  });
});
