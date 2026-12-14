import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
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
import {
  copyToClipboard,
  type PortForwardAuthPromptEvent,
  type PortForwardDirection,
  type PortForwardHostKeyEvent,
  type PortForwardRuleConfig,
  type PortForwardRuntimeState,
  type PortForwardStatus,
  type SavedPortForwardRule,
  type SshAuthMode,
  type SshConnectionProfile,
  type SshKeyMeta,
} from '../services/tsmaxCore';
import {
  ACTIVE_PORT_FORWARD_STATES,
  getActiveTunnelCount,
  getPortForwardState,
  usePortForwardStore,
  type PortForwardModalPrefill,
} from '../state/portForwardStore';
import { useSettingsStore } from '../state/settingsStore';
import { isAllowedExternalUrl, useTailscaleStore } from '../state/tailscaleStore';
import { useTerminalStore } from '../state/terminalStore';
import { colors, monoFont } from '../theme';
import { buildUsernameQuickChips, resolveNodeUsername } from '../utils/nodeUsername';
import { CheckModeBanner } from './CheckModeBanner';
import { UsernameQuickChips } from './UsernameQuickChips';

export interface PortForwardModalProps {
  visible?: boolean;
  prefill?: PortForwardModalPrefill | null;
  rules?: SavedPortForwardRule[];
  statuses?: Record<string, PortForwardStatus>;
  authPrompts?: Record<string, PortForwardAuthPromptEvent>;
  hostKeyEvents?: Record<string, PortForwardHostKeyEvent>;
  sshKeys?: SshKeyMeta[];
  profiles?: SshConnectionProfile[];
  defaultUsername?: string;
  defaultKeepaliveSec?: number;
  defaultAutoReconnect?: boolean;
  busy?: boolean;
  lastError?: string | null;
  onClose?: () => void;
  onStartRule?: (
    ruleOrConfig: SavedPortForwardRule | PortForwardRuleConfig | string,
    overrides?: { password?: string; keyPassphrase?: string },
  ) => Promise<string | void>;
  onStopRule?: (ruleId: string) => Promise<void>;
  onStopAll?: () => Promise<void>;
  onSaveRule?: (rule: SavedPortForwardRule, password?: string) => Promise<unknown>;
  onDeleteRule?: (ruleId: string) => Promise<unknown>;
  onTrustHostKey?: (ruleId: string) => Promise<void>;
  onOpenAuthUrl?: (url: string) => Promise<void> | void;
  onCopyAddress?: (address: string) => Promise<void>;
  onOpenInBrowser?: (url: string) => Promise<void> | void;
}

const AUTH_MODES: { value: SshAuthMode; label: string }[] = [
  { value: 'tailscale', label: 'Tailscale' },
  { value: 'password', label: 'Password' },
  { value: 'key', label: 'SSH Key' },
  { value: 'auto', label: 'Auto' },
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getStateBadgeColors(state: PortForwardRuntimeState) {
  switch (state) {
    case 'active':
      return { bg: colors.successBg, fg: colors.success, label: 'Active' };
    case 'starting':
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Starting' };
    case 'awaiting_check':
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Check Required' };
    case 'reconnecting':
      return { bg: colors.warningBg, fg: colors.warning, label: 'Reconnecting' };
    case 'error':
      return { bg: colors.dangerBg, fg: colors.danger, label: 'Error' };
    case 'stopped':
    default:
      return { bg: 'rgba(100, 116, 139, 0.2)', fg: colors.textMuted, label: 'Stopped' };
  }
}

export const PortForwardModal: React.FC<PortForwardModalProps> = (props) => {
  const pfStore = usePortForwardStore();
  const terminalStore = useTerminalStore();
  const settingsStore = useSettingsStore();
  const tailscaleStore = useTailscaleStore();

  const visible = props.visible ?? pfStore.modalOpen;
  const prefill = props.prefill !== undefined ? props.prefill : pfStore.modalPrefill;
  const rules = props.rules ?? pfStore.rules;
  const statuses = props.statuses ?? pfStore.statuses;
  const authPrompts = props.authPrompts ?? pfStore.authPrompts;
  const hostKeyEvents = props.hostKeyEvents ?? pfStore.hostKeyEvents;
  const sshKeys = props.sshKeys ?? terminalStore.sshKeys;
  const profiles = props.profiles ?? terminalStore.profiles;
  const defaultUsername = props.defaultUsername ?? settingsStore.defaultUsername;
  const defaultKeepaliveSec = props.defaultKeepaliveSec ?? settingsStore.defaultKeepaliveSec;
  const defaultAutoReconnect = props.defaultAutoReconnect ?? settingsStore.defaultAutoReconnect;
  const storeBusy = props.busy ?? pfStore.busy;
  const storeError = props.lastError !== undefined ? props.lastError : pfStore.lastError;
  const onClose = props.onClose ?? pfStore.closeModal;

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [direction, setDirection] = useState<PortForwardDirection>('local');
  const [ruleName, setRuleName] = useState('');
  const [sshHost, setSshHost] = useState('');
  const [sshPortText, setSshPortText] = useState('22');
  const [sshUsername, setSshUsername] = useState(defaultUsername.trim() || 'root');
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [authMode, setAuthMode] = useState<SshAuthMode>('tailscale');
  const [selectedProfileId, setSelectedProfileId] = useState<string | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [selectedKeyId, setSelectedKeyId] = useState<string | undefined>(undefined);
  const [keyPassphrase, setKeyPassphrase] = useState('');
  const [localHost, setLocalHost] = useState('127.0.0.1');
  const [localPortText, setLocalPortText] = useState('8080');
  const [remoteHost, setRemoteHost] = useState('127.0.0.1');
  const [remotePortText, setRemotePortText] = useState('80');
  const [keepaliveText, setKeepaliveText] = useState(String(defaultKeepaliveSec));
  const [autoReconnect, setAutoReconnect] = useState(defaultAutoReconnect);
  const [saveRule, setSaveRule] = useState(true);
  const [savePassword, setSavePassword] = useState(false);

  const [promptRule, setPromptRule] = useState<SavedPortForwardRule | null>(null);
  const [promptSecret, setPromptSecret] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);
  const prevPrefillRef = useRef<PortForwardModalPrefill | null | undefined>(undefined);

  const applyRuleToForm = (rule: SavedPortForwardRule) => {
    setEditingRuleId(rule.id);
    setDirection(rule.direction);
    setRuleName(rule.name);
    setSshHost(rule.sshHost);
    setSshPortText(String(rule.sshPort || 22));
    setSshUsername(rule.sshUsername);
    setUsernameTouched(true);
    setAuthMode(rule.authMode);
    setSelectedProfileId(rule.profileId);
    setSelectedKeyId(rule.keyId);
    setPassword('');
    setKeyPassphrase('');
    setLocalHost(rule.localHost || '127.0.0.1');
    setLocalPortText(String(rule.localPort));
    setRemoteHost(rule.remoteHost || '127.0.0.1');
    setRemotePortText(String(rule.remotePort));
    setKeepaliveText(String(rule.keepaliveIntervalSec));
    setAutoReconnect(rule.autoReconnect);
    setSaveRule(true);
    setSavePassword(Boolean(rule.hasSavedPassword));
    setError(null);
  };

  const resetFormToDefaults = (nextPrefill?: PortForwardModalPrefill | null) => {
    setEditingRuleId(null);
    setDirection(nextPrefill?.direction ?? 'local');
    setRuleName('');
    const initialHost = nextPrefill?.sshHost ?? '';
    const resolvedUser = nextPrefill?.sshUsername?.trim()
      ? nextPrefill.sshUsername.trim()
      : resolveNodeUsername({
          host: initialHost,
          nodeUsernames: settingsStore.nodeUsernames,
          defaultUsername,
          peers: tailscaleStore.status.peers,
        });
    setSshHost(initialHost);
    setSshPortText(String(nextPrefill?.sshPort ?? 22));
    setSshUsername(resolvedUser);
    setUsernameTouched(Boolean(nextPrefill?.sshUsername?.trim()));
    setAuthMode(nextPrefill?.authMode ?? 'tailscale');
    setSelectedProfileId(nextPrefill?.profileId);
    setSelectedKeyId(nextPrefill?.keyId ?? sshKeys[0]?.id);
    setPassword('');
    setKeyPassphrase('');
    setLocalHost(nextPrefill?.localHost ?? '127.0.0.1');
    setLocalPortText(String(nextPrefill?.localPort ?? 8080));
    setRemoteHost(nextPrefill?.remoteHost ?? '127.0.0.1');
    setRemotePortText(String(nextPrefill?.remotePort ?? 80));
    setKeepaliveText(String(defaultKeepaliveSec));
    setAutoReconnect(defaultAutoReconnect);
    setSaveRule(true);
    setSavePassword(false);
  };

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    const prefillChangedWhileOpen = visible && prefill !== prevPrefillRef.current;
    prevVisibleRef.current = visible;
    prevPrefillRef.current = prefill;

    if (!justOpened && !prefillChangedWhileOpen) {
      return;
    }

    setError(null);
    setCopiedNotice(null);
    setPromptRule(null);
    setPromptSecret('');

    if (prefill?.rule) {
      applyRuleToForm(prefill.rule);
    } else {
      resetFormToDefaults(prefill);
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

  const usernameCandidates = useMemo(
    () =>
      buildUsernameQuickChips({
        host: sshHost,
        nodeUsernames: settingsStore.nodeUsernames,
        usernameHistory: settingsStore.usernameHistory,
        profiles,
        defaultUsername,
        peers: tailscaleStore.status.peers,
      }),
    [
      sshHost,
      settingsStore.nodeUsernames,
      settingsStore.usernameHistory,
      profiles,
      defaultUsername,
      tailscaleStore.status.peers,
    ],
  );

  const handleSshHostChange = (nextHost: string) => {
    setSshHost(nextHost);
    if (!editingRuleId && !selectedProfileId && !usernameTouched && nextHost.trim()) {
      const remembered = resolveNodeUsername({
        host: nextHost,
        nodeUsernames: settingsStore.nodeUsernames,
        defaultUsername,
        peers: tailscaleStore.status.peers,
      });
      if (remembered) {
        setSshUsername(remembered);
      }
    }
  };

  const activeCount = useMemo(() => getActiveTunnelCount(statuses), [statuses]);

  const adHocStatuses = useMemo(() => {
    const savedIds = new Set(rules.map((r) => r.id));
    return Object.values(statuses).filter((st) => !savedIds.has(st.ruleId));
  }, [rules, statuses]);

  const activeAuthPrompts = useMemo(() => {
    const map = new Map<string, PortForwardAuthPromptEvent>();
    for (const st of Object.values(statuses)) {
      if (st.state === 'awaiting_check' && st.checkAuthUrl) {
        map.set(st.ruleId, {
          ruleId: st.ruleId,
          banner: st.detail || 'Tailscale SSH Check Required',
          authUrl: st.checkAuthUrl,
        });
      }
    }
    for (const [ruleId, evt] of Object.entries(authPrompts)) {
      if (evt.authUrl) {
        map.set(ruleId, evt);
      }
    }
    return Array.from(map.values());
  }, [statuses, authPrompts]);

  const activeHostKeyList = useMemo(
    () =>
      Object.values(hostKeyEvents).filter(
        (evt) => evt.status === 'mismatch' || evt.status === 'unknown',
      ),
    [hostKeyEvents],
  );

  const handleApplyProfile = (prof: SshConnectionProfile) => {
    setSelectedProfileId(prof.id);
    setSshHost(prof.host);
    setSshPortText(String(prof.port || 22));
    setSshUsername(prof.username);
    setUsernameTouched(true);
    setAuthMode(prof.authMode);
    setSelectedKeyId(prof.keyId);
    setKeepaliveText(String(prof.keepaliveIntervalSec));
    setAutoReconnect(prof.autoReconnect);
    setError(null);
  };

  const handleOpenExternalUrl = async (url: string) => {
    if (props.onOpenAuthUrl) {
      await props.onOpenAuthUrl(url);
      return;
    }
    if (!isAllowedExternalUrl(url)) {
      setError('Blocked unsafe URL scheme. Only http:// and https:// URLs are allowed.');
      return;
    }
    try {
      await Linking.openURL(url.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenInBrowser = async (url: string) => {
    if (props.onOpenInBrowser) {
      await props.onOpenInBrowser(url);
      return;
    }
    if (!isAllowedExternalUrl(url)) {
      setError('Blocked unsafe URL scheme. Only http:// and https:// URLs are allowed.');
      return;
    }
    try {
      await Linking.openURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopyAddress = async (address: string) => {
    setError(null);
    try {
      if (props.onCopyAddress) {
        await props.onCopyAddress(address);
      } else {
        await copyToClipboard(address);
      }
      setCopiedNotice(`Copied ${address}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartSavedRule = async (rule: SavedPortForwardRule) => {
    const keyMeta = rule.keyId ? sshKeys.find((k) => k.id === rule.keyId) : undefined;
    const matchedProfile = rule.profileId
      ? profiles.find((p) => p.id === rule.profileId)
      : undefined;
    const hasSaved = Boolean(rule.hasSavedPassword || matchedProfile?.hasSavedPassword);
    const needsPasswordPrompt = rule.authMode === 'password' && !hasSaved;
    const needsPassphrasePrompt =
      (rule.authMode === 'key' || rule.authMode === 'auto') && Boolean(keyMeta?.hasPassphrase);

    if (needsPasswordPrompt || needsPassphrasePrompt) {
      setPromptRule(rule);
      setPromptSecret('');
      setError(null);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (props.onStartRule) {
        await props.onStartRule(rule);
      } else {
        await pfStore.startRule(rule);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitPrompt = async () => {
    if (!promptRule) {
      return;
    }
    if (!promptSecret) {
      setError(
        promptRule.authMode === 'password'
          ? 'Please enter the SSH password.'
          : 'Please enter the key passphrase.',
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const overrides =
        promptRule.authMode === 'password'
          ? { password: promptSecret }
          : { keyPassphrase: promptSecret };
      if (props.onStartRule) {
        await props.onStartRule(promptRule, overrides);
      } else {
        await pfStore.startRule(promptRule, overrides);
      }
      setPromptRule(null);
      setPromptSecret('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleStopRule = async (ruleId: string) => {
    setError(null);
    try {
      if (props.onStopRule) {
        await props.onStopRule(ruleId);
      } else {
        await pfStore.stopRule(ruleId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopAll = async () => {
    setError(null);
    try {
      if (props.onStopAll) {
        await props.onStopAll();
      } else {
        await pfStore.stopAll();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    setError(null);
    try {
      if (props.onDeleteRule) {
        await props.onDeleteRule(ruleId);
      } else {
        await pfStore.deleteRule(ruleId);
      }
      if (editingRuleId === ruleId) {
        resetFormToDefaults(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTrustHostKey = async (ruleId: string) => {
    setError(null);
    try {
      if (props.onTrustHostKey) {
        await props.onTrustHostKey(ruleId);
      } else {
        await pfStore.trustHostKey(ruleId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const buildValidatedFormValues = () => {
    const trimmedSshHost = sshHost.trim();
    const trimmedUser = sshUsername.trim();
    const trimmedLocalHost = localHost.trim() || '127.0.0.1';
    const trimmedRemoteHost = remoteHost.trim() || '127.0.0.1';
    const sshPort = parseInt(sshPortText, 10) || 22;
    const localPort = parseInt(localPortText, 10);
    const remotePort = parseInt(remotePortText, 10);
    const keepaliveParsed = parseInt(keepaliveText, 10);
    const keepaliveIntervalSec = Number.isNaN(keepaliveParsed) ? 15 : keepaliveParsed;

    if (!trimmedSshHost) {
      setError('SSH Host (Tailscale IP or MagicDNS name) is required.');
      return null;
    }
    if (!trimmedUser) {
      setError('SSH Username is required.');
      return null;
    }
    if (sshPort < 1 || sshPort > 65535) {
      setError('SSH Port must be between 1 and 65535.');
      return null;
    }
    if (Number.isNaN(localPort) || localPort < 0 || localPort > 65535) {
      setError('Local Port must be between 0 and 65535.');
      return null;
    }
    if (direction === 'remote' && localPort < 1) {
      setError('Remote forward (-R) requires a Local Target Port between 1 and 65535.');
      return null;
    }
    if (Number.isNaN(remotePort) || remotePort < 0 || remotePort > 65535) {
      setError('Remote Port must be between 0 and 65535.');
      return null;
    }
    if (direction === 'local' && remotePort < 1) {
      setError('Local forward (-L) requires a Remote Target Port between 1 and 65535.');
      return null;
    }
    if (direction === 'local' && !remoteHost.trim()) {
      setError('Remote Target Host is required for local forwarding (-L).');
      return null;
    }

    const existing = editingRuleId
      ? rules.find((r) => r.id === editingRuleId) ??
        (prefill?.rule?.id === editingRuleId ? prefill.rule : undefined)
      : undefined;

    const matchedProfile = selectedProfileId
      ? profiles.find((p) => p.id === selectedProfileId)
      : undefined;
    const hasUsableSavedPassword = Boolean(
      (existing?.hasSavedPassword && savePassword) || matchedProfile?.hasSavedPassword,
    );

    if (authMode === 'password' && !password.trim() && !hasUsableSavedPassword) {
      setError('Password is required for Password authentication.');
      return null;
    }
    if (authMode === 'key' && !selectedKeyId) {
      setError('Select an SSH key first.');
      return null;
    }

    return {
      existing,
      trimmedSshHost,
      trimmedUser,
      trimmedLocalHost,
      trimmedRemoteHost,
      sshPort,
      localPort,
      remotePort,
      keepaliveIntervalSec,
    };
  };

  const handleFormSubmit = async (startAfterSave: boolean) => {
    const parsed = buildValidatedFormValues();
    if (!parsed) {
      return;
    }

    const {
      existing,
      trimmedSshHost,
      trimmedUser,
      trimmedLocalHost,
      trimmedRemoteHost,
      sshPort,
      localPort,
      remotePort,
      keepaliveIntervalSec,
    } = parsed;

    const now = new Date().toISOString();
    const defaultName =
      direction === 'local'
        ? `-L ${localPort} → ${trimmedRemoteHost}:${remotePort}`
        : `-R ${remotePort} → ${trimmedLocalHost}:${localPort}`;
    const resolvedName = ruleName.trim() || defaultName;
    const supportsSavedPassword = authMode === 'password' || authMode === 'auto';

    setSubmitting(true);
    setError(null);
    try {
      let ruleId = editingRuleId ?? undefined;
      let savedRuleObj: SavedPortForwardRule | null = null;

      if (saveRule || editingRuleId) {
        ruleId = ruleId ?? `pf-${Date.now()}`;
        savedRuleObj = {
          id: ruleId,
          name: resolvedName,
          direction,
          sshHost: trimmedSshHost,
          sshPort,
          sshUsername: trimmedUser,
          authMode,
          profileId: selectedProfileId,
          keyId: authMode === 'key' || authMode === 'auto' ? selectedKeyId : undefined,
          hasSavedPassword: supportsSavedPassword
            ? Boolean(savePassword && (password || existing?.hasSavedPassword))
            : Boolean(existing?.hasSavedPassword && savePassword),
          keepaliveIntervalSec,
          autoReconnect,
          localHost: trimmedLocalHost,
          localPort,
          remoteHost: trimmedRemoteHost,
          remotePort,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        const passwordArg =
          supportsSavedPassword && savePassword
            ? password || undefined
            : existing?.hasSavedPassword && !savePassword
              ? ''
              : undefined;

        if (props.onSaveRule) {
          await props.onSaveRule(savedRuleObj, passwordArg);
        } else {
          await pfStore.saveRule(savedRuleObj, passwordArg);
        }
        setEditingRuleId(ruleId);
      }

      if (startAfterSave) {
        if (savedRuleObj) {
          const latestStatuses = props.statuses ?? getPortForwardState().statuses;
          const currentRuleStatus = latestStatuses[savedRuleObj.id];
          const alreadyActiveAfterSave = Boolean(
            currentRuleStatus && ACTIVE_PORT_FORWARD_STATES.has(currentRuleStatus.state),
          );
          if (!alreadyActiveAfterSave) {
            const overrides = {
              password: password || undefined,
              keyPassphrase: keyPassphrase || undefined,
            };
            if (props.onStartRule) {
              await props.onStartRule(savedRuleObj, overrides);
            } else {
              await pfStore.startRule(savedRuleObj, overrides);
            }
          }
        } else {
          const adHocConfig: PortForwardRuleConfig = {
            name: resolvedName,
            direction,
            sshHost: trimmedSshHost,
            sshPort,
            sshUsername: trimmedUser,
            authMode,
            profileId: selectedProfileId,
            password: password || undefined,
            keyId: authMode === 'key' || authMode === 'auto' ? selectedKeyId : undefined,
            keyPassphrase: keyPassphrase || undefined,
            acceptUnknownHost: true,
            keepaliveIntervalSec,
            autoReconnect,
            localHost: trimmedLocalHost,
            localPort,
            remoteHost: trimmedRemoteHost,
            remotePort,
          };
          if (props.onStartRule) {
            await props.onStartRule(adHocConfig);
          } else {
            await pfStore.startRule(adHocConfig);
          }
        }
      }

      if (!startAfterSave) {
        resetFormToDefaults(null);
      } else {
        setPassword('');
        setKeyPassphrase('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = error || storeError;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="port-forward-modal">
          <View style={styles.header}>
            <View style={styles.headerTitleRow}>
              <Ionicons name="git-compare-outline" size={20} color={colors.primary} />
              <Text style={styles.title}>Port Forwarding</Text>
              {activeCount > 0 ? (
                <View style={styles.activeCountBadge} testID="pf-active-count-badge">
                  <Text style={styles.activeCountText}>{activeCount} active</Text>
                </View>
              ) : null}
            </View>
            <View style={styles.headerActions}>
              {activeCount > 0 ? (
                <Pressable
                  style={styles.stopAllBtn}
                  onPress={handleStopAll}
                  disabled={storeBusy}
                  testID="pf-stop-all-btn"
                >
                  <Text style={styles.stopAllBtnText}>Stop All</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={onClose} style={styles.closeBtn} testID="pf-modal-close">
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </Pressable>
            </View>
          </View>

          {displayError ? (
            <View style={styles.errorBanner} testID="pf-modal-error">
              <Text style={styles.errorText}>{displayError}</Text>
            </View>
          ) : null}

          {copiedNotice ? (
            <View style={styles.noticeBanner} testID="pf-copied-notice">
              <Ionicons name="checkmark-circle-outline" size={15} color={colors.success} />
              <Text style={styles.noticeText}>{copiedNotice}</Text>
            </View>
          ) : null}

          {promptRule ? (
            <View style={styles.promptBox} testID="pf-secret-prompt">
              <Text style={styles.promptHeading}>
                {promptRule.authMode === 'password'
                  ? `Enter SSH password for ${promptRule.sshUsername}@${promptRule.sshHost}`
                  : `Enter key passphrase for ${promptRule.name}`}
              </Text>
              <TextInput
                style={styles.input}
                value={promptSecret}
                onChangeText={setPromptSecret}
                placeholder={
                  promptRule.authMode === 'password' ? 'SSH Password' : 'Key Passphrase'
                }
                placeholderTextColor={colors.textDim}
                secureTextEntry
                autoFocus
                testID="pf-prompt-secret-input"
              />
              <View style={styles.promptActions}>
                <Pressable
                  style={styles.secondaryBtn}
                  onPress={() => {
                    setPromptRule(null);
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
                  testID="pf-prompt-secret-submit"
                >
                  <Text style={styles.primaryBtnText}>
                    {submitting ? 'Starting...' : 'Start Tunnel'}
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
              {activeAuthPrompts.map((evt) =>
                evt.authUrl ? (
                  <View key={`auth-${evt.ruleId}`} testID={`pf-auth-prompt-${evt.ruleId}`}>
                    <CheckModeBanner
                      authUrl={evt.authUrl}
                      onApprove={(url) => handleOpenExternalUrl(url)}
                    />
                  </View>
                ) : null,
              )}

              {activeHostKeyList.map((evt) => (
                <View
                  key={`hk-${evt.ruleId}`}
                  style={styles.hostKeyBanner}
                  testID={`pf-host-key-banner-${evt.ruleId}`}
                >
                  <View style={styles.hostKeyTextWrap}>
                    <Text style={styles.hostKeyTitle}>
                      Host Key {evt.status === 'mismatch' ? 'Changed' : 'Prompt'} ({evt.hostPort})
                    </Text>
                    <Text style={styles.hostKeyFingerprint} numberOfLines={1}>
                      {evt.fingerprint}
                    </Text>
                  </View>
                  <Pressable
                    style={styles.trustBtn}
                    onPress={() => handleTrustHostKey(evt.ruleId)}
                    testID={`pf-trust-host-key-${evt.ruleId}`}
                  >
                    <Text style={styles.trustBtnText}>Trust Host Key</Text>
                  </Pressable>
                </View>
              ))}

              {rules.length > 0 || adHocStatuses.length > 0 ? (
                <View style={styles.section}>
                  <Text style={styles.sectionTitle}>Tunnels & Saved Rules</Text>
                  {rules.map((rule) => {
                    const st = statuses[rule.id];
                    const active = Boolean(st && ACTIVE_PORT_FORWARD_STATES.has(st.state));
                    const badge = getStateBadgeColors(st?.state ?? 'stopped');
                    const boundLocal =
                      st?.boundLocalPort && st.boundLocalPort > 0
                        ? st.boundLocalPort
                        : rule.localPort;
                    const boundRemote =
                      st?.boundRemotePort && st.boundRemotePort > 0
                        ? st.boundRemotePort
                        : rule.remotePort;
                    const localHostEff = rule.localHost || '127.0.0.1';
                    const localAddr = `${localHostEff}:${boundLocal}`;
                    const browserUrl = `http://127.0.0.1:${boundLocal}`;

                    return (
                      <View
                        key={rule.id}
                        style={styles.ruleCard}
                        testID={`pf-rule-card-${rule.id}`}
                      >
                        <View style={styles.ruleTopRow}>
                          <View style={styles.ruleTitleWrap}>
                            <Text style={styles.ruleName} numberOfLines={1}>
                              {rule.name}
                            </Text>
                            <Text style={styles.ruleMeta} numberOfLines={1}>
                              {rule.direction === 'local' ? '-L' : '-R'}{' '}
                              {rule.direction === 'local'
                                ? `${localAddr} → ${rule.remoteHost}:${boundRemote}`
                                : `remote ${rule.remoteHost}:${boundRemote} → ${localAddr}`}
                            </Text>
                            <Text style={styles.ruleSshMeta} numberOfLines={1}>
                              via {rule.sshUsername}@{rule.sshHost}:{rule.sshPort} ({rule.authMode})
                            </Text>
                          </View>

                          <View
                            style={[styles.stateBadge, { backgroundColor: badge.bg }]}
                            testID={`pf-status-badge-${rule.id}`}
                          >
                            <Text style={[styles.stateBadgeText, { color: badge.fg }]}>
                              {badge.label}
                            </Text>
                          </View>
                        </View>

                        {st ? (
                          <View style={styles.statsRow}>
                            <Text style={styles.statsText}>
                              {st.activeConnections} active ({st.totalConnections} total) • ↑{' '}
                              {formatBytes(st.bytesTx)} ↓ {formatBytes(st.bytesRx)}
                            </Text>
                            {st.detail ? (
                              <Text style={styles.detailText} numberOfLines={2}>
                                {st.detail}
                              </Text>
                            ) : null}
                          </View>
                        ) : null}

                        <View style={styles.ruleActionsRow}>
                          <Pressable
                            style={[
                              styles.ruleActionBtn,
                              active ? styles.stopBtn : styles.startBtn,
                            ]}
                            onPress={() =>
                              active ? handleStopRule(rule.id) : handleStartSavedRule(rule)
                            }
                            disabled={submitting || storeBusy}
                            testID={`pf-toggle-${rule.id}`}
                          >
                            <Ionicons
                              name={active ? 'stop-outline' : 'play-outline'}
                              size={14}
                              color={active ? colors.danger : colors.bg}
                            />
                            <Text
                              style={[
                                styles.ruleActionText,
                                active ? styles.stopBtnText : styles.startBtnText,
                              ]}
                            >
                              {active ? 'Stop' : 'Start'}
                            </Text>
                          </Pressable>

                          {rule.direction === 'local' && boundLocal > 0 ? (
                            <Pressable
                              style={styles.ruleActionBtn}
                              onPress={() => handleCopyAddress(localAddr)}
                              testID={`pf-copy-${rule.id}`}
                            >
                              <Ionicons name="copy-outline" size={14} color={colors.text} />
                              <Text style={styles.ruleActionText}>Copy Address</Text>
                            </Pressable>
                          ) : null}

                          {rule.direction === 'local' &&
                          st?.state === 'active' &&
                          boundLocal > 0 ? (
                            <Pressable
                              style={[styles.ruleActionBtn, styles.browserBtn]}
                              onPress={() => handleOpenInBrowser(browserUrl)}
                              testID={`pf-open-browser-${rule.id}`}
                            >
                              <Ionicons name="open-outline" size={14} color={colors.primary} />
                              <Text style={[styles.ruleActionText, { color: colors.primary }]}>
                                Open in Browser
                              </Text>
                            </Pressable>
                          ) : null}

                          <Pressable
                            style={styles.iconBtn}
                            onPress={() => applyRuleToForm(rule)}
                            testID={`pf-edit-${rule.id}`}
                          >
                            <Ionicons name="create-outline" size={17} color={colors.textMuted} />
                          </Pressable>

                          <Pressable
                            style={styles.iconBtn}
                            onPress={() => handleDeleteRule(rule.id)}
                            testID={`pf-delete-${rule.id}`}
                          >
                            <Ionicons name="trash-outline" size={17} color={colors.danger} />
                          </Pressable>
                        </View>
                      </View>
                    );
                  })}

                  {adHocStatuses.map((st) => {
                    const active = ACTIVE_PORT_FORWARD_STATES.has(st.state);
                    const badge = getStateBadgeColors(st.state);
                    const localAddr = `127.0.0.1:${st.boundLocalPort}`;
                    return (
                      <View
                        key={st.ruleId}
                        style={styles.ruleCard}
                        testID={`pf-adhoc-card-${st.ruleId}`}
                      >
                        <View style={styles.ruleTopRow}>
                          <View style={styles.ruleTitleWrap}>
                            <Text style={styles.ruleName}>
                              Ad-hoc {st.direction === 'local' ? '-L' : '-R'} Tunnel ({st.ruleId})
                            </Text>
                            <Text style={styles.ruleMeta}>
                              Local :{st.boundLocalPort} • Remote :{st.boundRemotePort}
                            </Text>
                          </View>
                          <View style={[styles.stateBadge, { backgroundColor: badge.bg }]}>
                            <Text style={[styles.stateBadgeText, { color: badge.fg }]}>
                              {badge.label}
                            </Text>
                          </View>
                        </View>
                        <Text style={styles.statsText}>
                          {st.activeConnections} active ({st.totalConnections} total) • ↑{' '}
                          {formatBytes(st.bytesTx)} ↓ {formatBytes(st.bytesRx)}
                        </Text>
                        <View style={styles.ruleActionsRow}>
                          {active ? (
                            <Pressable
                              style={[styles.ruleActionBtn, styles.stopBtn]}
                              onPress={() => handleStopRule(st.ruleId)}
                              testID={`pf-toggle-${st.ruleId}`}
                            >
                              <Ionicons name="stop-outline" size={14} color={colors.danger} />
                              <Text style={[styles.ruleActionText, styles.stopBtnText]}>Stop</Text>
                            </Pressable>
                          ) : null}
                          {st.direction === 'local' && st.boundLocalPort > 0 ? (
                            <Pressable
                              style={styles.ruleActionBtn}
                              onPress={() => handleCopyAddress(localAddr)}
                              testID={`pf-copy-${st.ruleId}`}
                            >
                              <Ionicons name="copy-outline" size={14} color={colors.text} />
                              <Text style={styles.ruleActionText}>Copy Address</Text>
                            </Pressable>
                          ) : null}
                          {st.direction === 'local' &&
                          st.state === 'active' &&
                          st.boundLocalPort > 0 ? (
                            <Pressable
                              style={[styles.ruleActionBtn, styles.browserBtn]}
                              onPress={() =>
                                handleOpenInBrowser(`http://127.0.0.1:${st.boundLocalPort}`)
                              }
                              testID={`pf-open-browser-${st.ruleId}`}
                            >
                              <Ionicons name="open-outline" size={14} color={colors.primary} />
                              <Text style={[styles.ruleActionText, { color: colors.primary }]}>
                                Open in Browser
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              <View style={styles.section}>
                <View style={styles.formHeaderRow}>
                  <Text style={styles.sectionTitle}>
                    {editingRuleId ? 'Edit Forward Rule' : 'New Port Forward'}
                  </Text>
                  {editingRuleId ? (
                    <Pressable
                      onPress={() => resetFormToDefaults(null)}
                      testID="pf-cancel-edit-btn"
                    >
                      <Text style={styles.linkText}>Cancel Edit</Text>
                    </Pressable>
                  ) : null}
                </View>

                <Text style={styles.label}>Direction</Text>
                <View style={styles.modeGrid}>
                  <Pressable
                    style={[styles.modePill, direction === 'local' && styles.modePillActive]}
                    onPress={() => setDirection('local')}
                    testID="pf-dir-local"
                  >
                    <Text
                      style={[styles.modeText, direction === 'local' && styles.modeTextActive]}
                    >
                      -L Local Forward
                    </Text>
                  </Pressable>
                  <Pressable
                    style={[styles.modePill, direction === 'remote' && styles.modePillActive]}
                    onPress={() => setDirection('remote')}
                    testID="pf-dir-remote"
                  >
                    <Text
                      style={[styles.modeText, direction === 'remote' && styles.modeTextActive]}
                    >
                      -R Remote Forward
                    </Text>
                  </Pressable>
                </View>
                <Text style={styles.helperText}>
                  {direction === 'local'
                    ? 'Listen on phone 127.0.0.1:<Local Port> and forward via SSH to <Remote Host>:<Remote Port>.'
                    : 'Listen on SSH host <Remote Host>:<Remote Port> and forward back to <Local Host>:<Local Port>.'}
                </Text>

                {profiles.length > 0 ? (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.label}>Quick-fill from SSH Profile</Text>
                    <View style={styles.chipWrap}>
                      {profiles.map((prof) => {
                        const chosen = prof.id === selectedProfileId;
                        return (
                          <Pressable
                            key={prof.id}
                            style={[styles.keyChip, chosen && styles.keyChipActive]}
                            onPress={() => handleApplyProfile(prof)}
                            testID={`pf-profile-chip-${prof.id}`}
                          >
                            <Text
                              style={[styles.keyChipText, chosen && styles.keyChipTextActive]}
                            >
                              {prof.name}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                <Text style={styles.label}>Rule Name (Optional)</Text>
                <TextInput
                  style={styles.input}
                  value={ruleName}
                  onChangeText={setRuleName}
                  placeholder="e.g. Prod Web Dashboard"
                  placeholderTextColor={colors.textDim}
                  testID="pf-name-input"
                />

                <View style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>Local Host</Text>
                    <TextInput
                      style={[styles.input, { fontFamily: monoFont }]}
                      value={localHost}
                      onChangeText={setLocalHost}
                      placeholder="127.0.0.1"
                      placeholderTextColor={colors.textDim}
                      autoCapitalize="none"
                      autoCorrect={false}
                      testID="pf-local-host-input"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>
                      Local Port {direction === 'local' ? '(0 = auto)' : ''}
                    </Text>
                    <TextInput
                      style={styles.input}
                      value={localPortText}
                      onChangeText={setLocalPortText}
                      keyboardType="number-pad"
                      placeholder="8080"
                      placeholderTextColor={colors.textDim}
                      testID="pf-local-port-input"
                    />
                  </View>
                </View>

                <View style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>Remote Host</Text>
                    <TextInput
                      style={[styles.input, { fontFamily: monoFont }]}
                      value={remoteHost}
                      onChangeText={setRemoteHost}
                      placeholder="127.0.0.1"
                      placeholderTextColor={colors.textDim}
                      autoCapitalize="none"
                      autoCorrect={false}
                      testID="pf-remote-host-input"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>
                      Remote Port {direction === 'remote' ? '(0 = auto)' : ''}
                    </Text>
                    <TextInput
                      style={styles.input}
                      value={remotePortText}
                      onChangeText={setRemotePortText}
                      keyboardType="number-pad"
                      placeholder="80"
                      placeholderTextColor={colors.textDim}
                      testID="pf-remote-port-input"
                    />
                  </View>
                </View>

                <Text style={styles.label}>SSH Auth Mode</Text>
                <View style={styles.modeGrid}>
                  {AUTH_MODES.map((m) => {
                    const active = authMode === m.value;
                    return (
                      <Pressable
                        key={m.value}
                        style={[styles.modePill, active && styles.modePillActive]}
                        onPress={() => setAuthMode(m.value)}
                        testID={`pf-auth-${m.value}`}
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
                    <Text style={styles.label}>SSH Host</Text>
                    <TextInput
                      style={[styles.input, { fontFamily: monoFont }]}
                      value={sshHost}
                      onChangeText={handleSshHostChange}
                      placeholder="100.64.0.12 or server.ts.net"
                      placeholderTextColor={colors.textDim}
                      autoCapitalize="none"
                      autoCorrect={false}
                      testID="pf-ssh-host-input"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>SSH Port</Text>
                    <TextInput
                      style={styles.input}
                      value={sshPortText}
                      onChangeText={setSshPortText}
                      keyboardType="number-pad"
                      placeholder="22"
                      placeholderTextColor={colors.textDim}
                      testID="pf-ssh-port-input"
                    />
                  </View>
                </View>

                <Text style={styles.label}>SSH Username</Text>
                <TextInput
                  style={styles.input}
                  value={sshUsername}
                  onChangeText={(val) => {
                    setSshUsername(val);
                    setUsernameTouched(true);
                  }}
                  placeholder="root"
                  placeholderTextColor={colors.textDim}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="pf-ssh-username-input"
                />
                <UsernameQuickChips
                  value={sshUsername}
                  candidates={usernameCandidates}
                  onSelect={(u) => {
                    setSshUsername(u);
                    setUsernameTouched(true);
                  }}
                  testIdPrefix="pf-user-chip"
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
                      testID="pf-password-input"
                    />
                  </View>
                ) : null}

                {authMode === 'key' || authMode === 'auto' ? (
                  <View style={styles.fieldGroup}>
                    <Text style={styles.label}>SSH Key</Text>
                    {sshKeys.length === 0 ? (
                      <Text style={styles.helperText}>
                        No SSH keys saved yet. Generate or import one in Terminal Key Manager.
                      </Text>
                    ) : (
                      <View style={styles.chipWrap}>
                        {sshKeys.map((k) => {
                          const chosen = k.id === selectedKeyId;
                          return (
                            <Pressable
                              key={k.id}
                              style={[styles.keyChip, chosen && styles.keyChipActive]}
                              onPress={() => setSelectedKeyId(k.id)}
                              testID={`pf-select-key-${k.id}`}
                            >
                              <Text
                                style={[styles.keyChipText, chosen && styles.keyChipTextActive]}
                              >
                                {k.name} ({k.algorithm})
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    )}

                    {selectedKey?.hasPassphrase ? (
                      <TextInput
                        style={[styles.input, { marginTop: 6 }]}
                        value={keyPassphrase}
                        onChangeText={setKeyPassphrase}
                        placeholder="Key passphrase"
                        placeholderTextColor={colors.textDim}
                        secureTextEntry
                        testID="pf-passphrase-input"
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
                      testID="pf-keepalive-input"
                    />
                  </View>
                  <View style={styles.switchBlock}>
                    <Text style={styles.label}>Auto-Reconnect</Text>
                    <Switch
                      value={autoReconnect}
                      onValueChange={setAutoReconnect}
                      trackColor={{ false: colors.border, true: colors.primaryDark }}
                      thumbColor={autoReconnect ? colors.primary : colors.textMuted}
                    />
                  </View>
                </View>

                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Save Forward Rule</Text>
                  <Switch
                    value={saveRule || Boolean(editingRuleId)}
                    onValueChange={setSaveRule}
                    disabled={Boolean(editingRuleId)}
                    testID="pf-save-rule-switch"
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={saveRule || editingRuleId ? colors.primary : colors.textMuted}
                  />
                </View>

                {(saveRule || editingRuleId) &&
                (authMode === 'password' || authMode === 'auto') ? (
                  <View style={styles.switchRow}>
                    <Text style={styles.switchLabel}>Save password in Android Keystore</Text>
                    <Switch
                      value={savePassword}
                      onValueChange={setSavePassword}
                      testID="pf-save-password-switch"
                      trackColor={{ false: colors.border, true: colors.primaryDark }}
                      thumbColor={savePassword ? colors.primary : colors.textMuted}
                    />
                  </View>
                ) : null}

                <View style={styles.submitRow}>
                  {saveRule || editingRuleId ? (
                    <Pressable
                      style={styles.secondaryBtn}
                      onPress={() => handleFormSubmit(false)}
                      disabled={submitting || storeBusy}
                      testID="pf-save-only-btn"
                    >
                      <Text style={styles.secondaryBtnText}>Save Rule</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    style={[styles.primaryBtn, { flex: 1 }]}
                    onPress={() => handleFormSubmit(true)}
                    disabled={submitting || storeBusy}
                    testID="pf-submit-start-btn"
                  >
                    <Ionicons name="flash-outline" size={16} color={colors.bg} />
                    <Text style={styles.primaryBtnText}>
                      {submitting
                        ? 'Starting...'
                        : saveRule || editingRuleId
                          ? 'Save & Start'
                          : 'Start Tunnel'}
                    </Text>
                  </Pressable>
                </View>
              </View>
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
    backgroundColor: 'rgba(2, 6, 23, 0.82)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: colors.border,
    maxHeight: '92%',
    padding: 18,
    gap: 10,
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
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  activeCountBadge: {
    backgroundColor: colors.successBg,
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  activeCountText: {
    color: colors.success,
    fontSize: 11,
    fontWeight: '700',
  },
  stopAllBtn: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  stopAllBtnText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 2,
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
  noticeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.successBg,
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  noticeText: {
    color: colors.success,
    fontSize: 12,
    fontWeight: '600',
  },
  scroll: {
    maxHeight: 580,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 20,
  },
  section: {
    gap: 8,
  },
  sectionTitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  formHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  linkText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  hostKeyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
    gap: 10,
  },
  hostKeyTextWrap: {
    flex: 1,
  },
  hostKeyTitle: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '700',
  },
  hostKeyFingerprint: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  trustBtn: {
    backgroundColor: colors.danger,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  trustBtnText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '700',
  },
  ruleCard: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 10,
    gap: 6,
  },
  ruleTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 8,
  },
  ruleTitleWrap: {
    flex: 1,
    gap: 2,
  },
  ruleName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  ruleMeta: {
    color: colors.primary,
    fontSize: 12,
    fontFamily: monoFont,
  },
  ruleSshMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  stateBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  stateBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  statsRow: {
    gap: 2,
  },
  statsText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  detailText: {
    color: colors.warning,
    fontSize: 11,
  },
  ruleActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  ruleActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  startBtn: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  stopBtn: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.danger,
  },
  browserBtn: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primaryDark,
  },
  ruleActionText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  startBtnText: {
    color: colors.bg,
    fontWeight: '700',
  },
  stopBtnText: {
    color: colors.danger,
    fontWeight: '700',
  },
  iconBtn: {
    padding: 5,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 3,
  },
  helperText: {
    color: colors.textDim,
    fontSize: 11,
    lineHeight: 16,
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
  chipWrap: {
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
    fontWeight: '600',
  },
  keyChipTextActive: {
    color: colors.primary,
  },
  switchBlock: {
    alignItems: 'flex-start',
  },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 2,
  },
  switchLabel: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  submitRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  promptBox: {
    gap: 12,
    paddingVertical: 8,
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
