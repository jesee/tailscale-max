import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { TailscalePeer, TailscaleStatus } from 'tsmax-core';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: mockNavigate,
    push: mockNavigate,
  }),
}));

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
    connectSsh: jest.fn(async () => 'sess-ep-1'),
    writeSsh: jest.fn(async () => {}),
    resizeSsh: jest.fn(async () => {}),
    closeSsh: jest.fn(async () => {}),
    sendTerminalKey: jest.fn(async () => {}),
    pasteTerminalText: jest.fn(async () => {}),
    trustHostKey: jest.fn(async () => {}),
    listSshKeys: jest.fn(async () => [
      {
        id: 'key-ed-1',
        name: '162-ed2551',
        algorithm: 'ed25519',
        publicKey: 'ssh-ed25519 AAAA...',
        fingerprint: 'SHA256:edfp',
        hasPassphrase: false,
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]),
    generateSshKey: jest.fn(),
    importSshKey: jest.fn(),
    pickSshKeyFile: jest.fn(async () => null),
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
    getAppPreferencesJson: jest.fn(async () => '{}'),
    saveAppPreferencesJson: jest.fn(async () => {}),
    openNotificationSettings: jest.fn(async () => true),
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

import NodesScreen from '../app/(tabs)/index';
import { ConnectModal } from '../src/components/ConnectModal';
import { NodeCard } from '../src/components/NodeCard';
import { getSettingsState, settingsActions } from '../src/state/settingsStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';
import { findMatchingPeerForHost } from '../src/utils/nodeUsername';
import {
  buildPeerHostCandidates,
  extractPeerPhysicalEndpoints,
  isFilteredVirtualOrNoiseIp,
  resolvePreferredPeerHost,
  stripEndpointPort,
} from '../src/utils/peerEndpoints';

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as {
  connectSsh: jest.Mock;
  getTailscaleStatus: jest.Mock;
};

function makePeerWithEndpoints(): TailscalePeer {
  return {
    id: 'peer-ali124',
    hostName: 'ali124',
    dnsName: 'ali124.tailnet.ts.net',
    tailscaleIPs: ['100.121.132.55'],
    os: 'linux',
    online: true,
    active: true,
    exitNode: false,
    exitNodeOption: false,
    sshHostKeys: [],
    tags: [],
    curAddr: '27.38.160.167:47085',
    endpoints: [
      '10.0.0.130:41641',
      '27.38.160.167:47085',
      '172.17.0.1:41641',
      '172.19.0.1:41641',
      '198.18.0.1:41641',
      '[2408:8256:328f:1a7::c16]:41641',
    ],
  };
}

function makeStatus(peers: TailscalePeer[]): TailscaleStatus {
  return {
    backendState: 'Running',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: true,
    authUrl: null,
    selfNode: {
      id: 'self-phone',
      hostName: 'redmi-turbo-4',
      dnsName: 'redmi-turbo-4.tailnet.ts.net',
      tailscaleIPs: ['100.121.132.120'],
      os: 'android',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
    },
    tailnetName: 'tailnet.ts.net',
    currentAccount: 'jesee233@example.com',
    exitNodeId: null,
    peers,
    profiles: [],
    error: null,
  };
}

describe('Scheme A: peer physical Endpoints filtering, host quick chips & per-node host memory', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockNavigate.mockReset();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
  });

  it('strips endpoint ports and filters Docker, Clash TUN, loopback, link-local and CGNAT IPs while prioritizing Direct > Public > LAN > IPv6', () => {
    expect(stripEndpointPort('10.0.0.130:41641')).toBe('10.0.0.130');
    expect(stripEndpointPort('[2408:8256:328f:1a7::c16]:41641')).toBe('2408:8256:328f:1a7::c16');

    expect(isFilteredVirtualOrNoiseIp('172.17.0.1:41641')).toBe(true);
    expect(isFilteredVirtualOrNoiseIp('172.19.0.1:41641')).toBe(true);
    expect(isFilteredVirtualOrNoiseIp('198.18.0.1:41641')).toBe(true);
    expect(isFilteredVirtualOrNoiseIp('100.100.1.2:41641')).toBe(true);
    expect(isFilteredVirtualOrNoiseIp('127.0.0.1:41641')).toBe(true);
    expect(isFilteredVirtualOrNoiseIp('10.0.0.130:41641')).toBe(false);
    expect(isFilteredVirtualOrNoiseIp('27.38.160.167:47085')).toBe(false);

    const peer = makePeerWithEndpoints();
    const physical = extractPeerPhysicalEndpoints(peer);
    expect(physical).toEqual([
      { host: '27.38.160.167', kind: 'direct', tag: 'Direct', isPhysical: true },
      { host: '10.0.0.130', kind: 'lan', tag: 'LAN', isPhysical: true },
      { host: '2408:8256:328f:1a7::c16', kind: 'ipv6', tag: 'IPv6', isPhysical: true },
    ]);

    const candidates = buildPeerHostCandidates(peer);
    expect(candidates.map((c) => c.host)).toEqual([
      '100.121.132.55',
      'ali124.tailnet.ts.net',
      '27.38.160.167',
      '10.0.0.130',
      '2408:8256:328f:1a7::c16',
    ]);
  });

  it('defaults to MagicDNS/100.x under Scheme A, remembers per-node physical IP for non-TS-SSH after success, and keeps TS SSH on Tailscale host', async () => {
    const peer = makePeerWithEndpoints();
    const status = makeStatus([peer]);
    tailscaleActions.applyStatusUpdate(status);
    mockNative.getTailscaleStatus.mockResolvedValue(status);

    expect(resolvePreferredPeerHost(peer, getSettingsState().nodePreferredHosts)).toEqual({
      host: 'ali124.tailnet.ts.net',
      isPhysical: false,
    });

    // Connect using physical IP 27.38.160.167 with SSH Key -> connected state remembers both username & preferred host.
    await terminalActions.openSession({
      host: '27.38.160.167',
      port: 22,
      username: 'root',
      authMode: 'key',
      keyId: 'key-ed-1',
    });
    await act(async () => {
      terminalActions.handleStateChanged({
        sessionId: 'sess-ep-1',
        state: 'connected',
        detail: '',
      });
    });

    expect(findMatchingPeerForHost('27.38.160.167', [peer])?.id).toBe('peer-ali124');
    expect(getSettingsState().nodePreferredHosts['peer:peer-ali124']).toBe('27.38.160.167');
    expect(getSettingsState().nodeUsernames['peer:peer-ali124']).toBe('root');
    expect(resolvePreferredPeerHost(peer, getSettingsState().nodePreferredHosts)).toEqual({
      host: '27.38.160.167',
      isPhysical: true,
    });

    const { getByTestId } = await render(<NodesScreen />);
    await fireEvent.press(getByTestId('node-quick-ssh-peer-ali124'));

    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'ali124.tailnet.ts.net',
          authMode: 'tailscale',
        }),
      );
    });

    // Tapping standard SSH uses the remembered physical IP 27.38.160.167 with key auth.
    await fireEvent.press(getByTestId('node-ssh-peer-ali124'));
    await waitFor(() => {
      expect(getByTestId('connect-host-input').props.value).toBe('27.38.160.167');
    });
  });

  it('prefers first public endpoint (8.135.37.124) on SSH tap & auth mode switch while keeping TS SSH on MagicDNS', async () => {
    const aliPeer: TailscalePeer = {
      id: 'peer-ali-real',
      hostName: 'ali124',
      dnsName: 'izwz93jxkc1zk0ij3rxkaoz.tail6c9de4.ts.net.',
      tailscaleIPs: ['100.121.132.55'],
      os: 'linux',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
      endpoints: [
        '8.135.37.124:41641',
        '172.17.0.1:41641',
        '172.18.0.1:41641',
        '172.26.182.190:41641',
      ],
    };

    expect(extractPeerPhysicalEndpoints(aliPeer)).toEqual([
      { host: '8.135.37.124', kind: 'public', tag: 'Public', isPhysical: true },
      { host: '172.26.182.190', kind: 'lan', tag: 'LAN', isPhysical: true },
    ]);

    const status = makeStatus([aliPeer]);
    tailscaleActions.applyStatusUpdate(status);
    mockNative.getTailscaleStatus.mockResolvedValue(status);
    await terminalActions.loadKeysAndProfiles();

    const screen = await render(<NodesScreen />);
    await fireEvent.press(screen.getByTestId('node-ssh-peer-ali-real'));
    await waitFor(() => {
      expect(screen.getByTestId('connect-host-input').props.value).toBe('8.135.37.124');
    });

    // Switching auth mode to Tailscale toggles host to MagicDNS, and switching back to Password toggles to 8.135.37.124
    await fireEvent.press(screen.getByTestId('auth-mode-tailscale'));
    expect(screen.getByTestId('connect-host-input').props.value).toBe(
      'izwz93jxkc1zk0ij3rxkaoz.tail6c9de4.ts.net',
    );
    await fireEvent.press(screen.getByTestId('auth-mode-password'));
    expect(screen.getByTestId('connect-host-input').props.value).toBe('8.135.37.124');
    await fireEvent.press(screen.getByTestId('connect-modal-close'));

    // Quick Tailscale SSH still uses MagicDNS + tailscale auth mode
    await fireEvent.press(screen.getByTestId('node-quick-ssh-peer-ali-real'));
    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'izwz93jxkc1zk0ij3rxkaoz.tail6c9de4.ts.net',
          authMode: 'tailscale',
        }),
      );
    });
  });

  it('renders physical endpoint badges on NodeCard and 1-tap HostQuickChips in ConnectModal that switch authMode off tailscale', async () => {
    const peer = makePeerWithEndpoints();
    tailscaleActions.applyStatusUpdate(makeStatus([peer]));
    await terminalActions.loadKeysAndProfiles();

    const card = await render(
      <NodeCard
        peer={peer}
        isCurrentExitNode={false}
        onPressSsh={jest.fn()}
        onToggleExitNode={jest.fn()}
      />,
    );
    expect(card.getByTestId('node-endpoint-peer-ali124-27.38.160.167')).toBeTruthy();
    expect(card.getByTestId('node-endpoint-peer-ali124-10.0.0.130')).toBeTruthy();

    const onConnect = jest.fn(async () => {});
    const modal = await render(
      <ConnectModal
        visible
        prefill={{
          host: 'ali124.tailnet.ts.net',
          port: 22,
          username: 'root',
          authMode: 'tailscale',
        }}
        sshKeys={[
          {
            id: 'key-ed-1',
            name: '162-ed2551',
            algorithm: 'ed25519',
            publicKey: 'ssh-ed25519 AAAA...',
            fingerprint: 'SHA256:edfp',
            hasPassphrase: false,
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]}
        profiles={[]}
        defaultUsername="root"
        defaultKeepaliveSec={15}
        defaultAutoReconnect
        onClose={jest.fn()}
        onConnect={onConnect}
        onSaveProfile={jest.fn(async () => [])}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );

    expect(modal.getByTestId('connect-host-chip-row')).toBeTruthy();
    await fireEvent.press(modal.getByTestId('connect-host-chip-27.38.160.167'));
    expect(modal.getByTestId('connect-host-input').props.value).toBe('27.38.160.167');

    await fireEvent.press(modal.getByTestId('connect-submit-btn'));
    await waitFor(() => {
      expect(onConnect).toHaveBeenCalledWith(
        expect.objectContaining({
          host: '27.38.160.167',
          authMode: 'key',
          keyId: 'key-ed-1',
        }),
        expect.any(String),
      );
    });
  });

  it('retains cached physical endpoints when a node logs out and survives cold-start restore ordering', async () => {
    const aliOnline: TailscalePeer = {
      id: 'peer-ali-real',
      hostName: 'ali124',
      dnsName: 'izwz93jxkc1zk0ij3rxkaoz.tail6c9de4.ts.net.',
      tailscaleIPs: ['100.121.132.55'],
      os: 'linux',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
      endpoints: [
        '8.135.37.124:41641',
        '172.17.0.1:41641',
        '172.26.182.190:41641',
      ],
    };

    tailscaleActions.applyStatusUpdate(makeStatus([aliOnline]));
    expect(getSettingsState().nodeCachedEndpoints['peer:peer-ali-real']).toEqual([
      '8.135.37.124',
      '172.26.182.190',
    ]);
    expect(
      getSettingsState().nodeCachedEndpoints['dns:izwz93jxkc1zk0ij3rxkaoz.tail6c9de4.ts.net'],
    ).toEqual(['8.135.37.124', '172.26.182.190']);

    const savedSnapshot = settingsActions.getSettingsSnapshotJson();

    // Machine executes `tailscale logout` -> control plane clears live endpoints & curAddr
    const aliLoggedOut: TailscalePeer = {
      ...aliOnline,
      online: false,
      active: false,
      curAddr: '',
      endpoints: [],
    };
    const loggedOutStatus = makeStatus([aliLoggedOut]);
    mockNative.getTailscaleStatus.mockResolvedValue(loggedOutStatus);
    tailscaleActions.applyStatusUpdate(loggedOutStatus);

    const screen = await render(<NodesScreen />);
    await waitFor(() => {
      expect(screen.getByTestId('node-endpoint-peer-ali-real-8.135.37.124')).toBeTruthy();
    });
    expect(screen.getByText('Public · Cached')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('node-ssh-peer-ali-real'));
    await waitFor(() => {
      expect(screen.getByTestId('connect-host-input').props.value).toBe('8.135.37.124');
    });
    await fireEvent.press(screen.getByTestId('connect-modal-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('connect-modal')).toBeNull();
    });
    screen.unmount();

    // Simulate cold app restart where logged-out status arrives BEFORE preferences restore completes
    settingsActions.reset();
    tailscaleActions.reset();
    tailscaleActions.applyStatusUpdate(loggedOutStatus);
    const coldScreen = await render(<NodesScreen />);
    expect(coldScreen.queryByTestId('node-endpoint-peer-ali-real-8.135.37.124')).toBeNull();

    settingsActions.applyRestoredSettings(savedSnapshot);

    await waitFor(() => {
      expect(coldScreen.getByTestId('node-endpoint-peer-ali-real-8.135.37.124')).toBeTruthy();
    });
  });
});
