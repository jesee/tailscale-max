import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';

let capturedTerminalViewProps: any = null;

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
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  };
  return {
    __esModule: true,
    default: api,
    TsmaxCoreModule: api,
    ...api,
    TsmaxTerminalView: (props: any) => {
      capturedTerminalViewProps = props;
      return ReactActual.createElement(View, { testID: 'mock-native-terminal-view' });
    },
  };
});

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as {
  connectSsh: jest.Mock;
  closeSsh: jest.Mock;
  sendTerminalKey: jest.Mock;
  trustHostKey: jest.Mock;
  setTerminalModifiers: jest.Mock;
};

import TerminalScreen from '../app/(tabs)/terminal';
import { getPortForwardState, portForwardActions } from '../src/state/portForwardStore';
import { settingsActions } from '../src/state/settingsStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { getTerminalState, terminalActions } from '../src/state/terminalStore';

describe('TerminalScreen, TerminalTabBar & ShortcutBar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    capturedTerminalViewProps = null;
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    portForwardActions.reset();
  });

  it('creates, switches, and closes multiple SSH tabs cleanly', async () => {
    mockNative.connectSsh
      .mockResolvedValueOnce('sess-1')
      .mockResolvedValueOnce('sess-2');

    await terminalActions.openSession(
      { host: 'alpha.ts.net', port: 22, username: 'alice', authMode: 'tailscale' },
      'alpha',
    );
    await terminalActions.openSession(
      { host: 'beta.ts.net', port: 22, username: 'bob', authMode: 'tailscale' },
      'beta',
    );

    const { getByTestId, queryByTestId } = await render(<TerminalScreen />);

    expect(getByTestId('terminal-tab-sess-1')).toBeTruthy();
    expect(getByTestId('terminal-tab-sess-2')).toBeTruthy();
    expect(capturedTerminalViewProps.sessionId).toBe('sess-2');

    // Switch back to tab 1
    await fireEvent.press(getByTestId('terminal-tab-sess-1').children[0] as any);
    expect(getTerminalState().activeSessionId).toBe('sess-1');
    expect(capturedTerminalViewProps.sessionId).toBe('sess-1');

    // Close tab 1 -> active falls back to tab 2
    await fireEvent.press(getByTestId('close-tab-sess-1'));
    await waitFor(() => {
      expect(mockNative.closeSsh).toHaveBeenCalledWith('sess-1');
      expect(queryByTestId('terminal-tab-sess-1')).toBeNull();
      expect(getTerminalState().activeSessionId).toBe('sess-2');
    });

    // Close tab 2 -> shows empty state
    await fireEvent.press(getByTestId('close-tab-sess-2'));
    await waitFor(() => {
      expect(getByTestId('terminal-empty-state')).toBeTruthy();
    });
  });

  it('displays CheckModeBanner on awaiting_check and opens checkAuthUrl in browser', async () => {
    mockNative.connectSsh.mockResolvedValueOnce('sess-check');
    await terminalActions.openSession(
      { host: 'prod.ts.net', port: 22, username: 'root', authMode: 'tailscale' },
      'prod',
    );

    const { getByTestId } = await render(<TerminalScreen />);

    await act(async () => {
      terminalActions.handleAuthPrompt({
        sessionId: 'sess-check',
        banner: 'Approve Tailscale SSH',
        authUrl: 'https://login.tailscale.com/a/check999',
      });
    });

    expect(getByTestId('check-mode-banner')).toBeTruthy();
    await fireEvent.press(getByTestId('approve-check-mode-btn'));

    await waitFor(() => {
      expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
        'https://login.tailscale.com/a/check999',
      );
    });
  });

  it('toggles sticky CTRL/ALT, dispatches keys & symbols, and resets via onModifiersConsumed', async () => {
    mockNative.connectSsh.mockResolvedValueOnce('sess-keys');
    await terminalActions.openSession(
      { host: 'dev.ts.net', port: 22, username: 'dev', authMode: 'tailscale' },
      'dev',
    );

    const { getByTestId } = await render(<TerminalScreen />);

    // Toggle sticky CTRL -> synced to native view prop & setTerminalModifiers
    await fireEvent.press(getByTestId('shortcut-CTRL'));
    expect(getTerminalState().ctrlActive).toBe(true);
    expect(capturedTerminalViewProps.ctrlActive).toBe(true);
    expect(mockNative.setTerminalModifiers).toHaveBeenCalledWith('sess-keys', true, false);

    // Native view consumes modifier on hardware/IME keystroke -> resets JS state
    await act(async () => {
      capturedTerminalViewProps.onModifiersConsumed();
    });
    expect(getTerminalState().ctrlActive).toBe(false);
    expect(capturedTerminalViewProps.ctrlActive).toBe(false);

    // Toggle CTRL + ALT and press arrow UP -> dispatches with ctrl=true, alt=true, then clears
    await fireEvent.press(getByTestId('shortcut-CTRL'));
    await fireEvent.press(getByTestId('shortcut-ALT'));
    await fireEvent.press(getByTestId('shortcut-UP'));

    await waitFor(() => {
      expect(mockNative.sendTerminalKey).toHaveBeenCalledWith('sess-keys', 'UP', true, true);
      expect(getTerminalState().ctrlActive).toBe(false);
      expect(getTerminalState().altActive).toBe(false);
    });

    // Dispatch symbol key '/' and 'ESC'
    await fireEvent.press(getByTestId('shortcut-slash'));
    await fireEvent.press(getByTestId('shortcut-ESC'));
    await waitFor(() => {
      expect(mockNative.sendTerminalKey).toHaveBeenCalledWith('sess-keys', '/', false, false);
      expect(mockNative.sendTerminalKey).toHaveBeenCalledWith('sess-keys', 'ESC', false, false);
    });
  });

  it('surfaces host key mismatch banner and trusts host key on user confirmation', async () => {
    mockNative.connectSsh.mockResolvedValueOnce('sess-hk');
    await terminalActions.openSession(
      { host: 'changed.ts.net', port: 22, username: 'root', authMode: 'key' },
      'changed',
    );

    const { getByTestId } = await render(<TerminalScreen />);

    await act(async () => {
      terminalActions.handleHostKeyEvent({
        sessionId: 'sess-hk',
        hostPort: 'changed.ts.net:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:newfingerprint123',
        status: 'mismatch',
      });
      terminalActions.handleStateChanged({
        sessionId: 'sess-hk',
        state: 'error',
        detail: 'ERR_HOST_KEY_MISMATCH',
      });
    });

    expect(getByTestId('host-key-mismatch-banner')).toBeTruthy();
    await fireEvent.press(getByTestId('trust-host-key-btn'));

    await waitFor(() => {
      expect(mockNative.trustHostKey).toHaveBeenCalledWith(
        'changed.ts.net:22',
        'SHA256:newfingerprint123',
      );
    });
  });

  it('shows active tunnel count badge on TerminalTabBar and opens PortForwardModal prefilled with active SSH session', async () => {
    mockNative.connectSsh.mockResolvedValueOnce('sess-pf');
    await terminalActions.openSession(
      {
        profileId: 'prof-pf',
        host: 'app-box.ts.net',
        port: 2222,
        username: 'ubuntu',
        authMode: 'key',
        keyId: 'key-1',
      },
      'app-box',
    );
    portForwardActions.handleStatusChanged({
      ruleId: 'pf-live',
      direction: 'local',
      state: 'active',
      detail: null,
      boundLocalPort: 18080,
      boundRemotePort: 80,
      activeConnections: 1,
      totalConnections: 1,
      bytesTx: 128,
      bytesRx: 256,
      checkAuthUrl: null,
      lastHostKeyFingerprint: null,
    });

    const { getByTestId } = await render(<TerminalScreen />);
    expect(getByTestId('port-forward-badge')).toHaveTextContent('1');

    await fireEvent.press(getByTestId('port-forward-button'));
    expect(getPortForwardState().modalOpen).toBe(true);
    expect(getPortForwardState().modalPrefill).toMatchObject({
      sshHost: 'app-box.ts.net',
      sshPort: 2222,
      sshUsername: 'ubuntu',
      authMode: 'key',
      profileId: 'prof-pf',
      keyId: 'key-1',
    });
    expect(getByTestId('port-forward-modal')).toBeTruthy();
  });
});
