import React from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { PermissionsAndroid, Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import type { SshConnectionProfile, TailscaleStatus } from 'tsmax-core';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: mockNavigate,
    push: mockNavigate,
  }),
}));

jest.mock('tsmax-core', () => {
  const api = {
    initCore: jest.fn(async () => {}),
    getNetworkingMode: jest.fn(async () => 'userspace'),
    setNetworkingMode: jest.fn(),
    requestVpnPermission: jest.fn(async () => true),
    startTailscale: jest.fn(async () => {}),
    stopTailscale: jest.fn(async () => {}),
    getTailscaleStatus: jest.fn(),
    startInteractiveLogin: jest.fn(async () => 'https://login.tailscale.com/a/abc123'),
    logoutTailscale: jest.fn(async () => {}),
    switchProfile: jest.fn(async () => {}),
    addProfile: jest.fn(async () => {}),
    setExitNode: jest.fn(async () => {}),
    connectSsh: jest.fn(async () => 'ssh-sess-1'),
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
    TsmaxTerminalView: () => null,
  };
});

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as {
  initCore: jest.Mock;
  getNetworkingMode: jest.Mock;
  setNetworkingMode: jest.Mock;
  requestVpnPermission: jest.Mock;
  startTailscale: jest.Mock;
  stopTailscale: jest.Mock;
  getTailscaleStatus: jest.Mock;
  startInteractiveLogin: jest.Mock;
  logoutTailscale: jest.Mock;
  switchProfile: jest.Mock;
  addProfile: jest.Mock;
  setExitNode: jest.Mock;
  connectSsh: jest.Mock;
  listConnectionProfiles: jest.Mock;
};

import NodesScreen from '../app/(tabs)/index';
import { getPortForwardState, portForwardActions } from '../src/state/portForwardStore';
import { settingsActions } from '../src/state/settingsStore';
import { getSftpState, sftpActions } from '../src/state/sftpStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

function buildStatus(overrides: Partial<TailscaleStatus> = {}): TailscaleStatus {
  return {
    backendState: 'Running',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: true,
    authUrl: null,
    selfNode: {
      id: 'self-1',
      hostName: 'pixel-9',
      dnsName: 'pixel-9.tail1234.ts.net.',
      tailscaleIPs: ['100.64.0.10'],
      os: 'android',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
    },
    tailnetName: 'tail1234.ts.net',
    currentAccount: 'alice@example.com',
    exitNodeId: null,
    peers: [
      {
        id: 'peer-1',
        hostName: 'prod-box',
        dnsName: 'prod-box.tail1234.ts.net.',
        tailscaleIPs: ['100.64.0.21'],
        os: 'linux',
        online: true,
        active: true,
        exitNode: false,
        exitNodeOption: true,
        sshHostKeys: [],
        tags: [],
      },
      {
        id: 'peer-2',
        hostName: 'home-nas',
        dnsName: 'home-nas.tail1234.ts.net.',
        tailscaleIPs: ['100.64.0.35'],
        os: 'linux',
        online: false,
        active: false,
        exitNode: false,
        exitNodeOption: false,
        sshHostKeys: [],
        tags: [],
      },
    ],
    profiles: [
      {
        id: 'prof-a',
        name: 'alice@example.com',
        tailnetName: 'tail1234.ts.net',
        current: true,
      },
      {
        id: 'prof-b',
        name: 'work@corp.com',
        tailnetName: 'corp.ts.net',
        current: false,
      },
    ],
    error: null,
    ...overrides,
  } as TailscaleStatus;
}

describe('NodesScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    mockNative.getNetworkingMode.mockResolvedValue('userspace');
    mockNative.getTailscaleStatus.mockResolvedValue(buildStatus());
    mockNative.setNetworkingMode.mockImplementation(async (mode: string) =>
      buildStatus({
        networkingMode: mode as any,
        vpnActive: mode === 'vpn',
      }),
    );
    mockNative.requestVpnPermission.mockResolvedValue(true);
    mockNative.connectSsh.mockResolvedValue('ssh-sess-1');
  });

  it('starts Tailscale in default userspace mode without calling requestVpnPermission and shows notification banner if denied', async () => {
    const statusRunning = buildStatus({
      backendState: 'Running',
      networkingMode: 'userspace',
      vpnActive: false,
      tailnetConnected: true,
    });
    const statusStopped = buildStatus({
      backendState: 'Stopped',
      networkingMode: 'userspace',
      vpnActive: false,
      tailnetConnected: false,
    });
    tailscaleActions.applyStatusUpdate(statusRunning);
    mockNative.getTailscaleStatus.mockResolvedValueOnce(statusStopped);

    const { getByTestId, rerender } = await render(<NodesScreen />);
    expect(getByTestId('networking-mode-scope-badge')).toBeTruthy();

    await fireEvent(getByTestId('vpn-master-toggle'), 'valueChange', false);
    await waitFor(() => {
      expect(mockNative.stopTailscale).toHaveBeenCalledTimes(1);
    });

    // Simulate Android 13+ notification denial -> warning banner shown & userspace starts WITHOUT VPN permission
    const origOs = Platform.OS;
    const origVer = Platform.Version;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    Object.defineProperty(Platform, 'Version', { value: 34, configurable: true });
    jest.spyOn(PermissionsAndroid, 'check').mockResolvedValue(false);
    jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(PermissionsAndroid.RESULTS.DENIED);

    mockNative.getTailscaleStatus.mockResolvedValueOnce(statusRunning);
    await rerender(<NodesScreen />);
    await fireEvent(getByTestId('vpn-master-toggle'), 'valueChange', true);

    await waitFor(() => {
      expect(mockNative.requestVpnPermission).not.toHaveBeenCalled();
      expect(mockNative.startTailscale).toHaveBeenCalledTimes(1);
      expect(getByTestId('notification-denied-banner')).toBeTruthy();
    });

    Object.defineProperty(Platform, 'OS', { value: origOs, configurable: true });
    Object.defineProperty(Platform, 'Version', { value: origVer, configurable: true });
  });

  it('switches between Userspace and System VPN modes and requests VPN permission only in vpn mode', async () => {
    tailscaleActions.applyStatusUpdate(
      buildStatus({
        backendState: 'Stopped',
        networkingMode: 'userspace',
        vpnActive: false,
        tailnetConnected: false,
      }),
    );

    const { getByTestId } = await render(<NodesScreen />);

    // Switch to System VPN mode
    mockNative.setNetworkingMode.mockResolvedValueOnce(
      buildStatus({
        backendState: 'Stopped',
        networkingMode: 'vpn',
        vpnActive: false,
        tailnetConnected: false,
      }),
    );
    await fireEvent.press(getByTestId('mode-option-vpn'));
    await waitFor(() => {
      expect(mockNative.setNetworkingMode).toHaveBeenCalledWith('vpn');
    });

    // Toggle Tailscale ON while in vpn mode -> calls requestVpnPermission + startTailscale
    mockNative.getTailscaleStatus.mockResolvedValueOnce(
      buildStatus({
        backendState: 'Running',
        networkingMode: 'vpn',
        vpnActive: true,
        tailnetConnected: true,
      }),
    );
    await fireEvent(getByTestId('vpn-master-toggle'), 'valueChange', true);
    await waitFor(() => {
      expect(mockNative.requestVpnPermission).toHaveBeenCalledTimes(1);
      expect(mockNative.startTailscale).toHaveBeenCalledTimes(1);
    });

    // Switch back to Userspace mode
    await fireEvent.press(getByTestId('mode-option-userspace'));
    await waitFor(() => {
      expect(mockNative.setNetworkingMode).toHaveBeenCalledWith('userspace');
    });
  });

  it('opens interactive login URL when NeedsLogin is active', async () => {
    tailscaleActions.applyStatusUpdate(
      buildStatus({
        backendState: 'NeedsLogin',
        vpnActive: false,
        tailnetConnected: false,
        authUrl: 'https://login.tailscale.com/a/login123',
      }),
    );

    const { getByTestId } = await render(<NodesScreen />);
    await fireEvent.press(getByTestId('interactive-login-btn'));

    await waitFor(() => {
      expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
        'https://login.tailscale.com/a/login123',
      );
    });
  });

  it('switches Tailnet profiles and adds new account via TailnetSwitcherModal', async () => {
    tailscaleActions.applyStatusUpdate(buildStatus());
    const { getByTestId } = await render(<NodesScreen />);

    await fireEvent.press(getByTestId('tailnet-pill'));
    expect(getByTestId('tailnet-switcher-modal')).toBeTruthy();

    await fireEvent.press(getByTestId('tailnet-profile-prof-b'));
    await waitFor(() => {
      expect(mockNative.switchProfile).toHaveBeenCalledWith('prof-b');
    });

    await fireEvent.press(getByTestId('tailnet-pill'));
    await fireEvent.press(getByTestId('add-tailnet-account-btn'));
    await waitFor(() => {
      expect(mockNative.addProfile).toHaveBeenCalledTimes(1);
    });
  });

  it('toggles exit node and filters nodes by search query', async () => {
    tailscaleActions.applyStatusUpdate(buildStatus());
    const { getByTestId, queryByTestId } = await render(<NodesScreen />);

    await fireEvent.press(getByTestId('node-exit-peer-1'));
    await waitFor(() => {
      expect(mockNative.setExitNode).toHaveBeenCalledWith('peer-1');
    });

    await fireEvent.changeText(getByTestId('node-search-input'), 'home-nas');
    expect(queryByTestId('node-card-peer-1')).toBeNull();
    expect(getByTestId('node-card-peer-2')).toBeTruthy();
  });

  it('opens ConnectModal prefilled on SSH tap and launches one-tap Tailscale SSH into Terminal', async () => {
    tailscaleActions.applyStatusUpdate(buildStatus());
    const { getByTestId } = await render(<NodesScreen />);

    await fireEvent.press(getByTestId('node-ssh-peer-1'));
    const modal = getByTestId('connect-modal');
    expect(within(modal).getByTestId('connect-host-input').props.value).toBe(
      'prod-box.tail1234.ts.net',
    );
    await fireEvent.press(within(modal).getByTestId('connect-modal-close'));

    await fireEvent.press(getByTestId('node-quick-ssh-peer-1'));
    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'prod-box.tail1234.ts.net',
          authMode: 'tailscale',
        }),
      );
      expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/terminal');
    });
  });

  it('launches a matching saved profile directly into Terminal without opening modal', async () => {
    const savedProfile: SshConnectionProfile = {
      id: 'prof-prod',
      name: 'Prod Box',
      host: 'prod-box.tail1234.ts.net',
      port: 22,
      username: 'ubuntu',
      authMode: 'tailscale',
      keepaliveIntervalSec: 15,
      autoReconnect: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    mockNative.listConnectionProfiles.mockResolvedValueOnce([savedProfile]);
    await terminalActions.loadKeysAndProfiles();
    tailscaleActions.applyStatusUpdate(buildStatus());

    const { getByTestId } = await render(<NodesScreen />);
    await fireEvent.press(getByTestId('node-ssh-peer-1'));

    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledWith(
        expect.objectContaining({
          profileId: 'prof-prod',
          host: 'prod-box.tail1234.ts.net',
          username: 'ubuntu',
        }),
      );
      expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/terminal');
    });
  });

  it('opens SFTP Files tab and Port Forward modal prefilled from NodeCard quick actions', async () => {
    tailscaleActions.applyStatusUpdate(buildStatus());
    const { getByTestId } = await render(<NodesScreen />);

    await fireEvent.press(getByTestId('node-files-peer-1'));
    expect(getSftpState().connectModalOpen).toBe(true);
    expect(getSftpState().connectModalPrefill?.host).toBe('prod-box.tail1234.ts.net');
    expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/files');

    await fireEvent.press(getByTestId('node-forward-peer-1'));
    expect(getPortForwardState().modalOpen).toBe(true);
    expect(getPortForwardState().modalPrefill?.sshHost).toBe('prod-box.tail1234.ts.net');
    expect(getByTestId('port-forward-modal')).toBeTruthy();
  });
});
