import React, { useEffect, useRef } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSecurityStore } from '../state/securityStore';
import { colors } from '../theme';

export const BiometricLockOverlay: React.FC = () => {
  const security = useSecurityStore();
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    if (security.locked) {
      if (!autoTriggeredRef.current) {
        autoTriggeredRef.current = true;
        void security.unlockWithBiometric('Unlock Tailscale Max');
      }
    } else {
      autoTriggeredRef.current = false;
    }
  }, [security.locked]);

  if (!security.locked) {
    return null;
  }

  return (
    <View
      style={styles.overlay}
      testID="biometric-lock-overlay"
      accessibilityViewIsModal
    >
      <View style={styles.card}>
        <View style={styles.iconBadge}>
          <Ionicons name="lock-closed" size={32} color={colors.primary} />
        </View>

        <Text style={styles.title}>Tailscale Max Locked</Text>
        <Text style={styles.subtitle}>
          Authenticate with biometrics or your device lock screen credential to access your Tailnets, SSH terminals, and keys.
        </Text>

        {security.lastError ? (
          <View style={styles.errorBox} testID="biometric-lock-error">
            <Text style={styles.errorText}>{security.lastError}</Text>
          </View>
        ) : null}

        <Pressable
          style={[styles.unlockBtn, security.unlocking && styles.unlockBtnDisabled]}
          onPress={() => {
            void security.unlockWithBiometric('Unlock Tailscale Max');
          }}
          disabled={security.unlocking}
          testID="biometric-unlock-btn"
        >
          {security.unlocking ? (
            <ActivityIndicator size="small" color={colors.bg} />
          ) : (
            <Ionicons name="finger-print-outline" size={20} color={colors.bg} />
          )}
          <Text style={styles.unlockBtnText}>
            {security.unlocking ? 'Verifying...' : 'Unlock with Biometrics'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 9999,
    elevation: 9999,
    backgroundColor: colors.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 18,
    padding: 24,
    alignItems: 'center',
    gap: 14,
  },
  iconBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: colors.primaryBg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
    textAlign: 'center',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  errorBox: {
    width: '100%',
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 10,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  unlockBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.primary,
    borderRadius: 11,
    paddingVertical: 13,
    paddingHorizontal: 16,
    marginTop: 4,
  },
  unlockBtnDisabled: {
    opacity: 0.7,
  },
  unlockBtnText: {
    color: colors.bg,
    fontSize: 15,
    fontWeight: '700',
  },
});
