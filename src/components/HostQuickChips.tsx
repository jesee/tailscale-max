import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, monoFont } from '../theme';
import { stripEndpointPort, type PeerHostCandidate } from '../utils/peerEndpoints';

export interface HostQuickChipsProps {
  value: string;
  candidates: PeerHostCandidate[];
  onSelect: (candidate: PeerHostCandidate) => void;
  testIdPrefix: string;
}

export const HostQuickChips: React.FC<HostQuickChipsProps> = ({
  value,
  candidates,
  onSelect,
  testIdPrefix,
}) => {
  if (candidates.length <= 1) {
    return null;
  }
  const current = stripEndpointPort(value).toLowerCase();

  return (
    <View style={styles.wrap} testID={`${testIdPrefix}-row`}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.scroll}
      >
        {candidates.map((candidate) => {
          const active = current === candidate.host.toLowerCase();
          return (
            <Pressable
              key={`${candidate.kind}:${candidate.host}`}
              style={[
                styles.chip,
                candidate.isPhysical && styles.chipPhysical,
                active && styles.chipActive,
              ]}
              onPress={() => onSelect(candidate)}
              testID={`${testIdPrefix}-${candidate.host}`}
              accessibilityRole="button"
              accessibilityLabel={`Use ${candidate.tag} host ${candidate.host}`}
              accessibilityState={{ selected: active }}
            >
              <Text
                style={[
                  styles.tagText,
                  candidate.isPhysical && styles.tagTextPhysical,
                  active && styles.tagTextActive,
                ]}
              >
                {candidate.tag}
              </Text>
              <Text style={[styles.hostText, active && styles.hostTextActive]}>
                {candidate.host}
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
  chipPhysical: {
    borderColor: 'rgba(16, 185, 129, 0.35)',
  },
  chipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  tagText: {
    color: colors.textDim,
    fontSize: 10,
    fontWeight: '700',
  },
  tagTextPhysical: {
    color: colors.success,
  },
  tagTextActive: {
    color: colors.primary,
  },
  hostText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  hostTextActive: {
    color: colors.primary,
  },
});
