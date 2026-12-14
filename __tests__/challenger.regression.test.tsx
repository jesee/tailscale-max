import React from 'react';
import { Alert, PermissionsAndroid, Platform, StyleSheet } from 'react-native';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { SshConnectionProfile, TailscaleStatus } from 'tsmax-core';

declare const require: (id: string) => any;
declare const __dirname: string;

const fs = require('node:fs') as {
  readFileSync: (p: string, enc: string) => string;
};
const path = require('node:path') as {
  resolve: (...parts: string[]) => string;
  join: (...parts: string[]) => string;
};

const mockNavigate = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({
    navigate: mockNavigate,
    push: mockNavigate,
  }),
}));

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
    TsmaxTerminalView: (props: any) => {
      capturedTerminalViewProps = props;
      return ReactActual.createElement(View, { testID: 'mock-native-terminal-view' });
    },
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
  connectSsh: jest.Mock;
  closeSsh: jest.Mock;
  sendTerminalKey: jest.Mock;
  trustHostKey: jest.Mock;
  setTerminalModifiers: jest.Mock;
  listSshKeys: jest.Mock;
  listConnectionProfiles: jest.Mock;
  sftpConnect: jest.Mock;
  sftpDisconnect: jest.Mock;
  sftpReadTextFile: jest.Mock;
  sftpUpload: jest.Mock;
  startPortForward: jest.Mock;
  stopPortForward: jest.Mock;
  listActivePortForwards: jest.Mock;
  listPortForwardRules: jest.Mock;
  savePortForwardRule: jest.Mock;
  getAppPreferencesJson: jest.Mock;
  saveAppPreferencesJson: jest.Mock;
  openNotificationSettings: jest.Mock;
};

import * as Linking from 'expo-linking';
import * as WebBrowser from 'expo-web-browser';
import NodesScreen from '../app/(tabs)/index';
import SettingsScreen from '../app/(tabs)/settings';
import TerminalScreen from '../app/(tabs)/terminal';
import { CheckModeBanner } from '../src/components/CheckModeBanner';
import { ConnectModal } from '../src/components/ConnectModal';
import { NetworkingModeSwitch } from '../src/components/NetworkingModeSwitch';
import { PortForwardModal } from '../src/components/PortForwardModal';
import { ShortcutBar } from '../src/components/ShortcutBar';
import { SshKeyManagerModal } from '../src/components/SshKeyManagerModal';
import { getSettingsState, settingsActions } from '../src/state/settingsStore';
import {
  getActiveTunnelCount,
  getPortForwardState,
  portForwardActions,
} from '../src/state/portForwardStore';
import { getSftpState, sftpActions } from '../src/state/sftpStore';
import {
  getTailscaleState,
  isAllowedExternalUrl,
  tailscaleActions,
  validateControlUrl,
} from '../src/state/tailscaleStore';
import { getTerminalState, terminalActions } from '../src/state/terminalStore';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
      dnsName: 'pixel-9.tail1234.ts.net',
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
    peers: [],
    profiles: [],
    error: null,
    ...overrides,
  };
}

describe('Challenger Regression Tests: Stores, RN UI & Android Native Contracts', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    capturedTerminalViewProps = null;
    settingsActions.reset();
    tailscaleActions.reset();
    terminalActions.reset();
    sftpActions.reset();
    portForwardActions.reset();
    mockNative.getNetworkingMode.mockResolvedValue('userspace');
    mockNative.getTailscaleStatus.mockResolvedValue(buildStatus());
    mockNative.requestVpnPermission.mockResolvedValue(true);
    mockNative.closeSsh.mockResolvedValue(undefined);
  });

  describe('terminalStore multi-tab & event lifecycle edge cases', () => {
    it('handles rapid concurrent open/close while active tab closes and selects valid fallback tab', async () => {
      mockNative.connectSsh
        .mockResolvedValueOnce('s1')
        .mockResolvedValueOnce('s2')
        .mockResolvedValueOnce('s3');

      await terminalActions.openSession(
        { host: 'a.ts.net', port: 22, username: 'u1', authMode: 'tailscale' },
        'tab-1',
      );
      await terminalActions.openSession(
        { host: 'b.ts.net', port: 22, username: 'u2', authMode: 'tailscale' },
        'tab-2',
      );
      await terminalActions.openSession(
        { host: 'c.ts.net', port: 22, username: 'u3', authMode: 'tailscale' },
        'tab-3',
      );

      // Active is s3 (last tab); switch to s2 (middle tab) and close s2 and s3 concurrently
      terminalActions.switchTab('s2');
      expect(getTerminalState().activeSessionId).toBe('s2');

      const d2 = deferred<void>();
      const d3 = deferred<void>();
      mockNative.closeSsh.mockImplementation((id: string) => {
        if (id === 's2') return d2.promise;
        if (id === 's3') return d3.promise;
        return Promise.resolve();
      });

      const p2 = terminalActions.closeTab('s2');
      const p3 = terminalActions.closeTab('s3');
      d3.resolve(undefined);
      d2.resolve(undefined);
      await Promise.all([p2, p3]);

      expect(getTerminalState().tabs.map((t) => t.sessionId)).toEqual(['s1']);
      expect(getTerminalState().activeSessionId).toBe('s1');

      await terminalActions.closeTab('s1');
      expect(getTerminalState().tabs).toHaveLength(0);
      expect(getTerminalState().activeSessionId).toBeNull();
    });

    it('does not invoke closeSsh twice when closeTab is rapid-double-tapped on the same tab', async () => {
      mockNative.connectSsh.mockResolvedValueOnce('s-dup');
      await terminalActions.openSession(
        { host: 'dup.ts.net', port: 22, username: 'root', authMode: 'tailscale' },
      );

      const d = deferred<void>();
      mockNative.closeSsh.mockReturnValueOnce(d.promise);

      const p1 = terminalActions.closeTab('s-dup');
      const p2 = terminalActions.closeTab('s-dup');
      d.resolve(undefined);
      await Promise.all([p1, p2]);

      expect(mockNative.closeSsh).toHaveBeenCalledTimes(1);
      expect(getTerminalState().tabs).toHaveLength(0);
    });

    it('preserves early onSshStateChanged event emitted before connectSsh promise resolves', async () => {
      const d = deferred<string>();
      mockNative.connectSsh.mockReturnValueOnce(d.promise);

      const openPromise = terminalActions.openSession(
        { host: 'fast-fail.ts.net', port: 22, username: 'root', authMode: 'key' },
        'fast-fail',
      );

      // Simulate Go goroutine emitting error before connectSsh promise resolves across RN bridge
      terminalActions.handleStateChanged({
        sessionId: 's-early',
        state: 'error',
        detail: 'ERR_HOST_KEY_MISMATCH',
      });

      d.resolve('s-early');
      await openPromise;

      const tab = getTerminalState().tabs.find((t) => t.sessionId === 's-early');
      expect(tab).toBeDefined();
      expect(tab?.state).toBe('error');
      expect(tab?.detail).toBe('ERR_HOST_KEY_MISMATCH');
    });

    it('clears checkAuthUrl when transitioning awaiting_check -> connected AND awaiting_check -> disconnected', async () => {
      mockNative.connectSsh
        .mockResolvedValueOnce('s-conn')
        .mockResolvedValueOnce('s-disc');

      await terminalActions.openSession(
        { host: 'one.ts.net', port: 22, username: 'root', authMode: 'tailscale' },
      );
      await terminalActions.openSession(
        { host: 'two.ts.net', port: 22, username: 'root', authMode: 'tailscale' },
      );

      terminalActions.handleAuthPrompt({
        sessionId: 's-conn',
        banner: 'Approve check',
        authUrl: 'https://login.tailscale.com/a/check-conn',
      });
      expect(getTerminalState().tabs[0].state).toBe('awaiting_check');
      expect(getTerminalState().tabs[0].checkAuthUrl).toBe('https://login.tailscale.com/a/check-conn');

      terminalActions.handleStateChanged({
        sessionId: 's-conn',
        state: 'connected',
        detail: null,
      });
      expect(getTerminalState().tabs[0].state).toBe('connected');
      expect(getTerminalState().tabs[0].checkAuthUrl).toBeNull();

      terminalActions.handleAuthPrompt({
        sessionId: 's-disc',
        banner: 'Approve check',
        authUrl: 'https://login.tailscale.com/a/check-disc',
      });
      expect(getTerminalState().tabs[1].state).toBe('awaiting_check');
      expect(getTerminalState().tabs[1].checkAuthUrl).toBe('https://login.tailscale.com/a/check-disc');

      terminalActions.handleStateChanged({
        sessionId: 's-disc',
        state: 'disconnected',
        detail: 'check timeout',
      });
      expect(getTerminalState().tabs[1].state).toBe('disconnected');
      expect(getTerminalState().tabs[1].checkAuthUrl).toBeNull();
    });

    it('handles onSshHostKeyEvent mismatch -> trustHostKey -> retry flow cleanly', async () => {
      mockNative.connectSsh
        .mockResolvedValueOnce('s-hk-1')
        .mockResolvedValueOnce('s-hk-2');

      await terminalActions.openSession(
        { host: 'host.ts.net', port: 22, username: 'root', authMode: 'key' },
        'host',
      );

      const { getByTestId, queryByTestId } = await render(<TerminalScreen />);

      await act(async () => {
        terminalActions.handleHostKeyEvent({
          sessionId: 's-hk-1',
          hostPort: 'host.ts.net:22',
          keyType: 'ssh-ed25519',
          fingerprint: 'SHA256:newfp',
          status: 'mismatch',
        });
        terminalActions.handleStateChanged({
          sessionId: 's-hk-1',
          state: 'error',
          detail: 'ERR_HOST_KEY_MISMATCH',
        });
      });

      expect(getByTestId('host-key-mismatch-banner')).toBeTruthy();
      await fireEvent.press(getByTestId('trust-host-key-btn'));

      await waitFor(() => {
        expect(mockNative.trustHostKey).toHaveBeenCalledWith('host.ts.net:22', 'SHA256:newfp');
        expect(queryByTestId('host-key-mismatch-banner')).toBeNull();
      });

      // Retry by opening a fresh session after trusting the key
      await act(async () => {
        await terminalActions.openSession(
          { host: 'host.ts.net', port: 22, username: 'root', authMode: 'key' },
          'host',
        );
        terminalActions.handleStateChanged({
          sessionId: 's-hk-2',
          state: 'connected',
          detail: null,
        });
      });

      expect(getTerminalState().activeSessionId).toBe('s-hk-2');
      expect(getTerminalState().tabs.find((t) => t.sessionId === 's-hk-2')?.state).toBe('connected');
    });

    it('preserves keyId, profileId, acceptUnknownHost, keepalive, and autoReconnect on TerminalScreen Reconnect', async () => {
      mockNative.connectSsh
        .mockResolvedValueOnce('s-key-1')
        .mockResolvedValueOnce('s-key-2');

      await terminalActions.openSession(
        {
          profileId: 'prof-k1',
          host: 'node.ts.net',
          port: 2222,
          username: 'ubuntu',
          authMode: 'key',
          keyId: 'key-ed-1',
          acceptUnknownHost: false,
          keepaliveIntervalSec: 45,
          autoReconnect: false,
        },
        'Ubuntu Key',
      );

      const { getByTestId } = await render(<TerminalScreen />);

      await act(async () => {
        terminalActions.handleHostKeyEvent({
          sessionId: 's-key-1',
          hostPort: 'node.ts.net:2222',
          keyType: 'ssh-ed25519',
          fingerprint: 'SHA256:rotated',
          status: 'mismatch',
        });
        terminalActions.handleStateChanged({
          sessionId: 's-key-1',
          state: 'error',
          detail: 'ERR_HOST_KEY_MISMATCH',
        });
      });

      await fireEvent.press(getByTestId('trust-host-key-btn'));
      await waitFor(() => {
        expect(getByTestId('reconnect-tab-btn')).toBeTruthy();
      });

      await fireEvent.press(getByTestId('reconnect-tab-btn'));
      await waitFor(() => {
        expect(mockNative.connectSsh).toHaveBeenCalledTimes(2);
      });

      expect(mockNative.connectSsh).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          profileId: 'prof-k1',
          host: 'node.ts.net',
          port: 2222,
          username: 'ubuntu',
          authMode: 'key',
          keyId: 'key-ed-1',
          acceptUnknownHost: false,
          keepaliveIntervalSec: 45,
          autoReconnect: false,
        }),
      );
    });

    it('ignores delayed events after closeTab so pending*Events do not poison reused sessionId', async () => {
      mockNative.connectSsh.mockResolvedValue('reused-sid');

      await terminalActions.openSession(
        {
          sessionId: 'reused-sid',
          host: 'reuse.ts.net',
          port: 22,
          username: 'root',
          authMode: 'tailscale',
        },
        'first',
      );

      await terminalActions.closeTab('reused-sid');
      expect(getTerminalState().tabs).toHaveLength(0);

      // Delayed native events emitted by Go s.close() arrive across RN bridge after closeTab
      terminalActions.handleStateChanged({
        sessionId: 'reused-sid',
        state: 'disconnected',
        detail: 'closed',
      });
      terminalActions.handleAuthPrompt({
        sessionId: 'reused-sid',
        banner: 'stale banner',
        authUrl: 'https://login.tailscale.com/a/stale',
      });
      terminalActions.handleHostKeyEvent({
        sessionId: 'reused-sid',
        hostPort: 'reuse.ts.net:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:stale',
        status: 'mismatch',
      });

      // Reopen using the same sessionId; must start fresh in 'connecting' without stale state
      await terminalActions.openSession(
        {
          sessionId: 'reused-sid',
          host: 'reuse.ts.net',
          port: 22,
          username: 'root',
          authMode: 'tailscale',
        },
        'second',
      );

      const reopened = getTerminalState().tabs.find((t) => t.sessionId === 'reused-sid');
      expect(reopened).toBeDefined();
      expect(reopened?.state).toBe('connecting');
      expect(reopened?.detail).toBeNull();
      expect(reopened?.checkAuthUrl).toBeNull();
      expect(reopened?.lastHostKeyFingerprint).toBeNull();
      expect(getTerminalState().hostKeyEvents['reused-sid']).toBeUndefined();
    });
  });

  describe('ConnectModal saved password profile edge cases', () => {
    const unsavedPwdProfile: SshConnectionProfile = {
      id: 'prof-unsaved',
      name: 'Unsaved Pwd',
      host: '100.64.0.40',
      port: 22,
      username: 'admin',
      authMode: 'password',
      hasSavedPassword: false,
      keepaliveIntervalSec: 15,
      autoReconnect: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const savedPwdProfile: SshConnectionProfile = {
      ...unsavedPwdProfile,
      id: 'prof-saved',
      name: 'Saved Pwd',
      hasSavedPassword: true,
    };

    it('launches saved password profile directly without prompting when hasSavedPassword is true', async () => {
      const onConnect = jest.fn(async () => {});
      const { getByTestId, queryByTestId } = await render(
        <ConnectModal
          visible
          sshKeys={[]}
          profiles={[savedPwdProfile]}
          defaultUsername="root"
          defaultKeepaliveSec={15}
          defaultAutoReconnect
          onClose={jest.fn()}
          onConnect={onConnect}
          onSaveProfile={jest.fn(async () => [])}
          onDeleteProfile={jest.fn(async () => [])}
        />,
      );

      await fireEvent.press(getByTestId('launch-profile-prof-saved'));
      expect(queryByTestId('profile-secret-prompt')).toBeNull();
      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledWith(
          expect.objectContaining({
            profileId: 'prof-saved',
            authMode: 'password',
          }),
          'Saved Pwd',
        );
      });
    });

    it('requires password in ConnectModal when prefill.profile has authMode=password and hasSavedPassword=false', async () => {
      const onConnect = jest.fn(async () => {});
      const { getByTestId } = await render(
        <ConnectModal
          visible
          prefill={{ profile: unsavedPwdProfile }}
          sshKeys={[]}
          profiles={[unsavedPwdProfile]}
          defaultUsername="root"
          defaultKeepaliveSec={15}
          defaultAutoReconnect
          onClose={jest.fn()}
          onConnect={onConnect}
          onSaveProfile={jest.fn(async () => [])}
          onDeleteProfile={jest.fn(async () => [])}
        />,
      );

      // User taps Connect SSH without typing a password for an unsaved-password profile
      await fireEvent.press(getByTestId('connect-submit-btn'));

      expect(onConnect).not.toHaveBeenCalled();
      expect(getByTestId('connect-modal-error')).toBeTruthy();
    });

    it('prompts for passphrase when launching an auto-mode profile with a passphrase-protected key', async () => {
      const protectedKey = {
        id: 'key-rsa-prot',
        name: 'Protected RSA',
        algorithm: 'rsa4096' as const,
        publicKey: 'ssh-rsa AAAA...',
        fingerprint: 'SHA256:prot',
        hasPassphrase: true,
        createdAt: '2026-01-01T00:00:00Z',
      };
      const autoProtectedProfile: SshConnectionProfile = {
        id: 'prof-auto-key',
        name: 'Auto Protected Key',
        host: 'auto.ts.net',
        port: 22,
        username: 'ops',
        authMode: 'auto',
        keyId: 'key-rsa-prot',
        keepaliveIntervalSec: 15,
        autoReconnect: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };
      const onConnect = jest.fn(async () => {});

      const { getByTestId } = await render(
        <ConnectModal
          visible
          sshKeys={[protectedKey]}
          profiles={[autoProtectedProfile]}
          defaultUsername="root"
          defaultKeepaliveSec={15}
          defaultAutoReconnect
          onClose={jest.fn()}
          onConnect={onConnect}
          onSaveProfile={jest.fn(async () => [])}
          onDeleteProfile={jest.fn(async () => [])}
        />,
      );

      await fireEvent.press(getByTestId('launch-profile-prof-auto-key'));
      expect(getByTestId('profile-secret-prompt')).toBeTruthy();
      expect(onConnect).not.toHaveBeenCalled();

      await fireEvent.changeText(getByTestId('prompt-secret-input'), 'auto-key-pass');
      await fireEvent.press(getByTestId('prompt-secret-submit'));

      await waitFor(() => {
        expect(onConnect).toHaveBeenCalledWith(
          expect.objectContaining({
            profileId: 'prof-auto-key',
            authMode: 'auto',
            keyId: 'key-rsa-prot',
            keyPassphrase: 'auto-key-pass',
          }),
          'Auto Protected Key',
        );
      });
    });

    it('blocks unchecking savePassword without entering a password and preserves hasSavedPassword when switching to auto', async () => {
      const onConnect = jest.fn(async () => {});
      const onSaveProfile = jest.fn(async (prof) => [prof]);

      const { getByTestId } = await render(
        <ConnectModal
          visible
          sshKeys={[]}
          profiles={[savedPwdProfile]}
          defaultUsername="root"
          defaultKeepaliveSec={15}
          defaultAutoReconnect
          onClose={jest.fn()}
          onConnect={onConnect}
          onSaveProfile={onSaveProfile}
          onDeleteProfile={jest.fn(async () => [])}
        />,
      );

      await fireEvent.press(getByTestId('edit-profile-prof-saved'));

      // Uncheck save-password-switch without typing a password -> must validate & NOT delete secret
      await fireEvent(getByTestId('save-password-switch'), 'valueChange', false);
      await fireEvent.press(getByTestId('connect-submit-btn'));

      expect(getByTestId('connect-modal-error')).toBeTruthy();
      expect(onSaveProfile).not.toHaveBeenCalled();
      expect(onConnect).not.toHaveBeenCalled();

      // Re-enable save-password-switch, switch to 'auto', and save -> must preserve hasSavedPassword: true
      await fireEvent(getByTestId('save-password-switch'), 'valueChange', true);
      await fireEvent.press(getByTestId('auth-mode-auto'));
      await fireEvent.press(getByTestId('connect-submit-btn'));

      await waitFor(() => {
        expect(onSaveProfile).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 'prof-saved',
            authMode: 'auto',
            hasSavedPassword: true,
          }),
          undefined,
        );
        expect(onConnect).toHaveBeenCalled();
      });
    });
  });

  describe('ShortcutBar sticky CTRL+ALT single-shot consumption', () => {
    it('consumes sticky CTRL+ALT once on onModifiersConsumed and once on ShortcutBar key dispatch', async () => {
      mockNative.connectSsh.mockResolvedValueOnce('s-mod');
      await terminalActions.openSession(
        { host: 'mod.ts.net', port: 22, username: 'dev', authMode: 'tailscale' },
      );

      const { getByTestId } = await render(<TerminalScreen />);

      // Press CTRL + ALT -> both active
      await fireEvent.press(getByTestId('shortcut-CTRL'));
      await fireEvent.press(getByTestId('shortcut-ALT'));
      expect(getTerminalState().ctrlActive).toBe(true);
      expect(getTerminalState().altActive).toBe(true);
      expect(capturedTerminalViewProps.ctrlActive).toBe(true);
      expect(capturedTerminalViewProps.altActive).toBe(true);

      // Native IME/hardware key triggers onModifiersConsumed -> both cleared in single shot
      await act(async () => {
        capturedTerminalViewProps.onModifiersConsumed();
      });
      expect(getTerminalState().ctrlActive).toBe(false);
      expect(getTerminalState().altActive).toBe(false);
      expect(capturedTerminalViewProps.ctrlActive).toBe(false);
      expect(capturedTerminalViewProps.altActive).toBe(false);

      // Re-arm CTRL+ALT and long-press '/' (popup '|') -> dispatches with ctrl=true, alt=true, then clears
      await fireEvent.press(getByTestId('shortcut-CTRL'));
      await fireEvent.press(getByTestId('shortcut-ALT'));
      await fireEvent(getByTestId('shortcut-slash'), 'longPress');

      await waitFor(() => {
        expect(mockNative.sendTerminalKey).toHaveBeenCalledWith('s-mod', '|', true, true);
        expect(getTerminalState().ctrlActive).toBe(false);
        expect(getTerminalState().altActive).toBe(false);
      });

      // Subsequent key tap does NOT carry stale modifiers
      await fireEvent.press(getByTestId('shortcut-TAB'));
      await waitFor(() => {
        expect(mockNative.sendTerminalKey).toHaveBeenCalledWith('s-mod', 'TAB', false, false);
      });
    });

    it('ShortcutBar reflects ctrlActive/altActive accessibilityState correctly', async () => {
      const onToggleCtrl = jest.fn();
      const onToggleAlt = jest.fn();
      const onSendKey = jest.fn();

      const { getByTestId } = await render(
        <ShortcutBar
          ctrlActive
          altActive
          onToggleCtrl={onToggleCtrl}
          onToggleAlt={onToggleAlt}
          onSendKey={onSendKey}
        />,
      );

      expect(getByTestId('shortcut-CTRL').props.accessibilityState).toMatchObject({ selected: true });
      expect(getByTestId('shortcut-ALT').props.accessibilityState).toMatchObject({ selected: true });
    });
  });

  describe('NetworkingModeSwitch & tailscaleStore dual-mode safety', () => {
    it('prevents concurrent native setNetworkingMode calls on rapid double-tap', async () => {
      const d = deferred<TailscaleStatus>();
      mockNative.setNetworkingMode.mockReturnValueOnce(d.promise);

      tailscaleActions.applyStatusUpdate(buildStatus({ networkingMode: 'userspace' }));
      const { getByTestId } = await render(<NodesScreen />);

      let p1!: Promise<void>;
      let p2!: Promise<void>;
      await act(async () => {
        p1 = tailscaleActions.switchNetworkingMode('vpn');
        p2 = tailscaleActions.switchNetworkingMode('vpn');
        await fireEvent.press(getByTestId('mode-option-vpn'));
      });

      expect(mockNative.setNetworkingMode).toHaveBeenCalledTimes(1);

      await act(async () => {
        d.resolve(buildStatus({ networkingMode: 'vpn', vpnActive: true }));
        await Promise.all([p1, p2]);
      });

      expect(getTailscaleState().status.networkingMode).toBe('vpn');
      expect(getTailscaleState().busy).toBe(false);
    });

    it('keeps mode at userspace and surfaces error on both NodesScreen and SettingsScreen when VpnService permission is rejected', async () => {
      mockNative.setNetworkingMode.mockRejectedValueOnce(
        new Error('ERR_VPN_PERMISSION_DENIED: Android VPN permission was denied by user'),
      );
      tailscaleActions.applyStatusUpdate(buildStatus({ networkingMode: 'userspace', vpnActive: false }));

      const nodesView = await render(<NodesScreen />);
      await fireEvent.press(nodesView.getByTestId('mode-option-vpn'));

      await waitFor(() => {
        expect(getTailscaleState().status.networkingMode).toBe('userspace');
        expect(getSettingsState().networkingMode).toBe('userspace');
        expect(getTailscaleState().busy).toBe(false);
        expect(nodesView.getByTestId('tailscale-error-banner')).toBeTruthy();
      });

      // SettingsScreen must also surface the rejected permission error instead of failing silently
      const settingsView = await render(<SettingsScreen />);
      expect(settingsView.getByText(/ERR_VPN_PERMISSION_DENIED/)).toBeTruthy();
    });

    it('renders scope badge accurately across userspace vs vpn states', async () => {
      const onChange = jest.fn();
      const { getByTestId, rerender } = await render(
        <NetworkingModeSwitch
          mode="userspace"
          vpnActive={false}
          tailnetConnected
          onChangeMode={onChange}
        />,
      );
      expect(getByTestId('networking-mode-scope-badge')).toHaveTextContent(
        /Coexists with Clash \/ v2ray/,
      );

      await rerender(
        <NetworkingModeSwitch
          mode="vpn"
          vpnActive
          tailnetConnected
          onChangeMode={onChange}
        />,
      );
      expect(getByTestId('networking-mode-scope-badge')).toHaveTextContent(
        /System VPN TUN Active/,
      );
    });
    it('rejects non-http(s) external URL schemes in openAuthUrl and CheckModeBanner without calling Linking.openURL', async () => {
      (WebBrowser.openBrowserAsync as jest.Mock).mockRejectedValueOnce(new Error('browser unavailable'));

      await tailscaleActions.openAuthUrl('intent://evil#Intent;end');
      expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
      expect(Linking.openURL).not.toHaveBeenCalled();
      expect(getTailscaleState().actionError).toMatch(/http:\/\/ and https:\/\//i);

      tailscaleActions.clearError();
      await tailscaleActions.openAuthUrl('javascript:alert(1)');
      expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
      expect(Linking.openURL).not.toHaveBeenCalled();
      expect(getTailscaleState().actionError).toMatch(/http:\/\/ and https:\/\//i);

      const onApprove = jest.fn();
      const { getByTestId } = await render(
        <CheckModeBanner authUrl="intent://evil#Intent;end" onApprove={onApprove} />,
      );
      expect(getByTestId('check-mode-url-error')).toBeTruthy();
      await fireEvent.press(getByTestId('approve-check-mode-btn'));
      expect(onApprove).not.toHaveBeenCalled();
    });

    it('accepts valid Tailscale and Headscale auth URLs even when global URL polyfill throws on hostname', async () => {
      const originalUrl = globalThis.URL;
      class BrokenReactNativeUrl {
        protocol = 'https:';
        get hostname(): string {
          throw new TypeError('URL.hostname is not implemented');
        }
      }
      (globalThis as unknown as { URL: unknown }).URL = BrokenReactNativeUrl;

      try {
        expect(isAllowedExternalUrl('https://login.tailscale.com/a/1234567890abcdef')).toBe(true);
        expect(isAllowedExternalUrl('HTTPS://LOGIN.TAILSCALE.COM/a/abc?foo=1#frag')).toBe(true);
        expect(isAllowedExternalUrl('http://10.0.0.5:8080/register')).toBe(true);
        expect(isAllowedExternalUrl('https://[::1]:8443/login')).toBe(true);

        expect(isAllowedExternalUrl('intent://evil#Intent;end')).toBe(false);
        expect(isAllowedExternalUrl('javascript:alert(1)')).toBe(false);
        expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false);
        expect(isAllowedExternalUrl('https://user@')).toBe(false);
        expect(isAllowedExternalUrl('https://evil.com\\@good.com')).toBe(false);
        expect(isAllowedExternalUrl('https://host:99999/test')).toBe(false);
        expect(isAllowedExternalUrl('https://bad host.example.com')).toBe(false);

        expect(validateControlUrl('https://headscale.example.com/')).toEqual({
          valid: true,
          normalized: 'https://headscale.example.com',
          error: null,
        });

        tailscaleActions.clearError();
        await tailscaleActions.openAuthUrl('https://login.tailscale.com/a/deadbeef1234');
        expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith(
          'https://login.tailscale.com/a/deadbeef1234',
        );
        expect(getTailscaleState().actionError).toBeNull();
      } finally {
        (globalThis as unknown as { URL: typeof URL }).URL = originalUrl;
      }
    });

    it('treats literal "null" authUrl/controlUrl from native status as null so NodesScreen shows Sign In to Tailscale', async () => {
      tailscaleActions.applyStatusUpdate({
        backendState: 'NeedsLogin',
        networkingMode: 'userspace',
        vpnActive: false,
        tailnetConnected: false,
        authUrl: 'null',
        selfNode: null,
        tailnetName: null,
        currentAccount: null,
        controlUrl: 'null',
        customControlUrls: [],
        exitNodeId: null,
        peers: [],
        profiles: [],
        error: null,
      });

      expect(getTailscaleState().status.authUrl).toBeNull();
      expect(getTailscaleState().status.controlUrl).toBeNull();

      const { getByTestId, queryByTestId } = await render(<NodesScreen />);
      expect(getByTestId('interactive-login-btn')).toHaveTextContent(/Sign In to Tailscale/);
      expect(queryByTestId('nodes-control-url')).toBeNull();
      expect(getTailscaleState().actionError).toBeNull();
    });
  });

  describe('settingsStore numeric boundary validation', () => {
    it('guards against NaN and out-of-range inputs in setFontSize and setDefaultKeepaliveSec', () => {
      settingsActions.setFontSize(16);
      settingsActions.setFontSize(Number.NaN);
      expect(Number.isFinite(getSettingsState().fontSize)).toBe(true);
      expect(getSettingsState().fontSize).toBeGreaterThanOrEqual(10);
      expect(getSettingsState().fontSize).toBeLessThanOrEqual(24);

      settingsActions.setDefaultKeepaliveSec(30);
      settingsActions.setDefaultKeepaliveSec(Number.NaN);
      expect(Number.isFinite(getSettingsState().defaultKeepaliveSec)).toBe(true);
    });
  });

  describe('Android native static contract checks', () => {
    const ROOT = path.resolve(__dirname, '..');
    const readAndroid = (rel: string) =>
      fs.readFileSync(path.join(ROOT, 'modules/tsmax-core/android/src/main', rel), 'utf8');

    it('verifies Android 14/15 foreground service types, PendingIntent flags, and distinct notification IDs', () => {
      const manifest = readAndroid('AndroidManifest.xml');
      expect(manifest).toContain('android:foregroundServiceType="specialUse"');
      expect(manifest).toContain('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE');
      expect(manifest).toContain('android:foregroundServiceType="systemExempted"');
      expect(manifest).toContain('android:name="expo.modules.tsmaxcore.TsmaxKeepAliveService"');
      expect(manifest).toContain('android:name="expo.modules.tsmaxcore.TsmaxVpnService"');
      expect(manifest).toContain('android:name="expo.modules.tsmaxcore.TsmaxVpnBroadcastReceiver"');

      const vpnServiceKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxVpnService.kt');
      const keepAliveKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxKeepAliveService.kt');
      expect(vpnServiceKt).toContain('NOTIFICATION_ID_VPN = 1001');
      expect(keepAliveKt).toContain('NOTIFICATION_ID_KEEPALIVE = 1002');
      expect(vpnServiceKt).toContain('PendingIntent.FLAG_IMMUTABLE');
      expect(vpnServiceKt).toContain('FOREGROUND_SERVICE_TYPE_SYSTEM_EXEMPTED');
      expect(keepAliveKt).toContain('FOREGROUND_SERVICE_TYPE_SPECIAL_USE');
    });

    it('verifies ParcelFileDescriptor duplication and SshTerminalBridge reflection safety', () => {
      const appCtxKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxAppContext.kt');
      expect(appCtxKt).toContain('ParcelFileDescriptor.fromFd(fd).use');

      const bridgeJava = readAndroid('java/com/termux/terminal/SshTerminalBridge.java');
      expect(bridgeJava).toContain('getDeclaredField("mTerminalFileDescriptor")');
      expect(bridgeJava).toContain('setTerminalFileDescriptor(session, -1)');
      expect(bridgeJava).toContain('session.mShellPid = -1');
      expect(bridgeJava).not.toContain('session.finishIfRunning()');

      // Phase 2 Android foreground service / bridge contracts
      const phase2BridgeKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxPhase2Bridge.kt');
      const keepAliveFullKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxKeepAliveService.kt');
      const coreModuleKt = readAndroid('java/expo/modules/tsmaxcore/TsmaxCoreModule.kt');
      expect(phase2BridgeKt).toContain('object TsmaxPhase2Bridge : Phase2EventCallback');
      expect(phase2BridgeKt).toContain('stopAllOnDisconnect');
      expect(keepAliveFullKt).toContain('ACTION_START_OPERATIONS_KEEPALIVE');
      expect(keepAliveFullKt).toContain('ACTION_STOP_OPERATIONS_KEEPALIVE');
      expect(coreModuleKt).toContain('REQUEST_CODE_PICK_LOCAL_FILE = 4111');
      expect(coreModuleKt).toContain('REQUEST_CODE_SAVE_DOWNLOADED_FILE = 4112');
    });
  });

  describe('Phase 2 Challenger regression tests: sftpStore, portForwardStore & PortForwardModal', () => {
    it('does not overwrite an early error status event back to starting when startPortForward resolves', async () => {
      const d = deferred<string>();
      mockNative.startPortForward.mockReturnValueOnce(d.promise);

      const startPromise = portForwardActions.startRule({
        id: 'pf-early-err',
        direction: 'local',
        sshHost: 'web.ts.net',
        sshPort: 22,
        sshUsername: 'ubuntu',
        authMode: 'tailscale',
        acceptUnknownHost: true,
        keepaliveIntervalSec: 15,
        autoReconnect: true,
        localHost: '127.0.0.1',
        localPort: 18080,
        remoteHost: '127.0.0.1',
        remotePort: 80,
      });

      portForwardActions.handleStatusChanged({
        ruleId: 'pf-early-err',
        direction: 'local',
        state: 'starting',
        detail: null,
        boundLocalPort: 0,
        boundRemotePort: 80,
        activeConnections: 0,
        totalConnections: 0,
        bytesTx: 0,
        bytesRx: 0,
        checkAuthUrl: null,
        lastHostKeyFingerprint: null,
      });
      portForwardActions.handleStatusChanged({
        ruleId: 'pf-early-err',
        direction: 'local',
        state: 'error',
        detail: 'ERR_PORT_IN_USE: address already in use',
        boundLocalPort: 0,
        boundRemotePort: 80,
        activeConnections: 0,
        totalConnections: 0,
        bytesTx: 0,
        bytesRx: 0,
        checkAuthUrl: null,
        lastHostKeyFingerprint: null,
      });

      d.resolve('pf-early-err');
      await startPromise;

      const st = getPortForwardState().statuses['pf-early-err'];
      expect(st.state).toBe('error');
      expect(st.detail).toContain('ERR_PORT_IN_USE');
      expect(getActiveTunnelCount(getPortForwardState().statuses)).toBe(0);
    });

    it('transitions running transfers for the disconnected connId out of running state on sftpActions.disconnect', async () => {
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-disc-xfer');
      mockNative.sftpUpload.mockResolvedValueOnce('xfer-running-on-disc');

      await sftpActions.connect({
        connId: 'sftp-disc-xfer',
        host: 'web.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });
      await sftpActions.uploadLocalPath('/tmp/a.bin', '/home/ubuntu/a.bin');
      expect(getSftpState().transfers[0].state).toBe('running');

      mockNative.sftpDisconnect.mockImplementationOnce(async () => {
        sftpActions.handleTransferProgress({
          transferId: 'xfer-running-on-disc',
          connId: 'sftp-disc-xfer',
          direction: 'upload',
          remotePath: '/home/ubuntu/a.bin',
          localPath: '/tmp/a.bin',
          bytesTransferred: 1024,
          totalBytes: 4096,
          state: 'cancelled',
          detail: 'ERR_SFTP_TRANSFER_CANCELLED',
        });
      });

      await sftpActions.disconnect();
      expect(getSftpState().transfers[0].state).not.toBe('running');
    });

    it('ignores stale openTextFile completion after sftpActions.disconnect', async () => {
      mockNative.sftpConnect.mockResolvedValueOnce('sftp-stale-open');
      await sftpActions.connect({
        connId: 'sftp-stale-open',
        host: 'web.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });

      const d = deferred<{
        path: string;
        content: string;
        size: number;
        modeOctal: string;
        modTime: string;
      }>();
      mockNative.sftpReadTextFile.mockReturnValueOnce(d.promise);

      const openPromise = sftpActions.openTextFile('/etc/nginx/nginx.conf');
      await sftpActions.disconnect();
      expect(getSftpState().connId).toBeNull();
      expect(getSftpState().editorState.open).toBe(false);

      d.resolve({
        path: '/etc/nginx/nginx.conf',
        content: 'stale content',
        size: 13,
        modeOctal: '0644',
        modTime: '2026-12-13T12:00:00Z',
      });
      await openPromise;

      expect(getSftpState().editorState.open).toBe(false);
    });

    it('handles Save & Start on an already-active rule when only metadata such as name changes without ERR_PORT_FORWARD_EXISTS', async () => {
      const activeRule = {
        id: 'pf-active-rename',
        name: 'Web UI',
        direction: 'local' as const,
        sshHost: 'web.ts.net',
        sshPort: 22,
        sshUsername: 'ubuntu',
        authMode: 'tailscale' as const,
        keepaliveIntervalSec: 15,
        autoReconnect: true,
        localHost: '127.0.0.1',
        localPort: 18080,
        remoteHost: '127.0.0.1',
        remotePort: 80,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      };

      mockNative.listPortForwardRules.mockResolvedValueOnce([activeRule]);
      mockNative.listActivePortForwards.mockResolvedValueOnce([
        {
          ruleId: 'pf-active-rename',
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
        },
      ]);
      mockNative.savePortForwardRule.mockImplementationOnce(async (r: any) => [r]);
      mockNative.startPortForward.mockRejectedValueOnce(
        new Error('ERR_PORT_FORWARD_EXISTS: port forward rule "pf-active-rename" already active'),
      );

      await portForwardActions.loadRules();
      await portForwardActions.refreshActiveStatuses();

      const { getByTestId, queryByTestId } = await render(
        <PortForwardModal visible onClose={jest.fn()} />,
      );

      await fireEvent.press(getByTestId('pf-edit-pf-active-rename'));
      await fireEvent.changeText(getByTestId('pf-name-input'), 'Web UI Renamed');
      await fireEvent.press(getByTestId('pf-submit-start-btn'));

      await waitFor(() => {
        expect(mockNative.savePortForwardRule).toHaveBeenCalled();
      });
      expect(queryByTestId('pf-modal-error')).toBeNull();
    });
  });

  describe('User-reported UX fixes: fontSize default/persistence, notification retry, Tailscale SSH error guidance & key import scroll', () => {
    it('defaults fontSize to 10 and preserves user fontSize changes across delayed loadPreferences hydration', async () => {
      expect(getSettingsState().fontSize).toBe(10);

      const loadDeferred = deferred<string>();
      mockNative.getAppPreferencesJson.mockReturnValueOnce(loadDeferred.promise);
      const loadPromise = settingsActions.loadPreferences();

      // User changes font size before async load finishes -> must persist and not be overwritten by old saved fontSize 14.
      settingsActions.setFontSize(12);
      expect(getSettingsState().fontSize).toBe(12);
      expect(mockNative.saveAppPreferencesJson).toHaveBeenCalledWith(
        expect.stringContaining('"fontSize":12'),
      );

      loadDeferred.resolve(JSON.stringify({ fontSize: 14, defaultUsername: 'ubuntu' }));
      await loadPromise;

      expect(getSettingsState().fontSize).toBe(12);
      expect(getSettingsState().defaultUsername).toBe('ubuntu');
    });

    it('offers Open Settings via openNotificationSettings when Android blocks Check / Allow notification prompt', async () => {
      const origOsDesc = Object.getOwnPropertyDescriptor(Platform, 'OS');
      const origVerDesc = Object.getOwnPropertyDescriptor(Platform, 'Version');
      Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
      Object.defineProperty(Platform, 'Version', { value: 34, configurable: true });
      const checkSpy = jest
        .spyOn(PermissionsAndroid, 'check')
        .mockResolvedValue(false);
      const reqSpy = jest
        .spyOn(PermissionsAndroid, 'request')
        .mockResolvedValue(PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN);
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
        const openBtn = buttons?.find((b) => b.text === 'Open Settings');
        openBtn?.onPress?.();
      });

      try {
        const { getByTestId } = await render(<SettingsScreen />);
        await fireEvent.press(getByTestId('settings-check-notifications-btn'));

        await waitFor(() => {
          expect(alertSpy).toHaveBeenCalledWith(
            'Notification Permission Disabled',
            expect.stringMatching(/system notification settings/i),
            expect.any(Array),
          );
          expect(mockNative.openNotificationSettings).toHaveBeenCalledTimes(1);
        });
      } finally {
        if (origOsDesc) Object.defineProperty(Platform, 'OS', origOsDesc);
        if (origVerDesc) Object.defineProperty(Platform, 'Version', origVerDesc);
        checkSpy.mockRestore();
        reqSpy.mockRestore();
        alertSpy.mockRestore();
      }
    });

    it('shows actionable Tailscale SSH guidance, Retry (not Reconnect), and Use Key/Pass when Tailscale SSH times out', async () => {
      mockNative.connectSsh.mockResolvedValueOnce('sess-ts-timeout');
      await terminalActions.openSession({
        host: 'server.ts.net',
        port: 22,
        username: 'ubuntu',
        authMode: 'tailscale',
      });
      await act(async () => {
        terminalActions.handleStateChanged({
          sessionId: 'sess-ts-timeout',
          state: 'error',
          detail: 'context deadline exceeded',
        });
      });

      const { getByTestId } = await render(<TerminalScreen />);
      const banner = getByTestId('session-error-banner');
      expect(banner).toHaveTextContent(/sudo tailscale set --ssh/);
      expect(banner).not.toHaveTextContent(/context deadline exceeded/i);
      expect(getByTestId('reconnect-tab-btn')).toHaveTextContent('Retry');

      await fireEvent.press(getByTestId('switch-auth-tab-btn'));
      expect(getTerminalState().connectModalOpen).toBe(true);
      expect(getTerminalState().connectModalPrefill).toEqual(
        expect.objectContaining({
          host: 'server.ts.net',
          username: 'ubuntu',
          authMode: 'auto',
        }),
      );
    });

    it('caps private key TextInput height and keeps Import Key submit button reachable in footer for long RSA keys', async () => {
      const longPemLines = [
        '-----BEGIN RSA PRIVATE KEY-----',
        ...Array.from({ length: 50 }, (_, i) => `MIIEowIBAAKCAQEAline${String(i).padStart(2, '0')}AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`),
        '-----END RSA PRIVATE KEY-----',
      ].join('\n');

      const { getByTestId } = await render(
        <SshKeyManagerModal
          visible
          keys={[]}
          onClose={jest.fn()}
          onGenerateKey={jest.fn()}
          onImportKey={jest.fn()}
          onDeleteKey={jest.fn()}
        />,
      );

      await fireEvent.press(getByTestId('key-tab-import'));
      const pemInput = getByTestId('import-key-pem-input');
      await fireEvent.changeText(pemInput, longPemLines);

      const flatStyle = StyleSheet.flatten(pemInput.props.style);
      expect(flatStyle.maxHeight).toBeLessThanOrEqual(160);
      expect(pemInput.props.scrollEnabled).toBe(true);
      expect(getByTestId('import-key-submit-btn')).toBeTruthy();
    });
  });
});
