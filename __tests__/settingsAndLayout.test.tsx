import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { SshKeyMeta, TailscaleStatus } from 'tsmax-core';

const mockNavigate = jest.fn();
const mockTabsScreens: Array<{ name: string; options?: any }> = [];

jest.mock('expo-router', () => {
  const ReactActual = require('react');
  const Tabs = ({ children }: any) => ReactActual.createElement('View', { testID: 'mock-tabs' }, children);
  Tabs.Screen = ({ name, options }: any) => {
    mockTabsScreens.push({ name, options });
    return ReactActual.createElement('View', { testID: `tab-screen-${name}` });
  };
  const Stack = ({ children }: any) => ReactActual.createElement('View', { testID: 'mock-stack' }, children);
  Stack.Screen = ({ name }: any) =>
    ReactActual.createElement('View', { testID: `stack-screen-${name}` });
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
      ReactActual.createElement(View, { style, testID: 'gesture-root' }, children),
  };
});

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaProvider: ({ children }: any) =>
      ReactActual.createElement(View, { testID: 'safe-area-provider' }, children),
    SafeAreaView: ({ children, style }: any) =>
      ReactActual.createElement(View, { style }, children),
  };
});

const mockRemove = jest.fn();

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
    connectSsh: jest.fn(),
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
    exportSshPrivateKey: jest.fn(async () => ''),
    exportEncryptedBackup: jest.fn(async () => ({
      exported: false,
      profileCount: 0,
      keyCount: 0,
      ruleCount: 0,
      tailnetCount: 0,
    })),
    pickBackupFile: jest.fn(async () => null),
    inspectEncryptedBackup: jest.fn(),
    importEncryptedBackupFromContent: jest.fn(),
    addListener: jest.fn(() => ({ remove: mockRemove })),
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
  initCore: jest.Mock;
  getNetworkingMode: jest.Mock;
  getTailscaleStatus: jest.Mock;
  listSshKeys: jest.Mock;
  listConnectionProfiles: jest.Mock;
  connectSsh: jest.Mock;
  trustHostKey: jest.Mock;
  listPortForwardRules: jest.Mock;
  listActivePortForwards: jest.Mock;
  getSecuritySettings: jest.Mock;
  taildropListTargets: jest.Mock;
  taildropListReceived: jest.Mock;
  addListener: jest.Mock;
};

import RootLayout from '../app/_layout';
import TabsLayout from '../app/(tabs)/_layout';
import FilesScreen from '../app/(tabs)/files';
import SettingsScreen from '../app/(tabs)/settings';
import TerminalScreen from '../app/(tabs)/terminal';
import { ConnectModal } from '../src/components/ConnectModal';
import { SshKeyManagerModal } from '../src/components/SshKeyManagerModal';
import { portForwardActions } from '../src/state/portForwardStore';
import { securityActions } from '../src/state/securityStore';
import { getSettingsState, settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { taildropActions } from '../src/state/taildropStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { getTerminalState, terminalActions } from '../src/state/terminalStore';

function buildStatus(): TailscaleStatus {
  return {
    backendState: 'Stopped',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: false,
    authUrl: null,
    selfNode: null,
    tailnetName: 'tail1234.ts.net',
    currentAccount: 'alice@example.com',
    exitNodeId: null,
    peers: [],
    profiles: [],
    error: null,
  };
}

describe('Settings, Files, Layouts & Modal Resilience', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTabsScreens.length = 0;
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    taildropActions.reset();
    securityActions.reset();
    mockNative.getNetworkingMode.mockResolvedValue('userspace');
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
    mockNative.taildropListTargets.mockResolvedValue([]);
    mockNative.taildropListReceived.mockResolvedValue([]);
  });

  it('RootLayout bootstraps core and registers/cleans up all 12 native listeners', async () => {
    const { unmount } = await render(<RootLayout />);

    await waitFor(() => {
      expect(mockNative.initCore).toHaveBeenCalledTimes(1);
      expect(mockNative.getNetworkingMode).toHaveBeenCalledTimes(1);
      expect(mockNative.getTailscaleStatus).toHaveBeenCalledTimes(1);
      expect(mockNative.listSshKeys).toHaveBeenCalledTimes(1);
      expect(mockNative.listConnectionProfiles).toHaveBeenCalledTimes(1);
      expect(mockNative.listPortForwardRules).toHaveBeenCalledTimes(1);
      expect(mockNative.listActivePortForwards).toHaveBeenCalledTimes(1);
      expect(mockNative.getSecuritySettings).toHaveBeenCalledTimes(1);
    });

    const registeredEvents = mockNative.addListener.mock.calls.map((c) => c[0]);
    expect(registeredEvents).toEqual([
      'onTailscaleStatusChanged',
      'onSshStateChanged',
      'onSshAuthPrompt',
      'onSshHostKeyEvent',
      'onSftpStateChanged',
      'onSftpAuthPrompt',
      'onSftpHostKeyEvent',
      'onSftpTransferProgress',
      'onPortForwardStatusChanged',
      'onPortForwardAuthPrompt',
      'onPortForwardHostKeyEvent',
      'onRdpStateChanged',
      'onRdpClipboard',
      'onRdpCertEvent',
      'onTaildropTransferProgress',
    ]);

    await unmount();
    expect(mockRemove).toHaveBeenCalledTimes(15);
  });

  it('TabsLayout declares the 5 tabs (Nodes, Terminal, Desktop, Files, Settings)', async () => {
    await render(<TabsLayout />);
    expect(mockTabsScreens.map((s) => s.name)).toEqual([
      'index',
      'terminal',
      'desktop',
      'files',
      'settings',
    ]);
    expect(mockTabsScreens.map((s) => s.options?.title)).toEqual([
      'Nodes',
      'Terminal',
      'Desktop',
      'Files',
      'Settings',
    ]);
  });

  it('FilesScreen renders Phase 2 SFTP launcher and switches to Stage 3 TaildropView', async () => {
    const { getByTestId, queryByTestId } = await render(<FilesScreen />);
    expect(getByTestId('sftp-launcher')).toBeTruthy();
    expect(getByTestId('files-tunnels-btn')).toBeTruthy();
    expect(getByTestId('sftp-new-connection-btn')).toBeTruthy();

    await fireEvent.press(getByTestId('files-segment-taildrop'));
    await waitFor(() => {
      expect(getByTestId('taildrop-view')).toBeTruthy();
      expect(getByTestId('taildrop-send-btn')).toBeTruthy();
      expect(getByTestId('taildrop-received-section')).toBeTruthy();
    });
    expect(queryByTestId('taildrop-phase3-placeholder')).toBeNull();
  });

  it('SettingsScreen adjusts font size, KeepAlive, auto-reconnect, and allows clearing Default SSH Username before blur fallback', async () => {
    tailscaleActions.applyStatusUpdate(buildStatus());
    const { getByTestId } = await render(<SettingsScreen />);

    expect(getSettingsState().fontSize).toBe(10);
    await fireEvent.press(getByTestId('font-size-plus'));
    expect(getSettingsState().fontSize).toBe(11);
    await fireEvent.press(getByTestId('font-size-minus'));
    expect(getSettingsState().fontSize).toBe(10);
    await fireEvent.press(getByTestId('font-size-minus'));
    expect(getSettingsState().fontSize).toBe(10);

    await fireEvent.press(getByTestId('keepalive-opt-30'));
    expect(getSettingsState().defaultKeepaliveSec).toBe(30);

    await fireEvent(getByTestId('settings-auto-reconnect-switch'), 'valueChange', false);
    expect(getSettingsState().defaultAutoReconnect).toBe(false);

    const userInput = getByTestId('settings-default-username-input');
    // Clearing field while typing should NOT immediately snap back to 'root'
    await fireEvent.changeText(userInput, '');
    expect(getSettingsState().defaultUsername).toBe('');
    // Blurring empty field falls back cleanly to 'root'
    await fireEvent(userInput, 'blur');
    expect(getSettingsState().defaultUsername).toBe('root');

    await fireEvent.changeText(userInput, 'ubuntu');
    await fireEvent(userInput, 'blur');
    expect(getSettingsState().defaultUsername).toBe('ubuntu');
  });

  it('TerminalScreen shows trusted-key status banner + one-tap Reconnect after trustActiveHostKey and preserves launch config', async () => {
    mockNative.connectSsh
      .mockResolvedValueOnce('sess-m1')
      .mockResolvedValueOnce('sess-m2');

    await terminalActions.openSession(
      {
        profileId: 'prof-host',
        host: 'host.ts.net',
        port: 2222,
        username: 'root',
        authMode: 'key',
        keyId: 'key-ed-1',
        acceptUnknownHost: true,
        keepaliveIntervalSec: 30,
        autoReconnect: false,
      },
      'host',
    );

    const { getByTestId } = await render(<TerminalScreen />);

    await act(async () => {
      terminalActions.handleHostKeyEvent({
        sessionId: 'sess-m1',
        hostPort: 'host.ts.net:2222',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:newfp',
        status: 'mismatch',
      });
      terminalActions.handleStateChanged({
        sessionId: 'sess-m1',
        state: 'error',
        detail: 'ERR_HOST_KEY_MISMATCH',
      });
    });

    await fireEvent.press(getByTestId('trust-host-key-btn'));

    await waitFor(() => {
      expect(getByTestId('session-status-banner')).toBeTruthy();
      expect(getByTestId('reconnect-tab-btn')).toBeTruthy();
    });

    await fireEvent.press(getByTestId('reconnect-tab-btn'));
    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledTimes(2);
      expect(mockNative.connectSsh).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          profileId: 'prof-host',
          keyId: 'key-ed-1',
          port: 2222,
          keepaliveIntervalSec: 30,
          autoReconnect: false,
        }),
      );
      expect(getTerminalState().activeSessionId).toBe('sess-m2');
    });
  });

  it('TerminalScreen prompts via ConnectModal when reconnecting a passphrase-protected key session and when launching an auto-mode protected-key quick profile', async () => {
    const protectedKey: SshKeyMeta = {
      id: 'key-prot-1',
      name: 'Protected Key',
      algorithm: 'ed25519',
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:prot1',
      hasPassphrase: true,
      createdAt: '2026-01-01T00:00:00Z',
    };
    const autoProfile = {
      id: 'prof-auto-prot',
      name: 'Auto Protected',
      host: 'auto-prot.ts.net',
      port: 22,
      username: 'ops',
      authMode: 'auto' as const,
      keyId: 'key-prot-1',
      keepaliveIntervalSec: 15,
      autoReconnect: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    mockNative.listSshKeys.mockResolvedValueOnce([protectedKey]);
    mockNative.listConnectionProfiles.mockResolvedValueOnce([autoProfile]);
    await terminalActions.loadKeysAndProfiles();

    mockNative.connectSsh.mockResolvedValueOnce('sess-prot-1');
    await terminalActions.openSession(
      {
        host: 'prot.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'key',
        keyId: 'key-prot-1',
        keyPassphrase: 'secret',
      },
      'prot',
    );

    const { getByTestId } = await render(<TerminalScreen />);

    await act(async () => {
      terminalActions.handleStateChanged({
        sessionId: 'sess-prot-1',
        state: 'disconnected',
        detail: 'network lost',
      });
    });

    await fireEvent.press(getByTestId('reconnect-tab-btn'));
    expect(mockNative.connectSsh).toHaveBeenCalledTimes(1);
    expect(getTerminalState().connectModalOpen).toBe(true);
    expect(getTerminalState().connectModalPrefill?.keyId).toBe('key-prot-1');

    // Close modal & close tab so empty-state quick profiles render
    await act(async () => {
      terminalActions.closeConnectModal();
      await terminalActions.closeTab('sess-prot-1');
    });

    await fireEvent.press(getByTestId('terminal-quick-profile-prof-auto-prot'));
    expect(mockNative.connectSsh).toHaveBeenCalledTimes(1);
    expect(getTerminalState().connectModalOpen).toBe(true);
    expect(getTerminalState().connectModalPrefill?.profile?.id).toBe('prof-auto-prot');
  });

  it('ConnectModal preserves user input when sshKeys updates while open and avoids duplicate profile creation on retry', async () => {
    const onSaveProfile = jest.fn(async (prof) => [prof]);
    const onConnect = jest
      .fn()
      .mockRejectedValueOnce(new Error('Dial timeout'))
      .mockResolvedValueOnce(undefined);

    const { getByTestId, rerender } = await render(
      <ConnectModal
        visible
        sshKeys={[]}
        profiles={[]}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={jest.fn()}
        onConnect={onConnect}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );

    await fireEvent.changeText(getByTestId('connect-host-input'), '100.64.0.99');
    await fireEvent(getByTestId('save-profile-switch'), 'valueChange', true);
    await fireEvent.changeText(getByTestId('profile-name-input'), 'Retry Box');

    // Simulate sshKeys resolving asynchronously while modal is open -> host input must stay intact
    const loadedKey: SshKeyMeta = {
      id: 'k1',
      name: 'Loaded Key',
      algorithm: 'ed25519',
      publicKey: 'ssh-ed25519 AAAA...',
      fingerprint: 'SHA256:abc',
      hasPassphrase: false,
      createdAt: '2026-01-01T00:00:00Z',
    };
    await rerender(
      <ConnectModal
        visible
        sshKeys={[loadedKey]}
        profiles={[]}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={jest.fn()}
        onConnect={onConnect}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );
    expect(getByTestId('connect-host-input').props.value).toBe('100.64.0.99');

    // First submit fails connect after saving profile
    await fireEvent.press(getByTestId('connect-submit-btn'));
    await waitFor(() => {
      expect(getByTestId('connect-modal-error')).toBeTruthy();
    });
    const firstProfileId = onSaveProfile.mock.calls[0][0].id;

    // Retry submit must reuse the same profile ID instead of creating a duplicate
    await fireEvent.press(getByTestId('connect-submit-btn'));
    await waitFor(() => {
      expect(onSaveProfile).toHaveBeenCalledTimes(2);
      expect(onSaveProfile.mock.calls[1][0].id).toBe(firstProfileId);
    });
  });

  it('SshKeyManagerModal clears transient error and form inputs when reopened', async () => {
    const { getByTestId, queryByTestId, rerender } = await render(
      <SshKeyManagerModal
        visible
        keys={[]}
        onClose={jest.fn()}
        onGenerateKey={jest.fn()}
        onImportKey={jest.fn()}
        onDeleteKey={jest.fn()}
      />,
    );

    await fireEvent.press(getByTestId('key-tab-generate'));
    await fireEvent.press(getByTestId('gen-key-submit-btn'));
    expect(getByTestId('key-manager-error')).toBeTruthy();

    await rerender(
      <SshKeyManagerModal
        visible={false}
        keys={[]}
        onClose={jest.fn()}
        onGenerateKey={jest.fn()}
        onImportKey={jest.fn()}
        onDeleteKey={jest.fn()}
      />,
    );

    await rerender(
      <SshKeyManagerModal
        visible
        keys={[]}
        onClose={jest.fn()}
        onGenerateKey={jest.fn()}
        onImportKey={jest.fn()}
        onDeleteKey={jest.fn()}
      />,
    );

    expect(queryByTestId('key-manager-error')).toBeNull();
  });
});
