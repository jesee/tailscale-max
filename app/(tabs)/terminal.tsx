import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { CheckModeBanner } from '../../src/components/CheckModeBanner';
import { ConnectModal } from '../../src/components/ConnectModal';
import { PortForwardModal } from '../../src/components/PortForwardModal';
import { ShortcutBar } from '../../src/components/ShortcutBar';
import { SshKeyManagerModal } from '../../src/components/SshKeyManagerModal';
import { TerminalTabBar } from '../../src/components/TerminalTabBar';
import { TsmaxTerminalView, type SshSessionTab } from '../../src/services/tsmaxCore';
import { useKeyboardOverlap } from '../../src/hooks/useKeyboardOverlap';
import {
  getActiveTunnelCount,
  usePortForwardStore,
} from '../../src/state/portForwardStore';
import { useSettingsStore } from '../../src/state/settingsStore';
import { useTailscaleStore } from '../../src/state/tailscaleStore';
import { useTerminalStore } from '../../src/state/terminalStore';
import { colors, monoFont } from '../../src/theme';

function formatTerminalBannerMessage(tab: SshSessionTab): string {
  const raw = (tab.detail ?? '').trim();
  if (tab.state !== 'error') {
    return raw || 'SSH session disconnected.';
  }

  const lower = raw.toLowerCase();
  const isTimeout =
    lower.includes('context deadline exceeded') ||
    lower.includes('i/o timeout') ||
    lower.includes('timed out');
  const isRefused = lower.includes('connection refused');
  const isNoneAuthRejected =
    lower.includes('unable to authenticate') &&
    lower.includes('attempted methods [none]');

  if (tab.authMode === 'tailscale') {
    if (isNoneAuthRejected) {
      return `${tab.host} rejected keyless Tailscale SSH. Run "sudo tailscale set --ssh" on that server, or switch to Key/Password auth.`;
    }
    if (isRefused) {
      return `Connection refused on ${tab.host}:${tab.port || 22}. Tailscale SSH may not be enabled — run "sudo tailscale set --ssh" on the server, or use Key/Password auth.`;
    }
    if (isTimeout || raw.includes('ERR_TAILSCALE_SSH_UNAVAILABLE')) {
      return `Tailscale SSH timed out reaching ${tab.host}:${tab.port || 22}. Verify the server is online, enable Tailscale SSH ("sudo tailscale set --ssh") & check ACLs, or use Key/Password auth.`;
    }
  } else if (isTimeout) {
    return `Connection to ${tab.host}:${tab.port || 22} timed out. Check that the server is online and sshd is listening on port ${tab.port || 22}.`;
  }

  return raw || 'SSH session encountered an error.';
}

export default function TerminalScreen() {
  const terminal = useTerminalStore();
  const tailscale = useTailscaleStore();
  const settings = useSettingsStore();
  const portForward = usePortForwardStore();

  const [pfModalOpen, setPfModalOpen] = useState(false);
  const [cmModalOpen, setCmModalOpen] = useState(false);
  const [kmModalOpen, setKmModalOpen] = useState(false);
  const kmDeferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const terminalBodyRef = useRef<React.ComponentRef<typeof View>>(null);
  const { keyboardOverlap, onContainerLayout } = useKeyboardOverlap(terminalBodyRef);

  useEffect(() => {
    return () => {
      if (kmDeferTimerRef.current) {
        clearTimeout(kmDeferTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!portForward.modalOpen) {
      setPfModalOpen(false);
    }
  }, [portForward.modalOpen]);

  useEffect(() => {
    if (!terminal.connectModalOpen) {
      setCmModalOpen(false);
    }
  }, [terminal.connectModalOpen]);

  useEffect(() => {
    if (!terminal.keyManagerOpen) {
      setKmModalOpen(false);
    }
  }, [terminal.keyManagerOpen]);

  const activeTunnelCount = useMemo(
    () => getActiveTunnelCount(portForward.statuses),
    [portForward.statuses],
  );

  const activeTab = useMemo(
    () => terminal.tabs.find((t) => t.sessionId === terminal.activeSessionId) ?? null,
    [terminal.tabs, terminal.activeSessionId],
  );

  const activeHostKeyEvent = activeTab
    ? terminal.hostKeyEvents[activeTab.sessionId] ?? null
    : null;

  const showHostKeyMismatch =
    Boolean(activeTab) &&
    (activeHostKeyEvent?.status === 'mismatch' ||
      Boolean(activeTab?.detail?.includes('ERR_HOST_KEY_MISMATCH')));

  const handleReconnectTab = async (tab: SshSessionTab) => {
    const launchCfg = terminal.getSessionLaunchConfig(tab.sessionId);
    const matchedProfile = launchCfg?.profileId
      ? terminal.profiles.find((p) => p.id === launchCfg.profileId)
      : undefined;
    const effectiveKeyId = launchCfg?.keyId ?? matchedProfile?.keyId;
    const keyMeta = effectiveKeyId
      ? terminal.sshKeys.find((k) => k.id === effectiveKeyId)
      : undefined;

    const needsPasswordPrompt =
      tab.authMode === 'password' && !matchedProfile?.hasSavedPassword;
    const needsPassphrasePrompt =
      (tab.authMode === 'key' || tab.authMode === 'auto') &&
      Boolean(keyMeta?.hasPassphrase);

    if (needsPasswordPrompt || needsPassphrasePrompt) {
      setCmModalOpen(true);
      if (matchedProfile) {
        terminal.openConnectModal({ profile: matchedProfile });
      } else {
        terminal.openConnectModal({
          host: tab.host,
          port: tab.port,
          username: tab.username,
          authMode: tab.authMode,
          keyId: effectiveKeyId,
        });
      }
      return;
    }

    try {
      await terminal.openSession(
        {
          profileId: launchCfg?.profileId,
          host: tab.host,
          port: tab.port || 22,
          username: tab.username,
          authMode: tab.authMode,
          keyId: effectiveKeyId,
          acceptUnknownHost: launchCfg?.acceptUnknownHost ?? true,
          keepaliveIntervalSec:
            launchCfg?.keepaliveIntervalSec ??
            matchedProfile?.keepaliveIntervalSec ??
            settings.defaultKeepaliveSec,
          autoReconnect:
            launchCfg?.autoReconnect ??
            matchedProfile?.autoReconnect ??
            settings.defaultAutoReconnect,
        },
        tab.title,
      );
    } catch {
      // Error captured in terminal.lastError
    }
  };

  const handleOpenPortForward = () => {
    setPfModalOpen(true);
    if (activeTab) {
      const launchCfg = terminal.getSessionLaunchConfig(activeTab.sessionId);
      portForward.openModal({
        sshHost: activeTab.host,
        sshPort: activeTab.port || 22,
        sshUsername: activeTab.username,
        authMode: activeTab.authMode,
        profileId: launchCfg?.profileId,
        keyId: launchCfg?.keyId,
      });
    } else {
      portForward.openModal(null);
    }
  };

  const handleOpenConnectModal = () => {
    setCmModalOpen(true);
    terminal.openConnectModal();
  };

  const handleOpenKeyManager = () => {
    setKmModalOpen(true);
    terminal.openKeyManager();
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container} testID="terminal-screen">
        <TerminalTabBar
          tabs={terminal.tabs}
          activeSessionId={terminal.activeSessionId}
          onSelectTab={terminal.switchTab}
          onCloseTab={(id) => terminal.closeTab(id)}
          onNewConnection={handleOpenConnectModal}
          onOpenKeyManager={handleOpenKeyManager}
          onOpenPortForward={handleOpenPortForward}
          activeTunnelCount={activeTunnelCount}
        />

        {terminal.lastError ? (
          <View style={styles.errorBanner} testID="terminal-error-banner">
            <Text style={styles.errorText}>{terminal.lastError}</Text>
            <Pressable onPress={terminal.clearError} testID="dismiss-terminal-error-btn">
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {activeTab && activeTab.state === 'awaiting_check' && activeTab.checkAuthUrl ? (
          <CheckModeBanner
            authUrl={activeTab.checkAuthUrl}
            onApprove={(url) => tailscale.openAuthUrl(url)}
          />
        ) : null}

        {activeTab && showHostKeyMismatch && activeHostKeyEvent ? (
          <View style={styles.hostKeyBanner} testID="host-key-mismatch-banner">
            <View style={styles.hostKeyTextWrap}>
              <Text style={styles.hostKeyTitle}>Host Key Changed ({activeHostKeyEvent.hostPort})</Text>
              <Text style={styles.hostKeyFingerprint} numberOfLines={1}>
                {activeHostKeyEvent.fingerprint}
              </Text>
            </View>
            <Pressable
              style={styles.trustBtn}
              onPress={() => terminal.trustActiveHostKey(activeTab.sessionId)}
              testID="trust-host-key-btn"
            >
              <Text style={styles.trustBtnText}>Trust Host Key</Text>
            </Pressable>
          </View>
        ) : null}

        {activeTab && activeTab.state === 'reconnecting' ? (
          <View style={styles.reconnectBanner} testID="reconnect-status-banner">
            <Ionicons name="sync-outline" size={14} color={colors.warning} />
            <Text style={styles.reconnectText}>
              Reconnecting {activeTab.host}... {activeTab.detail || ''}
            </Text>
          </View>
        ) : null}

        {activeTab &&
        ((activeTab.state === 'error' && !showHostKeyMismatch) ||
          activeTab.state === 'disconnected') ? (
          <View
            style={
              activeTab.state === 'error'
                ? styles.sessionErrorRow
                : styles.sessionStatusRow
            }
            testID={
              activeTab.state === 'error'
                ? 'session-error-banner'
                : 'session-status-banner'
            }
          >
            <Text
              style={
                activeTab.state === 'error'
                  ? styles.errorText
                  : styles.sessionStatusText
              }
            >
              {formatTerminalBannerMessage(activeTab)}
            </Text>
            <View style={styles.bannerActions}>
              {activeTab.state === 'error' && activeTab.authMode === 'tailscale' ? (
                <Pressable
                  style={styles.switchAuthBtn}
                  onPress={() => {
                    setCmModalOpen(true);
                    terminal.openConnectModal({
                      host: activeTab.host,
                      port: activeTab.port || 22,
                      username: activeTab.username,
                      authMode: 'auto',
                    });
                  }}
                  testID="switch-auth-tab-btn"
                >
                  <Text style={styles.switchAuthText}>Use Key/Pass</Text>
                </Pressable>
              ) : null}
              <Pressable
                style={styles.reconnectActionBtn}
                onPress={() => handleReconnectTab(activeTab)}
                testID="reconnect-tab-btn"
              >
                <Text style={styles.reconnectActionText}>
                  {activeTab.state === 'error' ? 'Retry' : 'Reconnect'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {activeTab ? (
          <View
            ref={terminalBodyRef}
            style={[styles.terminalBody, { paddingBottom: keyboardOverlap }]}
            onLayout={onContainerLayout}
            testID="terminal-body"
          >
            <View style={styles.nativeTerminalWrap}>
              <TsmaxTerminalView
                sessionId={activeTab.sessionId}
                fontSize={settings.fontSize}
                ctrlActive={terminal.ctrlActive}
                altActive={terminal.altActive}
                onModifiersConsumed={terminal.consumeModifiers}
                style={styles.nativeTerminal}
              />
            </View>

            <ShortcutBar
              ctrlActive={terminal.ctrlActive}
              altActive={terminal.altActive}
              onToggleCtrl={terminal.toggleCtrl}
              onToggleAlt={terminal.toggleAlt}
              onSendKey={(key) => terminal.sendKey(key)}
            />
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.emptyContainer} testID="terminal-empty-state">
            <Ionicons name="terminal-outline" size={44} color={colors.primary} />
            <Text style={styles.emptyTitle}>No Active SSH Sessions</Text>
            <Text style={styles.emptySubtitle}>
              Launch SSH from a Tailscale node or start a custom Tailscale / Password / Key session.
            </Text>

            <View style={styles.emptyActions}>
              <Pressable
                style={styles.primaryBtn}
                onPress={handleOpenConnectModal}
                testID="empty-new-connection-btn"
              >
                <Ionicons name="add-circle-outline" size={17} color={colors.bg} />
                <Text style={styles.primaryBtnText}>New SSH Connection</Text>
              </Pressable>

              <Pressable
                style={styles.secondaryBtn}
                onPress={handleOpenKeyManager}
                testID="empty-key-manager-btn"
              >
                <Ionicons name="key-outline" size={16} color={colors.text} />
                <Text style={styles.secondaryBtnText}>Manage SSH Keys</Text>
              </Pressable>
            </View>

            {terminal.profiles.length > 0 ? (
              <View style={styles.quickProfilesSection}>
                <Text style={styles.quickProfilesTitle}>Saved Profiles</Text>
                {terminal.profiles.map((prof) => (
                  <Pressable
                    key={prof.id}
                    style={styles.quickProfileRow}
                    onPress={async () => {
                      const keyMeta = prof.keyId
                        ? terminal.sshKeys.find((k) => k.id === prof.keyId)
                        : undefined;
                      const needsPrompt =
                        (prof.authMode === 'password' && !prof.hasSavedPassword) ||
                        ((prof.authMode === 'key' || prof.authMode === 'auto') &&
                          Boolean(keyMeta?.hasPassphrase));
                      if (needsPrompt) {
                        setCmModalOpen(true);
                        terminal.openConnectModal({ profile: prof });
                      } else {
                        try {
                          await terminal.openSession(
                            {
                              profileId: prof.id,
                              host: prof.host,
                              port: prof.port || 22,
                              username: prof.username,
                              authMode: prof.authMode,
                              keyId: prof.keyId,
                              acceptUnknownHost: true,
                              keepaliveIntervalSec: prof.keepaliveIntervalSec,
                              autoReconnect: prof.autoReconnect,
                            },
                            prof.name,
                          );
                        } catch {
                          // Error surfaced via terminal.lastError banner
                        }
                      }
                    }}
                    testID={`terminal-quick-profile-${prof.id}`}
                  >
                    <View>
                      <Text style={styles.quickProfileName}>{prof.name}</Text>
                      <Text style={styles.quickProfileMeta}>
                        {prof.username}@{prof.host}:{prof.port} • {prof.authMode}
                      </Text>
                    </View>
                    <Ionicons name="play-outline" size={18} color={colors.primary} />
                  </Pressable>
                ))}
              </View>
            ) : null}
          </ScrollView>
        )}
      </View>

      <ConnectModal
        visible={cmModalOpen && terminal.connectModalOpen}
        prefill={terminal.connectModalPrefill}
        sshKeys={terminal.sshKeys}
        profiles={terminal.profiles}
        defaultUsername={settings.defaultUsername}
        defaultKeepaliveSec={settings.defaultKeepaliveSec}
        defaultAutoReconnect={settings.defaultAutoReconnect}
        onClose={() => {
          setCmModalOpen(false);
          terminal.closeConnectModal();
        }}
        onConnect={async (config, title) => {
          await terminal.openSession(config, title);
        }}
        onSaveProfile={(profile, password) => terminal.saveProfile(profile, password)}
        onDeleteProfile={(id) => terminal.deleteProfile(id)}
        onOpenKeyManager={() => {
          setCmModalOpen(false);
          terminal.closeConnectModal();
          if (kmDeferTimerRef.current) {
            clearTimeout(kmDeferTimerRef.current);
          }
          kmDeferTimerRef.current = setTimeout(() => {
            handleOpenKeyManager();
          }, 0);
        }}
      />

      <SshKeyManagerModal
        visible={kmModalOpen && terminal.keyManagerOpen}
        keys={terminal.sshKeys}
        onClose={() => {
          setKmModalOpen(false);
          terminal.closeKeyManager();
        }}
        onGenerateKey={(alg, name, pass) => terminal.generateKey(alg, name, pass)}
        onImportKey={(pem, pass, name) => terminal.importKey(pem, pass, name)}
        onDeleteKey={(id) => terminal.deleteKey(id)}
        onExportPrivateKey={(id) => terminal.exportSshPrivateKey(id)}
      />

      <PortForwardModal
        visible={pfModalOpen && portForward.modalOpen}
        onClose={() => {
          setPfModalOpen(false);
          portForward.closeModal();
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  container: {
    flex: 1,
    backgroundColor: colors.terminalBg,
  },
  terminalBody: {
    flex: 1,
  },
  nativeTerminalWrap: {
    flex: 1,
    backgroundColor: colors.terminalBg,
  },
  nativeTerminal: {
    flex: 1,
  },
  hostKeyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.danger,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 10,
  },
  hostKeyTextWrap: {
    flex: 1,
  },
  hostKeyTitle: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  hostKeyFingerprint: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  trustBtn: {
    backgroundColor: colors.danger,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  trustBtnText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  reconnectBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.warningBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.warning,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  reconnectText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.danger,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sessionErrorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.danger,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  sessionStatusRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.primaryBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.primaryDark,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  bannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  switchAuthBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  switchAuthText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  sessionStatusText: {
    flex: 1,
    minWidth: 200,
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  reconnectActionBtn: {
    backgroundColor: colors.primary,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  reconnectActionText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  errorText: {
    flex: 1,
    minWidth: 200,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  emptyContainer: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
    backgroundColor: colors.bg,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    maxWidth: 300,
    lineHeight: 19,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  quickProfilesSection: {
    width: '100%',
    marginTop: 18,
    gap: 8,
  },
  quickProfilesTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  quickProfileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  quickProfileName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  quickProfileMeta: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
});
