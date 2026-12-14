import React from 'react';
import { fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { SshConnectionProfile, TailscalePeer, TailscaleStatus } from 'tsmax-core';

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
    startInteractiveLogin: jest.fn(async () => 'https://login.tailscale.com/a/first-run'),
    logoutTailscale: jest.fn(async () => {}),
    switchProfile: jest.fn(async () => {}),
    addProfile: jest.fn(async () => {}),
    setExitNode: jest.fn(async () => {}),
    connectSsh: jest.fn(async () => 'ssh-sess-u1'),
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
    sftpConnect: jest.fn(async () => 'sftp-u1'),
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
    startPortForward: jest.fn(async () => 'pf-u1'),
    stopPortForward: jest.fn(async () => {}),
    stopAllPortForwards: jest.fn(async () => {}),
    listActivePortForwards: jest.fn(async () => []),
    listPortForwardRules: jest.fn(async () => []),
    savePortForwardRule: jest.fn(async () => []),
    deletePortForwardRule: jest.fn(async () => []),
    copyToClipboard: jest.fn(async () => {}),
    getAppPreferencesJson: jest.fn(async () => '{}'),
    saveAppPreferencesJson: jest.fn(async () => {}),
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
  startInteractiveLogin: jest.Mock;
  getTailscaleStatus: jest.Mock;
  connectSsh: jest.Mock;
  saveAppPreferencesJson: jest.Mock;
  getAppPreferencesJson: jest.Mock;
};

import NodesScreen from '../app/(tabs)/index';
import { getPortForwardState, portForwardActions } from '../src/state/portForwardStore';
import { getSettingsState, settingsActions } from '../src/state/settingsStore';
import { getSftpState, sftpActions } from '../src/state/sftpStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';
import {
  buildUsernameQuickChips,
  resolveNodeUsernameWithSource,
} from '../src/utils/nodeUsername';

const samplePeer: TailscalePeer = {
  id: 'peer-ubuntu-1',
  hostName: 'dev-vm',
  dnsName: 'dev-vm.tail1234.ts.net.',
  tailscaleIPs: ['100.64.0.42'],
  os: 'linux',
  online: true,
  active: true,
  exitNode: false,
  exitNodeOption: false,
  sshHostKeys: [],
  tags: [],
};

const sampleProfile: SshConnectionProfile = {
  id: 'prof-dev',
  name: 'Dev VM Profile',
  host: 'dev-vm.tail1234.ts.net',
  port: 22,
  username: 'ubuntu',
  authMode: 'tailscale',
  keepaliveIntervalSec: 15,
  autoReconnect: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function makeStatus(overrides: Partial<TailscaleStatus> = {}): TailscaleStatus {
  return {
    backendState: 'Running',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: true,
    authUrl: null,
    selfNode: {
      id: 'self-1',
      hostName: 'phone',
      dnsName: 'phone.tail1234.ts.net.',
      tailscaleIPs: ['100.122.34.86'],
      os: 'android',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
    },
    tailnetName: 'tail1234.ts.net',
    currentAccount: 'baby@example.com',
    exitNodeId: null,
    peers: [samplePeer],
    profiles: [],
    error: null,
    ...overrides,
  };
}

describe('Per-node username 4-tier priority, auto-memory, quick chips & onboarding', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    mockNative.getTailscaleStatus.mockResolvedValue(makeStatus());
    mockNative.connectSsh.mockResolvedValue('ssh-sess-u1');
  });

  it('resolves username in 4-tier priority: node > profile > fallback default', () => {
    // Tier 4: unseen host uses Settings defaultUsername
    expect(
      resolveNodeUsernameWithSource({
        peer: samplePeer,
        nodeUsernames: {},
        matchedProfile: null,
        defaultUsername: 'debian',
      }),
    ).toEqual({ username: 'debian', source: 'default' });

    // Tier 2: saved profile beats settings default
    expect(
      resolveNodeUsernameWithSource({
        peer: samplePeer,
        nodeUsernames: {},
        matchedProfile: sampleProfile,
        defaultUsername: 'debian',
      }),
    ).toEqual({ username: 'ubuntu', source: 'profile' });

    // Tier 1: per-node remembered/selected username beats saved profile & default
    expect(
      resolveNodeUsernameWithSource({
        peer: samplePeer,
        nodeUsernames: { [`peer:${samplePeer.id}`]: 'baby' },
        matchedProfile: sampleProfile,
        defaultUsername: 'debian',
      }),
    ).toEqual({ username: 'baby', source: 'node' });
  });

  it('auto-remembers successful SSH, SFTP, and Port Forward logins per node and populates quick chips', async () => {
    tailscaleActions.applyStatusUpdate(makeStatus());

    // 1. Successful SSH session remembers username for both host and matching peer
    await terminalActions.openSession({
      host: 'dev-vm.tail1234.ts.net',
      port: 22,
      username: 'baby',
      authMode: 'tailscale',
    });
    terminalActions.handleStateChanged({
      sessionId: 'ssh-sess-u1',
      state: 'connected',
      detail: null,
    });

    expect(getSettingsState().nodeUsernames[`peer:${samplePeer.id}`]).toBe('baby');
    expect(getSettingsState().nodeUsernames['host:100.64.0.42']).toBe('baby');
    expect(getSettingsState().usernameHistory[0]).toBe('baby');
    expect(mockNative.saveAppPreferencesJson).toHaveBeenCalled();

    // 2. Successful SFTP session records its username in history and per-node map
    await sftpActions.connect({
      host: '100.64.0.42',
      port: 22,
      username: 'deploy',
      authMode: 'tailscale',
    });
    sftpActions.handleStateChanged({
      connId: 'sftp-u1',
      state: 'connected',
      detail: '/home/deploy',
    });
    expect(getSettingsState().nodeUsernames[`peer:${samplePeer.id}`]).toBe('deploy');
    expect(getSettingsState().usernameHistory.slice(0, 2)).toEqual(['deploy', 'baby']);

    // 3. Successful Port Forward tunnel updates per-node map
    await portForwardActions.startRule({
      direction: 'local',
      sshHost: 'dev-vm.tail1234.ts.net',
      sshPort: 22,
      sshUsername: 'ops',
      authMode: 'tailscale',
      localPort: 8080,
      remoteHost: '127.0.0.1',
      remotePort: 80,
    });
    portForwardActions.handleStatusChanged({
      ruleId: 'pf-u1',
      direction: 'local',
      state: 'active',
      detail: null,
      boundLocalPort: 8080,
      boundRemotePort: 80,
      activeConnections: 0,
      totalConnections: 0,
      bytesTx: 0,
      bytesRx: 0,
      checkAuthUrl: null,
      lastHostKeyFingerprint: null,
    });
    expect(getSettingsState().nodeUsernames[`peer:${samplePeer.id}`]).toBe('ops');

    // Quick chips aggregate node user, matching host profile user, history, other profiles, default, and root
    const chips = buildUsernameQuickChips({
      peer: samplePeer,
      nodeUsernames: getSettingsState().nodeUsernames,
      usernameHistory: getSettingsState().usernameHistory,
      profiles: [sampleProfile],
      defaultUsername: 'admin',
      peers: [samplePeer],
    });
    expect(chips).toEqual(['ops', 'ubuntu', 'deploy', 'baby', 'admin', 'root']);
  });

  it('allows switching per-node username on NodeCard and uses it across Quick SSH, SFTP, and Port Forward', async () => {
    settingsActions.setDefaultUsername('newbox');
    settingsActions.setNodeUsernameForPeer(samplePeer, 'baby');
    tailscaleActions.applyStatusUpdate(makeStatus());

    const { getByTestId } = await render(<NodesScreen />);

    // Quick Tailscale SSH uses remembered per-node user 'baby' instead of settings default 'newbox'
    await fireEvent.press(getByTestId(`node-quick-ssh-${samplePeer.id}`));
    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenCalledWith(
        expect.objectContaining({
          host: 'dev-vm.tail1234.ts.net',
          username: 'baby',
          authMode: 'tailscale',
        }),
      );
    });

    // Quick switch to 'root' on NodeCard
    await fireEvent.press(getByTestId(`node-user-quick-root-${samplePeer.id}`));
    expect(getSettingsState().nodeUsernames[`peer:${samplePeer.id}`]).toBe('root');

    // Quick Tailscale SSH now uses 'root'
    await fireEvent.press(getByTestId(`node-quick-ssh-${samplePeer.id}`));
    await waitFor(() => {
      expect(mockNative.connectSsh).toHaveBeenLastCalledWith(
        expect.objectContaining({
          host: 'dev-vm.tail1234.ts.net',
          username: 'root',
        }),
      );
    });

    // Inline editor custom username switch back to 'debian'
    await fireEvent.press(getByTestId(`node-user-chip-${samplePeer.id}`));
    await fireEvent.changeText(
      getByTestId(`node-user-custom-input-${samplePeer.id}`),
      'debian',
    );
    await fireEvent.press(getByTestId(`node-user-save-${samplePeer.id}`));
    expect(getSettingsState().nodeUsernames[`peer:${samplePeer.id}`]).toBe('debian');

    // Files & Port Forward prefills read 'debian', and ConnectModal renders username quick chips
    await fireEvent.press(getByTestId(`node-files-${samplePeer.id}`));
    expect(getSftpState().connectModalPrefill?.username).toBe('debian');

    await fireEvent.press(getByTestId(`node-forward-${samplePeer.id}`));
    expect(getPortForwardState().modalPrefill?.sshUsername).toBe('debian');

    await fireEvent.press(getByTestId(`node-ssh-${samplePeer.id}`));
    const modal = getByTestId('connect-modal');
    expect(within(modal).getByTestId('connect-username-input').props.value).toBe('debian');
    expect(within(modal).getByTestId('connect-user-chip-baby')).toBeTruthy();
    await fireEvent.press(within(modal).getByTestId('connect-user-chip-baby'));
    expect(within(modal).getByTestId('connect-username-input').props.value).toBe('baby');
  });

  it('shows first-time onboarding guide when empty and allows direct Sign In even while Tailscale switch is OFF', async () => {
    tailscaleActions.applyStatusUpdate(
      makeStatus({
        backendState: 'Stopped',
        tailnetConnected: false,
        selfNode: null,
        tailnetName: null,
        currentAccount: null,
        peers: [],
      }),
    );

    const { getByTestId } = await render(<NodesScreen />);

    expect(getByTestId('onboarding-guide-card')).toBeTruthy();
    expect(getByTestId('interactive-login-btn')).toBeTruthy();
    expect(getByTestId('open-tailnet-switcher-btn')).toBeTruthy();

    await fireEvent.press(getByTestId('interactive-login-btn'));
    await waitFor(() => {
      expect(mockNative.startInteractiveLogin).toHaveBeenCalledTimes(1);
    });
  });

  it('persists and restores nodeUsernames and usernameHistory in settings snapshot', async () => {
    settingsActions.recordSuccessfulLogin('prod.ts.net', 'baby', [samplePeer]);
    const snap = settingsActions.getSettingsSnapshotJson();

    settingsActions.reset();
    expect(getSettingsState().nodeUsernames).toEqual({});

    expect(settingsActions.applyRestoredSettings(snap)).toBe(true);
    expect(getSettingsState().nodeUsernames['host:prod.ts.net']).toBe('baby');
    expect(getSettingsState().usernameHistory).toContain('baby');

    mockNative.getAppPreferencesJson.mockResolvedValueOnce(snap);
    settingsActions.reset();
    await settingsActions.loadPreferences();
    expect(getSettingsState().nodeUsernames['host:prod.ts.net']).toBe('baby');
  });
});
