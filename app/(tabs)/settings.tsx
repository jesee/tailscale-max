import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { BackupModal } from '../../src/components/BackupModal';
import { ConnectModal } from '../../src/components/ConnectModal';
import { NetworkingModeSwitch } from '../../src/components/NetworkingModeSwitch';
import { SshKeyManagerModal } from '../../src/components/SshKeyManagerModal';
import { TailnetSwitcherModal } from '../../src/components/TailnetSwitcherModal';
import {
  checkNotificationPermission,
  openNotificationSettings,
  requestNotificationPermissionDetailed,
  type SecuritySettings,
} from '../../src/services/tsmaxCore';
import { useSecurityStore } from '../../src/state/securityStore';
import { useSettingsStore } from '../../src/state/settingsStore';
import { useTailscaleStore } from '../../src/state/tailscaleStore';
import { useTerminalStore } from '../../src/state/terminalStore';
import { colors, monoFont } from '../../src/theme';

const KEEPALIVE_OPTIONS = [0, 15, 30, 60];

function getBiometricStatusSummary(settings: SecuritySettings | null): {
  label: string;
  tone: 'ok' | 'degraded';
} {
  if (!settings) {
    return { label: 'Checking device biometric support...', tone: 'degraded' };
  }
  switch (settings.statusCode) {
    case 'available':
      return {
        label: settings.enrolled
          ? 'Biometric / device credential authentication available'
          : 'Device lock credential available (graceful fallback)',
        tone: 'ok',
      };
    case 'no_hardware':
      return {
        label: 'No biometric hardware detected — lock safely degrades without trapping you',
        tone: 'degraded',
      };
    case 'none_enrolled':
      return {
        label: 'No biometrics or screen lock enrolled — lock degrades safely until configured',
        tone: 'degraded',
      };
    case 'unavailable':
    default:
      return {
        label: 'Biometrics unavailable on this device — degrades safely',
        tone: 'degraded',
      };
  }
}

export default function SettingsScreen() {
  const router = useRouter();
  const settings = useSettingsStore();
  const tailscale = useTailscaleStore();
  const terminal = useTerminalStore();
  const security = useSecurityStore();

  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [cmModalOpen, setCmModalOpen] = useState(false);
  const [kmModalOpen, setKmModalOpen] = useState(false);
  const kmDeferTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!security.settings && !security.loading) {
      void security.loadSettings();
    }
    const syncPermission = async () => {
      const current = await checkNotificationPermission();
      settings.setNotificationPermission(current);
      if (current === 'granted' || current === 'not_required') {
        tailscale.dismissNotificationBanner();
      }
    };
    void syncPermission();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void syncPermission();
      }
    });

    return () => {
      sub.remove();
      if (kmDeferTimerRef.current) {
        clearTimeout(kmDeferTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!terminal.connectModalOpen) {
      setCmModalOpen(false);
    }
  }, [terminal.connectModalOpen]);

  useEffect(() => {
    if (!terminal.keyManagerOpen) {
      setKmModalOpen(false);
    }
  }, [terminal.keyManagerOpen]);

  const biometricSummary = getBiometricStatusSummary(security.settings);

  const handleRecheckNotificationPermission = async () => {
    const previouslyDenied = settings.notificationPermission === 'denied';
    const res = await requestNotificationPermissionDetailed();
    settings.setNotificationPermission(res.status);
    if (res.status === 'granted' || res.status === 'not_required') {
      tailscale.dismissNotificationBanner();
      return;
    }
    if (res.blocked || previouslyDenied) {
      Alert.alert(
        'Notification Permission Disabled',
        'Android blocked the notification prompt after denial. Open system notification settings to enable notifications for Tailscale Max.',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Open Settings',
            onPress: () => {
              void openNotificationSettings();
            },
          },
        ],
      );
    }
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.container}
        testID="settings-screen"
      >
        <Text style={styles.headerTitle}>Settings</Text>

        {(tailscale.actionError || tailscale.status.error) ? (
          <View style={styles.errorBanner} testID="tailscale-error-banner">
            <Text style={styles.errorText}>
              {tailscale.actionError || tailscale.status.error}
            </Text>
            <Pressable onPress={tailscale.clearError} testID="settings-dismiss-tailscale-error">
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {terminal.lastError ? (
          <View style={styles.errorBanner} testID="terminal-error-banner">
            <Text style={styles.errorText}>{terminal.lastError}</Text>
            <Pressable onPress={terminal.clearError} testID="settings-dismiss-terminal-error">
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {/* Terminal Preferences */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Terminal</Text>
          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <View>
                <Text style={styles.rowLabel}>Terminal Font Size</Text>
                <Text style={styles.rowSub}>Termux terminal-view text size</Text>
              </View>
              <View style={styles.stepper}>
                <Pressable
                  style={styles.stepBtn}
                  onPress={() => settings.setFontSize(settings.fontSize - 1)}
                  testID="font-size-minus"
                >
                  <Text style={styles.stepBtnText}>-</Text>
                </Pressable>
                <Text style={styles.stepValue} testID="font-size-value">
                  {settings.fontSize} pt
                </Text>
                <Pressable
                  style={styles.stepBtn}
                  onPress={() => settings.setFontSize(settings.fontSize + 1)}
                  testID="font-size-plus"
                >
                  <Text style={styles.stepBtnText}>+</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.divider} />

            <Text style={styles.rowLabel}>Default SSH KeepAlive</Text>
            <View style={styles.chipsRow}>
              {KEEPALIVE_OPTIONS.map((sec) => {
                const active = settings.defaultKeepaliveSec === sec;
                return (
                  <Pressable
                    key={sec}
                    style={[styles.chip, active && styles.chipActive]}
                    onPress={() => settings.setDefaultKeepaliveSec(sec)}
                    testID={`keepalive-opt-${sec}`}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {sec === 0 ? 'Off' : `${sec}s`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.divider} />

            <View style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>Auto-Reconnect SSH</Text>
                <Text style={styles.rowSub}>
                  Re-establish sessions automatically across Wi-Fi ↔ 5G handoffs
                </Text>
              </View>
              <Switch
                value={settings.defaultAutoReconnect}
                onValueChange={settings.setDefaultAutoReconnect}
                testID="settings-auto-reconnect-switch"
                trackColor={{ false: colors.border, true: colors.primaryDark }}
                thumbColor={settings.defaultAutoReconnect ? colors.primary : colors.textMuted}
              />
            </View>

            <View style={styles.divider} />

            <Text style={styles.rowLabel}>New Node Default Username</Text>
            <Text style={styles.rowSub}>
              Fallback prefill for new devices only. Each node remembers its last successful username automatically.
            </Text>
            <TextInput
              style={styles.input}
              value={settings.defaultUsername}
              onChangeText={settings.setDefaultUsername}
              onBlur={settings.commitDefaultUsername}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="root"
              placeholderTextColor={colors.textDim}
              testID="settings-default-username-input"
            />
          </View>
        </View>

        {/* Keys & Profiles */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>SSH Keys & Profiles</Text>
          <View style={styles.card}>
            <Pressable
              style={styles.navRow}
              onPress={() => {
                setKmModalOpen(true);
                terminal.openKeyManager();
              }}
              testID="settings-open-key-manager"
            >
              <View style={styles.navLeft}>
                <Ionicons name="key-outline" size={18} color={colors.primary} />
                <View>
                  <Text style={styles.rowLabel}>SSH Key Manager</Text>
                  <Text style={styles.rowSub}>{terminal.sshKeys.length} keys stored</Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
            </Pressable>

            <View style={styles.divider} />

            <Pressable
              style={styles.navRow}
              onPress={() => {
                setCmModalOpen(true);
                terminal.openConnectModal();
              }}
              testID="settings-open-profiles"
            >
              <View style={styles.navLeft}>
                <Ionicons name="bookmarks-outline" size={18} color={colors.primary} />
                <View>
                  <Text style={styles.rowLabel}>Connection Profiles</Text>
                  <Text style={styles.rowSub}>{terminal.profiles.length} saved profiles</Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
            </Pressable>
          </View>
        </View>

        {/* Tailnet & Android Networking */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Tailscale & Networking</Text>
          <View style={styles.card}>
            <NetworkingModeSwitch
              mode={tailscale.status.networkingMode}
              vpnActive={tailscale.status.vpnActive}
              tailnetConnected={tailscale.status.tailnetConnected}
              disabled={tailscale.busy}
              onChangeMode={(mode) => tailscale.switchNetworkingMode(mode)}
            />

            <View style={styles.divider} />

            <Pressable
              style={styles.navRow}
              onPress={() => setSwitcherOpen(true)}
              testID="settings-tailnet-account"
            >
              <View style={styles.navLeft}>
                <Ionicons name="layers-outline" size={18} color={colors.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowLabel}>
                    {tailscale.status.tailnetName || 'Tailnet Account'}
                  </Text>
                  <Text style={styles.rowSub}>
                    {tailscale.status.currentAccount || 'Not signed in'}
                  </Text>
                  {tailscale.status.controlUrl ? (
                    <Text
                      style={styles.controlUrlSub}
                      numberOfLines={1}
                      testID="settings-tailnet-control-url"
                    >
                      Server: {tailscale.status.controlUrl}
                    </Text>
                  ) : null}
                </View>
              </View>
              <Text style={styles.linkText}>Switch</Text>
            </Pressable>

            <View style={styles.divider} />

            <View style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>VPN Notification Permission</Text>
                <Text style={styles.rowSub}>
                  Status: {settings.notificationPermission}
                </Text>
              </View>
              <Pressable
                style={styles.smallBtn}
                onPress={handleRecheckNotificationPermission}
                testID="settings-check-notifications-btn"
              >
                <Text style={styles.smallBtnText}>Check / Allow</Text>
              </Pressable>
            </View>

            {tailscale.status.currentAccount ? (
              <>
                <View style={styles.divider} />
                <Pressable
                  style={styles.logoutRow}
                  onPress={() => tailscale.logout()}
                  testID="settings-logout-btn"
                >
                  <Ionicons name="log-out-outline" size={17} color={colors.danger} />
                  <Text style={styles.logoutText}>Sign Out of Tailscale</Text>
                </Pressable>
              </>
            ) : null}
          </View>
        </View>

        {/* Security & Encrypted Backup */}
        <View style={styles.section} testID="settings-security-section">
          <Text style={styles.sectionTitle}>Security &amp; Backup</Text>
          <View style={styles.card}>
            <View
              style={[
                styles.securityBadge,
                biometricSummary.tone === 'ok'
                  ? styles.securityBadgeOk
                  : styles.securityBadgeWarn,
              ]}
              testID="security-biometric-status"
            >
              <Ionicons
                name={
                  biometricSummary.tone === 'ok'
                    ? 'shield-checkmark-outline'
                    : 'information-circle-outline'
                }
                size={15}
                color={biometricSummary.tone === 'ok' ? colors.success : colors.warning}
              />
              <Text
                style={[
                  styles.securityBadgeText,
                  {
                    color:
                      biometricSummary.tone === 'ok' ? colors.success : colors.warning,
                  },
                ]}
              >
                {biometricSummary.label}
              </Text>
            </View>

            {security.lastError ? (
              <View style={styles.errorBanner} testID="security-error-banner">
                <Text style={styles.errorText}>{security.lastError}</Text>
                <Pressable onPress={security.clearError}>
                  <Ionicons name="close" size={16} color={colors.danger} />
                </Pressable>
              </View>
            ) : null}

            <View style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>App Launch Biometric Lock</Text>
                <Text style={styles.rowSub}>
                  Require biometric or device unlock when launching or returning from background
                </Text>
              </View>
              <Switch
                value={Boolean(security.settings?.launchLockEnabled)}
                onValueChange={(val) => {
                  void security.updateSettings(
                    val,
                    Boolean(security.settings?.keyProtectEnabled),
                  );
                }}
                disabled={security.loading}
                testID="security-launch-lock-switch"
                trackColor={{ false: colors.border, true: colors.primaryDark }}
                thumbColor={
                  security.settings?.launchLockEnabled ? colors.primary : colors.textMuted
                }
              />
            </View>

            <View style={styles.divider} />

            <View style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowLabel}>Protect Private Key Export / View</Text>
                <Text style={styles.rowSub}>
                  Require biometric confirmation before exporting SSH private keys or key backups
                </Text>
              </View>
              <Switch
                value={Boolean(security.settings?.keyProtectEnabled)}
                onValueChange={(val) => {
                  void security.updateSettings(
                    Boolean(security.settings?.launchLockEnabled),
                    val,
                  );
                }}
                disabled={security.loading}
                testID="security-key-protect-switch"
                trackColor={{ false: colors.border, true: colors.primaryDark }}
                thumbColor={
                  security.settings?.keyProtectEnabled ? colors.primary : colors.textMuted
                }
              />
            </View>

            <View style={styles.divider} />

            <Pressable
              style={styles.navRow}
              onPress={() => setBackupOpen(true)}
              testID="settings-open-backup-btn"
            >
              <View style={styles.navLeft}>
                <Ionicons name="archive-outline" size={18} color={colors.primary} />
                <View>
                  <Text style={styles.rowLabel}>Encrypted Backup (Export / Import)</Text>
                  <Text style={styles.rowSub}>
                    Passphrase-encrypted Argon2id + AES-256-GCM archive
                  </Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
            </Pressable>
          </View>
        </View>
      </ScrollView>

      <TailnetSwitcherModal
        visible={switcherOpen}
        profiles={tailscale.status.profiles}
        currentAccount={tailscale.status.currentAccount}
        tailnetName={tailscale.status.tailnetName}
        currentControlUrl={tailscale.status.controlUrl}
        savedControlUrls={tailscale.customControlUrls}
        busy={tailscale.busy}
        actionError={tailscale.actionError}
        hasActiveSessions={tailscale.hasActiveSessions()}
        onClose={() => setSwitcherOpen(false)}
        onSwitchProfile={(id, tearDown) =>
          tailscale.switchProfileWithCleanup(id, tearDown ?? false)
        }
        onDeleteProfile={(id, tearDown) =>
          tailscale.deleteProfile(id, tearDown ?? true)
        }
        onAddProfile={(url, authKey) =>
          url !== undefined || authKey !== undefined
            ? tailscale.addTailnetProfile(url, authKey)
            : tailscale.addProfile()
        }
        onStartLogin={(url) => tailscale.startLogin(url)}
        onLoginWithAuthKey={(url, key) => tailscale.loginWithAuthKey(url, key)}
        onLogout={() => tailscale.logout()}
        onClearError={tailscale.clearError}
      />

      <BackupModal visible={backupOpen} onClose={() => setBackupOpen(false)} />

      <ConnectModal
        visible={cmModalOpen && terminal.connectModalOpen}
        prefill={terminal.connectModalPrefill}
        sshKeys={terminal.sshKeys}
        profiles={terminal.profiles}
        defaultUsername={settings.defaultUsername}
        defaultKeepaliveSec={settings.defaultKeepaliveSec}
        defaultAutoReconnect={settings.defaultAutoReconnect}
        onClose={() => {
          setCmModalOpen(false);
          terminal.closeConnectModal();
        }}
        onConnect={async (config, title) => {
          await terminal.openSession(config, title);
          router.navigate('/(tabs)/terminal');
        }}
        onSaveProfile={(profile, password) => terminal.saveProfile(profile, password)}
        onDeleteProfile={(id) => terminal.deleteProfile(id)}
        onOpenKeyManager={() => {
          setCmModalOpen(false);
          terminal.closeConnectModal();
          if (kmDeferTimerRef.current) {
            clearTimeout(kmDeferTimerRef.current);
          }
          kmDeferTimerRef.current = setTimeout(() => {
            setKmModalOpen(true);
            terminal.openKeyManager();
          }, 0);
        }}
      />

      <SshKeyManagerModal
        visible={kmModalOpen && terminal.keyManagerOpen}
        keys={terminal.sshKeys}
        onClose={() => {
          setKmModalOpen(false);
          terminal.closeKeyManager();
        }}
        onGenerateKey={(alg, name, pass) => terminal.generateKey(alg, name, pass)}
        onImportKey={(pem, pass, name) => terminal.importKey(pem, pass, name)}
        onDeleteKey={(id) => terminal.deleteKey(id)}
        onExportPrivateKey={(id) => terminal.exportSshPrivateKey(id)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  scroll: {
    flex: 1,
  },
  container: {
    padding: 16,
    gap: 18,
    paddingBottom: 32,
  },
  headerTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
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
  card: {
    backgroundColor: colors.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowLabel: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  rowSub: {
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  controlUrlSub: {
    color: colors.textDim,
    fontSize: 11,
    fontFamily: monoFont,
    marginTop: 2,
  },
  securityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  securityBadgeOk: {
    backgroundColor: colors.successBg,
    borderColor: colors.success,
  },
  securityBadgeWarn: {
    backgroundColor: colors.warningBg,
    borderColor: colors.warning,
  },
  securityBadgeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  stepValue: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
    fontFamily: monoFont,
    minWidth: 42,
    textAlign: 'center',
  },
  chipsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  chip: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 7,
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  chipText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  chipTextActive: {
    color: colors.primary,
  },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
    fontFamily: monoFont,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  navLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  linkText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '600',
  },
  smallBtn: {
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  smallBtnText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  logoutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  logoutText: {
    color: colors.danger,
    fontSize: 14,
    fontWeight: '600',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
});
