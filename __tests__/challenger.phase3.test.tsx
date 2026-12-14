import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type {
  BackupExportResult,
  BackupImportResult,
  BackupPreview,
  SftpFileEntry,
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
    setSecuritySettings: jest.fn(),
    authenticateBiometric: jest.fn(async () => ({ success: true })),
    exportSshPrivateKey: jest.fn(async () => ''),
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
  startInteractiveLogin: jest.Mock;
  loginWithAuthKey: jest.Mock;
  getSecuritySettings: jest.Mock;
  authenticateBiometric: jest.Mock;
  exportEncryptedBackup: jest.Mock;
  pickBackupFile: jest.Mock;
  inspectEncryptedBackup: jest.Mock;
  importEncryptedBackupFromContent: jest.Mock;
};

import RootLayout from '../app/_layout';
import { BackupModal } from '../src/components/BackupModal';
import { SftpBrowserView } from '../src/components/SftpBrowserView';
import { TailnetSwitcherModal } from '../src/components/TailnetSwitcherModal';
import { portForwardActions } from '../src/state/portForwardStore';
import { getSecurityState, securityActions } from '../src/state/securityStore';
import { settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { taildropActions } from '../src/state/taildropStore';
import {
  getTailscaleState,
  tailscaleActions,
  validateControlUrl,
} from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

function buildStatus(): TailscaleStatus {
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
        id: 'prof-1',
        name: 'alice@example.com',
        tailnetName: 'tail1234.ts.net',
        current: true,
        controlUrl: 'https://controlplane.tailscale.com',
      },
      {
        id: 'prof-2',
        name: 'ops@headscale.internal',
        tailnetName: 'headscale.internal',
        current: false,
        controlUrl: 'https://headscale.example.com',
      },
    ],
    error: null,
  };
}

describe('Challenger Phase 3 Empirical Probes (TS / RN / Stores)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    appStateListeners.clear();
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type: any, handler: any) => {
      appStateListeners.add(handler);
      return {
        remove: () => appStateListeners.delete(handler),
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

  it('PROBE-TS-1: differential check of validateControlUrl against Go ValidateControlURL', () => {
    // Valid cases matching Go
    expect(validateControlUrl('https://[::1]:8443///')).toEqual({
      valid: true,
      normalized: 'https://[::1]:8443',
      error: null,
    });

    // Malformed host cases that Go rejects with ERR_INVALID_CONTROL_URL:
    const goInvalidCases = [
      'https://:8080',
      'https://user@',
      'https://user:pass@',
      'https://[::1',
    ];
    for (const u of goInvalidCases) {
      expect(validateControlUrl(u).valid).toBe(false);
    }
  });

  it('PROBE-TS-2: AppState rapid active->inactive->active during biometricPromptInFlight vs active->background->active', async () => {
    mockNative.getSecuritySettings.mockResolvedValueOnce({
      biometricAvailable: true,
      hasHardware: true,
      enrolled: true,
      deviceCredentialAvailable: true,
      statusCode: 'available',
      launchLockEnabled: true,
      keyProtectEnabled: true,
    });

    let resolveBio!: (val: { success: boolean }) => void;
    mockNative.authenticateBiometric.mockImplementationOnce(
      () => new Promise((res) => { resolveBio = res; }),
    );

    await render(<RootLayout />);
    await waitFor(() => {
      expect(getSecurityState().locked).toBe(true);
      expect(getSecurityState().biometricPromptInFlight).toBe(true);
    });

    // Rapid active -> inactive -> active while biometricPromptInFlight === true
    await act(async () => {
      for (let i = 0; i < 5; i++) {
        for (const cb of appStateListeners) cb('inactive');
        for (const cb of appStateListeners) cb('active');
      }
    });
    expect(getSecurityState().locked).toBe(true);

    // Resolve prompt -> unlocked
    await act(async () => {
      resolveBio({ success: true });
    });
    await waitFor(() => {
      expect(getSecurityState().locked).toBe(false);
      expect(getSecurityState().biometricPromptInFlight).toBe(false);
    });

    // Rapid active -> inactive -> active after unlock -> remains unlocked
    await act(async () => {
      for (const cb of appStateListeners) cb('inactive');
      for (const cb of appStateListeners) cb('active');
    });
    expect(getSecurityState().locked).toBe(false);

    // Genuine active -> background -> active -> locks immediately
    let resolveRelockBio!: (val: { success: boolean }) => void;
    mockNative.authenticateBiometric.mockImplementationOnce(
      () => new Promise((res) => { resolveRelockBio = res; }),
    );
    await act(async () => {
      for (const cb of appStateListeners) cb('background');
      for (const cb of appStateListeners) cb('active');
    });
    expect(getSecurityState().locked).toBe(true);
    await act(async () => {
      resolveRelockBio({ success: true });
    });
    await waitFor(() => {
      expect(getSecurityState().locked).toBe(false);
    });
  });

  it('PROBE-TS-3: BackupModal whitespace passphrase, mismatch, wrong passphrase recovery, and merge vs overwrite', async () => {
    const { getByTestId, queryByTestId } = await render(
      <BackupModal visible onClose={jest.fn()} />,
    );

    // Whitespace-only passphrase rejected on Export
    await fireEvent.changeText(getByTestId('backup-export-passphrase-input'), '   ');
    await fireEvent.changeText(getByTestId('backup-export-confirm-input'), '   ');
    await fireEvent.press(getByTestId('backup-export-submit-btn'));
    expect(getByTestId('backup-modal-error')).toHaveTextContent(/Enter a passphrase/);

    // Passphrase mismatch then correction -> succeeds
    await fireEvent.changeText(getByTestId('backup-export-passphrase-input'), 'pass-A');
    await fireEvent.changeText(getByTestId('backup-export-confirm-input'), 'pass-B');
    await fireEvent.press(getByTestId('backup-export-submit-btn'));
    expect(getByTestId('backup-modal-error')).toHaveTextContent(/do not match/);

    const expRes: BackupExportResult = {
      exported: false,
      profileCount: 1,
      keyCount: 1,
      ruleCount: 0,
      tailnetCount: 0,
    };
    mockNative.exportEncryptedBackup.mockResolvedValueOnce(expRes);
    await fireEvent.changeText(getByTestId('backup-export-confirm-input'), 'pass-A');
    await fireEvent.press(getByTestId('backup-export-submit-btn'));
    await waitFor(() => {
      expect(queryByTestId('backup-modal-error')).toBeNull();
    });

    // Switch to Import -> wrong passphrase -> recover without re-picking file -> merge
    await fireEvent.press(getByTestId('backup-tab-import'));
    mockNative.pickBackupFile.mockResolvedValueOnce({
      uri: 'content://doc/b.tsmaxbackup',
      name: 'b.tsmaxbackup',
      content: '{"magic":"TSMAX_BACKUP"}',
    });
    await fireEvent.press(getByTestId('backup-pick-file-btn'));
    await waitFor(() => {
      expect(getByTestId('backup-picked-filename')).toBeTruthy();
    });

    mockNative.importEncryptedBackupFromContent.mockRejectedValueOnce(
      new Error('ERR_BACKUP_WRONG_PASSPHRASE: bad tag'),
    );
    await fireEvent.changeText(getByTestId('backup-import-passphrase-input'), 'wrong-pass');
    await fireEvent.press(getByTestId('backup-import-submit-btn'));
    await waitFor(() => {
      expect(getByTestId('backup-modal-error')).toHaveTextContent(/Incorrect backup passphrase/);
    });

    // Now correct passphrase with merge strategy (default)
    const preview: BackupPreview = {
      version: 1,
      exportedAt: '2026-12-14T05:00:00Z',
      includePrivateKeys: false,
      profileCount: 1,
      keyCount: 1,
      ruleCount: 1,
      tailnetServers: [],
      hasSettings: false,
    };
    const mergeRes: BackupImportResult = {
      strategy: 'merge',
      profilesImported: 1,
      keysImported: 0,
      keysSkipped: 1,
      rulesImported: 1,
      tailnetServersFound: 0,
      tailnetServers: [],
      settingsImported: false,
    };
    mockNative.inspectEncryptedBackup.mockResolvedValueOnce(preview);
    mockNative.importEncryptedBackupFromContent.mockResolvedValueOnce(mergeRes);

    await fireEvent.changeText(getByTestId('backup-import-passphrase-input'), 'right-pass');
    await fireEvent.press(getByTestId('backup-inspect-btn'));
    await waitFor(() => {
      expect(getByTestId('backup-preview-card')).toHaveTextContent(/metadata only/);
    });
    await fireEvent.press(getByTestId('backup-import-submit-btn'));
    await waitFor(() => {
      expect(mockNative.importEncryptedBackupFromContent).toHaveBeenLastCalledWith(
        '{"magic":"TSMAX_BACKUP"}',
        'right-pass',
        'merge',
      );
      expect(getByTestId('backup-import-result')).toHaveTextContent(/merge/);
    });
  });

  it('PROBE-TS-4: TailnetSwitcherModal active session teardown cancel vs confirm, and modal close-on-error probe', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    tailscaleActions.applyStatusUpdate(buildStatus());
    const onClose = jest.fn();

    const { getByTestId } = await render(
      <TailnetSwitcherModal
        visible
        profiles={getTailscaleState().status.profiles}
        currentAccount={getTailscaleState().status.currentAccount}
        tailnetName={getTailscaleState().status.tailnetName}
        currentControlUrl={getTailscaleState().status.controlUrl}
        savedControlUrls={getTailscaleState().customControlUrls}
        hasActiveSessions
        onClose={onClose}
        onSwitchProfile={(id, tearDown) =>
          tailscaleActions.switchProfileWithCleanup(id, tearDown ?? false)
        }
        onAddProfile={(url, key) => tailscaleActions.addTailnetProfile(url, key)}
        onStartLogin={(url) => tailscaleActions.startLogin(url)}
        onLoginWithAuthKey={(url, key) => tailscaleActions.loginWithAuthKey(url, key)}
        onLogout={() => tailscaleActions.logout()}
      />,
    );

    // Cancel teardown on Alert -> switchProfile NOT called, modal NOT closed
    await fireEvent.press(getByTestId('tailnet-profile-prof-2'));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    const buttons = alertSpy.mock.calls[0][2]!;
    buttons[0].onPress?.();
    expect(mockNative.switchProfile).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    // Probe: what happens if addTailnetProfile fails natively (e.g. rejected authkey)?
    mockNative.addTailnetProfile.mockRejectedValueOnce(new Error('ERR_INVALID_CONFIG: bad authKey'));
    await fireEvent.press(getByTestId('server-type-custom'));
    await fireEvent.changeText(getByTestId('tailnet-control-url-input'), 'https://hs.example.com');
    await fireEvent.press(getByTestId('login-method-authkey'));
    await fireEvent.changeText(getByTestId('tailnet-authkey-input'), 'bad-key');
    await fireEvent.press(getByTestId('tailnet-authkey-add-btn'));

    await waitFor(() => {
      expect(mockNative.addTailnetProfile).toHaveBeenCalled();
    });
    expect(getTailscaleState().actionError).toContain('ERR_INVALID_CONFIG');
    expect(onClose).not.toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('PROBE-TS-5: SftpBrowserView rapid double-tap and disconnect-during-navigation', async () => {
    const entries: SftpFileEntry[] = [
      {
        name: 'etc',
        path: '/etc',
        size: 4096,
        mode: 'drwxr-xr-x',
        modeOctal: '0755',
        modTime: '2026-12-14T00:00:00Z',
        isDir: true,
        isSymlink: false,
        linkTarget: '',
      },
    ];
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);

    const onNavigate = jest.fn(() => Promise.reject(new Error('ERR_SFTP_DISCONNECTED')));
    try {
      const { getByTestId, rerender } = await render(
        <SftpBrowserView
          currentPath="/"
          entries={entries}
          loadingDir={false}
          isConnected
          transfers={[]}
          onNavigate={onNavigate}
          onUp={jest.fn()}
          onRefresh={jest.fn()}
          onMkdir={jest.fn(async () => {})}
          onRename={jest.fn(async () => {})}
          onDelete={jest.fn(async () => {})}
          onOpenTextFile={jest.fn()}
          onDownload={jest.fn(async () => {})}
          onPickAndUpload={jest.fn(async () => {})}
          onCancelTransfer={jest.fn()}
          onSaveAs={jest.fn(async () => true)}
          onClearCompletedTransfers={jest.fn()}
        />,
      );

      // Rapid double-tap on directory entry + disconnect flip
      await fireEvent.press(getByTestId('sftp-entry-etc'));
      await fireEvent.press(getByTestId('sftp-entry-etc'));
      await rerender(
        <SftpBrowserView
          currentPath="/"
          entries={entries}
          loadingDir={false}
          isConnected={false}
          transfers={[]}
          onNavigate={onNavigate}
          onUp={jest.fn()}
          onRefresh={jest.fn()}
          onMkdir={jest.fn(async () => {})}
          onRename={jest.fn(async () => {})}
          onDelete={jest.fn(async () => {})}
          onOpenTextFile={jest.fn()}
          onDownload={jest.fn(async () => {})}
          onPickAndUpload={jest.fn(async () => {})}
          onCancelTransfer={jest.fn()}
          onSaveAs={jest.fn(async () => true)}
          onClearCompletedTransfers={jest.fn()}
        />,
      );
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
