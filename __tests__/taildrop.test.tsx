import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type {
  SftpFileEntry,
  TaildropReceivedFile,
  TaildropTarget,
  TailscaleStatus,
} from 'tsmax-core';

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: mockNavigate,
    push: mockNavigate,
  }),
}));

const mockListenerMap = new Map<string, Set<(payload: any) => void>>();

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
    taildropSendFile: jest.fn(async () => 'td-send-1'),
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
    addListener: jest.fn((eventName: string, listener: (payload: any) => void) => {
      if (!mockListenerMap.has(eventName)) {
        mockListenerMap.set(eventName, new Set());
      }
      mockListenerMap.get(eventName)!.add(listener);
      return {
        remove: () => {
          mockListenerMap.get(eventName)?.delete(listener);
        },
      };
    }),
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
  pickLocalFile: jest.Mock;
  taildropListTargets: jest.Mock;
  taildropSendFile: jest.Mock;
  taildropCancelSend: jest.Mock;
  taildropListReceived: jest.Mock;
  taildropDeleteReceived: jest.Mock;
  openLocalFile: jest.Mock;
  shareLocalFile: jest.Mock;
};

function emitNativeEvent(eventName: string, payload: any) {
  const listeners = mockListenerMap.get(eventName);
  if (listeners) {
    for (const cb of Array.from(listeners)) {
      cb(payload);
    }
  }
}

import FilesScreen from '../app/(tabs)/files';
import NodesScreen from '../app/(tabs)/index';
import { NodeCard } from '../src/components/NodeCard';
import { SftpBrowserView } from '../src/components/SftpBrowserView';
import { TaildropView } from '../src/components/TaildropView';
import { portForwardActions } from '../src/state/portForwardStore';
import { settingsActions } from '../src/state/settingsStore';
import { sftpActions } from '../src/state/sftpStore';
import { getTaildropState, taildropActions } from '../src/state/taildropStore';
import { tailscaleActions } from '../src/state/tailscaleStore';
import { terminalActions } from '../src/state/terminalStore';

const sampleTargets: TaildropTarget[] = [
  {
    stableId: 'peer-1',
    nodeId: 'n-1',
    name: 'macbook-pro',
    hostName: 'macbook-pro',
    dnsName: 'macbook-pro.tail1234.ts.net.',
    tailscaleIPs: ['100.64.0.21'],
    os: 'macOS',
    online: true,
  },
  {
    stableId: 'peer-2',
    nodeId: 'n-2',
    name: 'offline-nas',
    hostName: 'offline-nas',
    dnsName: 'offline-nas.tail1234.ts.net.',
    tailscaleIPs: ['100.64.0.35'],
    os: 'linux',
    online: false,
  },
];

const sampleReceived: TaildropReceivedFile[] = [
  {
    id: 'rx-1',
    fileName: 'report.pdf',
    senderName: 'macbook-pro',
    senderId: 'peer-1',
    localPath: '/data/taildrop/report.pdf',
    size: 4096,
    receivedAt: '2026-12-14T05:00:00Z',
    savedPath: 'Downloads/TailscaleMax/report.pdf',
    exportedUri: 'content://media/external/downloads/101',
  },
];

function makeRunningStatus(): TailscaleStatus {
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
    controlUrl: null,
    exitNodeId: null,
    peers: [
      {
        id: 'peer-1',
        hostName: 'macbook-pro',
        dnsName: 'macbook-pro.tail1234.ts.net.',
        tailscaleIPs: ['100.64.0.21'],
        os: 'macOS',
        online: true,
        active: true,
        exitNode: false,
        exitNodeOption: false,
        sshHostKeys: [],
        tags: [],
      },
      {
        id: 'peer-2',
        hostName: 'offline-nas',
        dnsName: 'offline-nas.tail1234.ts.net.',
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
    profiles: [],
    error: null,
  };
}

describe('Stage 3 Taildrop & SFTP Regression Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListenerMap.clear();
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    taildropActions.reset();
    mockNative.taildropListTargets.mockResolvedValue(sampleTargets);
    mockNative.taildropListReceived.mockResolvedValue([]);
  });

  describe('taildropStore state transitions', () => {
    it('tracks send/receive progress via onTaildropTransferProgress, auto-refreshes received files once on completion, and handles cancel/open/share/delete', async () => {
      const sub = taildropActions.initListeners();
      mockNative.taildropListReceived.mockResolvedValue(sampleReceived);

      // Receive progress -> completed triggers refreshReceived once
      await act(async () => {
        emitNativeEvent('onTaildropTransferProgress', {
          transferId: 'td-rx-1',
          direction: 'receive',
          peerId: 'peer-1',
          peerName: 'macbook-pro',
          fileName: 'report.pdf',
          localPath: '/data/taildrop/report.pdf.partial',
          bytesTransferred: 2048,
          totalBytes: 4096,
          state: 'receiving',
          detail: null,
        });
      });
      expect(taildropActions.hasActiveTransfers()).toBe(true);
      expect(getTaildropState().transfers[0].state).toBe('receiving');

      await act(async () => {
        emitNativeEvent('onTaildropTransferProgress', {
          transferId: 'td-rx-1',
          direction: 'receive',
          peerId: 'peer-1',
          peerName: 'macbook-pro',
          fileName: 'report.pdf',
          localPath: '/data/taildrop/report.pdf',
          bytesTransferred: 4096,
          totalBytes: 4096,
          state: 'completed',
          detail: null,
          savedPath: 'Downloads/TailscaleMax/report.pdf',
        });
      });

      await waitFor(() => {
        expect(mockNative.taildropListReceived).toHaveBeenCalledTimes(1);
        expect(getTaildropState().receivedFiles).toHaveLength(1);
      });
      expect(taildropActions.hasActiveTransfers()).toBe(false);

      // Duplicate completed event should not re-trigger refreshReceived
      await act(async () => {
        emitNativeEvent('onTaildropTransferProgress', {
          transferId: 'td-rx-1',
          direction: 'receive',
          fileName: 'report.pdf',
          localPath: '/data/taildrop/report.pdf',
          bytesTransferred: 4096,
          totalBytes: 4096,
          state: 'completed',
          detail: null,
        });
      });
      expect(mockNative.taildropListReceived).toHaveBeenCalledTimes(1);

      // Open / Share / Delete received file
      expect(await taildropActions.openReceived('/data/taildrop/report.pdf')).toBe(true);
      expect(mockNative.openLocalFile).toHaveBeenCalledWith('/data/taildrop/report.pdf');

      mockNative.shareLocalFile.mockRejectedValueOnce(new Error('ERR_NO_APP_FOR_FILE'));
      expect(await taildropActions.shareReceived('/data/taildrop/report.pdf', 'report.pdf')).toBe(false);
      expect(getTaildropState().lastError).toContain('ERR_NO_APP_FOR_FILE');

      await taildropActions.deleteReceived('rx-1');
      expect(mockNative.taildropDeleteReceived).toHaveBeenCalledWith('rx-1');
      expect(getTaildropState().receivedFiles).toHaveLength(0);

      // Cancel running send + resetTargets
      mockNative.taildropSendFile.mockResolvedValueOnce('td-tx-1');
      await taildropActions.sendFileToPeer('peer-1', '/tmp/a.zip', 'a.zip', 1024);
      expect(taildropActions.hasActiveTransfers()).toBe(true);

      await taildropActions.cancelSend('td-tx-1');
      expect(mockNative.taildropCancelSend).toHaveBeenCalledWith('td-tx-1');

      taildropActions.resetTargets();
      expect(getTaildropState().targets).toEqual([]);
      expect(getTaildropState().selectedTargetId).toBeNull();
      expect(
        getTaildropState().transfers.find((t) => t.transferId === 'td-tx-1')?.state,
      ).toBe('cancelled');

      sub.remove();
    });

    it('manages requestSendToPeer and consumeRequestedSegment handoff', () => {
      taildropActions.requestSendToPeer('peer-1');
      expect(getTaildropState().selectedTargetId).toBe('peer-1');
      expect(getTaildropState().requestedFilesSegment).toBe('taildrop');

      expect(taildropActions.consumeRequestedSegment()).toBe('taildrop');
      expect(taildropActions.consumeRequestedSegment()).toBeNull();
    });
  });

  describe('TaildropView UI interactions', () => {
    it('renders online targets, picks & sends file, cancels running send, and invokes received file actions', async () => {
      mockNative.taildropListTargets.mockResolvedValue(sampleTargets);
      mockNative.taildropListReceived.mockResolvedValue(sampleReceived);
      mockNative.pickLocalFile.mockResolvedValueOnce({
        uri: 'content://doc/55',
        name: 'build.apk',
        size: 20480,
        localPath: '/data/cache/build.apk',
      });
      mockNative.taildropSendFile.mockResolvedValueOnce('td-send-55');
      tailscaleActions.applyStatusUpdate(makeRunningStatus());

      const { getByTestId, queryByTestId } = await render(<TaildropView />);

      await waitFor(() => {
        expect(getByTestId('taildrop-target-peer-1')).toBeTruthy();
        expect(getByTestId('taildrop-received-rx-1')).toBeTruthy();
      });
      // Offline targets are filtered out from selectable targets
      expect(queryByTestId('taildrop-target-peer-2')).toBeNull();

      // Pressing Send without target selected sets guidance error
      await fireEvent.press(getByTestId('taildrop-send-btn'));
      expect(getByTestId('taildrop-error-banner')).toBeTruthy();

      // Select target and send file
      await fireEvent.press(getByTestId('taildrop-target-peer-1'));
      await fireEvent.press(getByTestId('taildrop-send-btn'));

      await waitFor(() => {
        expect(mockNative.pickLocalFile).toHaveBeenCalledTimes(1);
        expect(mockNative.taildropSendFile).toHaveBeenCalledWith(
          'peer-1',
          '/data/cache/build.apk',
          'build.apk',
          undefined,
        );
        expect(getByTestId('taildrop-status-banner')).toBeTruthy();
        expect(getByTestId('taildrop-transfer-td-send-55')).toBeTruthy();
      });

      // Cancel running send
      await fireEvent.press(getByTestId('taildrop-cancel-td-send-55'));
      expect(mockNative.taildropCancelSend).toHaveBeenCalledWith('td-send-55');

      // Open, share, and delete received file
      await fireEvent.press(getByTestId('taildrop-open-rx-1'));
      expect(mockNative.openLocalFile).toHaveBeenCalledWith('/data/taildrop/report.pdf');

      await fireEvent.press(getByTestId('taildrop-share-rx-1'));
      expect(mockNative.shareLocalFile).toHaveBeenCalledWith(
        '/data/taildrop/report.pdf',
        'report.pdf',
      );

      await fireEvent.press(getByTestId('taildrop-delete-rx-1'));
      await waitFor(() => {
        expect(mockNative.taildropDeleteReceived).toHaveBeenCalledWith('rx-1');
        expect(queryByTestId('taildrop-received-rx-1')).toBeNull();
      });
    });
  });

  describe('NodeCard -> NodesScreen -> FilesScreen Taildrop quick-action handoff', () => {
    it('shows Taildrop quick action only for online peers and hands off into Files -> Taildrop with peer pre-selected', async () => {
      const status = makeRunningStatus();
      const onPressTaildrop = jest.fn();

      // NodeCard renders button only for online peer
      const offlineCard = await render(
        <NodeCard
          peer={status.peers[1]}
          isCurrentExitNode={false}
          onPressSsh={jest.fn()}
          onPressTaildrop={onPressTaildrop}
          onToggleExitNode={jest.fn()}
        />,
      );
      expect(offlineCard.queryByTestId('node-taildrop-peer-2')).toBeNull();

      tailscaleActions.applyStatusUpdate(status);
      const nodesView = await render(<NodesScreen />);
      await fireEvent.press(nodesView.getByTestId('node-taildrop-peer-1'));

      expect(getTaildropState().selectedTargetId).toBe('peer-1');
      expect(getTaildropState().requestedFilesSegment).toBe('taildrop');
      expect(mockNavigate).toHaveBeenCalledWith('/(tabs)/files');

      const filesView = await render(<FilesScreen />);
      await waitFor(() => {
        expect(filesView.getByTestId('taildrop-view')).toBeTruthy();
        expect(filesView.getByTestId('taildrop-target-peer-1')).toBeTruthy();
      });
      expect(
        filesView.getByTestId('taildrop-target-peer-1').props.accessibilityState,
      ).toMatchObject({ selected: true });
      expect(getTaildropState().requestedFilesSegment).toBeNull();
    });
  });

  describe('SftpBrowserView BUG-06 & BUG-07 regression coverage', () => {
    const sampleEntries: SftpFileEntry[] = [
      {
        name: 'logs',
        path: '/home/ubuntu/logs',
        size: 4096,
        mode: 'drwxr-xr-x',
        modeOctal: '0755',
        modTime: '2026-12-14T01:00:00Z',
        isDir: true,
        isSymlink: false,
        linkTarget: '',
      },
      {
        name: 'app.conf',
        path: '/home/ubuntu/app.conf',
        size: 256,
        mode: '-rw-r--r--',
        modeOctal: '0644',
        modTime: '2026-12-14T01:00:00Z',
        isDir: false,
        isSymlink: false,
        linkTarget: '',
      },
    ];

    it('BUG-06: swallows rejected async SFTP UI callbacks without leaking unhandled rejections', async () => {
      const unhandledRejections: unknown[] = [];
      const onUnhandled = (reason: unknown) => {
        unhandledRejections.push(reason);
      };
      process.on('unhandledRejection', onUnhandled);

      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const rejectAsync = () => Promise.reject(new Error('ERR_SFTP_DISCONNECTED'));

      try {
        const { getByTestId } = await render(
          <SftpBrowserView
            currentPath="/home/ubuntu"
            entries={sampleEntries}
            loadingDir={false}
            isConnected
            transfers={[
              {
                transferId: 'x-run',
                connId: 'c1',
                direction: 'upload',
                remotePath: '/home/ubuntu/a.bin',
                localPath: '/tmp/a.bin',
                fileName: 'a.bin',
                bytesTransferred: 100,
                totalBytes: 200,
                state: 'running',
                detail: null,
                updatedAt: Date.now(),
              },
              {
                transferId: 'x-done',
                connId: 'c1',
                direction: 'download',
                remotePath: '/home/ubuntu/b.bin',
                localPath: '/tmp/b.bin',
                fileName: 'b.bin',
                bytesTransferred: 200,
                totalBytes: 200,
                state: 'completed',
                detail: null,
                updatedAt: Date.now(),
              },
            ]}
            onNavigate={rejectAsync}
            onUp={rejectAsync}
            onRefresh={rejectAsync}
            onMkdir={rejectAsync}
            onRename={rejectAsync}
            onDelete={rejectAsync}
            onOpenTextFile={rejectAsync}
            onDownload={rejectAsync}
            onPickAndUpload={rejectAsync}
            onCancelTransfer={rejectAsync}
            onSaveAs={rejectAsync}
            onClearCompletedTransfers={jest.fn()}
          />,
        );

        await fireEvent.press(getByTestId('sftp-entry-logs'));
        await fireEvent.press(getByTestId('sftp-breadcrumb-root'));
        await fireEvent.press(getByTestId('sftp-breadcrumb-seg-0'));
        await fireEvent.press(getByTestId('sftp-up-btn'));
        await fireEvent.press(getByTestId('sftp-refresh-btn'));
        await fireEvent.press(getByTestId('sftp-upload-btn'));
        await fireEvent.press(getByTestId('sftp-transfer-cancel-x-run'));
        await fireEvent.press(getByTestId('sftp-transfer-save-as-x-done'));

        await fireEvent.press(getByTestId('sftp-entry-menu-app.conf'));
        await fireEvent.press(getByTestId('sftp-action-edit'));

        await fireEvent.press(getByTestId('sftp-entry-menu-app.conf'));
        await fireEvent.press(getByTestId('sftp-action-download'));

        await fireEvent.press(getByTestId('sftp-entry-menu-app.conf'));
        await fireEvent.press(getByTestId('sftp-action-delete'));
        const buttons = alertSpy.mock.calls[alertSpy.mock.calls.length - 1][2]!;
        buttons[1].onPress?.();

        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
        });

        expect(unhandledRejections).toEqual([]);
      } finally {
        alertSpy.mockRestore();
        process.off('unhandledRejection', onUnhandled);
      }
    });

    it('BUG-07: uses a single consolidated Modal container with animationType=none across actions, mkdir, and rename', async () => {
      const view = await render(
        <SftpBrowserView
          currentPath="/home/ubuntu"
          entries={sampleEntries}
          loadingDir={false}
          isConnected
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

      const collectModals = (node: any): any[] => {
        if (!node) return [];
        if (Array.isArray(node)) return node.flatMap(collectModals);
        const found = node.type === 'Modal' ? [node] : [];
        return found.concat(collectModals(node.children));
      };
      const getModals = () => collectModals(view.toJSON());

      // Initially no modal is visible
      expect(getModals()).toHaveLength(0);

      // Open actions -> exactly 1 Modal with animationType="none"
      await fireEvent.press(view.getByTestId('sftp-entry-menu-app.conf'));
      expect(getModals()).toHaveLength(1);
      expect(getModals()[0].props.animationType).toBe('none');
      expect(getModals()[0].props.visible).toBe(true);
      expect(view.getByTestId('sftp-entry-actions-modal')).toBeTruthy();

      // Transition directly to rename inside the same single consolidated Modal
      await fireEvent.press(view.getByTestId('sftp-action-rename'));
      expect(getModals()).toHaveLength(1);
      expect(getModals()[0].props.animationType).toBe('none');
      expect(getModals()[0].props.visible).toBe(true);
      expect(view.queryByTestId('sftp-entry-actions-modal')).toBeNull();
      expect(view.getByTestId('sftp-rename-modal')).toBeTruthy();

      // Switch to mkdir modal inside the same single Modal container
      await fireEvent.press(view.getByText('Cancel'));
      expect(getModals()).toHaveLength(0);
      await fireEvent.press(view.getByTestId('sftp-mkdir-btn'));
      expect(getModals()).toHaveLength(1);
      expect(getModals()[0].props.animationType).toBe('none');
      expect(view.getByTestId('sftp-mkdir-modal')).toBeTruthy();
    });
  });
});
