import React from 'react';
import { Linking } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type {
  PortForwardStatus,
  SavedPortForwardRule,
  TailscaleStatus,
} from 'tsmax-core';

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
    sftpUpload: jest.fn(async () => 'xfer-1'),
    sftpDownload: jest.fn(async () => 'xfer-2'),
    sftpCancelTransfer: jest.fn(async () => {}),
    pickLocalFile: jest.fn(async () => null),
    saveDownloadedFileAs: jest.fn(async () => true),
    startPortForward: jest.fn(),
    stopPortForward: jest.fn(async () => {}),
    stopAllPortForwards: jest.fn(async () => {}),
    listActivePortForwards: jest.fn(async () => []),
    listPortForwardRules: jest.fn(async () => []),
    savePortForwardRule: jest.fn(),
    deletePortForwardRule: jest.fn(),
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
  trustHostKey: jest.Mock;
  connectSsh: jest.Mock;
  startPortForward: jest.Mock;
  stopPortForward: jest.Mock;
  stopAllPortForwards: jest.Mock;
  listActivePortForwards: jest.Mock;
  listPortForwardRules: jest.Mock;
  savePortForwardRule: jest.Mock;
  deletePortForwardRule: jest.Mock;
  copyToClipboard: jest.Mock;
};

import NodesScreen from '../app/(tabs)/index';
import TerminalScreen from '../app/(tabs)/terminal';
import { PortForwardModal } from '../src/components/PortForwardModal';
import {
  getActiveTunnelCount,
  getPortForwardState,
  portForwardActions,
} from '../src/state/portForwardStore';
import { settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

function makeRule(overrides: Partial<SavedPortForwardRule> = {}): SavedPortForwardRule {
  return {
    id: 'pf-web',
    name: 'Web UI',
    direction: 'local',
    sshHost: 'web.ts.net',
    sshPort: 22,
    sshUsername: 'ubuntu',
    authMode: 'tailscale',
    keepaliveIntervalSec: 15,
    autoReconnect: true,
    localHost: '127.0.0.1',
    localPort: 18080,
    remoteHost: '127.0.0.1',
    remotePort: 80,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeStatus(overrides: Partial<PortForwardStatus> = {}): PortForwardStatus {
  return {
    ruleId: 'pf-web',
    direction: 'local',
    state: 'active',
    detail: null,
    boundLocalPort: 18080,
    boundRemotePort: 80,
    activeConnections: 0,
    totalConnections: 0,
    bytesTx: 0,
    bytesRx: 0,
    checkAuthUrl: null,
    lastHostKeyFingerprint: null,
    ...overrides,
  };
}

function makeTailscaleStatus(): TailscaleStatus {
  return {
    backendState: 'Running',
    networkingMode: 'userspace',
    vpnActive: false,
    tailnetConnected: true,
    authUrl: null,
    selfNode: null,
    tailnetName: 'tail1234.ts.net',
    currentAccount: 'alice@example.com',
    exitNodeId: null,
    peers: [
      {
        id: 'peer-app',
        hostName: 'app-node',
        dnsName: 'app-node.tail1234.ts.net.',
        tailscaleIPs: ['100.64.0.44'],
        os: 'linux',
        online: true,
        active: true,
        exitNode: false,
        exitNodeOption: false,
        sshHostKeys: [],
        tags: [],
      },
    ],
    profiles: [],
    error: null,
  };
}

describe('Port Forwarding Store, PortForwardModal & Nodes/Terminal Integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    mockNative.listPortForwardRules.mockResolvedValue([]);
    mockNative.listActivePortForwards.mockResolvedValue([]);
    mockNative.savePortForwardRule.mockImplementation(async (rule: SavedPortForwardRule) => [rule]);
    mockNative.deletePortForwardRule.mockResolvedValue([]);
  });

  describe('portForwardStore rules, active tunnel count & prompts', () => {
    it('loads rules, counts active states accurately, and stops active tunnel before config-changing save or delete', async () => {
      const rule = makeRule();
      mockNative.listPortForwardRules.mockResolvedValueOnce([rule]);
      mockNative.listActivePortForwards.mockResolvedValueOnce([
        makeStatus({ state: 'active', activeConnections: 2, bytesTx: 1024, bytesRx: 4096 }),
      ]);

      await portForwardActions.loadRules();
      await portForwardActions.refreshActiveStatuses();

      expect(getActiveTunnelCount(getPortForwardState().statuses)).toBe(1);

      // Table-driven active state check
      expect(
        getActiveTunnelCount({
          a: makeStatus({ ruleId: 'a', state: 'starting' }),
          b: makeStatus({ ruleId: 'b', state: 'active' }),
          c: makeStatus({ ruleId: 'c', state: 'awaiting_check' }),
          d: makeStatus({ ruleId: 'd', state: 'reconnecting' }),
          e: makeStatus({ ruleId: 'e', state: 'stopped' }),
          f: makeStatus({ ruleId: 'f', state: 'error' }),
        }),
      ).toBe(4);

      // Rename only -> does NOT stop active tunnel
      await portForwardActions.saveRule({ ...rule, name: 'Renamed Web' });
      expect(mockNative.stopPortForward).not.toHaveBeenCalled();

      // Changing remotePort while active -> MUST stop active tunnel before saving
      await portForwardActions.saveRule({ ...rule, remotePort: 8080 });
      expect(mockNative.stopPortForward).toHaveBeenCalledWith('pf-web');
      expect(getPortForwardState().statuses['pf-web'].state).toBe('stopped');

      // Deleting an active tunnel -> MUST stop active tunnel before deleting
      portForwardActions.handleStatusChanged(makeStatus({ state: 'active' }));
      mockNative.stopPortForward.mockClear();
      await portForwardActions.deleteRule('pf-web');
      expect(mockNative.stopPortForward).toHaveBeenCalledWith('pf-web');
      expect(mockNative.deletePortForwardRule).toHaveBeenCalledWith('pf-web');
      expect(getPortForwardState().rules).toHaveLength(0);
      expect(getPortForwardState().statuses['pf-web']).toBeUndefined();
    });

    it('handles startRule, stopRule, stopAll, check-mode prompt, and host-key mismatch trust flow', async () => {
      const rule = makeRule();
      mockNative.savePortForwardRule.mockResolvedValueOnce([rule]);
      await portForwardActions.saveRule(rule);

      mockNative.startPortForward.mockResolvedValueOnce('pf-web');
      await portForwardActions.startRule('pf-web');
      expect(getPortForwardState().statuses['pf-web'].state).toBe('starting');

      portForwardActions.handleAuthPrompt({
        ruleId: 'pf-web',
        banner: 'Approve check',
        authUrl: 'https://login.tailscale.com/a/pf-check',
      });
      expect(getPortForwardState().statuses['pf-web'].state).toBe('awaiting_check');
      expect(getPortForwardState().authPrompts['pf-web']?.authUrl).toBe(
        'https://login.tailscale.com/a/pf-check',
      );

      portForwardActions.handleStatusChanged(
        makeStatus({
          state: 'active',
          activeConnections: 3,
          totalConnections: 7,
          bytesTx: 2048,
          bytesRx: 8192,
        }),
      );
      expect(getPortForwardState().authPrompts['pf-web']).toBeUndefined();
      expect(getPortForwardState().statuses['pf-web'].activeConnections).toBe(3);

      // Host key mismatch -> trustHostKey -> transitions error to stopped
      portForwardActions.handleHostKeyEvent({
        ruleId: 'pf-web',
        hostPort: 'web.ts.net:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:pfNewFp',
        status: 'mismatch',
      });
      portForwardActions.handleStatusChanged(
        makeStatus({ state: 'error', detail: 'ERR_HOST_KEY_MISMATCH' }),
      );
      await portForwardActions.trustHostKey('pf-web');
      expect(mockNative.trustHostKey).toHaveBeenCalledWith('web.ts.net:22', 'SHA256:pfNewFp');
      expect(getPortForwardState().statuses['pf-web'].state).toBe('stopped');

      // stopRule & stopAll
      portForwardActions.handleStatusChanged(makeStatus({ state: 'active' }));
      await portForwardActions.stopRule('pf-web');
      expect(mockNative.stopPortForward).toHaveBeenCalledWith('pf-web');
      expect(getPortForwardState().statuses['pf-web'].state).toBe('stopped');

      portForwardActions.handleStatusChanged(makeStatus({ state: 'active' }));
      await portForwardActions.stopAll();
      expect(mockNative.stopAllPortForwards).toHaveBeenCalledTimes(1);
      expect(getActiveTunnelCount(getPortForwardState().statuses)).toBe(0);
    });
  });

  describe('PortForwardModal UI & Nodes/Terminal integration', () => {
    it('creates -L and -R rules, validates ports, toggles Start/Stop, copies address, opens browser, edits, and deletes', async () => {
      const { getByTestId, getByText } = await render(
        <PortForwardModal visible onClose={jest.fn()} />,
      );

      // Validate -R requires localPort >= 1
      await fireEvent.press(getByTestId('pf-dir-remote'));
      await fireEvent.changeText(getByTestId('pf-ssh-host-input'), 'remote.ts.net');
      await fireEvent.changeText(getByTestId('pf-local-port-input'), '0');
      await fireEvent.press(getByTestId('pf-save-only-btn'));
      expect(getByTestId('pf-modal-error')).toBeTruthy();
      expect(mockNative.savePortForwardRule).not.toHaveBeenCalled();

      // Valid -R rule save
      await fireEvent.changeText(getByTestId('pf-name-input'), 'Callback Webhook');
      await fireEvent.changeText(getByTestId('pf-local-port-input'), '9000');
      await fireEvent.changeText(getByTestId('pf-remote-port-input'), '9090');
      await fireEvent.press(getByTestId('pf-save-only-btn'));

      await waitFor(() => {
        expect(mockNative.savePortForwardRule).toHaveBeenCalledWith(
          expect.objectContaining({
            name: 'Callback Webhook',
            direction: 'remote',
            sshHost: 'remote.ts.net',
            localPort: 9000,
            remotePort: 9090,
          }),
          undefined,
        );
      });

      // Create & start -L rule
      const localRule = makeRule({ id: 'pf-local-1', name: 'Grafana', localPort: 13000, remotePort: 3000 });
      mockNative.savePortForwardRule.mockResolvedValueOnce([localRule]);
      mockNative.startPortForward.mockResolvedValueOnce('pf-local-1');

      await fireEvent.press(getByTestId('pf-dir-local'));
      await fireEvent.changeText(getByTestId('pf-name-input'), 'Grafana');
      await fireEvent.changeText(getByTestId('pf-ssh-host-input'), 'web.ts.net');
      await fireEvent.changeText(getByTestId('pf-local-port-input'), '13000');
      await fireEvent.changeText(getByTestId('pf-remote-port-input'), '3000');
      await fireEvent.press(getByTestId('pf-submit-start-btn'));

      await waitFor(() => {
        expect(mockNative.startPortForward).toHaveBeenCalledWith(
          expect.objectContaining({
            direction: 'local',
            localPort: 13000,
            remotePort: 3000,
          }),
        );
      });

      // Emit active status with traffic stats -> Copy Address & Open in Browser appear
      await act(async () => {
        portForwardActions.handleStatusChanged(
          makeStatus({
            ruleId: 'pf-local-1',
            state: 'active',
            boundLocalPort: 13000,
            boundRemotePort: 3000,
            activeConnections: 2,
            totalConnections: 5,
            bytesTx: 1024,
            bytesRx: 2048,
          }),
        );
      });

      expect(getByTestId('pf-active-count-badge')).toHaveTextContent('1 active');
      expect(getByText(/2 active \(5 total\)/)).toBeTruthy();

      await fireEvent.press(getByTestId('pf-copy-pf-local-1'));
      await waitFor(() => {
        expect(mockNative.copyToClipboard).toHaveBeenCalledWith('127.0.0.1:13000');
        expect(getByTestId('pf-copied-notice')).toBeTruthy();
      });

      await fireEvent.press(getByTestId('pf-open-browser-pf-local-1'));
      await waitFor(() => {
        expect(Linking.openURL).toHaveBeenCalledWith('http://127.0.0.1:13000');
      });

      // Check-mode prompt & host-key banner inside modal
      await act(async () => {
        portForwardActions.handleAuthPrompt({
          ruleId: 'pf-local-1',
          banner: 'Approve PF check',
          authUrl: 'https://login.tailscale.com/a/pf-modal-check',
        });
        portForwardActions.handleHostKeyEvent({
          ruleId: 'pf-local-1',
          hostPort: 'web.ts.net:22',
          keyType: 'ssh-ed25519',
          fingerprint: 'SHA256:modalFp',
          status: 'mismatch',
        });
      });

      expect(getByTestId('pf-auth-prompt-pf-local-1')).toBeTruthy();
      await fireEvent.press(getByTestId('approve-check-mode-btn'));
      expect(Linking.openURL).toHaveBeenCalledWith(
        'https://login.tailscale.com/a/pf-modal-check',
      );

      await fireEvent.press(getByTestId('pf-trust-host-key-pf-local-1'));
      await waitFor(() => {
        expect(mockNative.trustHostKey).toHaveBeenCalledWith('web.ts.net:22', 'SHA256:modalFp');
      });

      // Edit & Delete
      await fireEvent.press(getByTestId('pf-edit-pf-local-1'));
      expect(getByTestId('pf-name-input').props.value).toBe('Grafana');
      await fireEvent.press(getByTestId('pf-cancel-edit-btn'));

      // Stop then Delete
      await act(async () => {
        portForwardActions.handleStatusChanged(
          makeStatus({ ruleId: 'pf-local-1', state: 'active', boundLocalPort: 13000 }),
        );
      });
      await fireEvent.press(getByTestId('pf-toggle-pf-local-1'));
      expect(mockNative.stopPortForward).toHaveBeenCalledWith('pf-local-1');

      await fireEvent.press(getByTestId('pf-delete-pf-local-1'));
      await waitFor(() => {
        expect(mockNative.deletePortForwardRule).toHaveBeenCalledWith('pf-local-1');
      });
    });

    it('opens PortForwardModal prefilled from NodeCard Forward and TerminalTabBar port-forward-button', async () => {
      tailscaleActions.applyStatusUpdate(makeTailscaleStatus());
      const nodesView = await render(<NodesScreen />);

      await fireEvent.press(nodesView.getByTestId('node-forward-peer-app'));
      expect(nodesView.getByTestId('port-forward-modal')).toBeTruthy();
      expect(nodesView.getByTestId('pf-ssh-host-input').props.value).toBe(
        'app-node.tail1234.ts.net',
      );
      await fireEvent.press(nodesView.getByTestId('pf-modal-close'));

      mockNative.connectSsh.mockResolvedValueOnce('sess-term-pf');
      await act(async () => {
        await terminalActions.openSession(
          {
            host: 'db.ts.net',
            port: 2222,
            username: 'postgres',
            authMode: 'tailscale',
          },
          'db',
        );
      });

      const termView = await render(<TerminalScreen />);
      await fireEvent.press(termView.getByTestId('port-forward-button'));
      expect(termView.getByTestId('port-forward-modal')).toBeTruthy();
      expect(termView.getByTestId('pf-ssh-host-input').props.value).toBe('db.ts.net');
      expect(termView.getByTestId('pf-ssh-port-input').props.value).toBe('2222');
      expect(termView.getByTestId('pf-ssh-username-input').props.value).toBe('postgres');
    });
  });
});
