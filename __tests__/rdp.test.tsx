import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { RdpConnectionProfile, TailscalePeer } from 'tsmax-core';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: mockNavigate,
    push: mockNavigate,
  }),
  useFocusEffect: (cb: () => void | (() => void)) => {
    const ReactActual = require('react');
    ReactActual.useEffect(() => cb(), []);
  },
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
    getTailscaleStatus: jest.fn(async () => ({
      backendState: 'Running',
      networkingMode: 'userspace',
      vpnActive: false,
      tailnetConnected: true,
      authUrl: null,
      selfNode: null,
      tailnetName: 'example.ts.net',
      currentAccount: 'user@example.com',
      exitNodeId: null,
      peers: [],
      profiles: [],
      error: null,
    })),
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
    sftpConnect: jest.fn(),
    sftpDisconnect: jest.fn(),
    sftpGetSnapshot: jest.fn(),
    sftpListDir: jest.fn(),
    sftpMkdir: jest.fn(),
    sftpRename: jest.fn(),
    sftpDelete: jest.fn(),
    sftpReadTextFile: jest.fn(),
    sftpWriteTextFile: jest.fn(),
    sftpUpload: jest.fn(),
    sftpDownload: jest.fn(),
    sftpCancelTransfer: jest.fn(),
    pickLocalFile: jest.fn(),
    saveDownloadedFileAs: jest.fn(),
    startPortForward: jest.fn(),
    stopPortForward: jest.fn(),
    stopAllPortForwards: jest.fn(),
    listActivePortForwards: jest.fn(async () => []),
    listPortForwardRules: jest.fn(async () => []),
    savePortForwardRule: jest.fn(async () => []),
    deletePortForwardRule: jest.fn(async () => []),
    copyToClipboard: jest.fn(async () => {}),
    taildropListTargets: jest.fn(async () => []),
    taildropSendFile: jest.fn(),
    taildropCancelSend: jest.fn(),
    taildropListReceived: jest.fn(async () => []),
    taildropDeleteReceived: jest.fn(),
    openLocalFile: jest.fn(),
    shareLocalFile: jest.fn(),
    addTailnetProfile: jest.fn(),
    loginWithAuthKey: jest.fn(),
    deleteTailnetProfile: jest.fn(),
    closeAllSshSessions: jest.fn(),
    getSecuritySettings: jest.fn(),
    openNotificationSettings: jest.fn(),
    getAppPreferencesJson: jest.fn(async () => '{}'),
    saveAppPreferencesJson: jest.fn(async () => {}),
    setSecuritySettings: jest.fn(),
    authenticateBiometric: jest.fn(),
    exportSshPrivateKey: jest.fn(),
    exportEncryptedBackup: jest.fn(),
    pickBackupFile: jest.fn(),
    inspectEncryptedBackup: jest.fn(),
    importEncryptedBackupFromContent: jest.fn(),
    rdpConnect: jest.fn(async () => 'rdp-1'),
    rdpDisconnect: jest.fn(async () => {}),
    rdpDisconnectAll: jest.fn(async () => {}),
    rdpGetSnapshot: jest.fn(),
    rdpSendMouseMove: jest.fn(async () => {}),
    rdpSendMouseButton: jest.fn(async () => {}),
    rdpSendMouseWheel: jest.fn(async () => {}),
    rdpSendKeyScancode: jest.fn(async () => {}),
    rdpSendUnicodeText: jest.fn(async () => {}),
    rdpResize: jest.fn(async () => {}),
    rdpSetClipboard: jest.fn(async () => {}),
    rdpTrustCert: jest.fn(async () => {}),
    listRdpProfiles: jest.fn(async () => []),
    saveRdpProfile: jest.fn(async (json: string) => [JSON.parse(json)]),
    deleteRdpProfile: jest.fn(async () => []),
    setScreenOrientation: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  };
  return {
    __esModule: true,
    default: api,
    TsmaxCoreModule: api,
    ...api,
    TsmaxTerminalView: () => null,
    TsmaxRdpView: (props: any) =>
      ReactActual.createElement(View, { testID: 'mock-rdp-view', ...props }),
  };
});

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as Record<string, jest.Mock>;

import DesktopScreen from '../app/(tabs)/desktop';
import { NodeCard } from '../src/components/NodeCard';
import { RdpConnectModal } from '../src/components/RdpConnectModal';
import { getRdpState, rdpActions } from '../src/state/rdpStore';

describe('Remote Desktop (RDP) store, modal, screen, and NodeCard', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    rdpActions.resetForTest();
  });

  it('buffers pending state and cert events before rdpConnect resolves', async () => {
    mockNative.rdpConnect.mockImplementationOnce(async () => {
      rdpActions.handleStateChanged({
        sessionId: 'rdp-race-1',
        state: 'connected',
        detail: null,
      });
      rdpActions.handleCertEvent({
        sessionId: 'rdp-race-1',
        hostPort: '100.64.0.9:3389',
        fingerprint: 'abcdef1234',
        status: 'trusted_new',
      });
      return 'rdp-race-1';
    });

    await rdpActions.openSession({
      sessionId: 'rdp-race-1',
      host: '100.64.0.9',
      port: 3389,
      username: 'baby',
      password: 'pw',
    });

    const st = getRdpState();
    expect(st.activeSessionId).toBe('rdp-race-1');
    expect(st.tabs[0].state).toBe('connected');
    expect(st.tabs[0].certFingerprint).toBe('abcdef1234');
    expect(st.certEvents['rdp-race-1'].status).toBe('trusted_new');
  });

  it('copies remote clipboard when active session emits clipboard text', async () => {
    await rdpActions.openSession({
      host: '100.64.0.9',
      port: 3389,
      username: 'baby',
      password: 'pw',
    });

    await act(async () => {
      rdpActions.handleClipboard({ sessionId: 'rdp-1', text: 'hello from gnome' });
    });

    expect(mockNative.copyToClipboard).toHaveBeenCalledWith('hello from gnome');
    expect(getRdpState().lastClipboardNotice).toContain('remote desktop');
  });

  it('validates fields and saves profile on RdpConnectModal submit', async () => {
    const onConnect = jest.fn(async (_cfg: any, _title?: string) => {});
    const onSaveProfile = jest.fn(async (prof: RdpConnectionProfile, _password?: string) => [prof]);
    const onClose = jest.fn();

    const { getByTestId } = await render(
      <RdpConnectModal
        visible
        prefill={{ host: '100.64.0.8', port: 3389, username: 'baby' }}
        profiles={[]}
        defaultUsername="baby"
        onClose={onClose}
        onConnect={onConnect}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={jest.fn(async () => [])}
      />,
    );

    // Missing password shows validation error.
    await fireEvent.press(getByTestId('rdp-connect-submit-btn'));
    expect(getByTestId('rdp-connect-error')).toBeTruthy();

    await fireEvent.changeText(getByTestId('rdp-password-input'), 'secret123');
    await fireEvent.press(getByTestId('rdp-res-1600x900'));
    await fireEvent(getByTestId('rdp-save-profile-switch'), 'valueChange', true);
    await fireEvent(getByTestId('rdp-save-password-switch'), 'valueChange', true);
    await fireEvent.press(getByTestId('rdp-connect-submit-btn'));

    await waitFor(() => {
      expect(onSaveProfile).toHaveBeenCalledTimes(1);
      expect(onConnect).toHaveBeenCalledTimes(1);
    });
    expect(onConnect.mock.calls[0][0]).toMatchObject({
      host: '100.64.0.8',
      port: 3389,
      username: 'baby',
      password: 'secret123',
      width: 1600,
      height: 900,
    });
    expect(onSaveProfile.mock.calls[0][1]).toBe('secret123');
  });

  it('renders DesktopScreen empty state, active canvas controls, cert mismatch banner, and fullscreen toggle', async () => {
    const { getByTestId, queryByTestId } = await render(<DesktopScreen />);
    expect(getByTestId('rdp-empty-state')).toBeTruthy();

    await act(async () => {
      await rdpActions.openSession({
        host: '100.64.0.9',
        port: 3389,
        username: 'baby',
        password: 'pw',
      });
    });

    expect(getByTestId('mock-rdp-view')).toBeTruthy();

    // Toggle Trackpad -> Touch
    await fireEvent.press(getByTestId('rdp-mode-toggle-btn'));
    expect(getRdpState().inputMode).toBe('touch');

    // Toggle landscape orientation
    await fireEvent.press(getByTestId('rdp-rotate-btn'));
    await waitFor(() => {
      expect(mockNative.setScreenOrientation).toHaveBeenCalledWith('landscape');
    });

    // Quick GNOME Terminal combo (Ctrl+Alt+T)
    await fireEvent.press(getByTestId('rdp-combo-gnome-terminal'));
    await waitFor(() => {
      expect(mockNative.rdpSendKeyScancode).toHaveBeenCalled();
    });

    // Certificate mismatch banner & Trust action
    await act(async () => {
      rdpActions.handleCertEvent({
        sessionId: 'rdp-1',
        hostPort: '100.64.0.9:3389',
        fingerprint: 'deadbeef',
        status: 'mismatch',
      });
      rdpActions.handleStateChanged({
        sessionId: 'rdp-1',
        state: 'error',
        detail: 'ERR_RDP_CERT_MISMATCH: cert changed',
      });
    });
    expect(getByTestId('rdp-cert-mismatch-banner')).toBeTruthy();

    mockNative.rdpConnect.mockResolvedValueOnce('rdp-2');
    await fireEvent.press(getByTestId('rdp-trust-cert-btn'));
    await waitFor(() => {
      expect(mockNative.rdpTrustCert).toHaveBeenCalledWith('100.64.0.9:3389', 'deadbeef');
    });

    // Fullscreen toggle rotates to landscape, hides toolbar, and shows exit pill
    mockNative.setScreenOrientation.mockClear();
    await fireEvent.press(getByTestId('rdp-fullscreen-btn'));
    expect(getRdpState().fullscreen).toBe(true);
    expect(getRdpState().orientation).toBe('landscape');
    await waitFor(() => {
      expect(mockNative.setScreenOrientation).toHaveBeenCalledWith('landscape');
    });
    expect(queryByTestId('rdp-mode-toggle-btn')).toBeNull();
    expect(getByTestId('rdp-exit-fullscreen-btn')).toBeTruthy();

    mockNative.setScreenOrientation.mockClear();
    await fireEvent.press(getByTestId('rdp-exit-fullscreen-btn'));
    expect(getRdpState().fullscreen).toBe(false);
    expect(getRdpState().orientation).toBe('portrait');
    await waitFor(() => {
      expect(mockNative.setScreenOrientation).toHaveBeenCalledWith('portrait');
    });
    expect(getByTestId('rdp-mode-toggle-btn')).toBeTruthy();
  });

  it('triggers onPressDesktop from NodeCard Desktop button', async () => {
    const peer: TailscalePeer = {
      id: 'node-1',
      hostName: 'ubuntu-gnome',
      dnsName: 'ubuntu-gnome.ts.net.',
      tailscaleIPs: ['100.64.0.5'],
      os: 'linux',
      online: true,
      active: true,
      exitNode: false,
      exitNodeOption: false,
      sshHostKeys: [],
      tags: [],
    };
    const onPressDesktop = jest.fn();

    const { getByTestId } = await render(
      <NodeCard
        peer={peer}
        isCurrentExitNode={false}
        onPressSsh={jest.fn()}
        onPressDesktop={onPressDesktop}
        onToggleExitNode={jest.fn()}
      />,
    );

    await fireEvent.press(getByTestId('node-desktop-node-1'));
    expect(onPressDesktop).toHaveBeenCalledWith(peer);
  });

  it('edits and deletes saved desktop profiles from DesktopScreen and RdpConnectModal', async () => {
    const savedProfile: RdpConnectionProfile = {
      id: 'rdp-prof-del-1',
      name: 'GNOME Workstation',
      host: '100.64.0.7',
      port: 3389,
      username: 'baby',
      width: 1280,
      height: 720,
      hasSavedPassword: true,
      createdAt: '2026-12-29T00:00:00Z',
      updatedAt: '2026-12-29T00:00:00Z',
    };

    mockNative.listRdpProfiles.mockResolvedValueOnce([savedProfile]);
    await rdpActions.loadProfiles();

    const { getByTestId, queryByTestId } = await render(<DesktopScreen />);
    expect(getByTestId('rdp-quick-profile-rdp-prof-del-1')).toBeTruthy();

    await fireEvent.press(getByTestId('rdp-quick-edit-rdp-prof-del-1'));
    expect(getRdpState().connectModalOpen).toBe(true);
    expect(getRdpState().connectModalPrefill?.profile?.id).toBe('rdp-prof-del-1');

    mockNative.deleteRdpProfile.mockResolvedValueOnce([]);
    await fireEvent.press(getByTestId('rdp-quick-delete-rdp-prof-del-1'));
    await waitFor(() => {
      expect(mockNative.deleteRdpProfile).toHaveBeenCalledWith('rdp-prof-del-1');
      expect(queryByTestId('rdp-quick-profile-rdp-prof-del-1')).toBeNull();
    });

    const onDeleteProfile = jest.fn(async (_id: string) => []);
    const modal = await render(
      <RdpConnectModal
        visible
        prefill={{ profile: savedProfile }}
        profiles={[savedProfile]}
        defaultUsername="baby"
        onClose={jest.fn()}
        onConnect={jest.fn(async () => {})}
        onSaveProfile={jest.fn(async (prof) => [prof])}
        onDeleteProfile={onDeleteProfile}
      />,
    );

    await fireEvent.press(modal.getByTestId('rdp-profile-delete-rdp-prof-del-1'));
    await waitFor(() => {
      expect(onDeleteProfile).toHaveBeenCalledWith('rdp-prof-del-1');
    });
  });
});
