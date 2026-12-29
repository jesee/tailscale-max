import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { TailscalePeer } from '../services/tsmaxCore';
import type { NodeUsernameSource } from '../utils/nodeUsername';
import { extractPeerPhysicalEndpoints } from '../utils/peerEndpoints';
import { colors, monoFont } from '../theme';

export interface NodeCardProps {
  peer: TailscalePeer;
  isCurrentExitNode: boolean;
  usingCachedEndpoints?: boolean;
  hasMatchingProfile?: boolean;
  resolvedUsername?: string;
  usernameSource?: NodeUsernameSource;
  usernameCandidates?: string[];
  onChangeNodeUsername?: (peer: TailscalePeer, username: string) => void;
  onPressSsh: (peer: TailscalePeer) => void;
  onQuickTailscaleSsh?: (peer: TailscalePeer) => void;
  onPressDesktop?: (peer: TailscalePeer) => void;
  onPressFiles?: (peer: TailscalePeer) => void;
  onPressTaildrop?: (peer: TailscalePeer) => void;
  onPressForward?: (peer: TailscalePeer) => void;
  onToggleExitNode: (peer: TailscalePeer) => void;
}

export function cleanDnsName(dnsName: string): string {
  return dnsName.replace(/\.$/, '');
}

function formatUserSourceLabel(source?: NodeUsernameSource): string {
  switch (source) {
    case 'node':
      return 'Saved';
    case 'profile':
      return 'Profile';
    case 'default':
    default:
      return 'Default';
  }
}

export const NodeCard: React.FC<NodeCardProps> = ({
  peer,
  isCurrentExitNode,
  usingCachedEndpoints = false,
  hasMatchingProfile = false,
  resolvedUsername,
  usernameSource = 'default',
  usernameCandidates = [],
  onChangeNodeUsername,
  onPressSsh,
  onQuickTailscaleSsh,
  onPressDesktop,
  onPressFiles,
  onPressTaildrop,
  onPressForward,
  onToggleExitNode,
}) => {
  const displayDns = cleanDnsName(peer.dnsName);
  const primaryIp = peer.tailscaleIPs[0] ?? 'No IP';
  const physicalEndpoints = extractPeerPhysicalEndpoints(peer, 3);
  const effectiveUser = resolvedUsername?.trim() || 'root';

  const [editingUser, setEditingUser] = useState(false);
  const [customUserInput, setCustomUserInput] = useState(effectiveUser);

  useEffect(() => {
    if (!editingUser) {
      setCustomUserInput(effectiveUser);
    }
  }, [effectiveUser, editingUser]);

  const handleSelectChipUser = (nextUser: string) => {
    const clean = nextUser.trim();
    if (!clean || !onChangeNodeUsername) {
      return;
    }
    onChangeNodeUsername(peer, clean);
    setEditingUser(false);
  };

  const handleSaveCustomUser = () => {
    const clean = customUserInput.trim();
    if (!clean || !onChangeNodeUsername) {
      return;
    }
    onChangeNodeUsername(peer, clean);
    setEditingUser(false);
  };

  const handleResetNodeUser = () => {
    if (!onChangeNodeUsername) {
      return;
    }
    onChangeNodeUsername(peer, '');
    setEditingUser(false);
  };

  const quickChipList = Array.from(
    new Set(
      [effectiveUser, ...usernameCandidates, 'root', 'ubuntu']
        .map((u) => u.trim())
        .filter(Boolean),
    ),
  ).slice(0, 6);

  return (
    <View style={styles.card} testID={`node-card-${peer.id}`}>
      <View style={styles.headerRow}>
        <View style={styles.titleBlock}>
          <View style={styles.nameRow}>
            <View
              style={[
                styles.statusDot,
                { backgroundColor: peer.online ? colors.success : colors.textDim },
              ]}
            />
            <Text style={styles.hostname} numberOfLines={1}>
              {peer.hostName}
            </Text>
            <View style={[styles.badge, peer.online ? styles.onlineBadge : styles.offlineBadge]}>
              <Text
                style={[
                  styles.badgeText,
                  { color: peer.online ? colors.success : colors.textMuted },
                ]}
              >
                {peer.online ? 'Online' : 'Offline'}
              </Text>
            </View>
            {peer.active ? (
              <View style={styles.directBadge}>
                <Text style={styles.directBadgeText}>Direct</Text>
              </View>
            ) : null}
          </View>
          {displayDns ? (
            <Text style={styles.dnsName} numberOfLines={1}>
              {displayDns}
            </Text>
          ) : null}
        </View>
        <Text style={styles.osLabel}>{peer.os || 'unknown'}</Text>
      </View>

      <View style={styles.ipsRow}>
        {peer.tailscaleIPs.length > 0 ? (
          peer.tailscaleIPs.map((ip) => (
            <View key={ip} style={styles.ipChip}>
              <Text style={styles.ipText}>{ip}</Text>
            </View>
          ))
        ) : (
          <Text style={styles.noIpText}>{primaryIp}</Text>
        )}
        {physicalEndpoints.map((ep) => (
          <View
            key={`ep-${ep.host}`}
            style={[
              styles.endpointChip,
              usingCachedEndpoints && styles.endpointChipCached,
            ]}
            testID={`node-endpoint-${peer.id}-${ep.host}`}
          >
            <Text
              style={[
                styles.endpointTag,
                usingCachedEndpoints && styles.endpointTagCached,
              ]}
            >
              {usingCachedEndpoints ? `${ep.tag} · Cached` : ep.tag}
            </Text>
            <Text style={styles.endpointText}>{ep.host}</Text>
          </View>
        ))}
      </View>

      {onChangeNodeUsername ? (
        <View style={styles.nodeUserSection}>
          <View style={styles.nodeUserSummaryRow}>
            <Pressable
              style={[
                styles.nodeUserChip,
                usernameSource === 'node' && styles.nodeUserChipSaved,
              ]}
              onPress={() => {
                setCustomUserInput(effectiveUser);
                setEditingUser((v) => !v);
              }}
              testID={`node-user-chip-${peer.id}`}
              accessibilityRole="button"
              accessibilityLabel={`Change default SSH username for ${peer.hostName}, currently ${effectiveUser}`}
            >
              <Ionicons
                name="person-outline"
                size={12}
                color={usernameSource === 'node' ? colors.primary : colors.textMuted}
              />
              <Text style={styles.nodeUserLabel}>User:</Text>
              <Text
                style={[
                  styles.nodeUserValue,
                  usernameSource === 'node' && { color: colors.primary },
                ]}
              >
                {effectiveUser}
              </Text>
              <Text style={styles.nodeUserSource}>{formatUserSourceLabel(usernameSource)}</Text>
              <Ionicons
                name={editingUser ? 'chevron-up' : 'swap-horizontal-outline'}
                size={12}
                color={colors.textMuted}
              />
            </Pressable>

            {effectiveUser !== 'root' ? (
              <Pressable
                style={styles.quickRootBtn}
                onPress={() => handleSelectChipUser('root')}
                testID={`node-user-quick-root-${peer.id}`}
                accessibilityRole="button"
                accessibilityLabel={`Switch ${peer.hostName} username to root`}
              >
                <Text style={styles.quickRootText}>→ root</Text>
              </Pressable>
            ) : null}
          </View>

          {editingUser ? (
            <View style={styles.nodeUserEditor} testID={`node-user-editor-${peer.id}`}>
              <View style={styles.nodeUserChipsRow}>
                {quickChipList.map((candidate) => {
                  const active = candidate === effectiveUser;
                  return (
                    <Pressable
                      key={candidate}
                      style={[
                        styles.editorChip,
                        active && styles.editorChipActive,
                      ]}
                      onPress={() => handleSelectChipUser(candidate)}
                      testID={`node-user-option-${peer.id}-${candidate}`}
                    >
                      <Text
                        style={[
                          styles.editorChipText,
                          active && styles.editorChipTextActive,
                        ]}
                      >
                        {candidate}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={styles.editorInputRow}>
                <TextInput
                  style={styles.editorInput}
                  value={customUserInput}
                  onChangeText={setCustomUserInput}
                  placeholder="Custom username"
                  placeholderTextColor={colors.textDim}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID={`node-user-custom-input-${peer.id}`}
                />
                <Pressable
                  style={styles.editorSaveBtn}
                  onPress={handleSaveCustomUser}
                  testID={`node-user-save-${peer.id}`}
                >
                  <Text style={styles.editorSaveText}>Set</Text>
                </Pressable>
                {usernameSource === 'node' ? (
                  <Pressable
                    style={styles.editorResetBtn}
                    onPress={handleResetNodeUser}
                    testID={`node-user-reset-${peer.id}`}
                  >
                    <Text style={styles.editorResetText}>Clear</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>
      ) : null}

      {(isCurrentExitNode || peer.exitNodeOption) ? (
        <View style={styles.exitRow}>
          <View
            style={[
              styles.exitBadge,
              isCurrentExitNode ? styles.exitBadgeActive : styles.exitBadgeAvailable,
            ]}
          >
            <Ionicons
              name="globe-outline"
              size={13}
              color={isCurrentExitNode ? colors.success : colors.info}
            />
            <Text
              style={[
                styles.exitBadgeText,
                { color: isCurrentExitNode ? colors.success : colors.info },
              ]}
            >
              {isCurrentExitNode ? 'Active Exit Node' : 'Exit Node Available'}
            </Text>
          </View>
        </View>
      ) : null}

      <View style={styles.actionsRow}>
        <Pressable
          style={({ pressed }) => [
            styles.sshButton,
            pressed && styles.buttonPressed,
          ]}
          onPress={() => onPressSsh(peer)}
          testID={`node-ssh-${peer.id}`}
          accessibilityRole="button"
          accessibilityLabel={`SSH to ${peer.hostName}`}
        >
          <Ionicons name="terminal-outline" size={15} color={colors.bg} />
          <Text style={styles.sshButtonText}>
            {hasMatchingProfile ? 'SSH (Profile)' : 'SSH'}
          </Text>
        </Pressable>

        {onQuickTailscaleSsh ? (
          <Pressable
            style={({ pressed }) => [
              styles.quickSshButton,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onQuickTailscaleSsh(peer)}
            testID={`node-quick-ssh-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Quick Tailscale SSH to ${peer.hostName}`}
          >
            <Ionicons name="flash-outline" size={14} color={colors.primary} />
            <Text style={styles.quickSshText}>Tailscale SSH</Text>
          </Pressable>
        ) : null}

        {onPressDesktop ? (
          <Pressable
            style={({ pressed }) => [
              styles.compactActionBtn,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onPressDesktop(peer)}
            testID={`node-desktop-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Remote Desktop to ${peer.hostName}`}
          >
            <Ionicons name="desktop-outline" size={14} color={colors.primary} />
            <Text style={styles.compactActionText}>Desktop</Text>
          </Pressable>
        ) : null}

        {onPressFiles ? (
          <Pressable
            style={({ pressed }) => [
              styles.compactActionBtn,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onPressFiles(peer)}
            testID={`node-files-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Files on ${peer.hostName}`}
          >
            <Ionicons name="folder-open-outline" size={14} color={colors.text} />
            <Text style={styles.compactActionText}>Files</Text>
          </Pressable>
        ) : null}

        {onPressTaildrop && peer.online ? (
          <Pressable
            style={({ pressed }) => [
              styles.compactActionBtn,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onPressTaildrop(peer)}
            testID={`node-taildrop-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Send file via Taildrop to ${peer.hostName}`}
          >
            <Ionicons name="paper-plane-outline" size={14} color={colors.primary} />
            <Text style={styles.compactActionText}>Taildrop</Text>
          </Pressable>
        ) : null}

        {onPressForward ? (
          <Pressable
            style={({ pressed }) => [
              styles.compactActionBtn,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onPressForward(peer)}
            testID={`node-forward-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={`Port forward to ${peer.hostName}`}
          >
            <Ionicons name="git-compare-outline" size={14} color={colors.text} />
            <Text style={styles.compactActionText}>Forward</Text>
          </Pressable>
        ) : null}

        {(peer.exitNodeOption || isCurrentExitNode) ? (
          <Pressable
            style={({ pressed }) => [
              styles.exitButton,
              isCurrentExitNode && styles.exitButtonActive,
              pressed && styles.secondaryPressed,
            ]}
            onPress={() => onToggleExitNode(peer)}
            testID={`node-exit-${peer.id}`}
            accessibilityRole="button"
            accessibilityLabel={
              isCurrentExitNode
                ? `Disable exit node ${peer.hostName}`
                : `Use ${peer.hostName} as exit node`
            }
          >
            <Text
              style={[
                styles.exitButtonText,
                isCurrentExitNode && { color: colors.warning },
              ]}
            >
              {isCurrentExitNode ? 'Disable Exit' : 'Use Exit'}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    marginBottom: 10,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  titleBlock: {
    flex: 1,
    gap: 2,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  hostname: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '600',
    flexShrink: 1,
  },
  badge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  onlineBadge: {
    backgroundColor: colors.successBg,
  },
  offlineBadge: {
    backgroundColor: 'rgba(100, 116, 139, 0.2)',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  directBadge: {
    backgroundColor: colors.primaryBg,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  directBadgeText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '600',
  },
  dnsName: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
    marginLeft: 14,
  },
  osLabel: {
    color: colors.textDim,
    fontSize: 12,
    fontWeight: '500',
    textTransform: 'capitalize',
  },
  ipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  ipChip: {
    backgroundColor: colors.bg,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  ipText: {
    color: colors.text,
    fontFamily: monoFont,
    fontSize: 12,
  },
  endpointChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(16, 185, 129, 0.08)',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.3)',
    paddingHorizontal: 7,
    paddingVertical: 3,
  },
  endpointChipCached: {
    backgroundColor: 'rgba(245, 158, 11, 0.08)',
    borderColor: 'rgba(245, 158, 11, 0.32)',
  },
  endpointTag: {
    color: colors.success,
    fontSize: 10,
    fontWeight: '700',
  },
  endpointTagCached: {
    color: colors.warning,
  },
  endpointText: {
    color: colors.textMuted,
    fontFamily: monoFont,
    fontSize: 11,
  },
  noIpText: {
    color: colors.textDim,
    fontSize: 12,
  },
  nodeUserSection: {
    gap: 6,
  },
  nodeUserSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  nodeUserChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  nodeUserChipSaved: {
    borderColor: colors.primaryDark,
    backgroundColor: colors.primaryBg,
  },
  nodeUserLabel: {
    color: colors.textDim,
    fontSize: 11,
  },
  nodeUserValue: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
    fontFamily: monoFont,
  },
  nodeUserSource: {
    color: colors.textDim,
    fontSize: 10,
    fontWeight: '600',
  },
  quickRootBtn: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  quickRootText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  nodeUserEditor: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 8,
    gap: 8,
  },
  nodeUserChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  editorChip: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  editorChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  editorChipText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  editorChipTextActive: {
    color: colors.primary,
  },
  editorInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  editorInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    color: colors.text,
    paddingHorizontal: 8,
    paddingVertical: 5,
    fontSize: 12,
    fontFamily: monoFont,
  },
  editorSaveBtn: {
    backgroundColor: colors.primary,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  editorSaveText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  editorResetBtn: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  editorResetText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600',
  },
  exitRow: {
    flexDirection: 'row',
  },
  exitBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  exitBadgeActive: {
    backgroundColor: colors.successBg,
  },
  exitBadgeAvailable: {
    backgroundColor: colors.infoBg,
  },
  exitBadgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  sshButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  buttonPressed: {
    opacity: 0.85,
  },
  sshButtonText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  quickSshButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
  },
  quickSshText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  compactActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
  },
  compactActionText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  exitButton: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    marginLeft: 'auto',
  },
  exitButtonActive: {
    borderColor: colors.warning,
    backgroundColor: colors.warningBg,
  },
  secondaryPressed: {
    opacity: 0.75,
  },
  exitButtonText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
});
