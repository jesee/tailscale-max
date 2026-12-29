import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { ConnectModal } from '../../src/components/ConnectModal';
import { NetworkingModeSwitch } from '../../src/components/NetworkingModeSwitch';
import { NodeCard, cleanDnsName } from '../../src/components/NodeCard';
import { PortForwardModal } from '../../src/components/PortForwardModal';
import { RdpConnectModal } from '../../src/components/RdpConnectModal';
import { SshKeyManagerModal } from '../../src/components/SshKeyManagerModal';
import { TailnetSwitcherModal } from '../../src/components/TailnetSwitcherModal';
import type {
  SshConnectionProfile,
  TailscalePeer,
  VpnBackendState,
} from '../../src/services/tsmaxCore';
import {
  getActiveTunnelCount,
  usePortForwardStore,
} from '../../src/state/portForwardStore';
import { useSettingsStore } from '../../src/state/settingsStore';
import { useRdpStore } from '../../src/state/rdpStore';
import { useSftpStore } from '../../src/state/sftpStore';
import { taildropActions } from '../../src/state/taildropStore';
import { useTailscaleStore } from '../../src/state/tailscaleStore';
import { useTerminalStore } from '../../src/state/terminalStore';
import { colors, monoFont } from '../../src/theme';
import {
  buildUsernameQuickChips,
  resolveNodeUsernameWithSource,
} from '../../src/utils/nodeUsername';
import { resolvePreferredPeerHost } from '../../src/utils/peerEndpoints';

type NodeFilter = 'all' | 'online' | 'exit';

function getBackendBadgeStyle(backendState: VpnBackendState) {
  switch (backendState) {
    case 'Running':
      return { bg: colors.successBg, fg: colors.success, label: 'Running' };
    case 'Starting':
      return { bg: colors.warningBg, fg: colors.warning, label: 'Starting' };
    case 'NeedsLogin':
    case 'NeedsMachineAuth':
      return { bg: colors.primaryBg, fg: colors.primary, label: backendState };
    case 'Stopped':
    case 'NoState':
    default:
      return { bg: 'rgba(100, 116, 139, 0.2)', fg: colors.textMuted, label: backendState };
  }
}

export default function NodesScreen() {
  const router = useRouter();
  const tailscale = useTailscaleStore();
  const terminal = useTerminalStore();
  const settings = useSettingsStore();
  const sftp = useSftpStore();
  const rdp = useRdpStore();
  const portForward = usePortForwardStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<NodeFilter>('all');
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pfModalOpen, setPfModalOpen] = useState(false);
  const [cmModalOpen, setCmModalOpen] = useState(false);
  const [rdpModalOpen, setRdpModalOpen] = useState(false);
  const [kmModalOpen, setKmModalOpen] = useState(false);
  const kmDeferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  useEffect(() => {
    if (!rdp.connectModalOpen) {
      setRdpModalOpen(false);
    }
  }, [rdp.connectModalOpen]);

  const activeTunnelCount = useMemo(
    () => getActiveTunnelCount(portForward.statuses),
    [portForward.statuses],
  );

  const { status } = tailscale;
  const isTailscaleOn =
    status.tailnetConnected ||
    status.vpnActive ||
    status.backendState === 'Running' ||
    status.backendState === 'Starting';
  const badge = getBackendBadgeStyle(status.backendState);

  const activeExitPeer = useMemo(
    () => status.peers.find((p) => p.id === status.exitNodeId) ?? null,
    [status.peers, status.exitNodeId],
  );

  const findMatchingProfile = (peer: TailscalePeer): SshConnectionProfile | undefined => {
    const dns = cleanDnsName(peer.dnsName).toLowerCase();
    const ips = peer.tailscaleIPs.map((ip) => ip.toLowerCase());
    return terminal.profiles.find((prof) => {
      const h = prof.host.trim().toLowerCase();
      return (dns && h === dns) || ips.includes(h);
    });
  };

  const filteredPeers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return status.peers.filter((peer) => {
      if (filter === 'online' && !peer.online) {
        return false;
      }
      if (filter === 'exit' && !peer.exitNodeOption && peer.id !== status.exitNodeId) {
        return false;
      }
      if (!q) {
        return true;
      }
      return (
        peer.hostName.toLowerCase().includes(q) ||
        peer.dnsName.toLowerCase().includes(q) ||
        peer.os.toLowerCase().includes(q) ||
        peer.tailscaleIPs.some((ip) => ip.toLowerCase().includes(q)) ||
        (peer.endpoints ?? []).some((ep) => ep.toLowerCase().includes(q))
      );
    });
  }, [status.peers, status.exitNodeId, filter, searchQuery]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await tailscale.refreshStatus();
    setRefreshing(false);
  };

  const handlePressSsh = async (peer: TailscalePeer) => {
    const matched = findMatchingProfile(peer);
    const resolved = resolveNodeUsernameWithSource({
      peer,
      nodeUsernames: settings.nodeUsernames,
      matchedProfile: matched,
      defaultUsername: settings.defaultUsername,
      peers: status.peers,
    });
    if (matched) {
      const effectiveMatched =
        resolved.source === 'node' && resolved.username !== matched.username
          ? { ...matched, username: resolved.username }
          : matched;
      const keyMeta = effectiveMatched.keyId
        ? terminal.sshKeys.find((k) => k.id === effectiveMatched.keyId)
        : undefined;
      const needsPrompt =
        (effectiveMatched.authMode === 'password' && !effectiveMatched.hasSavedPassword) ||
        ((effectiveMatched.authMode === 'key' || effectiveMatched.authMode === 'auto') &&
          Boolean(keyMeta?.hasPassphrase));

      if (!needsPrompt && resolved.source !== 'node') {
        try {
          await terminal.openSession(
            {
              profileId: effectiveMatched.id,
              host: effectiveMatched.host,
              port: effectiveMatched.port || 22,
              username: effectiveMatched.username,
              authMode: effectiveMatched.authMode,
              keyId: effectiveMatched.keyId,
              acceptUnknownHost: true,
              keepaliveIntervalSec: effectiveMatched.keepaliveIntervalSec,
              autoReconnect: effectiveMatched.autoReconnect,
            },
            effectiveMatched.name || `${effectiveMatched.username}@${peer.hostName}`,
          );
          router.navigate('/(tabs)/terminal');
        } catch {
          // Error is surfaced in terminal.lastError banner
        }
        return;
      }

      if (!needsPrompt && resolved.username === matched.username) {
        try {
          await terminal.openSession(
            {
              profileId: effectiveMatched.id,
              host: effectiveMatched.host,
              port: effectiveMatched.port || 22,
              username: effectiveMatched.username,
              authMode: effectiveMatched.authMode,
              keyId: effectiveMatched.keyId,
              acceptUnknownHost: true,
              keepaliveIntervalSec: effectiveMatched.keepaliveIntervalSec,
              autoReconnect: effectiveMatched.autoReconnect,
            },
            effectiveMatched.name || `${effectiveMatched.username}@${peer.hostName}`,
          );
          router.navigate('/(tabs)/terminal');
        } catch {
          // Error is surfaced in terminal.lastError banner
        }
        return;
      }

      setCmModalOpen(true);
      terminal.openConnectModal({ profile: effectiveMatched });
      return;
    }

    const preferred = resolvePreferredPeerHost(peer, settings.nodePreferredHosts, {
      preferPhysical: true,
    });
    setCmModalOpen(true);
    terminal.openConnectModal({
      host: preferred.host,
      port: 22,
      username: resolved.username,
      authMode: preferred.isPhysical
        ? terminal.sshKeys.length > 0
          ? 'key'
          : 'auto'
        : 'tailscale',
    });
  };

  const handleQuickTailscaleSsh = async (peer: TailscalePeer) => {
    const matched = findMatchingProfile(peer);
    const host = cleanDnsName(peer.dnsName) || peer.tailscaleIPs[0] || peer.hostName;
    const { username: user } = resolveNodeUsernameWithSource({
      peer,
      nodeUsernames: settings.nodeUsernames,
      matchedProfile: matched,
      defaultUsername: settings.defaultUsername,
      peers: status.peers,
    });
    try {
      await terminal.openSession(
        {
          host,
          port: 22,
          username: user,
          authMode: 'tailscale',
          acceptUnknownHost: true,
          keepaliveIntervalSec: settings.defaultKeepaliveSec,
          autoReconnect: settings.defaultAutoReconnect,
        },
        `${user}@${peer.hostName}`,
      );
      router.navigate('/(tabs)/terminal');
    } catch {
      // Error is surfaced in terminal.lastError banner
    }
  };

  const handlePressDesktop = async (peer: TailscalePeer) => {
    const dns = cleanDnsName(peer.dnsName).toLowerCase();
    const ips = peer.tailscaleIPs.map((ip) => ip.toLowerCase());
    const matchedRdp = rdp.profiles.find((prof) => {
      const h = prof.host.trim().toLowerCase();
      return (dns && h === dns) || ips.includes(h);
    });
    if (matchedRdp && matchedRdp.hasSavedPassword) {
      try {
        await rdp.openSession(
          {
            profileId: matchedRdp.id,
            host: matchedRdp.host,
            port: matchedRdp.port || 3389,
            username: matchedRdp.username,
            domain: matchedRdp.domain,
            width: matchedRdp.width || 1280,
            height: matchedRdp.height || 720,
            scaleFactor: matchedRdp.scaleFactor ?? 100,
            acceptUnknownCert: true,
            standardSecurityFallback: matchedRdp.standardSecurityFallback ?? true,
            legacyTlsFallback: matchedRdp.legacyTlsFallback ?? false,
          },
          matchedRdp.name,
        );
        router.navigate('/(tabs)/desktop');
        return;
      } catch {
        // Fall through to modal if direct connect throws.
      }
    }

    const matchedSsh = findMatchingProfile(peer);
    const resolved = resolveNodeUsernameWithSource({
      peer,
      nodeUsernames: settings.nodeUsernames,
      matchedProfile: matchedSsh,
      defaultUsername: settings.defaultUsername,
      peers: status.peers,
    });
    const preferred = resolvePreferredPeerHost(peer, settings.nodePreferredHosts, {
      preferPhysical: false,
    });
    setRdpModalOpen(true);
    rdp.openConnectModal(
      matchedRdp
        ? { profile: matchedRdp }
        : {
            host: preferred.host,
            port: 3389,
            username: resolved.username,
            width: 1280,
            height: 720,
          },
    );
  };

  const handlePressFiles = async (peer: TailscalePeer) => {
    const matched = findMatchingProfile(peer);
    const resolved = resolveNodeUsernameWithSource({
      peer,
      nodeUsernames: settings.nodeUsernames,
      matchedProfile: matched,
      defaultUsername: settings.defaultUsername,
      peers: status.peers,
    });
    if (matched) {
      const effectiveMatched =
        resolved.source === 'node' && resolved.username !== matched.username
          ? { ...matched, username: resolved.username }
          : matched;
      const keyMeta = effectiveMatched.keyId
        ? terminal.sshKeys.find((k) => k.id === effectiveMatched.keyId)
        : undefined;
      const needsPrompt =
        (effectiveMatched.authMode === 'password' && !effectiveMatched.hasSavedPassword) ||
        ((effectiveMatched.authMode === 'key' || effectiveMatched.authMode === 'auto') &&
          Boolean(keyMeta?.hasPassphrase));

      if (!needsPrompt && (resolved.source !== 'node' || resolved.username === matched.username)) {
        try {
          await sftp.connect({
            profileId: effectiveMatched.id,
            host: effectiveMatched.host,
            port: effectiveMatched.port || 22,
            username: effectiveMatched.username,
            authMode: effectiveMatched.authMode,
            keyId: effectiveMatched.keyId,
            acceptUnknownHost: true,
            keepaliveIntervalSec: effectiveMatched.keepaliveIntervalSec,
            autoReconnect: effectiveMatched.autoReconnect,
          });
        } catch {
          // Error is surfaced in sftp.lastError on Files tab
        }
        router.navigate('/(tabs)/files');
        return;
      }

      sftp.openConnectModal({ profile: effectiveMatched });
      router.navigate('/(tabs)/files');
      return;
    }

    const preferred = resolvePreferredPeerHost(peer, settings.nodePreferredHosts, {
      preferPhysical: true,
    });
    sftp.openConnectModal({
      host: preferred.host,
      port: 22,
      username: resolved.username,
      authMode: preferred.isPhysical
        ? terminal.sshKeys.length > 0
          ? 'key'
          : 'auto'
        : 'tailscale',
    });
    router.navigate('/(tabs)/files');
  };

  const handlePressTaildrop = (peer: TailscalePeer) => {
    taildropActions.requestSendToPeer(peer.id);
    router.navigate('/(tabs)/files');
  };

  const handlePressForward = (peer: TailscalePeer) => {
    const matched = findMatchingProfile(peer);
    const resolved = resolveNodeUsernameWithSource({
      peer,
      nodeUsernames: settings.nodeUsernames,
      matchedProfile: matched,
      defaultUsername: settings.defaultUsername,
      peers: status.peers,
    });
    const host =
      matched?.host ||
      cleanDnsName(peer.dnsName) ||
      peer.tailscaleIPs[0] ||
      peer.hostName;
    setPfModalOpen(true);
    portForward.openModal({
      sshHost: host,
      sshPort: matched?.port || 22,
      sshUsername: resolved.username,
      authMode: matched?.authMode ?? 'tailscale',
      profileId: matched?.id,
      keyId: matched?.keyId,
    });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.container} testID="nodes-screen">
        {/* Top Bar (2-row layout prevents title/IP squeeze on narrow screens) */}
        <View style={styles.topBar}>
          <View style={styles.topBarRow}>
            <Text style={styles.screenTitle} numberOfLines={1}>
              Tailscale Max
            </Text>

            <Pressable
              style={[
                styles.tunnelsPill,
                activeTunnelCount > 0 && styles.tunnelsPillActive,
              ]}
              onPress={() => {
                setPfModalOpen(true);
                portForward.openModal(null);
              }}
              testID="nodes-tunnels-btn"
              accessibilityRole="button"
            >
              <Ionicons
                name="git-compare-outline"
                size={14}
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

          <View style={styles.topBarRow}>
            <Text
              style={styles.screenSubtitle}
              numberOfLines={1}
              ellipsizeMode="middle"
              testID="self-ip-subtitle"
            >
              {status.selfNode?.tailscaleIPs[0] ?? 'Not connected'}
            </Text>

            <Pressable
              style={styles.tailnetPill}
              onPress={() => setSwitcherOpen(true)}
              testID="tailnet-pill"
            >
              <Ionicons name="layers-outline" size={14} color={colors.primary} />
              <Text style={styles.tailnetPillText} numberOfLines={1}>
                {status.tailnetName || status.currentAccount || 'Select Tailnet'}
              </Text>
              <Ionicons name="chevron-down" size={13} color={colors.textMuted} />
            </Pressable>
          </View>
        </View>

        {/* Notification Warning Banner */}
        {tailscale.notificationDeniedBanner ? (
          <View style={styles.warnBanner} testID="notification-denied-banner">
            <Ionicons name="notifications-off-outline" size={16} color={colors.warning} />
            <Text style={styles.warnBannerText}>
              Notifications are disabled. Android may hide the persistent Tailscale status notification.
            </Text>
            <Pressable onPress={tailscale.dismissNotificationBanner}>
              <Ionicons name="close" size={16} color={colors.warning} />
            </Pressable>
          </View>
        ) : null}

        {/* Error Banners */}
        {(tailscale.actionError || status.error) ? (
          <View style={styles.errorBanner} testID="tailscale-error-banner">
            <Text style={styles.errorText}>{tailscale.actionError || status.error}</Text>
            <Pressable onPress={tailscale.clearError} testID="dismiss-tailscale-error-btn">
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {terminal.lastError ? (
          <View style={styles.errorBanner} testID="terminal-error-banner">
            <Text style={styles.errorText}>{terminal.lastError}</Text>
            <Pressable onPress={terminal.clearError} testID="dismiss-terminal-error-btn">
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {/* Tailscale Master Control & Dual-Mode Switcher Card */}
        <View style={styles.vpnCard}>
          <View style={styles.vpnRow}>
            <View style={styles.vpnInfo}>
              <View style={styles.vpnTitleRow}>
                <Text style={styles.vpnLabel}>Tailscale</Text>
                <View style={[styles.statusBadge, { backgroundColor: badge.bg }]} testID="vpn-status-badge">
                  <Text style={[styles.statusBadgeText, { color: badge.fg }]}>
                    {badge.label}
                  </Text>
                </View>
              </View>
              <Text style={styles.vpnMeta}>
                {status.selfNode?.dnsName
                  ? cleanDnsName(status.selfNode.dnsName)
                  : status.currentAccount || 'Tailnet inactive'}
              </Text>
              {status.controlUrl ? (
                <Text style={styles.controlUrlMeta} numberOfLines={1} testID="nodes-control-url">
                  Control: {status.controlUrl}
                </Text>
              ) : null}
            </View>

            <Switch
              value={isTailscaleOn}
              onValueChange={() => tailscale.toggleTailscale()}
              disabled={tailscale.busy}
              testID="vpn-master-toggle"
              accessibilityLabel="Toggle Tailscale"
              trackColor={{ false: colors.border, true: colors.primaryDark }}
              thumbColor={isTailscaleOn ? colors.primary : colors.textMuted}
            />
          </View>

          <View style={styles.cardDivider} />

          <NetworkingModeSwitch
            mode={status.networkingMode}
            vpnActive={status.vpnActive}
            tailnetConnected={status.tailnetConnected}
            disabled={tailscale.busy}
            onChangeMode={(mode) => tailscale.switchNetworkingMode(mode)}
          />

          {(status.backendState === 'NeedsLogin' ||
            Boolean(status.authUrl) ||
            (!status.tailnetConnected && !status.currentAccount)) ? (
            <View style={styles.loginActionsRow}>
              <Pressable
                style={[styles.loginButton, { flex: 1 }]}
                disabled={tailscale.busy}
                onPress={() => {
                  if (status.authUrl) {
                    tailscale.openAuthUrl(status.authUrl);
                  } else {
                    tailscale.startLogin();
                  }
                }}
                testID="interactive-login-btn"
              >
                <Ionicons name="log-in-outline" size={16} color={colors.bg} />
                <Text style={styles.loginButtonText}>
                  {status.authUrl ? 'Complete Sign In in Browser' : 'Sign In to Tailscale'}
                </Text>
              </Pressable>
              {!status.authUrl ? (
                <Pressable
                  style={styles.customServerBtn}
                  onPress={() => setSwitcherOpen(true)}
                  testID="open-tailnet-switcher-btn"
                >
                  <Ionicons name="server-outline" size={15} color={colors.text} />
                  <Text style={styles.customServerBtnText}>Headscale / Key</Text>
                </Pressable>
              ) : null}
            </View>
          ) : !isTailscaleOn && status.currentAccount ? (
            <Pressable
              style={styles.loginButton}
              disabled={tailscale.busy}
              onPress={() => tailscale.toggleTailscale()}
              testID="quick-connect-btn"
            >
              <Ionicons name="power-outline" size={16} color={colors.bg} />
              <Text style={styles.loginButtonText}>Connect Tailscale</Text>
            </Pressable>
          ) : null}

          {status.exitNodeId ? (
            <View style={styles.activeExitBar} testID="active-exit-node-bar">
              <View style={styles.activeExitInfo}>
                <Ionicons name="globe" size={14} color={colors.success} />
                <Text style={styles.activeExitText}>
                  Exit Node: {activeExitPeer?.hostName ?? status.exitNodeId}
                  {status.networkingMode === 'userspace' ? ' (System VPN needed for other apps)' : ''}
                </Text>
              </View>
              <Pressable
                onPress={() => tailscale.toggleExitNode(null)}
                testID="clear-exit-node-btn"
              >
                <Text style={styles.clearExitText}>Turn Off</Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* Search & Filters */}
        <View style={styles.searchSection}>
          <View style={styles.searchBox}>
            <Ionicons name="search" size={16} color={colors.textDim} />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search nodes, IP, MagicDNS, OS..."
              placeholderTextColor={colors.textDim}
              autoCapitalize="none"
              autoCorrect={false}
              testID="node-search-input"
            />
            {searchQuery ? (
              <Pressable onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={16} color={colors.textDim} />
              </Pressable>
            ) : null}
          </View>

          <View style={styles.filterRow}>
            {(
              [
                { id: 'all', label: `All (${status.peers.length})` },
                {
                  id: 'online',
                  label: `Online (${status.peers.filter((p) => p.online).length})`,
                },
                {
                  id: 'exit',
                  label: `Exit (${status.peers.filter((p) => p.exitNodeOption || p.id === status.exitNodeId).length})`,
                },
              ] as const
            ).map((chip) => {
              const active = filter === chip.id;
              return (
                <Pressable
                  key={chip.id}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  onPress={() => setFilter(chip.id)}
                  testID={`filter-${chip.id}`}
                >
                  <Text style={[styles.filterText, active && styles.filterTextActive]}>
                    {chip.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Peer List */}
        <FlatList
          data={filteredPeers}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={colors.primary}
            />
          }
          renderItem={({ item }) => {
            const matched = findMatchingProfile(item);
            const resolved = resolveNodeUsernameWithSource({
              peer: item,
              nodeUsernames: settings.nodeUsernames,
              matchedProfile: matched,
              defaultUsername: settings.defaultUsername,
              peers: status.peers,
            });
            const candidates = buildUsernameQuickChips({
              peer: item,
              nodeUsernames: settings.nodeUsernames,
              usernameHistory: settings.usernameHistory,
              profiles: terminal.profiles,
              defaultUsername: settings.defaultUsername,
              peers: status.peers,
            });
            return (
              <NodeCard
                peer={item}
                isCurrentExitNode={item.id === status.exitNodeId}
                usingCachedEndpoints={Boolean(tailscale.cachedEndpointPeerIds[item.id])}
                hasMatchingProfile={Boolean(matched)}
                resolvedUsername={resolved.username}
                usernameSource={resolved.source}
                usernameCandidates={candidates}
                onChangeNodeUsername={(peer, nextUser) =>
                  settings.setNodeUsernameForPeer(peer, nextUser)
                }
                onPressSsh={handlePressSsh}
                onQuickTailscaleSsh={handleQuickTailscaleSsh}
                onPressDesktop={handlePressDesktop}
                onPressFiles={handlePressFiles}
                onPressTaildrop={handlePressTaildrop}
                onPressForward={handlePressForward}
                onToggleExitNode={(peer) => tailscale.toggleExitNode(peer.id)}
              />
            );
          }}
          ListEmptyComponent={
            status.peers.length === 0 && !searchQuery.trim() ? (
              <View style={styles.onboardingCard} testID="onboarding-guide-card">
                <View style={styles.onboardingHeader}>
                  <Ionicons name="compass-outline" size={20} color={colors.primary} />
                  <Text style={styles.onboardingTitle}>Quick Start Guide</Text>
                </View>

                <View style={styles.onboardingStep} testID="nodes-empty">
                  <View style={styles.stepBadge}>
                    <Text style={styles.stepBadgeText}>1</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.stepTitle}>Sign in to Tailscale or Headscale</Text>
                    <Text style={styles.stepDesc}>
                      Tap "Sign In to Tailscale" above to open browser login (Tailscale activates automatically — no manual toggle needed). For Headscale or AuthKey, tap "Headscale / Key".
                    </Text>
                  </View>
                </View>

                <View style={styles.onboardingStep}>
                  <View style={styles.stepBadge}>
                    <Text style={styles.stepBadgeText}>2</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.stepTitle}>Userspace vs System VPN</Text>
                    <Text style={styles.stepDesc}>
                      Userspace mode (default) coexists with Clash/v2ray without taking over Android VPN. Switch to System VPN anytime for system-wide routing or Exit Nodes.
                    </Text>
                  </View>
                </View>

                <View style={styles.onboardingStep}>
                  <View style={styles.stepBadge}>
                    <Text style={styles.stepBadgeText}>3</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.stepTitle}>1-Tap SSH, SFTP &amp; Port Forward</Text>
                    <Text style={styles.stepDesc}>
                      Once peers appear, each node remembers its own default SSH username automatically.
                    </Text>
                  </View>
                </View>
              </View>
            ) : (
              <View style={styles.emptyList} testID="nodes-empty">
                <Ionicons name="server-outline" size={32} color={colors.textDim} />
                <Text style={styles.emptyTitle}>No matching nodes</Text>
                <Text style={styles.emptySubtitle}>
                  Try clearing your search or switching filters.
                </Text>
              </View>
            )
          }
        />
      </View>

      <TailnetSwitcherModal
        visible={switcherOpen}
        profiles={status.profiles}
        currentAccount={status.currentAccount}
        tailnetName={status.tailnetName}
        currentControlUrl={status.controlUrl}
        savedControlUrls={tailscale.customControlUrls}
        busy={tailscale.busy}
        actionError={tailscale.actionError}
        hasActiveSessions={tailscale.hasActiveSessions()}
        onClose={() => setSwitcherOpen(false)}
        onSwitchProfile={(id, tearDown) =>
          tailscale.switchProfileWithCleanup(id, tearDown ?? false)
        }
        onDeleteProfile={(id, tearDown) =>
          tailscale.deleteProfile(id, tearDown ?? true)
        }
        onAddProfile={(url, authKey) =>
          url !== undefined || authKey !== undefined
            ? tailscale.addTailnetProfile(url, authKey)
            : tailscale.addProfile()
        }
        onStartLogin={(url) => tailscale.startLogin(url)}
        onLoginWithAuthKey={(url, key) => tailscale.loginWithAuthKey(url, key)}
        onLogout={() => tailscale.logout()}
        onClearError={tailscale.clearError}
      />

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
          router.navigate('/(tabs)/terminal');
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
        onClose={() => {
          setPfModalOpen(false);
          portForward.closeModal();
        }}
      />

      <RdpConnectModal
        visible={rdpModalOpen && rdp.connectModalOpen}
        prefill={rdp.connectModalPrefill}
        profiles={rdp.profiles}
        defaultUsername={settings.defaultUsername}
        onClose={() => {
          setRdpModalOpen(false);
          rdp.closeConnectModal();
        }}
        onConnect={async (cfg, title) => {
          await rdp.openSession(cfg, title);
          router.navigate('/(tabs)/desktop');
        }}
        onSaveProfile={(prof, pw) => rdp.saveProfile(prof, pw)}
        onDeleteProfile={(id) => rdp.deleteProfile(id)}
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
    paddingTop: 8,
    gap: 10,
  },
  topBar: {
    gap: 8,
  },
  topBarRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
  },
  screenTitle: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
  },
  screenSubtitle: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
  tailnetPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
    flexShrink: 1,
    maxWidth: '64%',
  },
  tailnetPillText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  tunnelsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 0,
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
  warnBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.warningBg,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  warnBannerText: {
    flex: 1,
    color: colors.warning,
    fontSize: 12,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
  },
  vpnCard: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
  },
  cardDivider: {
    height: 1,
    backgroundColor: colors.border,
  },
  vpnRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  vpnInfo: {
    flex: 1,
    gap: 3,
  },
  vpnTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  vpnLabel: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  statusBadge: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  vpnMeta: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
  controlUrlMeta: {
    color: colors.textDim,
    fontSize: 11,
    fontFamily: monoFont,
  },
  loginActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loginButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  loginButtonText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  customServerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 10,
    flexShrink: 0,
  },
  customServerBtnText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  activeExitBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: colors.successBg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 8,
  },
  activeExitInfo: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  activeExitText: {
    flex: 1,
    color: colors.success,
    fontSize: 12,
    fontWeight: '600',
  },
  clearExitText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  searchSection: {
    gap: 8,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    color: colors.text,
    fontSize: 13,
    padding: 0,
  },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
  },
  filterChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  filterChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  filterText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  filterTextActive: {
    color: colors.primary,
  },
  listContent: {
    paddingBottom: 20,
  },
  emptyList: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    gap: 8,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    paddingHorizontal: 24,
  },
  onboardingCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
    gap: 12,
    marginTop: 4,
  },
  onboardingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  onboardingTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  onboardingStep: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  stepBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  stepBadgeText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '800',
  },
  stepTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  stepDesc: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
});
