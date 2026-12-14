import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { NetworkingMode } from '../services/tsmaxCore';
import { colors } from '../theme';

export interface NetworkingModeSwitchProps {
  mode: NetworkingMode;
  vpnActive: boolean;
  tailnetConnected: boolean;
  disabled?: boolean;
  onChangeMode: (mode: NetworkingMode) => void;
}

export const NetworkingModeSwitch: React.FC<NetworkingModeSwitchProps> = ({
  mode,
  vpnActive,
  tailnetConnected,
  disabled = false,
  onChangeMode,
}) => {
  const isUserspace = mode === 'userspace';

  return (
    <View style={styles.container} testID="networking-mode-switch">
      <View style={styles.headerRow}>
        <Text style={styles.title}>Networking Mode</Text>
        <View
          style={[
            styles.scopeBadge,
            isUserspace ? styles.userspaceBadge : styles.vpnBadge,
          ]}
          testID="networking-mode-scope-badge"
        >
          <Ionicons
            name={isUserspace ? 'layers-outline' : 'shield-checkmark-outline'}
            size={12}
            color={isUserspace ? colors.success : colors.info}
          />
          <Text
            style={[
              styles.scopeBadgeText,
              { color: isUserspace ? colors.success : colors.info },
            ]}
          >
            {isUserspace
              ? 'Coexists with Clash / v2ray'
              : vpnActive
                ? 'System VPN TUN Active'
                : 'System VPN Mode'}
          </Text>
        </View>
      </View>

      <View style={styles.segmented}>
        <Pressable
          style={[
            styles.segment,
            isUserspace && styles.segmentActive,
            disabled && styles.segmentDisabled,
          ]}
          onPress={() => onChangeMode('userspace')}
          disabled={disabled}
          testID="mode-option-userspace"
          accessibilityRole="button"
          accessibilityState={{ selected: isUserspace }}
        >
          <Text style={[styles.segmentText, isUserspace && styles.segmentTextActive]}>
            Userspace (Coexist)
          </Text>
        </Pressable>

        <Pressable
          style={[
            styles.segment,
            !isUserspace && styles.segmentActiveVpn,
            disabled && styles.segmentDisabled,
          ]}
          onPress={() => onChangeMode('vpn')}
          disabled={disabled}
          testID="mode-option-vpn"
          accessibilityRole="button"
          accessibilityState={{ selected: !isUserspace }}
        >
          <Text style={[styles.segmentText, !isUserspace && styles.segmentTextActiveVpn]}>
            System VPN
          </Text>
        </Pressable>
      </View>

      <Text style={styles.helperText} testID="networking-mode-description">
        {isUserspace
          ? tailnetConnected
            ? 'In-app SSH & Nodes run over userspace Tailscale without occupying Android VPN.'
            : 'Default: coexists with Clash/v2ray without requesting Android VPN permission.'
          : 'Routes device-wide Tailnet traffic & Exit Node for other Android apps (replaces active VPN apps).'}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    gap: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  title: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  scopeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  userspaceBadge: {
    backgroundColor: colors.successBg,
  },
  vpnBadge: {
    backgroundColor: colors.infoBg,
  },
  scopeBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: colors.bg,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 3,
    gap: 4,
  },
  segment: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentActive: {
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primary,
  },
  segmentActiveVpn: {
    backgroundColor: colors.infoBg,
    borderWidth: 1,
    borderColor: colors.info,
  },
  segmentDisabled: {
    opacity: 0.6,
  },
  segmentText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  segmentTextActive: {
    color: colors.primary,
    fontWeight: '700',
  },
  segmentTextActiveVpn: {
    color: colors.info,
    fontWeight: '700',
  },
  helperText: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 16,
  },
});
