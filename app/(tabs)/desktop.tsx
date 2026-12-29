import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { RdpConnectModal } from '../../src/components/RdpConnectModal';
import {
  TsmaxRdpView,
  type RdpConnectionProfile,
  type RdpSessionTab,
} from '../../src/services/tsmaxCore';
import { rdpActions, useRdpStore } from '../../src/state/rdpStore';
import { useSettingsStore } from '../../src/state/settingsStore';
import { colors, monoFont } from '../../src/theme';

function formatRdpBannerMessage(tab: RdpSessionTab): string {
  const raw = (tab.detail ?? '').trim();
  if (tab.state !== 'error') {
    return raw || 'Remote desktop session ended.';
  }
  const lower = raw.toLowerCase();
  if (lower.includes('connection refused')) {
    return `Connection refused on ${tab.host}:${tab.port}. On GNOME, enable Settings → System → Remote Desktop (port 3389).`;
  }
  if (
    lower.includes('nla') ||
    lower.includes('logon') ||
    lower.includes('authentication') ||
    lower.includes('access denied')
  ) {
    return `Authentication failed for ${tab.username}@${tab.host}. Check your Remote Desktop username and password.`;
  }
  if (lower.includes('timeout') || lower.includes('deadline exceeded')) {
    return `Connection to ${tab.host}:${tab.port} timed out. Verify Tailscale connectivity and port ${tab.port}.`;
  }
  return raw || 'Remote desktop encountered an error.';
}

function getStatusColor(state: RdpSessionTab['state']): string {
  switch (state) {
    case 'connected':
      return colors.success;
    case 'connecting':
      return colors.warning;
    case 'error':
      return colors.danger;
    default:
      return colors.textDim;
  }
}

export default function DesktopScreen() {
  const rdp = useRdpStore();
  const settings = useSettingsStore();

  const [keyboardToken, setKeyboardToken] = useState(0);
  const [resetZoomToken, setResetZoomToken] = useState(0);
  const [clipBarOpen, setClipBarOpen] = useState(false);
  const [clipText, setClipText] = useState('');
  const [stickyCtrl, setStickyCtrl] = useState(false);
  const [stickyAlt, setStickyAlt] = useState(false);
  const [stickyShift, setStickyShift] = useState(false);
  const [stickySuper, setStickySuper] = useState(false);

  const fullscreen = rdp.fullscreen;

  // Restore portrait orientation and exit fullscreen automatically when leaving Desktop tab.
  useFocusEffect(
    useCallback(() => {
      return () => {
        rdpActions.exitFullscreen().catch(() => {});
      };
    }, []),
  );

  useEffect(() => {
    if (!fullscreen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setResetZoomToken((t) => t + 1);
      rdpActions.exitFullscreen().catch(() => {});
      return true;
    });
    return () => sub.remove();
  }, [fullscreen]);

  useEffect(() => {
    if (!rdp.lastClipboardNotice) return;
    const timer = setTimeout(() => rdpActions.clearClipboardNotice(), 2500);
    return () => clearTimeout(timer);
  }, [rdp.lastClipboardNotice]);

  const activeTab = useMemo(
    () => rdp.tabs.find((t) => t.sessionId === rdp.activeSessionId) ?? null,
    [rdp.tabs, rdp.activeSessionId],
  );

  const activeCertEvent = activeTab
    ? rdp.certEvents[activeTab.sessionId] ?? null
    : null;

  const showCertMismatch =
    Boolean(activeTab) &&
    (activeCertEvent?.status === 'mismatch' ||
      Boolean(activeTab?.detail?.includes('ERR_RDP_CERT_MISMATCH')));

  const clearStickyModifiers = () => {
    setStickyCtrl(false);
    setStickyAlt(false);
    setStickyShift(false);
    setStickySuper(false);
  };

  const handleQuickKey = async (keyName: string) => {
    const mods: string[] = [];
    if (stickyCtrl) mods.push('ctrl');
    if (stickyAlt) mods.push('alt');
    if (stickyShift) mods.push('shift');
    if (stickySuper) mods.push('super');

    if (mods.length > 0) {
      await rdp.sendKeyCombo([...mods, keyName]);
      clearStickyModifiers();
    } else {
      await rdp.sendSpecialKey(keyName);
    }
  };

  const handleTapSuper = async () => {
    if (!stickySuper && !stickyCtrl && !stickyAlt && !stickyShift) {
      // Single tap opens GNOME Activities / Windows Start menu directly; user can also toggle sticky via long press.
      await rdp.sendSpecialKey('super');
      return;
    }
    setStickySuper((v) => !v);
  };

  const handleQuickProfile = async (prof: RdpConnectionProfile) => {
    if (prof.hasSavedPassword) {
      try {
        await rdp.openSession(
          {
            profileId: prof.id,
            host: prof.host,
            port: prof.port || 3389,
            username: prof.username,
            domain: prof.domain,
            width: prof.width || 1280,
            height: prof.height || 720,
            scaleFactor: prof.scaleFactor ?? 100,
            acceptUnknownCert: true,
            standardSecurityFallback: prof.standardSecurityFallback ?? true,
            legacyTlsFallback: prof.legacyTlsFallback ?? false,
          },
          prof.name,
        );
      } catch {
        // Error surfaced in banner.
      }
      return;
    }
    rdp.openConnectModal({ profile: prof });
  };

  const handleResizeToOrientation = async () => {
    if (rdp.orientation === 'landscape') {
      await rdp.resizeActiveSession(1280, 720);
    } else {
      await rdp.resizeActiveSession(720, 1280);
    }
  };

  const handleSendClipboard = async () => {
    if (!clipText.trim()) return;
    await rdp.syncLocalClipboardToRemote(clipText);
    setClipText('');
    setClipBarOpen(false);
  };

  return (
    <SafeAreaView
      style={styles.safeArea}
      edges={fullscreen ? [] : ['top']}
    >
      <StatusBar hidden={fullscreen} style="light" />
      <View style={styles.container} testID="desktop-screen">
        {/* Top Tab Bar */}
        {!fullscreen ? (
          <View style={styles.tabBar}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.tabScroll}
            >
              {rdp.tabs.map((tab) => {
                const active = tab.sessionId === rdp.activeSessionId;
                return (
                  <View
                    key={tab.sessionId}
                    style={[styles.tabPill, active && styles.tabPillActive]}
                  >
                    <Pressable
                      style={styles.tabPillTap}
                      onPress={() => rdp.setActiveSession(tab.sessionId)}
                      testID={`rdp-tab-${tab.sessionId}`}
                    >
                      <View
                        style={[
                          styles.statusDot,
                          { backgroundColor: getStatusColor(tab.state) },
                        ]}
                      />
                      <Text
                        style={[styles.tabText, active && styles.tabTextActive]}
                        numberOfLines={1}
                      >
                        {tab.title}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => rdp.closeSession(tab.sessionId)}
                      testID={`rdp-close-tab-${tab.sessionId}`}
                      hitSlop={6}
                    >
                      <Ionicons name="close" size={14} color={colors.textMuted} />
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>

            <Pressable
              style={styles.newBtn}
              onPress={() => rdp.openConnectModal(null)}
              testID="rdp-new-session-btn"
            >
              <Ionicons name="add" size={16} color={colors.bg} />
              <Text style={styles.newBtnText}>Connect</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Error / Cert / Clipboard Banners */}
        {!fullscreen && rdp.lastError ? (
          <View style={styles.errorBanner} testID="rdp-global-error">
            <Text style={styles.errorText}>{rdp.lastError}</Text>
            <Pressable onPress={rdp.clearError}>
              <Ionicons name="close" size={16} color={colors.danger} />
            </Pressable>
          </View>
        ) : null}

        {!fullscreen && showCertMismatch && activeTab ? (
          <View style={styles.warnBanner} testID="rdp-cert-mismatch-banner">
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={styles.warnTitle}>Server Certificate Changed</Text>
              <Text style={styles.warnText} numberOfLines={2}>
                SHA-256: {activeCertEvent?.fingerprint || 'unknown'}
              </Text>
            </View>
            <Pressable
              style={styles.trustBtn}
              onPress={() => rdp.trustCertAndReconnect(activeTab.sessionId)}
              testID="rdp-trust-cert-btn"
            >
              <Text style={styles.trustBtnText}>Trust &amp; Reconnect</Text>
            </Pressable>
          </View>
        ) : null}

        {!fullscreen && activeTab && !showCertMismatch && activeTab.state === 'error' ? (
          <View style={styles.errorBanner} testID="rdp-session-error-banner">
            <Text style={styles.errorText}>{formatRdpBannerMessage(activeTab)}</Text>
            <Pressable
              style={styles.retryBtn}
              onPress={() => rdp.openConnectModal({
                host: activeTab.host,
                port: activeTab.port,
                username: activeTab.username,
                domain: activeTab.domain,
                width: activeTab.width,
                height: activeTab.height,
              })}
            >
              <Text style={styles.retryBtnText}>Edit</Text>
            </Pressable>
          </View>
        ) : null}

        {rdp.lastClipboardNotice ? (
          <View style={styles.toastBanner} testID="rdp-clipboard-notice">
            <Ionicons name="clipboard-outline" size={13} color={colors.primary} />
            <Text style={styles.toastText}>{rdp.lastClipboardNotice}</Text>
          </View>
        ) : null}

        {/* Active Canvas or Empty State */}
        {activeTab ? (
          <View style={styles.canvasWrap}>
            <TsmaxRdpView
              sessionId={activeTab.sessionId}
              inputMode={rdp.inputMode}
              keyboardRequestToken={keyboardToken}
              resetZoomToken={resetZoomToken}
              style={styles.canvas}
              onDesktopResolutionChanged={({ width, height }) =>
                rdp.updateTabResolution(activeTab.sessionId, width, height)
              }
            />

            {activeTab.state === 'connecting' ? (
              <View style={styles.connectingOverlay} pointerEvents="none">
                <Text style={styles.connectingTitle}>
                  Connecting to {activeTab.host}:{activeTab.port}...
                </Text>
                <Text style={styles.connectingSub}>
                  Negotiating TLS / CredSSP &amp; Graphics Pipeline
                </Text>
              </View>
            ) : null}

            {fullscreen ? (
              <Pressable
                style={styles.exitFullscreenPill}
                onPress={() => {
                  setResetZoomToken((t) => t + 1);
                  rdp.exitFullscreen();
                }}
                testID="rdp-exit-fullscreen-btn"
              >
                <Ionicons name="contract-outline" size={15} color={colors.text} />
                <Text style={styles.exitFullscreenText}>Controls</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.emptyWrap} testID="rdp-empty-state">
            <View style={styles.emptyHero}>
              <Ionicons name="desktop-outline" size={38} color={colors.primary} />
              <Text style={styles.emptyTitle}>Built-In Remote Desktop</Text>
              <Text style={styles.emptySubtitle}>
                Connect directly to Linux GNOME Remote Desktop, xrdp, or Windows RDP over your Tailnet — works in both Userspace and System VPN mode.
              </Text>
              <Pressable
                style={styles.primaryCta}
                onPress={() => rdp.openConnectModal(null)}
                testID="rdp-empty-connect-btn"
              >
                <Ionicons name="add-circle-outline" size={17} color={colors.bg} />
                <Text style={styles.primaryCtaText}>New Remote Desktop</Text>
              </Pressable>
            </View>

            {rdp.profiles.length > 0 ? (
              <View style={styles.quickProfilesCard}>
                <Text style={styles.cardHeading}>Saved Desktops</Text>
                {rdp.profiles.map((prof) => (
                  <View key={prof.id} style={styles.quickProfileRow}>
                    <Pressable
                      style={styles.quickProfileTap}
                      onPress={() => handleQuickProfile(prof)}
                      testID={`rdp-quick-profile-${prof.id}`}
                    >
                      <Ionicons name="desktop-outline" size={16} color={colors.primary} />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.quickProfileName}>{prof.name}</Text>
                        <Text style={styles.quickProfileMeta}>
                          {prof.username}@{prof.host}:{prof.port} · {prof.width}×{prof.height}
                        </Text>
                      </View>
                    </Pressable>
                    <Pressable
                      style={styles.quickProfileIconBtn}
                      onPress={() => rdp.openConnectModal({ profile: prof })}
                      testID={`rdp-quick-edit-${prof.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${prof.name}`}
                      hitSlop={6}
                    >
                      <Ionicons name="create-outline" size={17} color={colors.textMuted} />
                    </Pressable>
                    <Pressable
                      style={styles.quickProfileIconBtn}
                      onPress={() => {
                        rdp.deleteProfile(prof.id).catch(() => {});
                      }}
                      testID={`rdp-quick-delete-${prof.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Delete ${prof.name}`}
                      hitSlop={6}
                    >
                      <Ionicons name="trash-outline" size={17} color={colors.danger} />
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.setupCard}>
              <Text style={styles.cardHeading}>Linux GNOME Setup</Text>
              <Text style={styles.setupText}>
                1. On your Linux desktop, open Settings → System → Remote Desktop.{'\n'}
                2. Turn on Desktop Sharing (or Remote Login) — GNOME 46+ uses RDP on port 3389 natively.{'\n'}
                3. Tap "Desktop" on a node card in the Nodes tab and enter the displayed username &amp; password.
              </Text>
            </View>
          </ScrollView>
        )}

        {/* Clipboard Quick-Send Bar */}
        {activeTab && !fullscreen && clipBarOpen ? (
          <View style={styles.clipBar}>
            <TextInput
              style={styles.clipInput}
              value={clipText}
              onChangeText={setClipText}
              placeholder="Paste text to send to remote clipboard..."
              placeholderTextColor={colors.textDim}
              testID="rdp-clipboard-input"
            />
            <Pressable
              style={styles.clipSendBtn}
              onPress={handleSendClipboard}
              testID="rdp-clipboard-send-btn"
            >
              <Text style={styles.clipSendText}>Send</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Bottom Control Toolbar */}
        {activeTab && !fullscreen ? (
          <View style={styles.toolbar}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.toolbarRow}
            >
              <Pressable
                style={styles.toolBtn}
                onPress={() =>
                  rdp.setInputMode(rdp.inputMode === 'trackpad' ? 'touch' : 'trackpad')
                }
                testID="rdp-mode-toggle-btn"
              >
                <Ionicons
                  name={rdp.inputMode === 'trackpad' ? 'move-outline' : 'hand-left-outline'}
                  size={14}
                  color={colors.primary}
                />
                <Text style={styles.toolBtnText}>
                  {rdp.inputMode === 'trackpad' ? 'Trackpad' : 'Touch'}
                </Text>
              </Pressable>

              <Pressable
                style={styles.toolBtn}
                onPress={() => setKeyboardToken((t) => t + 1)}
                testID="rdp-keyboard-btn"
              >
                <Ionicons name="keypad-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>Keys</Text>
              </Pressable>

              <Pressable
                style={styles.toolBtn}
                onPress={() => rdp.toggleOrientation()}
                testID="rdp-rotate-btn"
              >
                <Ionicons name="phone-landscape-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>
                  {rdp.orientation === 'landscape' ? 'Portrait' : 'Rotate'}
                </Text>
              </Pressable>

              <Pressable
                style={styles.toolBtn}
                onPress={() => setResetZoomToken((t) => t + 1)}
                testID="rdp-fit-btn"
              >
                <Ionicons name="scan-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>Fit</Text>
              </Pressable>

              <Pressable
                style={styles.toolBtn}
                onPress={handleResizeToOrientation}
                testID="rdp-resize-btn"
              >
                <Ionicons name="resize-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>Resize</Text>
              </Pressable>

              <Pressable
                style={[styles.toolBtn, clipBarOpen && styles.toolBtnActive]}
                onPress={() => setClipBarOpen((v) => !v)}
                testID="rdp-clip-btn"
              >
                <Ionicons name="clipboard-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>Clip ↑</Text>
              </Pressable>

              <Pressable
                style={styles.toolBtn}
                onPress={() => {
                  setResetZoomToken((t) => t + 1);
                  rdp.enterFullscreen();
                }}
                testID="rdp-fullscreen-btn"
              >
                <Ionicons name="expand-outline" size={14} color={colors.text} />
                <Text style={styles.toolBtnText}>Full</Text>
              </Pressable>
            </ScrollView>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.keysRow}
            >
              <Pressable
                style={[styles.keyChip, stickyCtrl && styles.keyChipActive]}
                onPress={() => setStickyCtrl((v) => !v)}
                testID="rdp-key-ctrl"
              >
                <Text style={[styles.keyText, stickyCtrl && styles.keyTextActive]}>Ctrl</Text>
              </Pressable>
              <Pressable
                style={[styles.keyChip, stickyAlt && styles.keyChipActive]}
                onPress={() => setStickyAlt((v) => !v)}
                testID="rdp-key-alt"
              >
                <Text style={[styles.keyText, stickyAlt && styles.keyTextActive]}>Alt</Text>
              </Pressable>
              <Pressable
                style={[styles.keyChip, stickyShift && styles.keyChipActive]}
                onPress={() => setStickyShift((v) => !v)}
                testID="rdp-key-shift"
              >
                <Text style={[styles.keyText, stickyShift && styles.keyTextActive]}>Shift</Text>
              </Pressable>
              <Pressable
                style={[styles.keyChip, stickySuper && styles.keyChipActive]}
                onPress={handleTapSuper}
                onLongPress={() => setStickySuper((v) => !v)}
                testID="rdp-key-super"
              >
                <Text style={[styles.keyText, stickySuper && styles.keyTextActive]}>Super</Text>
              </Pressable>

              {(['esc', 'tab', 'enter', 'backspace', 'up', 'down', 'left', 'right'] as const).map(
                (key) => {
                  const labelMap: Record<string, string> = {
                    esc: 'Esc',
                    tab: 'Tab',
                    enter: 'Enter',
                    backspace: 'Bksp',
                    up: '↑',
                    down: '↓',
                    left: '←',
                    right: '→',
                  };
                  return (
                    <Pressable
                      key={key}
                      style={styles.keyChip}
                      onPress={() => handleQuickKey(key)}
                      testID={`rdp-key-${key}`}
                    >
                      <Text style={styles.keyText}>{labelMap[key]}</Text>
                    </Pressable>
                  );
                },
              )}

              <Pressable
                style={styles.keyChip}
                onPress={() => rdp.sendKeyCombo(['ctrl', 'c'])}
              >
                <Text style={styles.keyText}>Ctrl+C</Text>
              </Pressable>
              <Pressable
                style={styles.keyChip}
                onPress={() => rdp.sendKeyCombo(['ctrl', 'v'])}
              >
                <Text style={styles.keyText}>Ctrl+V</Text>
              </Pressable>
              <Pressable
                style={styles.keyChip}
                onPress={() => rdp.sendKeyCombo(['ctrl', 'alt', 't'])}
                testID="rdp-combo-gnome-terminal"
              >
                <Text style={styles.keyText}>Ctrl+Alt+T</Text>
              </Pressable>
              <Pressable
                style={styles.keyChip}
                onPress={() => rdp.sendKeyCombo(['alt', 'f4'])}
              >
                <Text style={styles.keyText}>Alt+F4</Text>
              </Pressable>
              <Pressable
                style={styles.keyChip}
                onPress={() => rdp.sendKeyCombo(['ctrl', 'alt', 'delete'])}
              >
                <Text style={styles.keyText}>Ctrl+Alt+Del</Text>
              </Pressable>
            </ScrollView>
          </View>
        ) : null}
      </View>

      <RdpConnectModal
        visible={rdp.connectModalOpen}
        prefill={rdp.connectModalPrefill}
        profiles={rdp.profiles}
        defaultUsername={settings.defaultUsername}
        onClose={rdp.closeConnectModal}
        onConnect={async (cfg, title) => {
          await rdp.openSession(cfg, title);
        }}
        onSaveProfile={(prof, pw) => rdp.saveProfile(prof, pw)}
        onDeleteProfile={(id) => rdp.deleteProfile(id)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  tabScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexGrow: 1,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingLeft: 9,
    paddingRight: 6,
    paddingVertical: 5,
    maxWidth: 165,
  },
  tabPillActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  tabPillTap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  tabText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    fontFamily: monoFont,
    flexShrink: 1,
  },
  tabTextActive: {
    color: colors.primary,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  newBtnText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.danger,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
  },
  retryBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  retryBtnText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: '700',
  },
  warnBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.warningBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.warning,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  warnTitle: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '700',
  },
  warnText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  trustBtn: {
    backgroundColor: colors.warning,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 6,
  },
  trustBtnText: {
    color: colors.bg,
    fontSize: 11,
    fontWeight: '700',
  },
  toastBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primaryBg,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderBottomWidth: 1,
    borderBottomColor: colors.primaryDark,
  },
  toastText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '600',
  },
  canvasWrap: {
    flex: 1,
    backgroundColor: '#000000',
    position: 'relative',
  },
  canvas: {
    flex: 1,
  },
  connectingOverlay: {
    position: 'absolute',
    top: '38%',
    left: 24,
    right: 24,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 16,
    alignItems: 'center',
    gap: 4,
  },
  connectingTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  connectingSub: {
    color: colors.textMuted,
    fontSize: 12,
  },
  exitFullscreenPill: {
    position: 'absolute',
    top: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  exitFullscreenText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: '700',
  },
  emptyWrap: {
    padding: 16,
    gap: 14,
  },
  emptyHero: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 20,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  emptySubtitle: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  primaryCta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 9,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginTop: 4,
  },
  primaryCtaText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  quickProfilesCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
    gap: 10,
  },
  cardHeading: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  quickProfileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 8,
  },
  quickProfileTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  quickProfileIconBtn: {
    padding: 6,
    borderRadius: 7,
  },
  quickProfileName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  quickProfileMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  setupCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
    gap: 8,
  },
  setupText: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 19,
  },
  clipBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.surfaceElevated,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  clipInput: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 7,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12,
  },
  clipSendBtn: {
    backgroundColor: colors.primary,
    borderRadius: 7,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  clipSendText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  toolbar: {
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingVertical: 6,
    gap: 6,
  },
  toolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  toolBtnActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  toolBtnText: {
    color: colors.text,
    fontSize: 11,
    fontWeight: '600',
  },
  keysRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
  },
  keyChip: {
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  keyChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  keyText: {
    color: colors.text,
    fontSize: 11,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  keyTextActive: {
    color: colors.primary,
  },
});
