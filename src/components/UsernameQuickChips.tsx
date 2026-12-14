import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, monoFont } from '../theme';

export interface UsernameQuickChipsProps {
  value: string;
  candidates: string[];
  onSelect: (username: string) => void;
  testIdPrefix: string;
}

export const UsernameQuickChips: React.FC<UsernameQuickChipsProps> = ({
  value,
  candidates,
  onSelect,
  testIdPrefix,
}) => {
  if (candidates.length === 0) {
    return null;
  }
  const current = value.trim();

  return (
    <View style={styles.wrap} testID={`${testIdPrefix}-row`}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scroll}
      >
        {candidates.map((candidate) => {
          const active = current === candidate;
          return (
            <Pressable
              key={candidate}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => onSelect(candidate)}
              testID={`${testIdPrefix}-${candidate}`}
              accessibilityRole="button"
              accessibilityLabel={`Use username ${candidate}`}
              accessibilityState={{ selected: active }}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {candidate}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    marginTop: 2,
  },
  scroll: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 2,
  },
  chip: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  chipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  chipText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  chipTextActive: {
    color: colors.primary,
  },
});
