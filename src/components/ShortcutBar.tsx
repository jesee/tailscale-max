import React, { useCallback, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, monoFont } from '../theme';

/**
 * Termux-style extra keys row definition.
 *
 * Default layout mirrors Termux:
 *   ESC  /  -  HOME  ↑  END  PGUP
 *   TAB CTRL ALT  ←  ↓   →  PGDN
 *
 * Every key gets an equal-width cell so all keys fit on screen without
 * horizontal scrolling. Long-press sends the optional popup symbol
 * (shown as a small hint in the key corner), and arrow keys auto-repeat
 * while held.
 */
export interface ExtraKey {
  key: string;
  label: string;
  testId: string;
  popup?: { key: string; label: string };
  repeat?: boolean;
  modifier?: 'CTRL' | 'ALT';
}

export const EXTRA_KEY_ROWS: ExtraKey[][] = [
  [
    { key: 'ESC', label: 'ESC', testId: 'shortcut-ESC' },
    { key: '/', label: '/', testId: 'shortcut-slash', popup: { key: '|', label: '|' } },
    { key: '-', label: '-', testId: 'shortcut-dash', popup: { key: '_', label: '_' } },
    { key: 'HOME', label: 'HOME', testId: 'shortcut-HOME', popup: { key: '~', label: '~' } },
    { key: 'UP', label: '↑', testId: 'shortcut-UP', repeat: true },
    { key: 'END', label: 'END', testId: 'shortcut-END', popup: { key: '$', label: '$' } },
    { key: 'PGUP', label: 'PGUP', testId: 'shortcut-PGUP', popup: { key: ':', label: ':' } },
  ],
  [
    { key: 'TAB', label: 'TAB', testId: 'shortcut-TAB' },
    { key: 'CTRL', label: 'CTRL', testId: 'shortcut-CTRL', modifier: 'CTRL' },
    { key: 'ALT', label: 'ALT', testId: 'shortcut-ALT', modifier: 'ALT' },
    { key: 'LEFT', label: '←', testId: 'shortcut-LEFT', repeat: true },
    { key: 'DOWN', label: '↓', testId: 'shortcut-DOWN', repeat: true },
    { key: 'RIGHT', label: '→', testId: 'shortcut-RIGHT', repeat: true },
    { key: 'PGDN', label: 'PGDN', testId: 'shortcut-PGDN', popup: { key: ';', label: ';' } },
  ],
];

export const LONG_PRESS_DELAY_MS = 350;
export const KEY_REPEAT_INTERVAL_MS = 60;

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
  const repeatTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onSendKeyRef = useRef(onSendKey);
  onSendKeyRef.current = onSendKey;

  const stopRepeat = useCallback(() => {
    if (repeatTimerRef.current) {
      clearInterval(repeatTimerRef.current);
      repeatTimerRef.current = null;
    }
  }, []);

  const startRepeat = useCallback(
    (key: string) => {
      stopRepeat();
      onSendKeyRef.current(key);
      repeatTimerRef.current = setInterval(() => {
        onSendKeyRef.current(key);
      }, KEY_REPEAT_INTERVAL_MS);
    },
    [stopRepeat],
  );

  useEffect(() => stopRepeat, [stopRepeat]);

  useEffect(() => {
    if (disabled) {
      stopRepeat();
    }
  }, [disabled, stopRepeat]);

  const renderKey = (item: ExtraKey) => {
    if (item.modifier) {
      const active = item.modifier === 'CTRL' ? ctrlActive : altActive;
      const onToggle = item.modifier === 'CTRL' ? onToggleCtrl : onToggleAlt;
      return (
        <Pressable
          key={item.key}
          style={({ pressed }) => [
            styles.key,
            pressed && styles.keyPressed,
            active && styles.modifierActive,
          ]}
          onPress={onToggle}
          disabled={disabled}
          testID={item.testId}
          accessibilityRole="button"
          accessibilityLabel={item.key}
          accessibilityState={{ selected: active }}
        >
          <Text
            style={[styles.keyText, active && styles.modifierActiveText]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {item.label}
          </Text>
        </Pressable>
      );
    }

    if (item.repeat) {
      return (
        <Pressable
          key={item.key}
          style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
          onPress={() => onSendKey(item.key)}
          onLongPress={() => startRepeat(item.key)}
          onPressOut={stopRepeat}
          delayLongPress={LONG_PRESS_DELAY_MS}
          disabled={disabled}
          testID={item.testId}
          accessibilityRole="button"
          accessibilityLabel={item.key}
          accessibilityHint="Hold to repeat"
        >
          <Text style={[styles.keyText, styles.arrowText]} numberOfLines={1}>
            {item.label}
          </Text>
        </Pressable>
      );
    }

    return (
      <Pressable
        key={item.key}
        style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}
        onPress={() => onSendKey(item.key)}
        onLongPress={item.popup ? () => onSendKey(item.popup!.key) : undefined}
        delayLongPress={LONG_PRESS_DELAY_MS}
        disabled={disabled}
        testID={item.testId}
        accessibilityRole="button"
        accessibilityLabel={item.key}
        accessibilityHint={item.popup ? `Long press for ${item.popup.key}` : undefined}
      >
        {item.popup ? (
          <Text style={styles.popupHint} testID={`${item.testId}-popup`}>
            {item.popup.label}
          </Text>
        ) : null}
        <Text style={styles.keyText} numberOfLines={1} adjustsFontSizeToFit>
          {item.label}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.bar} testID="shortcut-bar">
      {EXTRA_KEY_ROWS.map((row, rowIdx) => (
        <View key={`row-${rowIdx}`} style={styles.row} testID={`shortcut-row-${rowIdx}`}>
          {row.map(renderKey)}
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  bar: {
    backgroundColor: colors.terminalBg,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  row: {
    flexDirection: 'row',
    height: 40,
  },
  key: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  keyPressed: {
    backgroundColor: colors.surfacePressed,
  },
  modifierActive: {
    backgroundColor: colors.primaryBg,
  },
  keyText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    fontFamily: monoFont,
  },
  arrowText: {
    fontSize: 17,
  },
  modifierActiveText: {
    color: colors.primary,
    fontWeight: '800',
  },
  popupHint: {
    position: 'absolute',
    top: 2,
    right: 5,
    color: colors.textDim,
    fontSize: 9,
    fontFamily: monoFont,
  },
});
