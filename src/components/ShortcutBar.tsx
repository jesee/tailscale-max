import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, monoFont } from '../theme';

export interface ShortcutItem {
  label: string;
  key: string;
  testId: string;
}

export const SHORTCUT_KEYS: ShortcutItem[] = [
  { label: 'ESC', key: 'ESC', testId: 'shortcut-ESC' },
  { label: 'TAB', key: 'TAB', testId: 'shortcut-TAB' },
  { label: '↑', key: 'UP', testId: 'shortcut-UP' },
  { label: '↓', key: 'DOWN', testId: 'shortcut-DOWN' },
  { label: '←', key: 'LEFT', testId: 'shortcut-LEFT' },
  { label: '→', key: 'RIGHT', testId: 'shortcut-RIGHT' },
  { label: '/', key: '/', testId: 'shortcut-slash' },
  { label: '-', key: '-', testId: 'shortcut-dash' },
  { label: '|', key: '|', testId: 'shortcut-pipe' },
  { label: '~', key: '~', testId: 'shortcut-tilde' },
  { label: '_', key: '_', testId: 'shortcut-underscore' },
  { label: ':', key: ':', testId: 'shortcut-colon' },
  { label: '$', key: '$', testId: 'shortcut-dollar' },
  { label: ';', key: ';', testId: 'shortcut-semicolon' },
];

export interface ShortcutBarProps {
  ctrlActive: boolean;
  altActive: boolean;
  disabled?: boolean;
  onToggleCtrl: () => void;
  onToggleAlt: () => void;
  onSendKey: (key: string) => void;
}

export const ShortcutBar: React.FC<ShortcutBarProps> = ({
  ctrlActive,
  altActive,
  disabled = false,
  onToggleCtrl,
  onToggleAlt,
  onSendKey,
}) => {
  return (
    <View style={styles.bar} testID="shortcut-bar">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.scrollContent}
      >
        <Pressable
          style={[styles.keyBtn, ctrlActive && styles.modifierActive]}
          onPress={onToggleCtrl}
          disabled={disabled}
          testID="shortcut-CTRL"
          accessibilityRole="button"
          accessibilityState={{ selected: ctrlActive }}
        >
          <Text style={[styles.keyText, ctrlActive && styles.modifierActiveText]}>
            CTRL
          </Text>
        </Pressable>

        <Pressable
          style={[styles.keyBtn, altActive && styles.modifierActive]}
          onPress={onToggleAlt}
          disabled={disabled}
          testID="shortcut-ALT"
          accessibilityRole="button"
          accessibilityState={{ selected: altActive }}
        >
          <Text style={[styles.keyText, altActive && styles.modifierActiveText]}>
            ALT
          </Text>
        </Pressable>

        {SHORTCUT_KEYS.map((item) => (
          <Pressable
            key={item.key}
            style={({ pressed }) => [
              styles.keyBtn,
              pressed && styles.keyPressed,
            ]}
            onPress={() => onSendKey(item.key)}
            disabled={disabled}
            testID={item.testId}
            accessibilityRole="button"
            accessibilityLabel={item.key}
          >
            <Text style={styles.keyText}>{item.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  bar: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: 6,
  },
  scrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 6,
  },
  keyBtn: {
    minWidth: 38,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyPressed: {
    backgroundColor: colors.surfacePressed,
  },
  modifierActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  keyText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
    fontFamily: monoFont,
  },
  modifierActiveText: {
    color: colors.bg,
  },
});
