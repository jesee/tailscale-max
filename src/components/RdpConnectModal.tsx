import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { RdpConnectConfig, RdpConnectionProfile } from '../services/tsmaxCore';
import type { RdpConnectModalPrefill } from '../state/rdpStore';
import { useSettingsStore } from '../state/settingsStore';
import { useTailscaleStore } from '../state/tailscaleStore';
import { colors, monoFont } from '../theme';
import {
  buildUsernameQuickChips,
  findMatchingPeerForHost,
  resolveNodeUsername,
} from '../utils/nodeUsername';
import { buildPeerHostCandidates, type PeerHostCandidate } from '../utils/peerEndpoints';
import { HostQuickChips } from './HostQuickChips';
import { UsernameQuickChips } from './UsernameQuickChips';

export interface RdpConnectModalProps {
  visible: boolean;
  prefill?: RdpConnectModalPrefill | null;
  profiles: RdpConnectionProfile[];
  defaultUsername: string;
  onClose: () => void;
  onConnect: (config: RdpConnectConfig, title?: string) => Promise<void>;
  onSaveProfile: (profile: RdpConnectionProfile, password?: string) => Promise<unknown>;
  onDeleteProfile: (profileId: string) => Promise<unknown>;
}

const RESOLUTION_PRESETS = [
  { label: '1280×720', width: 1280, height: 720 },
  { label: '1600×900', width: 1600, height: 900 },
  { label: '1920×1080', width: 1920, height: 1080 },
  { label: '1024×768', width: 1024, height: 768 },
] as const;

export const RdpConnectModal: React.FC<RdpConnectModalProps> = ({
  visible,
  prefill,
  profiles,
  defaultUsername,
  onClose,
  onConnect,
  onSaveProfile,
  onDeleteProfile,
}) => {
  const settings = useSettingsStore();
  const tailscale = useTailscaleStore();

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [host, setHost] = useState('');
  const [portText, setPortText] = useState('3389');
  const [username, setUsername] = useState(defaultUsername.trim() || 'ubuntu');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [domain, setDomain] = useState('');
  const [width, setWidth] = useState(1280);
  const [height, setHeight] = useState(720);
  const [standardFallback, setStandardFallback] = useState(true);
  const [legacyTls, setLegacyTls] = useState(false);
  const [saveProfile, setSaveProfile] = useState(false);
  const [savePassword, setSavePassword] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showSetupTip, setShowSetupTip] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);
  const prevPrefillRef = useRef<RdpConnectModalPrefill | null | undefined>(undefined);

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    const prefillChangedWhileOpen = visible && prefill !== prevPrefillRef.current;
    prevVisibleRef.current = visible;
    prevPrefillRef.current = prefill;

    if (!justOpened && !prefillChangedWhileOpen) {
      return;
    }

    setError(null);
    setPassword('');
    setShowPassword(false);

    const prof = prefill?.profile;
    if (prof) {
      setEditingProfileId(prof.id);
      setProfileName(prof.name);
      setHost(prof.host);
      setPortText(String(prof.port || 3389));
      setUsername(prof.username);
      setUsernameTouched(true);
      setDomain(prof.domain ?? '');
      setWidth(prof.width || 1280);
      setHeight(prof.height || 720);
      setStandardFallback(prof.standardSecurityFallback ?? true);
      setLegacyTls(prof.legacyTlsFallback ?? false);
      setSaveProfile(true);
      setSavePassword(Boolean(prof.hasSavedPassword));
    } else {
      setEditingProfileId(null);
      setProfileName('');
      setHost(prefill?.host ?? '');
      setPortText(String(prefill?.port ?? 3389));
      setUsername(prefill?.username ?? (defaultUsername.trim() || 'ubuntu'));
      setUsernameTouched(Boolean(prefill?.username));
      setDomain(prefill?.domain ?? '');
      setWidth(prefill?.width ?? 1280);
      setHeight(prefill?.height ?? 720);
      setStandardFallback(true);
      setLegacyTls(false);
      setSaveProfile(false);
      setSavePassword(false);
    }
  }, [visible, prefill, defaultUsername]);

  const matchedPeer = useMemo(
    () => findMatchingPeerForHost(host.trim(), tailscale.status.peers),
    [host, tailscale.status.peers],
  );

  const hostCandidates = useMemo(
    () => buildPeerHostCandidates(matchedPeer),
    [matchedPeer],
  );

  const usernameCandidates = useMemo(
    () =>
      buildUsernameQuickChips({
        peer: matchedPeer,
        nodeUsernames: settings.nodeUsernames,
        usernameHistory: settings.usernameHistory,
        profiles: [],
        defaultUsername,
        peers: tailscale.status.peers,
      }),
    [matchedPeer, settings.nodeUsernames, settings.usernameHistory, defaultUsername, tailscale.status.peers],
  );

  useEffect(() => {
    if (!visible || usernameTouched || !matchedPeer) {
      return;
    }
    const resolved = resolveNodeUsername({
      peer: matchedPeer,
      nodeUsernames: settings.nodeUsernames,
      defaultUsername,
      peers: tailscale.status.peers,
    });
    if (resolved) {
      setUsername(resolved);
    }
  }, [visible, usernameTouched, matchedPeer, settings.nodeUsernames, defaultUsername, tailscale.status.peers]);

  const handleApplyProfile = (prof: RdpConnectionProfile) => {
    setError(null);
    setEditingProfileId(prof.id);
    setProfileName(prof.name);
    setHost(prof.host);
    setPortText(String(prof.port || 3389));
    setUsername(prof.username);
    setUsernameTouched(true);
    setPassword('');
    setDomain(prof.domain ?? '');
    setWidth(prof.width || 1280);
    setHeight(prof.height || 720);
    setStandardFallback(prof.standardSecurityFallback ?? true);
    setLegacyTls(prof.legacyTlsFallback ?? false);
    setSaveProfile(true);
    setSavePassword(Boolean(prof.hasSavedPassword));
  };

  const handleSelectHostCandidate = (candidate: PeerHostCandidate) => {
    setHost(candidate.host);
    setError(null);
  };

  const handleSubmit = async () => {
    const cleanHost = host.trim();
    const cleanUser = username.trim();
    const portNum = parseInt(portText.trim(), 10);

    if (!cleanHost) {
      setError('Host is required (Tailscale IP, MagicDNS, or LAN IP).');
      return;
    }
    if (!cleanUser) {
      setError('Username is required.');
      return;
    }
    if (Number.isNaN(portNum) || portNum < 1 || portNum > 65535) {
      setError('Port must be between 1 and 65535.');
      return;
    }

    const existingProf = editingProfileId
      ? profiles.find((p) => p.id === editingProfileId)
      : undefined;
    const needsPassword = !password && !(savePassword && existingProf?.hasSavedPassword);
    if (needsPassword && !existingProf?.hasSavedPassword) {
      setError('Password is required for RDP sign-in.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      let profileId = editingProfileId ?? undefined;
      if (saveProfile) {
        const now = new Date().toISOString();
        const id =
          profileId ?? `rdp-prof-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const prof: RdpConnectionProfile = {
          id,
          name: profileName.trim() || `${cleanUser}@${cleanHost}`,
          host: cleanHost,
          port: portNum,
          username: cleanUser,
          domain: domain.trim() || undefined,
          width,
          height,
          scaleFactor: 100,
          hasSavedPassword: savePassword
            ? Boolean(password || existingProf?.hasSavedPassword)
            : false,
          standardSecurityFallback: standardFallback,
          legacyTlsFallback: legacyTls,
          createdAt: existingProf?.createdAt ?? now,
          updatedAt: now,
        };
        await onSaveProfile(
          prof,
          savePassword ? (password || undefined) : '',
        );
        setEditingProfileId(id);
        profileId = id;
      }

      if (matchedPeer) {
        settings.setNodeUsernameForPeer(matchedPeer, cleanUser);
      }

      await onConnect(
        {
          profileId,
          host: cleanHost,
          port: portNum,
          username: cleanUser,
          domain: domain.trim() || undefined,
          password: password || undefined,
          width,
          height,
          scaleFactor: 100,
          acceptUnknownCert: true,
          standardSecurityFallback: standardFallback,
          legacyTlsFallback: legacyTls,
        },
        profileName.trim() || `${cleanHost}:${portNum}`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.sheet} testID="rdp-connect-modal">
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="desktop-outline" size={18} color={colors.primary} />
              <Text style={styles.title}>Remote Desktop (RDP)</Text>
            </View>
            <Pressable
              onPress={onClose}
              testID="rdp-connect-close-btn"
              accessibilityRole="button"
              accessibilityLabel="Close Remote Desktop modal"
            >
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            {error ? (
              <View style={styles.errorBox} testID="rdp-connect-error">
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {/* Saved Profiles */}
            {profiles.length > 0 ? (
              <View style={styles.section}>
                <Text style={styles.label}>Saved Desktops</Text>
                <View style={styles.profilesList}>
                  {profiles.map((prof) => {
                    const active = editingProfileId === prof.id;
                    return (
                      <View
                        key={prof.id}
                        style={[styles.profileRow, active && styles.profileRowActive]}
                      >
                        <Pressable
                          style={styles.profileRowTap}
                          onPress={() => handleApplyProfile(prof)}
                          testID={`rdp-profile-chip-${prof.id}`}
                        >
                          <Text
                            style={[
                              styles.profileRowName,
                              active && { color: colors.primary },
                            ]}
                            numberOfLines={1}
                          >
                            {prof.name}
                          </Text>
                          <Text style={styles.profileRowMeta} numberOfLines={1}>
                            {prof.username}@{prof.host}:{prof.port} · {prof.width}×{prof.height}
                          </Text>
                        </Pressable>
                        <Pressable
                          style={styles.profileDeleteBtn}
                          onPress={async () => {
                            try {
                              await onDeleteProfile(prof.id);
                              if (editingProfileId === prof.id) {
                                setEditingProfileId(null);
                                setSaveProfile(false);
                                setSavePassword(false);
                              }
                            } catch (err) {
                              setError(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          testID={`rdp-profile-delete-${prof.id}`}
                          accessibilityRole="button"
                          accessibilityLabel={`Delete ${prof.name}`}
                          hitSlop={6}
                        >
                          <Ionicons name="trash-outline" size={17} color={colors.danger} />
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* Host + Port */}
            <View style={styles.row}>
              <View style={[styles.field, { flex: 1 }]}>
                <Text style={styles.label}>Host</Text>
                <TextInput
                  style={styles.input}
                  value={host}
                  onChangeText={setHost}
                  placeholder="100.x.x.x or host.ts.net"
                  placeholderTextColor={colors.textDim}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="rdp-host-input"
                />
              </View>
              <View style={[styles.field, { width: 86 }]}>
                <Text style={styles.label}>Port</Text>
                <TextInput
                  style={styles.input}
                  value={portText}
                  onChangeText={setPortText}
                  placeholder="3389"
                  placeholderTextColor={colors.textDim}
                  keyboardType="number-pad"
                  testID="rdp-port-input"
                />
              </View>
            </View>

            <HostQuickChips
              value={host}
              candidates={hostCandidates}
              onSelect={handleSelectHostCandidate}
              testIdPrefix="rdp-host-chip"
            />

            {/* Username */}
            <View style={styles.field}>
              <Text style={styles.label}>Username</Text>
              <TextInput
                style={styles.input}
                value={username}
                onChangeText={(v) => {
                  setUsername(v);
                  setUsernameTouched(true);
                }}
                placeholder="Linux / Windows username"
                placeholderTextColor={colors.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                testID="rdp-username-input"
              />
              <UsernameQuickChips
                value={username}
                candidates={usernameCandidates}
                onSelect={(u) => {
                  setUsername(u);
                  setUsernameTouched(true);
                }}
                testIdPrefix="rdp-user-chip"
              />
            </View>

            {/* Password */}
            <View style={styles.field}>
              <Text style={styles.label}>
                Password
                {editingProfileId && savePassword ? ' (leave blank to reuse saved)' : ''}
              </Text>
              <View style={styles.passwordRow}>
                <TextInput
                  style={[styles.input, { flex: 1 }]}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Remote Desktop password"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="rdp-password-input"
                />
                <Pressable
                  style={styles.eyeBtn}
                  onPress={() => setShowPassword((v) => !v)}
                  accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                >
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={18}
                    color={colors.textMuted}
                  />
                </Pressable>
              </View>
            </View>

            {/* Resolution Presets */}
            <View style={styles.field}>
              <Text style={styles.label}>Desktop Resolution</Text>
              <View style={styles.presetRow}>
                {RESOLUTION_PRESETS.map((preset) => {
                  const active = width === preset.width && height === preset.height;
                  return (
                    <Pressable
                      key={preset.label}
                      style={[styles.presetChip, active && styles.presetChipActive]}
                      onPress={() => {
                        setWidth(preset.width);
                        setHeight(preset.height);
                      }}
                      testID={`rdp-res-${preset.width}x${preset.height}`}
                    >
                      <Text
                        style={[
                          styles.presetChipText,
                          active && styles.presetChipTextActive,
                        ]}
                      >
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Save Profile */}
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>Save profile</Text>
              <Switch
                value={saveProfile}
                onValueChange={setSaveProfile}
                testID="rdp-save-profile-switch"
                trackColor={{ false: colors.border, true: colors.primaryDark }}
                thumbColor={saveProfile ? colors.primary : colors.textMuted}
              />
            </View>

            {saveProfile ? (
              <View style={styles.saveSection}>
                <TextInput
                  style={styles.input}
                  value={profileName}
                  onChangeText={setProfileName}
                  placeholder="Profile name (optional)"
                  placeholderTextColor={colors.textDim}
                  testID="rdp-profile-name-input"
                />
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Save password (encrypted)</Text>
                  <Switch
                    value={savePassword}
                    onValueChange={setSavePassword}
                    testID="rdp-save-password-switch"
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={savePassword ? colors.primary : colors.textMuted}
                  />
                </View>
              </View>
            ) : null}

            {/* Advanced Collapsible */}
            <Pressable
              style={styles.collapseHeader}
              onPress={() => setShowAdvanced((v) => !v)}
              testID="rdp-advanced-toggle"
            >
              <Text style={styles.collapseTitle}>Advanced Options</Text>
              <Ionicons
                name={showAdvanced ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.textMuted}
              />
            </Pressable>
            {showAdvanced ? (
              <View style={styles.collapseBody}>
                <View style={styles.field}>
                  <Text style={styles.label}>Domain (optional)</Text>
                  <TextInput
                    style={styles.input}
                    value={domain}
                    onChangeText={setDomain}
                    placeholder="Leave blank for GNOME / local account"
                    placeholderTextColor={colors.textDim}
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID="rdp-domain-input"
                  />
                </View>
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Allow Standard RDP Security fallback</Text>
                  <Switch
                    value={standardFallback}
                    onValueChange={setStandardFallback}
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={standardFallback ? colors.primary : colors.textMuted}
                  />
                </View>
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Legacy TLS fallback (old Windows)</Text>
                  <Switch
                    value={legacyTls}
                    onValueChange={setLegacyTls}
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={legacyTls ? colors.primary : colors.textMuted}
                  />
                </View>
              </View>
            ) : null}

            {/* GNOME / Windows Setup Tip */}
            <Pressable
              style={styles.collapseHeader}
              onPress={() => setShowSetupTip((v) => !v)}
              testID="rdp-setup-tip-toggle"
            >
              <Text style={styles.collapseTitle}>GNOME / Windows Setup Tip</Text>
              <Ionicons
                name={showSetupTip ? 'chevron-up' : 'chevron-down'}
                size={16}
                color={colors.textMuted}
              />
            </Pressable>
            {showSetupTip ? (
              <View style={styles.tipBox}>
                <Text style={styles.tipText}>
                  Linux GNOME: Open Settings → System → Remote Desktop, turn on Desktop Sharing or Remote Login, and use the displayed username and password (port 3389).{'\n'}
                  Windows: Enable Remote Desktop in System Settings and sign in with your Windows username/password.
                </Text>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable style={styles.cancelBtn} onPress={onClose}>
              <Text style={styles.cancelBtnText}>Cancel</Text>
            </Pressable>
            <Pressable
              style={[styles.submitBtn, submitting && styles.submitBtnDisabled]}
              disabled={submitting}
              onPress={handleSubmit}
              testID="rdp-connect-submit-btn"
            >
              <Ionicons name="desktop-outline" size={16} color={colors.bg} />
              <Text style={styles.submitBtnText}>
                {submitting ? 'Connecting...' : 'Connect Desktop'}
              </Text>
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
    maxHeight: '90%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  scroll: {
    flexGrow: 0,
  },
  body: {
    padding: 16,
    gap: 12,
  },
  errorBox: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
  },
  section: {
    gap: 6,
  },
  profilesList: {
    gap: 8,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingLeft: 11,
    paddingRight: 6,
    paddingVertical: 8,
  },
  profileRowActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  profileRowTap: {
    flex: 1,
    gap: 2,
  },
  profileRowName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  profileRowMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  profileDeleteBtn: {
    padding: 7,
    borderRadius: 7,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
  },
  field: {
    gap: 6,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    color: colors.text,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13,
    fontFamily: monoFont,
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  eyeBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    padding: 10,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  presetChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  presetChipText: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  presetChipTextActive: {
    color: colors.primary,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchLabel: {
    color: colors.text,
    fontSize: 13,
    flex: 1,
  },
  saveSection: {
    gap: 10,
    backgroundColor: colors.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
  },
  collapseHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  collapseTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
  },
  collapseBody: {
    gap: 10,
  },
  tipBox: {
    backgroundColor: colors.infoBg,
    borderWidth: 1,
    borderColor: colors.info,
    borderRadius: 8,
    padding: 10,
  },
  tipText: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 18,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  cancelBtn: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
  },
  cancelBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  submitBtn: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 9,
    paddingVertical: 11,
  },
  submitBtnDisabled: {
    opacity: 0.6,
  },
  submitBtnText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
});
