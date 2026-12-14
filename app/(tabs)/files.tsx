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
import { cleanDnsName } from '../../src/components/NodeCard';
import { PortForwardModal } from '../../src/components/PortForwardModal';
import { SftpBrowserView } from '../../src/components/SftpBrowserView';
import { SftpConnectModal } from '../../src/components/SftpConnectModal';
import { SftpTextEditorModal } from '../../src/components/SftpTextEditorModal';
import { SshKeyManagerModal } from '../../src/components/SshKeyManagerModal';
import { TaildropView } from '../../src/components/TaildropView';
import type {
  SshConnectionProfile,
  SshSessionState,
  TailscalePeer,
} from '../../src/services/tsmaxCore';
import {
  getActiveTunnelCount,
  usePortForwardStore,
} from '../../src/state/portForwardStore';
import { useSettingsStore } from '../../src/state/settingsStore';
import { useSftpStore } from '../../src/state/sftpStore';
import { useTaildropStore } from '../../src/state/taildropStore';
import { useTailscaleStore } from '../../src/state/tailscaleStore';
import { useTerminalStore } from '../../src/state/terminalStore';
import { colors, monoFont } from '../../src/theme';

type FilesSegment = 'sftp' | 'taildrop';

function getSftpStateBadge(state: SshSessionState) {
  switch (state) {
    case 'connected':
      return { bg: colors.successBg, fg: colors.success, label: 'Connected' };
    case 'connecting':
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Connecting' };
    case 'reconnecting':
      return { bg: colors.warningBg, fg: colors.warning, label: 'Reconnecting' };
    case 'awaiting_check':
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Check Required' };
    case 'error':
      return { bg: colors.dangerBg, fg: colors.danger, label: 'Error' };
    case 'disconnected':
    default:
      return { bg: 'rgba(100, 116, 139, 0.2)', fg: colors.textMuted, label: 'Disconnected' };
  }
}

export default function FilesScreen() {
  const sftp = useSftpStore();
  const taildrop = useTaildropStore();
  const tailscale = useTailscaleStore();
  const terminal = useTerminalStore();
  const settings = useSettingsStore();
  const portForward = usePortForwardStore();

  const [segment, setSegment] = useState<FilesSegment>(
    () => taildrop.requestedFilesSegment ?? 'sftp',
  );
  const [pfModalOpen, setPfModalOpen] = useState(false);
  const [kmModalOpen, setKmModalOpen] = useState(false);
  const kmDeferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const sub = taildrop.initListeners();
    return () => {
      sub.remove();
      if (kmDeferTimerRef.current) {
        clearTimeout(kmDeferTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (taildrop.requestedFilesSegment) {
      const requested = taildrop.consumeRequestedSegment();
      if (requested) {
        setSegment(requested);
      }
    }
  }, [taildrop.requestedFilesSegment]);

  useEffect(() => {
    if (!portForward.modalOpen) {
      setPfModalOpen(false);
    }
  }, [portForward.modalOpen]);

  useEffect(() => {
    if (!terminal.keyManagerOpen) {
      setKmModalOpen(false);
    }
  }, [terminal.keyManagerOpen]);

  const activeTunnelCount = useMemo(
    () => getActiveTunnelCount(portForward.statuses),
    [portForward.statuses],
  );

  const onlinePeers = useMemo(
    () => tailscale.status.peers.filter((p) => p.online),
    [tailscale.status.peers],
  );

  const showHostKeyMismatch =
    Boolean(sftp.connId) &&
    (sftp.hostKeyEvent?.status === 'mismatch' ||
      Boolean(sftp.detail?.includes('ERR_HOST_KEY_MISMATCH')));

  const stateBadge = getSftpStateBadge(sftp.state);

  const handleOpenPortForward = () => {
    setPfModalOpen(true);
    if (sftp.connId) {
      const launchCfg = sftp.getLaunchConfig();
      portForward.openModal({
        sshHost: sftp.host,
        sshPort: sftp.port || 22,
        sshUsername: sftp.username,
        authMode: sftp.authMode,
        profileId: sftp.profileId ?? launchCfg?.profileId,
        keyId: sftp.keyId ?? launchCfg?.keyId,
      });
    } else {
      portForward.openModal(null);
    }
  };

  const handleClosePortForward = () => {
    setPfModalOpen(false);
    portForward.closeModal();
  };

  const handleLaunchProfile = async (prof: SshConnectionProfile) => {
    const keyMeta = prof.keyId
      ? terminal.sshKeys.find((k) => k.id === prof.keyId)
      : undefined;
    const needsPrompt =
      (prof.authMode === 'password' && !prof.hasSavedPassword) ||
      ((prof.authMode === 'key' || prof.authMode === 'auto') &&
        Boolean(keyMeta?.hasPassphrase));

    if (needsPrompt) {
      sftp.openConnectModal({ profile: prof });
      return;
    }

    try {
      await sftp.connect({
        profileId: prof.id,
        host: prof.host,
        port: prof.port || 22,
        username: prof.username,
        authMode: prof.authMode,
        keyId: prof.keyId,
        acceptUnknownHost: true,
        keepaliveIntervalSec: prof.keepaliveIntervalSec,
        autoReconnect: prof.autoReconnect,
      });
    } catch {
      // Error surfaced via sftp.lastError
    }
  };

  const handleQuickPeerConnect = async (peer: TailscalePeer) => {
    const host = cleanDnsName(peer.dnsName) || peer.tailscaleIPs[0] || peer.hostName;
    const username = settings.defaultUsername.trim() || 'root';
    try {
      await sftp.connect({
        host,
        port: 22,
        username,
        authMode: 'tailscale',
        acceptUnknownHost: true,
        keepaliveIntervalSec: settings.defaultKeepaliveSec,
        autoReconnect: settings.defaultAutoReconnect,
      });
    } catch {
      // Error surfaced via sftp.lastError
    }
  };

  const handleReconnect = async () => {
    const launchCfg = sftp.getLaunchConfig();
    const effectiveProfileId = sftp.profileId ?? launchCfg?.profileId;
    const matchedProfile = effectiveProfileId
      ? terminal.profiles.find((p) => p.id === effectiveProfileId)
      : undefined;
    const effectiveKeyId = sftp.keyId ?? launchCfg?.keyId ?? matchedProfile?.keyId;
    const keyMeta = effectiveKeyId
      ? terminal.sshKeys.find((k) => k.id === effectiveKeyId)
      : undefined;

    const needsPasswordPrompt =
      sftp.authMode === 'password' && !matchedProfile?.hasSavedPassword;
    const needsPassphrasePrompt =
      (sftp.authMode === 'key' || sftp.authMode === 'auto') &&
      Boolean(keyMeta?.hasPassphrase);

    if (needsPasswordPrompt || needsPassphrasePrompt) {
      if (matchedProfile) {
        sftp.openConnectModal({ profile: matchedProfile });
      } else {
        sftp.openConnectModal({
          host: sftp.host,
          port: sftp.port || 22,
          username: sftp.username,
          authMode: sftp.authMode,
          keyId: effectiveKeyId,
        });
      }
      return;
    }

    try {
      await sftp.reconnect();
    } catch {
      // Error surfaced via sftp.lastError
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container} testID="files-screen">
        {/* Header */}
        <View style={styles.headerRow}>
          <Text style={styles.headerTitle}>Files</Text>

          <Pressable
            style={[
              styles.tunnelsPill,
              activeTunnelCount > 0 && styles.tunnelsPillActive,
            ]}
            onPress={handleOpenPortForward}
            testID="files-tunnels-btn"
            accessibilityRole="button"
          >
            <Ionicons
              name="git-compare-outline"
              size={15}
              color={activeTunnelCount > 0 ? colors.success : colors.primary}
            />
            <Text
              style={[
                styles.tunnelsPillText,
                activeTunnelCount > 0 && { color: colors.success },
              ]}
            >
              Tunnels ({activeTunnelCount})
            </Text>
          </Pressable>
        </View>

        {/* Segmented Switcher */}
        <View style={styles.segmentBar}>
          <Pressable
            style={[styles.segmentBtn, segment === 'sftp' && styles.segmentBtnActive]}
            onPress={() => setSegment('sftp')}
            testID="files-segment-sftp"
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === 'sftp' }}
          >
            <Ionicons
              name="folder-open-outline"
              size={15}
              color={segment === 'sftp' ? colors.primary : colors.textMuted}
            />
            <Text
              style={[
                styles.segmentText,
                segment === 'sftp' && styles.segmentTextActive,
              ]}
            >
              SFTP
            </Text>
          </Pressable>

          <Pressable
            style={[
              styles.segmentBtn,
              segment === 'taildrop' && styles.segmentBtnActive,
            ]}
            onPress={() => setSegment('taildrop')}
            testID="files-segment-taildrop"
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === 'taildrop' }}
          >
            <Ionicons
              name="paper-plane-outline"
              size={15}
              color={segment === 'taildrop' ? colors.primary : colors.textMuted}
            />
            <Text
              style={[
                styles.segmentText,
                segment === 'taildrop' && styles.segmentTextActive,
              ]}
            >
              Taildrop
            </Text>
          </Pressable>
        </View>

        {segment === 'sftp' ? (
          sftp.connId == null ? (
            <ScrollView
              style={styles.launcherScroll}
              contentContainerStyle={styles.launcherContent}
              testID="sftp-launcher"
            >
              {sftp.lastError ? (
                <View style={styles.errorBanner} testID="sftp-error-banner">
                  <Text style={styles.errorText}>{sftp.lastError}</Text>
                  <Pressable onPress={sftp.clearError} testID="sftp-dismiss-error-btn">
                    <Ionicons name="close" size={16} color={colors.danger} />
                  </Pressable>
                </View>
              ) : null}

              <View style={styles.launcherHeroCard}>
                <View style={styles.heroIconBadge}>
                  <Ionicons name="server-outline" size={28} color={colors.primary} />
                </View>
                <Text style={styles.heroTitle}>Remote SFTP Browser</Text>
                <Text style={styles.heroSubtitle}>
                  Browse directories, upload & download files, and edit remote configs over Tailscale SSH or custom SSH hosts.
                </Text>
                <Pressable
                  style={styles.newConnBtn}
                  onPress={() => sftp.openConnectModal()}
                  testID="sftp-new-connection-btn"
                >
                  <Ionicons name="add-circle-outline" size={17} color={colors.bg} />
                  <Text style={styles.newConnBtnText}>New SFTP Connection</Text>
                </Pressable>
              </View>

              {terminal.profiles.length > 0 ? (
                <View style={styles.launcherSection}>
                  <Text style={styles.sectionTitle}>Saved Profiles</Text>
                  {terminal.profiles.map((prof) => (
                    <Pressable
                      key={prof.id}
                      style={styles.launcherCard}
                      onPress={() => handleLaunchProfile(prof)}
                      testID={`sftp-launcher-profile-${prof.id}`}
                    >
                      <View style={styles.launcherCardBody}>
                        <Text style={styles.launcherCardTitle}>{prof.name}</Text>
                        <Text style={styles.launcherCardMeta}>
                          {prof.username}@{prof.host}:{prof.port} • {prof.authMode}
                        </Text>
                      </View>
                      <Ionicons name="folder-open-outline" size={18} color={colors.primary} />
                    </Pressable>
                  ))}
                </View>
              ) : null}

              <View style={styles.launcherSection}>
                <Text style={styles.sectionTitle}>Online Tailscale Peers</Text>
                {onlinePeers.length === 0 ? (
                  <View style={styles.emptyPeersCard} testID="sftp-no-online-peers">
                    <Text style={styles.emptyPeersText}>
                      No online Tailscale peers detected. Start Tailscale on the Nodes tab or use New SFTP Connection.
                    </Text>
                  </View>
                ) : (
                  onlinePeers.map((peer) => {
                    const targetHost =
                      cleanDnsName(peer.dnsName) || peer.tailscaleIPs[0] || peer.hostName;
                    return (
                      <View
                        key={peer.id}
                        style={styles.launcherCard}
                        testID={`sftp-launcher-peer-${peer.id}`}
                      >
                        <Pressable
                          style={styles.launcherCardBody}
                          onPress={() => handleQuickPeerConnect(peer)}
                          testID={`sftp-quick-peer-${peer.id}`}
                        >
                          <View style={styles.peerTitleRow}>
                            <View style={styles.onlineDot} />
                            <Text style={styles.launcherCardTitle}>{peer.hostName}</Text>
                          </View>
                          <Text style={styles.launcherCardMeta}>
                            {targetHost} • {peer.tailscaleIPs[0] ?? 'Tailscale SSH'}
                          </Text>
                        </Pressable>

                        <Pressable
                          style={styles.peerOptionsBtn}
                          onPress={() =>
                            sftp.openConnectModal({
                              host: targetHost,
                              port: 22,
                              username: settings.defaultUsername.trim() || 'root',
                              authMode: 'tailscale',
                            })
                          }
                          testID={`sftp-edit-peer-${peer.id}`}
                        >
                          <Ionicons name="options-outline" size={17} color={colors.textMuted} />
                        </Pressable>
                      </View>
                    );
                  })
                )}
              </View>
            </ScrollView>
          ) : (
            <View style={styles.activeContainer} testID="sftp-active-view">
              {/* Connection Bar */}
              <View style={styles.connBar}>
                <View style={styles.connInfo}>
                  <Text style={styles.connTarget} numberOfLines={1}>
                    {sftp.username}@{sftp.host}:{sftp.port}
                  </Text>
                  <View style={[styles.connBadge, { backgroundColor: stateBadge.bg }]}>
                    <Text style={[styles.connBadgeText, { color: stateBadge.fg }]}>
                      {stateBadge.label}
                    </Text>
                  </View>
                </View>

                <Pressable
                  style={styles.disconnectBtn}
                  onPress={() => {
                    void sftp.disconnect();
                  }}
                  testID="sftp-disconnect-btn"
                >
                  <Ionicons name="power-outline" size={14} color={colors.danger} />
                  <Text style={styles.disconnectBtnText}>Disconnect</Text>
                </Pressable>
              </View>

              {sftp.lastError ? (
                <View style={styles.errorBanner} testID="sftp-error-banner">
                  <Text style={styles.errorText}>{sftp.lastError}</Text>
                  <Pressable onPress={sftp.clearError} testID="sftp-dismiss-error-btn">
                    <Ionicons name="close" size={16} color={colors.danger} />
                  </Pressable>
                </View>
              ) : null}

              {sftp.state === 'awaiting_check' && sftp.checkAuthUrl ? (
                <CheckModeBanner
                  authUrl={sftp.checkAuthUrl}
                  onApprove={(url) => tailscale.openAuthUrl(url)}
                />
              ) : null}

              {showHostKeyMismatch && sftp.hostKeyEvent ? (
                <View style={styles.hostKeyBanner} testID="host-key-mismatch-banner">
                  <View style={styles.hostKeyTextWrap}>
                    <Text style={styles.hostKeyTitle}>
                      Host Key Changed ({sftp.hostKeyEvent.hostPort})
                    </Text>
                    <Text style={styles.hostKeyFingerprint} numberOfLines={1}>
                      {sftp.hostKeyEvent.fingerprint}
                    </Text>
                  </View>
                  <Pressable
                    style={styles.trustBtn}
                    onPress={() => {
                      void sftp.trustHostKey();
                    }}
                    testID="trust-host-key-btn"
                  >
                    <Text style={styles.trustBtnText}>Trust Host Key</Text>
                  </Pressable>
                </View>
              ) : null}

              {sftp.state === 'reconnecting' ? (
                <View style={styles.reconnectBanner} testID="sftp-reconnecting-banner">
                  <Ionicons name="sync-outline" size={14} color={colors.warning} />
                  <Text style={styles.reconnectText}>
                    Reconnecting SFTP {sftp.host}... {sftp.detail || ''}
                  </Text>
                </View>
              ) : null}

              {(sftp.state === 'error' && !showHostKeyMismatch) ||
              sftp.state === 'disconnected' ? (
                <View
                  style={
                    sftp.state === 'error'
                      ? styles.sessionErrorRow
                      : styles.sessionStatusRow
                  }
                  testID="sftp-status-banner"
                >
                  <Text
                    style={
                      sftp.state === 'error'
                        ? styles.errorText
                        : styles.sessionStatusText
                    }
                  >
                    {sftp.detail ||
                      (sftp.state === 'error'
                        ? 'SFTP connection encountered an error.'
                        : 'SFTP connection disconnected.')}
                  </Text>
                  <View style={styles.bannerActions}>
                    <Pressable
                      style={styles.reconnectActionBtn}
                      onPress={handleReconnect}
                      testID="sftp-reconnect-btn"
                    >
                      <Text style={styles.reconnectActionText}>Reconnect</Text>
                    </Pressable>
                    <Pressable
                      style={styles.bannerDisconnectBtn}
                      onPress={() => {
                        void sftp.disconnect();
                      }}
                      testID="sftp-banner-disconnect-btn"
                    >
                      <Text style={styles.bannerDisconnectText}>Disconnect</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <SftpBrowserView
                currentPath={sftp.currentPath || sftp.homeDir || '/'}
                entries={sftp.entries}
                loadingDir={sftp.loadingDir}
                isConnected={sftp.state === 'connected'}
                transfers={sftp.transfers}
                onNavigate={(remotePath) => sftp.listDir(undefined, remotePath)}
                onUp={() => sftp.navigateUp()}
                onRefresh={() => sftp.refreshDir()}
                onMkdir={(folderName) => sftp.mkdir(folderName)}
                onRename={(oldPath, newNameOrPath) => sftp.rename(oldPath, newNameOrPath)}
                onDelete={(remotePath, recursive) => sftp.remove(remotePath, recursive)}
                onOpenTextFile={(remotePath) => sftp.openTextFile(remotePath)}
                onDownload={(remotePath) => sftp.downloadFile(remotePath)}
                onPickAndUpload={() => sftp.pickAndUpload()}
                onCancelTransfer={(transferId) => sftp.cancelTransfer(transferId)}
                onSaveAs={(localPath, suggestedName) =>
                  sftp.saveDownloadedFileAs(localPath, suggestedName)
                }
                onClearCompletedTransfers={() => sftp.clearCompletedTransfers()}
              />

              <SftpTextEditorModal
                visible={sftp.editorState.open}
                path={sftp.editorState.path}
                content={sftp.editorState.content}
                originalContent={sftp.editorState.originalContent}
                size={sftp.editorState.size}
                modeOctal={sftp.editorState.modeOctal}
                modTime={sftp.editorState.modTime}
                loading={sftp.editorState.loading}
                saving={sftp.editorState.saving}
                error={sftp.editorState.error}
                onChangeContent={sftp.updateEditorContent}
                onSave={() => sftp.saveTextFile()}
                onClose={sftp.closeTextEditor}
              />
            </View>
          )
        ) : (
          <TaildropView />
        )}
      </View>

      <SftpConnectModal
        visible={sftp.connectModalOpen}
        prefill={sftp.connectModalPrefill}
        sshKeys={terminal.sshKeys}
        profiles={terminal.profiles}
        defaultUsername={settings.defaultUsername}
        defaultKeepaliveSec={settings.defaultKeepaliveSec}
        defaultAutoReconnect={settings.defaultAutoReconnect}
        onClose={sftp.closeConnectModal}
        onConnect={async (config) => {
          await sftp.connect(config);
        }}
        onSaveProfile={(profile, password) => terminal.saveProfile(profile, password)}
        onDeleteProfile={(id) => terminal.deleteProfile(id)}
        onOpenKeyManager={() => {
          sftp.closeConnectModal();
          if (kmDeferTimerRef.current) {
            clearTimeout(kmDeferTimerRef.current);
          }
          kmDeferTimerRef.current = setTimeout(() => {
            setKmModalOpen(true);
            terminal.openKeyManager();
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
        onClose={handleClosePortForward}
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
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
  },
  tunnelsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  tunnelsPillActive: {
    backgroundColor: colors.successBg,
    borderColor: colors.success,
  },
  tunnelsPillText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  segmentBar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 8,
  },
  segmentBtnActive: {
    backgroundColor: colors.primaryBg,
  },
  segmentText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: colors.primary,
    fontWeight: '700',
  },
  launcherScroll: {
    flex: 1,
  },
  launcherContent: {
    gap: 12,
    paddingBottom: 20,
  },
  launcherHeroCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 18,
    alignItems: 'center',
    gap: 10,
  },
  heroIconBadge: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: colors.primaryBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    color: colors.text,
    fontSize: 17,
    fontWeight: '700',
  },
  heroSubtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  newConnBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 11,
    marginTop: 4,
  },
  newConnBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
  launcherSection: {
    gap: 8,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  launcherCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  launcherCardBody: {
    flex: 1,
    gap: 2,
  },
  peerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  onlineDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  launcherCardTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  launcherCardMeta: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
  peerOptionsBtn: {
    padding: 6,
  },
  emptyPeersCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 14,
  },
  emptyPeersText: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 18,
  },
  activeContainer: {
    flex: 1,
    gap: 8,
  },
  connBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  connInfo: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  connTarget: {
    color: colors.text,
    fontSize: 13,
    fontFamily: monoFont,
    fontWeight: '600',
    flexShrink: 1,
  },
  connBadge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  connBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  disconnectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  disconnectBtnText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  hostKeyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 9,
    paddingHorizontal: 11,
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
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  reconnectText: {
    flex: 1,
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  sessionErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  sessionStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  sessionStatusText: {
    flex: 1,
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  bannerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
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
  bannerDisconnectBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  bannerDisconnectText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
});
