import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { TailnetProfile } from '../services/tsmaxCore';
import {
  DEFAULT_CONTROL_URL,
  getTailscaleState,
  validateControlUrl,
} from '../state/tailscaleStore';
import { colors, monoFont } from '../theme';

export interface TailnetSwitcherModalProps {
  visible: boolean;
  profiles: TailnetProfile[];
  currentAccount: string | null;
  tailnetName: string | null;
  currentControlUrl?: string | null;
  savedControlUrls?: string[];
  busy?: boolean;
  actionError?: string | null;
  hasActiveSessions?: boolean;
  onClose: () => void;
  onSwitchProfile: (
    profileId: string,
    tearDownActiveSessions?: boolean,
  ) => Promise<unknown> | void;
  onDeleteProfile?: (
    profileId: string,
    tearDownActiveSessions?: boolean,
  ) => Promise<unknown> | void;
  onAddProfile: (
    controlUrl?: string | null,
    authKey?: string | null,
  ) => Promise<unknown> | void;
  onStartLogin: (controlUrl?: string) => Promise<unknown>;
  onLoginWithAuthKey?: (
    controlUrl: string | null,
    authKey: string,
  ) => Promise<unknown>;
  onLogout: () => Promise<void> | void;
  onClearError?: () => void;
}

type ServerType = 'official' | 'custom';
type LoginMethod = 'oauth' | 'authkey';

function formatControlServerLabel(controlUrl?: string | null): string {
  const trimmed = controlUrl?.trim().replace(/\/+$/, '') ?? '';
  if (!trimmed || trimmed.toLowerCase() === DEFAULT_CONTROL_URL) {
    return 'Official Tailscale';
  }
  return trimmed;
}

export const TailnetSwitcherModal: React.FC<TailnetSwitcherModalProps> = ({
  visible,
  profiles,
  currentAccount,
  tailnetName,
  currentControlUrl,
  savedControlUrls = [],
  busy = false,
  actionError = null,
  hasActiveSessions = false,
  onClose,
  onSwitchProfile,
  onDeleteProfile,
  onAddProfile,
  onStartLogin,
  onLoginWithAuthKey,
  onLogout,
  onClearError,
}) => {
  const [serverType, setServerType] = useState<ServerType>('official');
  const [customControlUrl, setCustomControlUrl] = useState('');
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('oauth');
  const [authKey, setAuthKey] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (justOpened) {
      setLocalError(null);
      setUrlError(null);
      setAuthKey('');
      const currentTrimmed = currentControlUrl?.trim() ?? '';
      if (
        currentTrimmed &&
        currentTrimmed.toLowerCase() !== DEFAULT_CONTROL_URL
      ) {
        setServerType('custom');
        setCustomControlUrl(currentTrimmed);
      } else {
        setServerType('official');
        setCustomControlUrl('');
      }
      setLoginMethod('oauth');
    }
  }, [visible, currentControlUrl]);

  const validateEffectiveControlUrl = (): { valid: boolean; url: string } => {
    if (serverType === 'official' && !customControlUrl.trim()) {
      setUrlError(null);
      return { valid: true, url: '' };
    }
    const check = validateControlUrl(customControlUrl);
    if (!check.valid) {
      setUrlError(check.error);
      setLocalError(check.error);
      return { valid: false, url: '' };
    }
    if (serverType === 'custom' && !check.normalized) {
      const msg = 'Enter a custom Headscale / Control URL or switch to Official Tailscale.';
      setUrlError(msg);
      setLocalError(msg);
      return { valid: false, url: '' };
    }
    setUrlError(null);
    return { valid: true, url: check.normalized };
  };

  const runAction = async (
    fn: () => Promise<unknown> | unknown,
  ): Promise<boolean> => {
    try {
      const res = await fn();
      const storeErr = getTailscaleState().actionError;
      if (res === false || storeErr) {
        if (storeErr) {
          setLocalError(storeErr);
        }
        return false;
      }
      return true;
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
      return false;
    }
  };

  const handleSelectProfile = async (profile: TailnetProfile) => {
    if (profile.current) {
      onClose();
      return;
    }
    if (hasActiveSessions) {
      Alert.alert(
        'Active Sessions Running',
        `Switching to "${profile.name || profile.tailnetName || profile.id}" will close active SSH, SFTP, port-forward, and Taildrop sessions. Continue?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Disconnect & Switch',
            style: 'destructive',
            onPress: () => {
              void runAction(() => onSwitchProfile(profile.id, true)).then((ok) => {
                if (ok) {
                  onClose();
                }
              });
            },
          },
        ],
      );
      return;
    }
    const ok = await runAction(() => onSwitchProfile(profile.id, false));
    if (ok) {
      onClose();
    }
  };

  const handleDeleteProfile = (profile: TailnetProfile) => {
    if (!onDeleteProfile) {
      return;
    }
    const label = profile.name || profile.tailnetName || profile.id;
    const activeWarning =
      profile.current && hasActiveSessions
        ? ' This will also close all active SSH, SFTP, port-forward, and Taildrop sessions.'
        : '';
    Alert.alert(
      'Delete Tailnet Profile?',
      `Remove profile "${label}"?${activeWarning}`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void Promise.resolve(onDeleteProfile(profile.id, true)).catch(() => {});
          },
        },
      ],
    );
  };

  const handleOAuthLogin = async () => {
    setLocalError(null);
    const { valid, url } = validateEffectiveControlUrl();
    if (!valid) {
      return;
    }
    const ok = await runAction(() => onStartLogin(url || undefined));
    if (ok) {
      onClose();
    }
  };

  const handleAddAccount = async () => {
    setLocalError(null);
    const { valid, url } = validateEffectiveControlUrl();
    if (!valid) {
      return;
    }
    if (loginMethod === 'authkey') {
      const trimmedKey = authKey.trim();
      if (!trimmedKey) {
        setLocalError('AuthKey / PreAuthKey is required.');
        return;
      }
      const ok = await runAction(() => onAddProfile(url || null, trimmedKey));
      if (ok) {
        onClose();
      }
      return;
    }

    const ok = await runAction(() =>
      url ? onAddProfile(url, null) : onAddProfile(),
    );
    if (ok) {
      onClose();
    }
  };

  const handleAuthKeyAddProfile = async () => {
    setLocalError(null);
    const { valid, url } = validateEffectiveControlUrl();
    if (!valid) {
      return;
    }
    const trimmedKey = authKey.trim();
    if (!trimmedKey) {
      setLocalError('AuthKey / PreAuthKey is required.');
      return;
    }
    const ok = await runAction(() => onAddProfile(url || null, trimmedKey));
    if (ok) {
      onClose();
    }
  };

  const handleAuthKeyLoginCurrent = async () => {
    if (!onLoginWithAuthKey) {
      return;
    }
    setLocalError(null);
    const { valid, url } = validateEffectiveControlUrl();
    if (!valid) {
      return;
    }
    const trimmedKey = authKey.trim();
    if (!trimmedKey) {
      setLocalError('AuthKey / PreAuthKey is required.');
      return;
    }
    const ok = await runAction(() => onLoginWithAuthKey(url || null, trimmedKey));
    if (ok) {
      onClose();
    }
  };

  const displayError = localError || actionError;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="tailnet-switcher-modal">
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Tailnet & Accounts</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                {tailnetName || currentAccount || 'No active Tailnet'} •{' '}
                {formatControlServerLabel(currentControlUrl)}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={styles.closeBtn}
              testID="tailnet-switcher-close"
              accessibilityLabel="Close Tailnet switcher"
            >
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          {displayError ? (
            <View style={styles.errorBanner} testID="tailnet-switcher-error">
              <Text style={styles.errorText}>{displayError}</Text>
              <Pressable
                onPress={() => {
                  setLocalError(null);
                  setUrlError(null);
                  onClearError?.();
                }}
              >
                <Ionicons name="close" size={16} color={colors.danger} />
              </Pressable>
            </View>
          ) : null}

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
          >
            {profiles.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>
                  No saved Tailnet accounts yet. Add an account or sign in below.
                </Text>
              </View>
            ) : (
              profiles.map((profile) => {
                const serverLabel = formatControlServerLabel(profile.controlUrl);
                return (
                  <View
                    key={profile.id}
                    style={[
                      styles.profileRow,
                      profile.current && styles.profileRowActive,
                    ]}
                  >
                    <Pressable
                      style={styles.profileMainTap}
                      onPress={() => {
                        void handleSelectProfile(profile);
                      }}
                      testID={`tailnet-profile-${profile.id}`}
                    >
                      <View style={styles.profileInfo}>
                        <Text style={styles.profileName} numberOfLines={1}>
                          {profile.name || profile.id}
                        </Text>
                        <Text style={styles.profileTailnet} numberOfLines={1}>
                          {profile.tailnetName || 'Pending login'}
                        </Text>
                        <Text style={styles.profileControlUrl} numberOfLines={1}>
                          {serverLabel}
                        </Text>
                      </View>
                      {profile.current ? (
                        <View style={styles.activeTag}>
                          <Ionicons
                            name="checkmark-circle"
                            size={17}
                            color={colors.success}
                          />
                          <Text style={styles.activeTagText}>Active</Text>
                        </View>
                      ) : (
                        <Text style={styles.switchHint}>Switch</Text>
                      )}
                    </Pressable>

                    {onDeleteProfile ? (
                      <Pressable
                        style={styles.deleteProfileBtn}
                        onPress={() => handleDeleteProfile(profile)}
                        testID={`delete-tailnet-profile-${profile.id}`}
                        accessibilityLabel={`Delete profile ${profile.name || profile.id}`}
                      >
                        <Ionicons
                          name="trash-outline"
                          size={16}
                          color={colors.danger}
                        />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })
            )}

            <View style={styles.divider} />

            <Text style={styles.sectionLabel}>Add Account / Control Server</Text>

            <View style={styles.segmentRow}>
              <Pressable
                style={[
                  styles.segmentChip,
                  serverType === 'official' && styles.segmentChipActive,
                ]}
                onPress={() => {
                  setServerType('official');
                  setCustomControlUrl('');
                  setUrlError(null);
                  setLocalError(null);
                }}
                testID="server-type-official"
              >
                <Text
                  style={[
                    styles.segmentChipText,
                    serverType === 'official' && styles.segmentChipTextActive,
                  ]}
                >
                  Official Tailscale
                </Text>
              </Pressable>

              <Pressable
                style={[
                  styles.segmentChip,
                  serverType === 'custom' && styles.segmentChipActive,
                ]}
                onPress={() => {
                  setServerType('custom');
                  setUrlError(null);
                  setLocalError(null);
                }}
                testID="server-type-custom"
              >
                <Text
                  style={[
                    styles.segmentChipText,
                    serverType === 'custom' && styles.segmentChipTextActive,
                  ]}
                >
                  Custom / Headscale
                </Text>
              </Pressable>
            </View>

            {savedControlUrls.length > 0 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.savedUrlsRow}
              >
                {savedControlUrls.map((savedUrl, idx) => {
                  const selected =
                    customControlUrl.trim().replace(/\/+$/, '') === savedUrl;
                  return (
                    <Pressable
                      key={savedUrl}
                      style={[
                        styles.savedUrlChip,
                        selected && styles.savedUrlChipActive,
                      ]}
                      onPress={() => {
                        setServerType('custom');
                        setCustomControlUrl(savedUrl);
                        setUrlError(null);
                        setLocalError(null);
                      }}
                      testID={`saved-control-url-${idx}`}
                    >
                      <Text
                        style={[
                          styles.savedUrlText,
                          selected && styles.savedUrlTextActive,
                        ]}
                        numberOfLines={1}
                      >
                        {savedUrl}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}

            <View style={styles.customRow}>
              <TextInput
                style={[styles.input, urlError ? styles.inputError : null]}
                value={customControlUrl}
                onChangeText={(val) => {
                  setCustomControlUrl(val);
                  if (val.trim()) {
                    setServerType('custom');
                  }
                  setUrlError(null);
                  setLocalError(null);
                }}
                placeholder={
                  serverType === 'custom'
                    ? 'https://headscale.example.com'
                    : DEFAULT_CONTROL_URL
                }
                placeholderTextColor={colors.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                testID="tailnet-control-url-input"
              />
              {loginMethod === 'oauth' ? (
                <Pressable
                  style={styles.loginBtn}
                  onPress={() => {
                    void handleOAuthLogin();
                  }}
                  disabled={busy}
                  testID="tailnet-login-btn"
                >
                  <Text style={styles.loginBtnText}>Sign In</Text>
                </Pressable>
              ) : null}
            </View>

            {urlError ? (
              <Text style={styles.inlineError} testID="tailnet-url-error">
                {urlError}
              </Text>
            ) : null}

            <View style={styles.segmentRow}>
              <Pressable
                style={[
                  styles.segmentChip,
                  loginMethod === 'oauth' && styles.segmentChipActive,
                ]}
                onPress={() => {
                  setLoginMethod('oauth');
                  setLocalError(null);
                }}
                testID="login-method-oauth"
              >
                <Text
                  style={[
                    styles.segmentChipText,
                    loginMethod === 'oauth' && styles.segmentChipTextActive,
                  ]}
                >
                  Browser OAuth
                </Text>
              </Pressable>

              <Pressable
                style={[
                  styles.segmentChip,
                  loginMethod === 'authkey' && styles.segmentChipActive,
                ]}
                onPress={() => {
                  setLoginMethod('authkey');
                  setLocalError(null);
                }}
                testID="login-method-authkey"
              >
                <Text
                  style={[
                    styles.segmentChipText,
                    loginMethod === 'authkey' && styles.segmentChipTextActive,
                  ]}
                >
                  PreAuthKey / AuthKey
                </Text>
              </Pressable>
            </View>

            {loginMethod === 'authkey' ? (
              <View style={styles.authKeyBox} testID="tailnet-authkey-section">
                <TextInput
                  style={styles.input}
                  value={authKey}
                  onChangeText={(val) => {
                    setAuthKey(val);
                    setLocalError(null);
                  }}
                  placeholder="tskey-auth-..."
                  placeholderTextColor={colors.textDim}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  testID="tailnet-authkey-input"
                />
                <View style={styles.authKeyActions}>
                  <Pressable
                    style={styles.authKeyPrimaryBtn}
                    onPress={() => {
                      void handleAuthKeyAddProfile();
                    }}
                    disabled={busy}
                    testID="tailnet-authkey-add-btn"
                  >
                    <Text style={styles.authKeyPrimaryText}>
                      Add Profile with Key
                    </Text>
                  </Pressable>
                  {onLoginWithAuthKey ? (
                    <Pressable
                      style={styles.authKeySecondaryBtn}
                      onPress={() => {
                        void handleAuthKeyLoginCurrent();
                      }}
                      disabled={busy}
                      testID="tailnet-authkey-login-btn"
                    >
                      <Text style={styles.authKeySecondaryText}>
                        Sign In Current
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable
              style={styles.addBtn}
              onPress={() => {
                void handleAddAccount();
              }}
              disabled={busy}
              testID="add-tailnet-account-btn"
            >
              <Ionicons name="person-add-outline" size={16} color={colors.bg} />
              <Text style={styles.addBtnText}>Add Tailnet Account</Text>
            </Pressable>

            <Pressable
              style={styles.logoutBtn}
              onPress={async () => {
                await onLogout();
                onClose();
              }}
              disabled={busy}
              testID="logout-tailnet-btn"
            >
              <Ionicons name="log-out-outline" size={16} color={colors.danger} />
              <Text style={styles.logoutBtnText}>Sign Out</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.78)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: colors.border,
    maxHeight: '88%',
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    padding: 4,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  list: {
    maxHeight: 420,
  },
  listContent: {
    gap: 8,
    paddingBottom: 8,
  },
  emptyBox: {
    backgroundColor: colors.bg,
    borderRadius: 10,
    padding: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  profileRowActive: {
    borderColor: colors.success,
    backgroundColor: 'rgba(34, 197, 94, 0.08)',
  },
  profileMainTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  profileInfo: {
    flex: 1,
    gap: 2,
  },
  profileName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  profileTailnet: {
    color: colors.textMuted,
    fontSize: 12,
  },
  profileControlUrl: {
    color: colors.textDim,
    fontSize: 11,
    fontFamily: monoFont,
  },
  activeTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  activeTagText: {
    color: colors.success,
    fontSize: 12,
    fontWeight: '600',
  },
  switchHint: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  deleteProfileBtn: {
    padding: 6,
    borderRadius: 6,
    backgroundColor: colors.dangerBg,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 4,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  segmentRow: {
    flexDirection: 'row',
    gap: 8,
  },
  segmentChip: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 7,
    alignItems: 'center',
  },
  segmentChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  segmentChipText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  segmentChipTextActive: {
    color: colors.primary,
  },
  savedUrlsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  savedUrlChip: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: 220,
  },
  savedUrlChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  savedUrlText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  savedUrlTextActive: {
    color: colors.primary,
  },
  customRow: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
  },
  input: {
    flex: 1,
    backgroundColor: colors.bg,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    fontFamily: monoFont,
  },
  inputError: {
    borderColor: colors.danger,
  },
  inlineError: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '600',
  },
  loginBtn: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  loginBtnText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  authKeyBox: {
    gap: 8,
  },
  authKeyActions: {
    flexDirection: 'row',
    gap: 8,
  },
  authKeyPrimaryBtn: {
    flex: 1,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 8,
    paddingVertical: 9,
    alignItems: 'center',
  },
  authKeyPrimaryText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  authKeySecondaryBtn: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    alignItems: 'center',
  },
  authKeySecondaryText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
  },
  addBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 11,
  },
  addBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  logoutBtnText: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '600',
  },
});
