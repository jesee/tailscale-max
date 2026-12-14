import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import type {
  SftpFileEntry,
  SftpListResponse,
  SshConnectionProfile,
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
    sftpConnect: jest.fn(),
    sftpDisconnect: jest.fn(async () => {}),
    sftpGetSnapshot: jest.fn(),
    sftpListDir: jest.fn(),
    sftpMkdir: jest.fn(async () => {}),
    sftpRename: jest.fn(async () => {}),
    sftpDelete: jest.fn(async () => {}),
    sftpReadTextFile: jest.fn(),
    sftpWriteTextFile: jest.fn(async () => {}),
    sftpUpload: jest.fn(),
    sftpDownload: jest.fn(),
    sftpCancelTransfer: jest.fn(async () => {}),
    pickLocalFile: jest.fn(),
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
      biometricAvailable: false,
      hasHardware: false,
      enrolled: false,
      deviceCredentialAvailable: false,
      statusCode: 'no_hardware',
      launchLockEnabled: false,
      keyProtectEnabled: false,
    })),
    setSecuritySettings: jest.fn(),
    authenticateBiometric: jest.fn(async () => ({ success: true, degraded: true })),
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
    TsmaxTerminalView: () => null,
  };
});

const mockNative = jest.requireMock('tsmax-core').TsmaxCoreModule as {
  trustHostKey: jest.Mock;
  listConnectionProfiles: jest.Mock;
  sftpConnect: jest.Mock;
  sftpDisconnect: jest.Mock;
  sftpListDir: jest.Mock;
  sftpMkdir: jest.Mock;
  sftpRename: jest.Mock;
  sftpDelete: jest.Mock;
  sftpReadTextFile: jest.Mock;
  sftpWriteTextFile: jest.Mock;
  sftpUpload: jest.Mock;
  sftpDownload: jest.Mock;
  sftpCancelTransfer: jest.Mock;
  pickLocalFile: jest.Mock;
  saveDownloadedFileAs: jest.Mock;
};

import FilesScreen from '../app/(tabs)/files';
import { SftpBrowserView } from '../src/components/SftpBrowserView';
import { SftpTextEditorModal } from '../src/components/SftpTextEditorModal';
import { portForwardActions } from '../src/state/portForwardStore';
import { settingsActions } from '../src/state/settingsStore';
import { getSftpState, sftpActions } from '../src/state/sftpStore';
import { taildropActions } from '../src/state/taildropStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEntry(overrides: Partial<SftpFileEntry> = {}): SftpFileEntry {
  return {
    name: 'nginx.conf',
    path: '/home/ubuntu/nginx.conf',
    size: 512,
    mode: '-rw-r--r--',
    modeOctal: '0644',
    modTime: '2026-12-13T12:00:00Z',
    isDir: false,
    isSymlink: false,
    linkTarget: '',
    ...overrides,
  };
}

function makeStatusWithOnlinePeer(): TailscaleStatus {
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
        id: 'peer-web',
        hostName: 'web-srv',
        dnsName: 'web-srv.tail1234.ts.net.',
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
    profiles: [],
    error: null,
  };
}

const sampleListing: SftpListResponse = {
  path: '/home/ubuntu',
  entries: [
    makeEntry({
      name: 'etc',
      path: '/home/ubuntu/etc',
      size: 4096,
      mode: 'drwxr-xr-x',
      modeOctal: '0755',
      isDir: true,
    }),
    makeEntry({
      name: 'current',
      path: '/home/ubuntu/current',
      size: 16,
      mode: 'Lrwxrwxrwx',
      modeOctal: '0777',
      isSymlink: true,
      linkTarget: '/opt/releases/v2',
    }),
    makeEntry({
      name: 'nginx.conf',
      path: '/home/ubuntu/nginx.conf',
      size: 1024,
    }),
  ],
};

describe('SFTP Store, FilesScreen, SftpBrowserView & SftpTextEditorModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    taildropActions.reset();
    mockNative.sftpListDir.mockResolvedValue(sampleListing);
  });

  describe('sftpStore lifecycle, early buffering & host-key/reconnect resilience', () => {
    it('buffers early auth/state/hostKey events before sftpConnect resolves and auto-lists homeDir', async () => {
      const d = deferred<string>();
      mockNative.sftpConnect.mockReturnValueOnce(d.promise);

      const connectPromise = sftpActions.connect({
        connId: 'sftp-early',
        host: 'web-srv.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
        acceptUnknownHost: true,
      });

      // Events arrive before sftpConnect promise resolves across RN bridge
      sftpActions.handleAuthPrompt({
        connId: 'sftp-early',
        banner: 'Check required',
        authUrl: 'https://login.tailscale.com/a/sftpcheck',
      });
      sftpActions.handleStateChanged({
        connId: 'sftp-early',
        state: 'connected',
        detail: '/home/ubuntu',
      });

      d.resolve('sftp-early');
      await connectPromise;

      await waitFor(() => {
        expect(mockNative.sftpListDir).toHaveBeenCalledWith('sftp-early', '~');
      });

      const st = getSftpState();
      expect(st.connId).toBe('sftp-early');
      expect(st.state).toBe('connected');
      expect(st.homeDir).toBe('/home/ubuntu');
      expect(st.checkAuthUrl).toBeNull();
      expect(st.currentPath).toBe('/home/ubuntu');
      expect(st.entries).toHaveLength(3);
    });

    it('handles host-key mismatch -> trustHostKey -> reconnect preserving launch config and ignores closed conn tombstones', async () => {
      mockNative.sftpConnect
        .mockResolvedValueOnce('sftp-hk-1')
        .mockResolvedValueOnce('sftp-hk-1');

      await sftpActions.connect({
        connId: 'sftp-hk-1',
        profileId: 'prof-sftp',
        host: 'srv.ts.net',
        port: 2222,
        username: 'ops',
        authMode: 'key',
        keyId: 'key-ed-1',
        acceptUnknownHost: false,
        keepaliveIntervalSec: 30,
        autoReconnect: false,
      });

      sftpActions.handleHostKeyEvent({
        connId: 'sftp-hk-1',
        hostPort: 'srv.ts.net:2222',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:rotatedKey',
        status: 'mismatch',
      });
      sftpActions.handleStateChanged({
        connId: 'sftp-hk-1',
        state: 'error',
        detail: 'ERR_HOST_KEY_MISMATCH',
      });

      await sftpActions.trustHostKey();
      expect(mockNative.trustHostKey).toHaveBeenCalledWith(
        'srv.ts.net:2222',
        'SHA256:rotatedKey',
      );
      expect(getSftpState().hostKeyEvent).toBeNull();
      expect(getSftpState().state).toBe('disconnected');

      await sftpActions.reconnect();
      expect(mockNative.sftpConnect).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          profileId: 'prof-sftp',
          host: 'srv.ts.net',
          port: 2222,
          username: 'ops',
          authMode: 'key',
          keyId: 'key-ed-1',
          acceptUnknownHost: false,
          keepaliveIntervalSec: 30,
          autoReconnect: false,
        }),
      );

      await sftpActions.disconnect();
      expect(getSftpState().connId).toBeNull();

      // Delayed event for closed connId must be ignored by tombstone
      sftpActions.handleStateChanged({
        connId: 'sftp-hk-1',
        state: 'error',
        detail: 'late close error',
      });
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-hk-1');
      await sftpActions.connect({
        connId: 'sftp-hk-1',
        host: 'srv.ts.net',
        port: 2222,
        username: 'ops',
        authMode: 'tailscale',
      });
      expect(getSftpState().state).toBe('connecting');
      expect(getSftpState().detail).toBeNull();
    });
  });

  describe('FilesScreen launcher, active state banners & Taildrop placeholder', () => {
    it('renders launcher profiles/peers/New SFTP button, prompts for unsaved password profile, and launches 1-tap peer', async () => {
      const unsavedPwdProf: SshConnectionProfile = {
        id: 'prof-pwd',
        name: 'Staging SFTP',
        host: 'staging.ts.net',
        port: 22,
        username: 'deploy',
        authMode: 'password',
        hasSavedPassword: false,
        keepaliveIntervalSec: 15,
        autoReconnect: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      mockNative.listConnectionProfiles.mockResolvedValueOnce([unsavedPwdProf]);
      await terminalActions.loadKeysAndProfiles();
      tailscaleActions.applyStatusUpdate(makeStatusWithOnlinePeer());

      const { getByTestId } = await render(<FilesScreen />);

      // Saved profile without saved password opens SftpConnectModal prefilled for password entry
      await fireEvent.press(getByTestId('sftp-launcher-profile-prof-pwd'));
      expect(getByTestId('sftp-connect-modal')).toBeTruthy();
      expect(getByTestId('sftp-host-input').props.value).toBe('staging.ts.net');
      expect(getByTestId('sftp-password-input')).toBeTruthy();
      // Tapping launch profile inside SftpConnectModal opens secret prompt
      await fireEvent.press(getByTestId('sftp-launch-profile-prof-pwd'));
      expect(getByTestId('sftp-secret-prompt')).toBeTruthy();
      await fireEvent.press(getByTestId('sftp-connect-modal-close'));

      // New SFTP Connection button opens modal cleanly
      await fireEvent.press(getByTestId('sftp-new-connection-btn'));
      expect(getByTestId('sftp-connect-modal')).toBeTruthy();
      await fireEvent.press(getByTestId('sftp-connect-modal-close'));

      // 1-tap online peer launches Tailscale SFTP directly
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-peer-1');
      await fireEvent.press(getByTestId('sftp-quick-peer-peer-web'));
      await waitFor(() => {
        expect(mockNative.sftpConnect).toHaveBeenCalledWith(
          expect.objectContaining({
            host: 'web-srv.tail1234.ts.net',
            authMode: 'tailscale',
          }),
        );
        expect(getByTestId('sftp-active-view')).toBeTruthy();
      });
    });

    it('keeps active SFTP view mounted across awaiting_check, mismatch, reconnecting, error, and disconnected', async () => {
      mockNative.sftpConnect.mockResolvedValue('sftp-resilient');
      await sftpActions.connect({
        connId: 'sftp-resilient',
        host: 'web.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });

      const { getByTestId, queryByTestId } = await render(<FilesScreen />);
      expect(getByTestId('sftp-active-view')).toBeTruthy();

      // awaiting_check -> CheckModeBanner
      await act(async () => {
        sftpActions.handleAuthPrompt({
          connId: 'sftp-resilient',
          banner: 'Approve check',
          authUrl: 'https://login.tailscale.com/a/sftp-99',
        });
      });
      expect(getByTestId('check-mode-banner')).toBeTruthy();
      await fireEvent.press(getByTestId('approve-check-mode-btn'));
      expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
        'https://login.tailscale.com/a/sftp-99',
      );

      // reconnecting banner
      await act(async () => {
        sftpActions.handleStateChanged({
          connId: 'sftp-resilient',
          state: 'reconnecting',
          detail: 'attempt 1',
        });
      });
      expect(getByTestId('sftp-reconnecting-banner')).toBeTruthy();

      // host key mismatch banner + trust button
      await act(async () => {
        sftpActions.handleHostKeyEvent({
          connId: 'sftp-resilient',
          hostPort: 'web.ts.net:22',
          keyType: 'ssh-ed25519',
          fingerprint: 'SHA256:badfp',
          status: 'mismatch',
        });
        sftpActions.handleStateChanged({
          connId: 'sftp-resilient',
          state: 'error',
          detail: 'ERR_HOST_KEY_MISMATCH',
        });
      });
      expect(getByTestId('host-key-mismatch-banner')).toBeTruthy();
      expect(queryByTestId('sftp-status-banner')).toBeNull();

      await fireEvent.press(getByTestId('trust-host-key-btn'));
      await waitFor(() => {
        expect(getByTestId('sftp-status-banner')).toBeTruthy();
        expect(getByTestId('sftp-reconnect-btn')).toBeTruthy();
      });

      // Explicit disconnect returns to launcher
      await fireEvent.press(getByTestId('sftp-banner-disconnect-btn'));
      await waitFor(() => {
        expect(mockNative.sftpDisconnect).toHaveBeenCalledWith('sftp-resilient');
        expect(getByTestId('sftp-launcher')).toBeTruthy();
      });
    });

    it('switches to Taildrop segment and renders TaildropView', async () => {
      const { getByTestId, queryByTestId } = await render(<FilesScreen />);
      await fireEvent.press(getByTestId('files-segment-taildrop'));
      await waitFor(() => {
        expect(getByTestId('taildrop-view')).toBeTruthy();
        expect(getByTestId('taildrop-received-section')).toBeTruthy();
      });
      expect(queryByTestId('taildrop-phase3-placeholder')).toBeNull();
    });
  });

  describe('SftpBrowserView & SftpTextEditorModal operations', () => {
    it('supports breadcrumbs, up/refresh, mkdir, rename, delete (file + recursive dir), upload/cancel, and download/Save As', async () => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-ops');
      await sftpActions.connect({
        connId: 'sftp-ops',
        host: 'files.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });
      sftpActions.handleStateChanged({
        connId: 'sftp-ops',
        state: 'connected',
        detail: '/home/ubuntu',
      });
      await waitFor(() => {
        expect(getSftpState().entries).toHaveLength(3);
      });

      const { getByTestId } = await render(<FilesScreen />);

      // Symlink badge & directory navigation
      expect(getByTestId('sftp-symlink-current')).toBeTruthy();
      await fireEvent.press(getByTestId('sftp-entry-etc'));
      expect(mockNative.sftpListDir).toHaveBeenCalledWith('sftp-ops', '/home/ubuntu/etc');

      // Breadcrumb & Up/Refresh
      await fireEvent.press(getByTestId('sftp-breadcrumb-seg-0'));
      expect(mockNative.sftpListDir).toHaveBeenCalledWith('sftp-ops', '/home');
      await fireEvent.press(getByTestId('sftp-up-btn'));
      await fireEvent.press(getByTestId('sftp-refresh-btn'));

      // Mkdir
      await fireEvent.press(getByTestId('sftp-mkdir-btn'));
      await fireEvent.changeText(getByTestId('sftp-mkdir-input'), 'configs');
      await fireEvent.press(getByTestId('sftp-mkdir-confirm-btn'));
      await waitFor(() => {
        expect(mockNative.sftpMkdir).toHaveBeenCalledWith('sftp-ops', '/home/ubuntu/configs');
      });

      // Rename
      await fireEvent.press(getByTestId('sftp-entry-menu-nginx.conf'));
      await fireEvent.press(getByTestId('sftp-action-rename'));
      await fireEvent.changeText(getByTestId('sftp-rename-input'), 'nginx.bak');
      await fireEvent.press(getByTestId('sftp-rename-confirm-btn'));
      await waitFor(() => {
        expect(mockNative.sftpRename).toHaveBeenCalledWith(
          'sftp-ops',
          '/home/ubuntu/nginx.conf',
          '/home/ubuntu/nginx.bak',
        );
      });

      // Delete file (non-recursive)
      await fireEvent.press(getByTestId('sftp-entry-menu-nginx.conf'));
      await fireEvent.press(getByTestId('sftp-action-delete'));
      expect(alertSpy).toHaveBeenLastCalledWith(
        'Delete File?',
        expect.any(String),
        expect.any(Array),
      );
      const fileDeleteButtons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
      await act(async () => {
        fileDeleteButtons[1].onPress?.();
      });
      await waitFor(() => {
        expect(mockNative.sftpDelete).toHaveBeenCalledWith(
          'sftp-ops',
          '/home/ubuntu/nginx.conf',
          false,
        );
      });

      // Delete directory (recursive confirmation)
      await fireEvent.press(getByTestId('sftp-entry-menu-etc'));
      await fireEvent.press(getByTestId('sftp-action-delete'));
      expect(alertSpy).toHaveBeenLastCalledWith(
        'Delete Directory?',
        expect.stringContaining('Recursively'),
        expect.any(Array),
      );
      const dirDeleteButtons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
      await act(async () => {
        dirDeleteButtons[1].onPress?.();
      });
      await waitFor(() => {
        expect(mockNative.sftpDelete).toHaveBeenCalledWith(
          'sftp-ops',
          '/home/ubuntu/etc',
          true,
        );
      });

      // Pick & upload + live progress + cancel
      mockNative.pickLocalFile.mockResolvedValueOnce({
        uri: 'content://doc/1',
        name: 'bundle.tar.gz',
        size: 102400,
        localPath: '/data/cache/sftp-upload/bundle.tar.gz',
      });
      mockNative.sftpUpload.mockResolvedValueOnce('xfer-up-1');

      await fireEvent.press(getByTestId('sftp-upload-btn'));
      await waitFor(() => {
        expect(mockNative.sftpUpload).toHaveBeenCalledWith(
          'sftp-ops',
          '/data/cache/sftp-upload/bundle.tar.gz',
          '/home/ubuntu/bundle.tar.gz',
          undefined,
        );
      });

      await act(async () => {
        sftpActions.handleTransferProgress({
          transferId: 'xfer-up-1',
          connId: 'sftp-ops',
          direction: 'upload',
          remotePath: '/home/ubuntu/bundle.tar.gz',
          localPath: '/data/cache/sftp-upload/bundle.tar.gz',
          bytesTransferred: 32768,
          totalBytes: 102400,
          state: 'running',
          detail: null,
        });
      });
      await fireEvent.press(getByTestId('sftp-transfer-cancel-xfer-up-1'));
      expect(mockNative.sftpCancelTransfer).toHaveBeenCalledWith('xfer-up-1');

      // Download + completed Save As
      mockNative.sftpDownload.mockResolvedValueOnce('xfer-dl-1');
      await fireEvent.press(getByTestId('sftp-entry-menu-nginx.conf'));
      await fireEvent.press(getByTestId('sftp-action-download'));
      await waitFor(() => {
        expect(mockNative.sftpDownload).toHaveBeenCalledWith(
          'sftp-ops',
          '/home/ubuntu/nginx.conf',
          undefined,
          undefined,
        );
      });

      await act(async () => {
        sftpActions.handleTransferProgress({
          transferId: 'xfer-dl-1',
          connId: 'sftp-ops',
          direction: 'download',
          remotePath: '/home/ubuntu/nginx.conf',
          localPath: '/data/files/Downloads/tsmax-sftp/nginx.conf',
          bytesTransferred: 1024,
          totalBytes: 1024,
          state: 'completed',
          detail: null,
          savedPath: 'Downloads/TailscaleMax/nginx.conf',
        });
      });

      await fireEvent.press(getByTestId('sftp-transfer-save-as-xfer-dl-1'));
      await waitFor(() => {
        expect(mockNative.saveDownloadedFileAs).toHaveBeenCalledWith(
          '/data/files/Downloads/tsmax-sftp/nginx.conf',
          'nginx.conf',
        );
      });

      alertSpy.mockRestore();
    });

    it('SftpTextEditorModal loads file, handles too-large/binary errors, tracks dirty badge, and confirms overwrite before saving', async () => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-ed');
      await sftpActions.connect({
        connId: 'sftp-ed',
        host: 'ed.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });
      sftpActions.handleStateChanged({
        connId: 'sftp-ed',
        state: 'connected',
        detail: '/home/ubuntu',
      });

      // Table-driven error handling checks (too-large & binary)
      for (const errCase of [
        { code: 'ERR_SFTP_FILE_TOO_LARGE: 2097152 > 524288', match: /safe text editor limit/i },
        { code: 'ERR_SFTP_BINARY_FILE: null bytes detected', match: /Binary files cannot be opened/i },
      ]) {
        mockNative.sftpReadTextFile.mockRejectedValueOnce(new Error(errCase.code));
        await sftpActions.openTextFile('/home/ubuntu/bad.bin');
        const st = getSftpState().editorState;
        const errView = await render(
          <SftpTextEditorModal
            visible={st.open}
            path={st.path}
            content={st.content}
            originalContent={st.originalContent}
            size={st.size}
            modeOctal={st.modeOctal}
            modTime={st.modTime}
            loading={st.loading}
            saving={st.saving}
            error={st.error}
            onChangeContent={sftpActions.updateEditorContent}
            onSave={() => sftpActions.saveTextFile()}
            onClose={sftpActions.closeTextEditor}
          />,
        );
        expect(errView.getByTestId('sftp-editor-load-failed')).toBeTruthy();
        expect(errView.getByTestId('sftp-editor-error')).toHaveTextContent(errCase.match);
        sftpActions.closeTextEditor();
      }

      // Valid text file -> edit -> dirty badge -> overwrite confirmation -> sftpWriteTextFile
      mockNative.sftpReadTextFile.mockResolvedValueOnce({
        path: '/home/ubuntu/nginx.conf',
        content: 'worker_processes 1;',
        size: 19,
        modeOctal: '0644',
        modTime: '2026-12-13T12:00:00Z',
      });

      const { getByTestId, queryByTestId } = await render(<FilesScreen />);
      await waitFor(() => {
        expect(getSftpState().entries).toHaveLength(3);
      });

      await fireEvent.press(getByTestId('sftp-entry-menu-nginx.conf'));
      await fireEvent.press(getByTestId('sftp-action-edit'));
      await waitFor(() => {
        expect(getByTestId('sftp-text-editor-modal')).toBeTruthy();
        expect(getByTestId('sftp-editor-input').props.value).toBe('worker_processes 1;');
      });
      expect(queryByTestId('sftp-editor-dirty-badge')).toBeNull();

      await fireEvent.changeText(getByTestId('sftp-editor-input'), 'worker_processes 4;');
      expect(getByTestId('sftp-editor-dirty-badge')).toBeTruthy();

      await fireEvent.press(getByTestId('sftp-editor-save-btn'));
      expect(mockNative.sftpWriteTextFile).not.toHaveBeenCalled();
      expect(alertSpy).toHaveBeenCalledWith(
        'Overwrite Remote File?',
        expect.stringContaining('/home/ubuntu/nginx.conf'),
        expect.any(Array),
      );

      const saveButtons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
      await act(async () => {
        saveButtons[1].onPress?.();
      });

      await waitFor(() => {
        expect(mockNative.sftpWriteTextFile).toHaveBeenCalledWith(
          'sftp-ed',
          '/home/ubuntu/nginx.conf',
          'worker_processes 4;',
        );
      });

      alertSpy.mockRestore();
    });

    it('SftpBrowserView renders empty state when disconnected', async () => {
      const { getByTestId } = await render(
        <SftpBrowserView
          currentPath="/"
          entries={[]}
          loadingDir={false}
          isConnected={false}
          transfers={[]}
          onNavigate={jest.fn()}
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
      expect(getByTestId('sftp-empty-dir')).toBeTruthy();
    });
  });
});
