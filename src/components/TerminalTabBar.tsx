import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SshSessionState, SshSessionTab } from '../services/tsmaxCore';
import { colors } from '../theme';

export interface TerminalTabBarProps {
  tabs: SshSessionTab[];
  activeSessionId: string | null;
  onSelectTab: (sessionId: string) => void;
  onCloseTab: (sessionId: string) => void;
  onNewConnection: () => void;
  onOpenKeyManager: () => void;
  onOpenPortForward?: () => void;
  activeTunnelCount?: number;
}

export function getStateDotColor(state: SshSessionState): string {
  switch (state) {
    case 'connected':
      return colors.success;
    case 'connecting':
    case 'reconnecting':
      return colors.warning;
    case 'awaiting_check':
      return colors.primary;
    case 'disconnected':
    case 'error':
      return colors.danger;
  }
}

export const TerminalTabBar: React.FC<TerminalTabBarProps> = ({
  tabs,
  activeSessionId,
  onSelectTab,
  onCloseTab,
  onNewConnection,
  onOpenKeyManager,
  onOpenPortForward,
  activeTunnelCount = 0,
}) => {
  return (
    <View style={styles.container} testID="terminal-tab-bar">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabsScroll}
      >
        {tabs.map((tab) => {
          const isActive = tab.sessionId === activeSessionId;
          return (
            <View
              key={tab.sessionId}
              style={[styles.tabPill, isActive && styles.tabPillActive]}
              testID={`terminal-tab-${tab.sessionId}`}
            >
              <Pressable
                style={styles.tabSelectArea}
                onPress={() => onSelectTab(tab.sessionId)}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
              >
                <View
                  style={[
                    styles.stateDot,
                    { backgroundColor: getStateDotColor(tab.state) },
                  ]}
                  testID={`tab-dot-${tab.sessionId}`}
                />
                <Text
                  style={[styles.tabTitle, isActive && styles.tabTitleActive]}
                  numberOfLines={1}
                >
                  {tab.title}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => onCloseTab(tab.sessionId)}
                style={styles.closeTabBtn}
                hitSlop={6}
                testID={`close-tab-${tab.sessionId}`}
                accessibilityLabel={`Close ${tab.title}`}
              >
                <Ionicons name="close" size={14} color={colors.textMuted} />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>

      <View style={styles.actions}>
        <Pressable
          style={styles.iconBtn}
          onPress={onNewConnection}
          testID="new-tab-button"
          accessibilityLabel="New SSH Connection"
        >
          <Ionicons name="add" size={20} color={colors.primary} />
        </Pressable>

        {onOpenPortForward ? (
          <Pressable
            style={[
              styles.iconBtn,
              activeTunnelCount > 0 && styles.iconBtnActive,
            ]}
            onPress={onOpenPortForward}
            testID="port-forward-button"
            accessibilityLabel="Open Port Forwarding"
          >
            <Ionicons
              name="git-compare-outline"
              size={18}
              color={activeTunnelCount > 0 ? colors.success : colors.text}
            />
            {activeTunnelCount > 0 ? (
              <View style={styles.badge} testID="port-forward-badge">
                <Text style={styles.badgeText}>{activeTunnelCount}</Text>
              </View>
            ) : null}
          </Pressable>
        ) : null}

        <Pressable
          style={styles.iconBtn}
          onPress={onOpenKeyManager}
          testID="key-manager-button"
          accessibilityLabel="Open SSH Key Manager"
        >
          <Ionicons name="key-outline" size={18} color={colors.text} />
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 6,
  },
  tabsScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 6,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bg,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 6,
    maxWidth: 180,
    gap: 6,
  },
  tabPillActive: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.primary,
  },
  tabSelectArea: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  stateDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tabTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    maxWidth: 118,
  },
  tabTitleActive: {
    color: colors.text,
  },
  closeTabBtn: {
    padding: 2,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto',
  },
  iconBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    width: 34,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnActive: {
    borderColor: colors.success,
    backgroundColor: colors.successBg,
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    backgroundColor: colors.success,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  badgeText: {
    color: colors.bg,
    fontSize: 9,
    fontWeight: '800',
  },
});
