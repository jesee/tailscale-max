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
import type {
  SftpConnectConfig,
  SshAuthMode,
  SshConnectionProfile,
  SshKeyMeta,
} from '../services/tsmaxCore';
import type { SftpConnectModalPrefill } from '../state/sftpStore';
import { useSettingsStore } from '../state/settingsStore';
import { useTailscaleStore } from '../state/tailscaleStore';
import { colors, monoFont } from '../theme';
import { buildUsernameQuickChips, findMatchingPeerForHost, resolveNodeUsername } from '../utils/nodeUsername';
import {
  buildPeerHostCandidates,
  resolveHostForAuthModeSwitch,
  type PeerHostCandidate,
} from '../utils/peerEndpoints';
import { HostQuickChips } from './HostQuickChips';
import { UsernameQuickChips } from './UsernameQuickChips';

export interface SftpConnectModalProps {
  visible: boolean;
  prefill?: SftpConnectModalPrefill | null;
  sshKeys: SshKeyMeta[];
  profiles: SshConnectionProfile[];
  defaultUsername: string;
  defaultKeepaliveSec: number;
  defaultAutoReconnect: boolean;
  onClose: () => void;
  onConnect: (config: SftpConnectConfig) => Promise<unknown>;
  onSaveProfile?: (profile: SshConnectionProfile, password?: string) => Promise<unknown>;
  onDeleteProfile?: (profileId: string) => Promise<unknown>;
  onOpenKeyManager?: () => void;
}

const AUTH_MODES: { value: SshAuthMode; label: string }[] = [
  { value: 'tailscale', label: 'Tailscale' },
  { value: 'password', label: 'Password' },
  { value: 'key', label: 'SSH Key' },
  { value: 'auto', label: 'Auto' },
];

export const SftpConnectModal: React.FC<SftpConnectModalProps> = ({
  visible,
  prefill,
  sshKeys,
  profiles,
  defaultUsername,
  defaultKeepaliveSec,
  defaultAutoReconnect,
  onClose,
  onConnect,
  onSaveProfile,
  onDeleteProfile,
  onOpenKeyManager,
}) => {
  const settings = useSettingsStore();
  const tailscale = useTailscaleStore();

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [host, setHost] = useState('');
  const [portText, setPortText] = useState('22');
  const [username, setUsername] = useState(defaultUsername.trim() || 'root');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [authMode, setAuthMode] = useState<SshAuthMode>('tailscale');
  const [password, setPassword] = useState('');
  const [selectedKeyId, setSelectedKeyId] = useState<string | undefined>(undefined);
  const [keyPassphrase, setKeyPassphrase] = useState('');
  const [keepaliveText, setKeepaliveText] = useState(String(defaultKeepaliveSec));
  const [autoReconnect, setAutoReconnect] = useState(defaultAutoReconnect);
  const [saveProfile, setSaveProfile] = useState(false);
  const [savePassword, setSavePassword] = useState(false);

  const [promptProfile, setPromptProfile] = useState<SshConnectionProfile | null>(null);
  const [promptSecret, setPromptSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);
  const prevPrefillRef = useRef<SftpConnectModalPrefill | null | undefined>(undefined);

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    const prefillChangedWhileOpen = visible && prefill !== prevPrefillRef.current;
    prevVisibleRef.current = visible;
    prevPrefillRef.current = prefill;

    if (!justOpened && !prefillChangedWhileOpen) {
      return;
    }

    setError(null);
    setPromptProfile(null);
    setPromptSecret('');
    setPassword('');
    setKeyPassphrase('');

    const prof = prefill?.profile;
    if (prof) {
      setEditingProfileId(prof.id);
      setProfileName(prof.name);
      setHost(prof.host);
      setPortText(String(prof.port || 22));
      setUsername(prof.username);
      setUsernameTouched(true);
      setAuthMode(prof.authMode);
      setSelectedKeyId(prof.keyId);
      setKeepaliveText(String(prof.keepaliveIntervalSec));
      setAutoReconnect(prof.autoReconnect);
      setSaveProfile(Boolean(onSaveProfile));
      setSavePassword(Boolean(prof.hasSavedPassword));
    } else {
      setEditingProfileId(null);
      setProfileName('');
      const initialHost = prefill?.host ?? '';
      const resolvedUser = prefill?.username?.trim()
        ? prefill.username.trim()
        : resolveNodeUsername({
            host: initialHost,
            nodeUsernames: settings.nodeUsernames,
            defaultUsername,
            peers: tailscale.status.peers,
          });
      setHost(initialHost);
      setPortText(String(prefill?.port ?? 22));
      setUsername(resolvedUser);
      setUsernameTouched(Boolean(prefill?.username?.trim()));
      setAuthMode(prefill?.authMode ?? 'tailscale');
      setSelectedKeyId(prefill?.keyId ?? sshKeys[0]?.id);
      setKeepaliveText(String(defaultKeepaliveSec));
      setAutoReconnect(defaultAutoReconnect);
      setSaveProfile(false);
      setSavePassword(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, prefill]);

  useEffect(() => {
    if (visible && !selectedKeyId && sshKeys.length > 0) {
      setSelectedKeyId(sshKeys[0].id);
    }
  }, [visible, selectedKeyId, sshKeys]);

  const selectedKey = useMemo(
    () => sshKeys.find((k) => k.id === selectedKeyId) ?? null,
    [sshKeys, selectedKeyId],
  );

  const matchedPeer = useMemo(
    () => findMatchingPeerForHost(host.trim(), tailscale.status.peers),
    [host, tailscale.status.peers],
  );

  const hostCandidates = useMemo(
    () => buildPeerHostCandidates(matchedPeer),
    [matchedPeer],
  );

  const handleSelectHostCandidate = (candidate: PeerHostCandidate) => {
    setHost(candidate.host);
    setError(null);
    if (candidate.isPhysical && authMode === 'tailscale') {
      setAuthMode(sshKeys.length > 0 ? 'key' : 'auto');
    }
  };

  const handleAuthModeChange = (nextMode: SshAuthMode) => {
    setAuthMode(nextMode);
    setError(null);
    const nextHost = resolveHostForAuthModeSwitch({
      nextMode,
      currentHost: host,
      matchedPeer,
      nodePreferredHosts: settings.nodePreferredHosts,
    });
    if (nextHost) {
      setHost(nextHost);
    }
  };

  const usernameCandidates = useMemo(
    () =>
      buildUsernameQuickChips({
        host,
        nodeUsernames: settings.nodeUsernames,
        usernameHistory: settings.usernameHistory,
        profiles,
        defaultUsername,
        peers: tailscale.status.peers,
      }),
    [
      host,
      settings.nodeUsernames,
      settings.usernameHistory,
      profiles,
      defaultUsername,
      tailscale.status.peers,
    ],
  );

  const handleHostChange = (nextHost: string) => {
    setHost(nextHost);
    if (!editingProfileId && !usernameTouched && nextHost.trim()) {
      const remembered = resolveNodeUsername({
        host: nextHost,
        nodeUsernames: settings.nodeUsernames,
        defaultUsername,
        peers: tailscale.status.peers,
      });
      if (remembered) {
        setUsername(remembered);
      }
    }
  };

  const loadProfileForEdit = (prof: SshConnectionProfile) => {
    setEditingProfileId(prof.id);
    setProfileName(prof.name);
    setHost(prof.host);
    setPortText(String(prof.port || 22));
    setUsername(prof.username);
    setUsernameTouched(true);
    setAuthMode(prof.authMode);
    setSelectedKeyId(prof.keyId);
    setKeepaliveText(String(prof.keepaliveIntervalSec));
    setAutoReconnect(prof.autoReconnect);
    setSaveProfile(Boolean(onSaveProfile));
    setSavePassword(Boolean(prof.hasSavedPassword));
    setError(null);
  };

  const launchProfile = async (prof: SshConnectionProfile) => {
    const keyMeta = prof.keyId ? sshKeys.find((k) => k.id === prof.keyId) : undefined;
    const needsPasswordPrompt = prof.authMode === 'password' && !prof.hasSavedPassword;
    const needsPassphrasePrompt =
      (prof.authMode === 'key' || prof.authMode === 'auto') && Boolean(keyMeta?.hasPassphrase);

    if (needsPasswordPrompt || needsPassphrasePrompt) {
      setPromptProfile(prof);
      setPromptSecret('');
      setError(null);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onConnect({
        profileId: prof.id,
        host: prof.host,
        port: prof.port || 22,
        username: prof.username,
        authMode: prof.authMode,
        keyId: prof.keyId,
        acceptUnknownHost: true,
        keepaliveIntervalSec: prof.keepaliveIntervalSec,
        autoReconnect: prof.autoReconnect,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitPrompt = async () => {
    if (!promptProfile) {
      return;
    }
    if (!promptSecret) {
      setError(
        promptProfile.authMode === 'password'
          ? 'Please enter the SSH password.'
          : 'Please enter the key passphrase.',
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onConnect({
        profileId: promptProfile.id,
        host: promptProfile.host,
        port: promptProfile.port || 22,
        username: promptProfile.username,
        authMode: promptProfile.authMode,
        keyId: promptProfile.keyId,
        password: promptProfile.authMode === 'password' ? promptSecret : undefined,
        keyPassphrase:
          promptProfile.authMode === 'key' || promptProfile.authMode === 'auto'
            ? promptSecret
            : undefined,
        acceptUnknownHost: true,
        keepaliveIntervalSec: promptProfile.keepaliveIntervalSec,
        autoReconnect: promptProfile.autoReconnect,
      });
      setPromptProfile(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    if (!onDeleteProfile) {
      return;
    }
    setError(null);
    try {
      await onDeleteProfile(profileId);
      if (editingProfileId === profileId) {
        setEditingProfileId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConnect = async () => {
    const trimmedHost = host.trim();
    const trimmedUser = username.trim();
    const port = parseInt(portText, 10) || 22;
    const keepalive = parseInt(keepaliveText, 10);
    const keepaliveIntervalSec = Number.isNaN(keepalive) ? 15 : keepalive;

    if (!trimmedHost) {
      setError('Host (Tailscale IP or MagicDNS name) is required.');
      return;
    }
    if (!trimmedUser) {
      setError('Username is required.');
      return;
    }
    if (port < 1 || port > 65535) {
      setError('Port must be between 1 and 65535.');
      return;
    }

    const existing = editingProfileId
      ? profiles.find((p) => p.id === editingProfileId) ??
        (prefill?.profile?.id === editingProfileId ? prefill.profile : undefined)
      : undefined;

    const hasUsableSavedPassword = Boolean(existing?.hasSavedPassword && savePassword);
    if (authMode === 'password' && !password.trim() && !hasUsableSavedPassword) {
      setError(
        existing?.hasSavedPassword && !savePassword
          ? 'Enter a password when disabling saved password.'
          : 'Password is required for Password authentication.',
      );
      return;
    }
    if (authMode === 'key' && !selectedKeyId) {
      setError('Select an SSH key or import/generate one first.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      let profileId = editingProfileId ?? undefined;
      if (saveProfile && onSaveProfile) {
        const now = new Date().toISOString();
        profileId = profileId ?? `prof-${Date.now()}`;
        const supportsSavedPassword = authMode === 'password' || authMode === 'auto';
        const profilePayload: SshConnectionProfile = {
          id: profileId,
          name: profileName.trim() || `${trimmedUser}@${trimmedHost}`,
          host: trimmedHost,
          port,
          username: trimmedUser,
          authMode,
          keyId: authMode === 'key' || authMode === 'auto' ? selectedKeyId : undefined,
          hasSavedPassword: supportsSavedPassword
            ? Boolean(savePassword && (password || existing?.hasSavedPassword))
            : Boolean(existing?.hasSavedPassword && savePassword),
          keepaliveIntervalSec,
          autoReconnect,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        await onSaveProfile(
          profilePayload,
          savePassword && password ? password : undefined,
        );
        setEditingProfileId(profileId);
      }

      await onConnect({
        profileId,
        host: trimmedHost,
        port,
        username: trimmedUser,
        authMode,
        password: password || undefined,
        keyId: authMode === 'key' || authMode === 'auto' ? selectedKeyId : undefined,
        keyPassphrase: keyPassphrase || undefined,
        acceptUnknownHost: true,
        keepaliveIntervalSec,
        autoReconnect,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="sftp-connect-modal">
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="folder-open-outline" size={20} color={colors.primary} />
              <Text style={styles.title}>
                {promptProfile ? 'Authentication Required' : 'SFTP Connection'}
              </Text>
            </View>
            <Pressable onPress={onClose} testID="sftp-connect-modal-close">
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          {error ? (
            <View style={styles.errorBanner} testID="sftp-connect-modal-error">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {promptProfile ? (
            <View style={styles.promptBox} testID="sftp-secret-prompt">
              <Text style={styles.promptHeading}>
                {promptProfile.authMode === 'password'
                  ? `Enter SSH password for ${promptProfile.username}@${promptProfile.host}`
                  : `Enter key passphrase for ${promptProfile.name}`}
              </Text>
              <TextInput
                style={styles.input}
                value={promptSecret}
                onChangeText={setPromptSecret}
                placeholder={
                  promptProfile.authMode === 'password' ? 'SSH Password' : 'Key Passphrase'
                }
                placeholderTextColor={colors.textDim}
                secureTextEntry
                autoFocus
                testID="sftp-prompt-secret-input"
              />
              <View style={styles.promptActions}>
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => {
                    setPromptProfile(null);
                    setPromptSecret('');
                    setError(null);
                  }}
                >
                  <Text style={styles.secondaryBtnText}>Back</Text>
                </Pressable>
                <Pressable
                  style={[styles.primaryBtn, { flex: 1 }]}
                  onPress={handleSubmitPrompt}
                  disabled={submitting}
                  testID="sftp-prompt-secret-submit"
                >
                  <Text style={styles.primaryBtnText}>
                    {submitting ? 'Connecting...' : 'Connect SFTP'}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
            >
              {profiles.length > 0 ? (
                <View style={styles.section}>
                  <Text style={styles.sectionTitle}>Saved Profiles</Text>
                  {profiles.map((prof) => (
                    <View
                      key={prof.id}
                      style={styles.profileCard}
                      testID={`sftp-saved-profile-${prof.id}`}
                    >
                      <Pressable
                        style={styles.profileMain}
                        onPress={() => launchProfile(prof)}
                        testID={`sftp-launch-profile-${prof.id}`}
                      >
                        <Text style={styles.profileName}>{prof.name}</Text>
                        <Text style={styles.profileMeta}>
                          {prof.username}@{prof.host}:{prof.port} • {prof.authMode}
                        </Text>
                      </Pressable>
                      <Pressable
                        style={styles.profileIconBtn}
                        onPress={() => loadProfileForEdit(prof)}
                        testID={`sftp-fill-profile-${prof.id}`}
                      >
                        <Ionicons name="create-outline" size={17} color={colors.textMuted} />
                      </Pressable>
                      {onDeleteProfile ? (
                        <Pressable
                          style={styles.profileIconBtn}
                          onPress={() => handleDeleteProfile(prof.id)}
                          testID={`sftp-delete-profile-${prof.id}`}
                        >
                          <Ionicons name="trash-outline" size={17} color={colors.danger} />
                        </Pressable>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : null}

              <Text style={styles.label}>Auth Mode</Text>
              <View style={styles.modeGrid}>
                {AUTH_MODES.map((m) => {
                  const active = authMode === m.value;
                  return (
                    <Pressable
                      key={m.value}
                      style={[styles.modePill, active && styles.modePillActive]}
                      onPress={() => handleAuthModeChange(m.value)}
                      testID={`sftp-auth-mode-${m.value}`}
                    >
                      <Text style={[styles.modeText, active && styles.modeTextActive]}>
                        {m.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.row}>
                <View style={{ flex: 2 }}>
                  <Text style={styles.label}>Host (Tailscale IP / MagicDNS)</Text>
                  <TextInput
                    style={[styles.input, { fontFamily: monoFont }]}
                    value={host}
                    onChangeText={handleHostChange}
                    placeholder="100.64.0.12 or server.ts.net"
                    placeholderTextColor={colors.textDim}
                    autoCapitalize="none"
                    autoCorrect={false}
                    testID="sftp-host-input"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>Port</Text>
                  <TextInput
                    style={styles.input}
                    value={portText}
                    onChangeText={setPortText}
                    keyboardType="number-pad"
                    placeholder="22"
                    placeholderTextColor={colors.textDim}
                    testID="sftp-port-input"
                  />
                </View>
              </View>
              <HostQuickChips
                value={host}
                candidates={hostCandidates}
                onSelect={handleSelectHostCandidate}
                testIdPrefix="sftp-host-chip"
              />

              <Text style={styles.label}>Username</Text>
              <TextInput
                style={styles.input}
                value={username}
                onChangeText={(val) => {
                  setUsername(val);
                  setUsernameTouched(true);
                }}
                placeholder="root"
                placeholderTextColor={colors.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                testID="sftp-username-input"
              />
              <UsernameQuickChips
                value={username}
                candidates={usernameCandidates}
                onSelect={(u) => {
                  setUsername(u);
                  setUsernameTouched(true);
                }}
                testIdPrefix="sftp-user-chip"
              />

              {authMode === 'password' || authMode === 'auto' ? (
                <View style={styles.fieldGroup}>
                  <Text style={styles.label}>
                    Password {authMode === 'auto' ? '(Optional fallback)' : ''}
                  </Text>
                  <TextInput
                    style={styles.input}
                    value={password}
                    onChangeText={setPassword}
                    placeholder="Enter SSH password"
                    placeholderTextColor={colors.textDim}
                    secureTextEntry
                    testID="sftp-password-input"
                  />
                </View>
              ) : null}

              {authMode === 'key' || authMode === 'auto' ? (
                <View style={styles.fieldGroup}>
                  <View style={styles.keyHeaderRow}>
                    <Text style={styles.label}>SSH Key</Text>
                    {onOpenKeyManager ? (
                      <Pressable onPress={onOpenKeyManager} testID="sftp-manage-keys-btn">
                        <Text style={styles.linkText}>Manage Keys</Text>
                      </Pressable>
                    ) : null}
                  </View>
                  {sshKeys.length === 0 ? (
                    <Text style={styles.helperText}>
                      No SSH keys saved yet. Generate or import a key in Key Manager.
                    </Text>
                  ) : (
                    <View style={styles.keyPicker}>
                      {sshKeys.map((k) => {
                        const chosen = k.id === selectedKeyId;
                        return (
                          <Pressable
                            key={k.id}
                            style={[styles.keyChip, chosen && styles.keyChipActive]}
                            onPress={() => setSelectedKeyId(k.id)}
                            testID={`sftp-select-key-${k.id}`}
                          >
                            <Text style={[styles.keyChipText, chosen && styles.keyChipTextActive]}>
                              {k.name} ({k.algorithm})
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  )}

                  {selectedKey?.hasPassphrase ? (
                    <TextInput
                      style={[styles.input, { marginTop: 8 }]}
                      value={keyPassphrase}
                      onChangeText={setKeyPassphrase}
                      placeholder="Key passphrase"
                      placeholderTextColor={colors.textDim}
                      secureTextEntry
                      testID="sftp-passphrase-input"
                    />
                  ) : null}
                </View>
              ) : null}

              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.label}>KeepAlive (sec)</Text>
                  <TextInput
                    style={styles.input}
                    value={keepaliveText}
                    onChangeText={setKeepaliveText}
                    keyboardType="number-pad"
                    testID="sftp-keepalive-input"
                  />
                </View>
                <View style={styles.switchBlock}>
                  <Text style={styles.label}>Auto-Reconnect</Text>
                  <Switch
                    value={autoReconnect}
                    onValueChange={setAutoReconnect}
                    testID="sftp-auto-reconnect-switch"
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={autoReconnect ? colors.primary : colors.textMuted}
                  />
                </View>
              </View>

              {onSaveProfile ? (
                <>
                  <View style={styles.switchRow}>
                    <Text style={styles.switchLabel}>Save as Connection Profile</Text>
                    <Switch
                      value={saveProfile}
                      onValueChange={setSaveProfile}
                      testID="sftp-save-profile-switch"
                      trackColor={{ false: colors.border, true: colors.primaryDark }}
                      thumbColor={saveProfile ? colors.primary : colors.textMuted}
                    />
                  </View>

                  {saveProfile ? (
                    <View style={styles.fieldGroup}>
                      <TextInput
                        style={styles.input}
                        value={profileName}
                        onChangeText={setProfileName}
                        placeholder="Profile Name (e.g. Prod Bastion)"
                        placeholderTextColor={colors.textDim}
                        testID="sftp-profile-name-input"
                      />
                      {authMode === 'password' || authMode === 'auto' ? (
                        <View style={styles.switchRow}>
                          <Text style={styles.switchLabel}>Save password in Android Keystore</Text>
                          <Switch
                            value={savePassword}
                            onValueChange={setSavePassword}
                            testID="sftp-save-password-switch"
                            trackColor={{ false: colors.border, true: colors.primaryDark }}
                            thumbColor={savePassword ? colors.primary : colors.textMuted}
                          />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : null}

              <Pressable
                style={[styles.primaryBtn, { marginTop: 8 }]}
                onPress={handleConnect}
                disabled={submitting}
                testID="sftp-submit-btn"
              >
                <Ionicons name="folder-open-outline" size={16} color={colors.bg} />
                <Text style={styles.primaryBtnText}>
                  {submitting ? 'Connecting...' : 'Connect SFTP'}
                </Text>
              </Pressable>
            </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.8)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: colors.border,
    maxHeight: '90%',
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  errorBanner: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  scroll: {
    maxHeight: 540,
  },
  scrollContent: {
    gap: 10,
    paddingBottom: 16,
  },
  section: {
    gap: 6,
    marginBottom: 4,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.bg,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 8,
  },
  profileMain: {
    flex: 1,
  },
  profileName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  profileMeta: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
  profileIconBtn: {
    padding: 4,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  modeGrid: {
    flexDirection: 'row',
    gap: 6,
  },
  modePill: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  modePillActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  modeText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  modeTextActive: {
    color: colors.primary,
  },
  row: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'flex-end',
  },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 14,
  },
  fieldGroup: {
    gap: 4,
  },
  keyHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  linkText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  helperText: {
    color: colors.textDim,
    fontSize: 12,
  },
  keyPicker: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  keyChip: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  keyChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  keyChipText: {
    color: colors.textMuted,
    fontSize: 12,
  },
  keyChipTextActive: {
    color: colors.primary,
    fontWeight: '600',
  },
  switchBlock: {
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  switchLabel: {
    color: colors.text,
    fontSize: 13,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 12,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  promptBox: {
    gap: 12,
    paddingBottom: 12,
  },
  promptHeading: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  promptActions: {
    flexDirection: 'row',
    gap: 10,
  },
});
