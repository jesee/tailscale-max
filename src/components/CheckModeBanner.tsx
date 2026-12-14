import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { isAllowedExternalUrl } from '../state/tailscaleStore';
import { colors, monoFont } from '../theme';

export interface CheckModeBannerProps {
  authUrl: string;
  onApprove: (url: string) => void;
}

export const CheckModeBanner: React.FC<CheckModeBannerProps> = ({ authUrl, onApprove }) => {
  const [urlError, setUrlError] = useState<string | null>(null);
  const validUrl = isAllowedExternalUrl(authUrl);

  const handlePress = () => {
    if (!validUrl) {
      setUrlError('Blocked unsafe check URL: only http:// and https:// URLs are allowed.');
      return;
    }
    setUrlError(null);
    onApprove(authUrl.trim());
  };

  return (
    <View style={styles.banner} testID="check-mode-banner">
      <View style={styles.textWrap}>
        <View style={styles.titleRow}>
          <Ionicons name="shield-checkmark-outline" size={16} color={colors.primary} />
          <Text style={styles.title}>Tailscale SSH Check Required</Text>
        </View>
        <Text style={styles.urlText} numberOfLines={1}>
          {authUrl}
        </Text>
        {urlError || !validUrl ? (
          <Text style={styles.errorText} testID="check-mode-url-error">
            {urlError ?? 'Unsafe check URL scheme blocked. Only http:// and https:// are allowed.'}
          </Text>
        ) : null}
      </View>

      <Pressable
        style={styles.button}
        onPress={handlePress}
        testID="approve-check-mode-btn"
        accessibilityRole="button"
      >
        <Text style={styles.buttonText}>Approve in Browser</Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.primaryBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.primaryDark,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
  },
  textWrap: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  urlText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  button: {
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  buttonText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  errorText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '600',
  },
});
