import { useSyncExternalStore } from 'react';
import {
  copyToClipboard,
  deleteRdpProfile,
  listRdpProfiles,
  rdpConnect,
  rdpDisconnect,
  rdpDisconnectAll,
  rdpResize,
  rdpSendKeyScancode,
  rdpSendUnicodeText,
  rdpSetClipboard,
  rdpTrustCert,
  saveRdpProfile,
  setScreenOrientation,
  type RdpCertEvent,
  type RdpClipboardEvent,
  type RdpConnectConfig,
  type RdpConnectionProfile,
  type RdpInputMode,
  type RdpSessionTab,
  type RdpStateChangedEvent,
  type ScreenOrientationMode,
} from '../services/tsmaxCore';

export interface RdpConnectModalPrefill {
  host?: string;
  port?: number;
  username?: string;
  domain?: string;
  width?: number;
  height?: number;
  profile?: RdpConnectionProfile | null;
}

export interface RdpLaunchConfig {
  profileId?: string;
  password?: string;
  scaleFactor?: number;
  standardSecurityFallback?: boolean;
  legacyTlsFallback?: boolean;
}

export interface RdpStoreState {
  tabs: RdpSessionTab[];
  activeSessionId: string | null;
  profiles: RdpConnectionProfile[];
  certEvents: Record<string, RdpCertEvent>;
  inputMode: RdpInputMode;
  orientation: ScreenOrientationMode;
  fullscreen: boolean;
  lastError: string | null;
  connectModalOpen: boolean;
  connectModalPrefill: RdpConnectModalPrefill | null;
  lastClipboardNotice: string | null;
}

const initialState: RdpStoreState = {
  tabs: [],
  activeSessionId: null,
  profiles: [],
  certEvents: {},
  inputMode: 'trackpad',
  orientation: 'portrait',
  fullscreen: false,
  lastError: null,
  connectModalOpen: false,
  connectModalPrefill: null,
  lastClipboardNotice: null,
};

let state: RdpStoreState = { ...initialState };
const listeners = new Set<() => void>();

const MAX_CLOSED_SESSION_IDS = 200;
const pendingStateEvents = new Map<string, RdpStateChangedEvent>();
const pendingCertEvents = new Map<string, RdpCertEvent>();
const closingSessionIds = new Set<string>();
const closedSessionIds = new Set<string>();
const launchConfigs = new Map<string, RdpLaunchConfig>();

// PC/XT Set 1 scancodes matching Kotlin RdpKeyMap.
export const RDP_SCANCODES: Record<string, { code: number; extended: boolean }> = {
  esc: { code: 0x01, extended: false },
  backspace: { code: 0x0e, extended: false },
  tab: { code: 0x0f, extended: false },
  enter: { code: 0x1c, extended: false },
  ctrl: { code: 0x1d, extended: false },
  shift: { code: 0x2a, extended: false },
  alt: { code: 0x38, extended: false },
  space: { code: 0x39, extended: false },
  super: { code: 0x5b, extended: true },
  up: { code: 0x48, extended: true },
  down: { code: 0x50, extended: true },
  left: { code: 0x4b, extended: true },
  right: { code: 0x4d, extended: true },
  home: { code: 0x47, extended: true },
  end: { code: 0x4f, extended: true },
  pageup: { code: 0x49, extended: true },
  pagedown: { code: 0x51, extended: true },
  delete: { code: 0x53, extended: true },
  f4: { code: 0x3e, extended: false },
  a: { code: 0x1e, extended: false },
  c: { code: 0x2e, extended: false },
  t: { code: 0x14, extended: false },
  v: { code: 0x2f, extended: false },
  w: { code: 0x11, extended: false },
  x: { code: 0x2d, extended: false },
  z: { code: 0x2c, extended: false },
};

function markSessionClosed(sessionId: string): void {
  closedSessionIds.delete(sessionId);
  closedSessionIds.add(sessionId);
  if (closedSessionIds.size > MAX_CLOSED_SESSION_IDS) {
    const oldest = closedSessionIds.values().next().value;
    if (oldest !== undefined) {
      closedSessionIds.delete(oldest);
    }
  }
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<RdpStoreState>): void {
  state = { ...state, ...patch };
  emit();
}

export const rdpActions = {
  async loadProfiles(): Promise<void> {
    try {
      const profiles = await listRdpProfiles();
      update({ profiles: Array.isArray(profiles) ? profiles : [] });
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  async saveProfile(
    profile: RdpConnectionProfile,
    password?: string,
  ): Promise<RdpConnectionProfile[]> {
    const profiles = await saveRdpProfile(profile, password);
    update({ profiles: Array.isArray(profiles) ? profiles : [] });
    return profiles;
  },

  async deleteProfile(profileId: string): Promise<RdpConnectionProfile[]> {
    update({ lastError: null });
    try {
      const profiles = await deleteRdpProfile(profileId);
      update({ profiles: Array.isArray(profiles) ? profiles : [] });
      return profiles;
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  openConnectModal(prefill?: RdpConnectModalPrefill | null): void {
    update({
      connectModalOpen: true,
      connectModalPrefill: prefill ?? null,
    });
  },

  closeConnectModal(): void {
    update({
      connectModalOpen: false,
      connectModalPrefill: null,
    });
  },

  async openSession(config: RdpConnectConfig, title?: string): Promise<string> {
    update({ lastError: null });
    if (config.sessionId) {
      closedSessionIds.delete(config.sessionId);
      pendingStateEvents.delete(config.sessionId);
      pendingCertEvents.delete(config.sessionId);
    }
    try {
      const sessionId = await rdpConnect(config);
      closedSessionIds.delete(sessionId);

      launchConfigs.set(sessionId, {
        profileId: config.profileId,
        password: config.password,
        scaleFactor: config.scaleFactor,
        standardSecurityFallback: config.standardSecurityFallback,
        legacyTlsFallback: config.legacyTlsFallback,
      });

      const pendingState = pendingStateEvents.get(sessionId);
      const pendingCert = pendingCertEvents.get(sessionId);
      pendingStateEvents.delete(sessionId);
      pendingCertEvents.delete(sessionId);

      let tab: RdpSessionTab = {
        sessionId,
        title: title?.trim() || `${config.host}:${config.port || 3389}`,
        host: config.host,
        port: config.port || 3389,
        username: config.username,
        domain: config.domain,
        width: config.width || 1280,
        height: config.height || 720,
        state: pendingState?.state ?? 'connecting',
        detail: pendingState?.detail ?? null,
        certFingerprint: pendingCert?.fingerprint ?? null,
      };

      const exists = state.tabs.some((t) => t.sessionId === sessionId);
      const tabs = exists
        ? state.tabs.map((t) => (t.sessionId === sessionId ? tab : t))
        : [...state.tabs, tab];

      const certEvents = pendingCert
        ? { ...state.certEvents, [sessionId]: pendingCert }
        : state.certEvents;

      update({
        tabs,
        activeSessionId: sessionId,
        certEvents,
      });
      return sessionId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
  },

  async closeSession(sessionId: string): Promise<void> {
    if (closingSessionIds.has(sessionId)) {
      return;
    }
    closingSessionIds.add(sessionId);
    markSessionClosed(sessionId);
    pendingStateEvents.delete(sessionId);
    pendingCertEvents.delete(sessionId);
    launchConfigs.delete(sessionId);

    const remaining = state.tabs.filter((t) => t.sessionId !== sessionId);
    const nextActive =
      state.activeSessionId === sessionId
        ? remaining[remaining.length - 1]?.sessionId ?? null
        : state.activeSessionId;
    const nextCertEvents = { ...state.certEvents };
    delete nextCertEvents[sessionId];

    const shouldExitFullscreen = remaining.length === 0 && state.fullscreen;
    update({
      tabs: remaining,
      activeSessionId: nextActive,
      certEvents: nextCertEvents,
      ...(shouldExitFullscreen ? { fullscreen: false, orientation: 'portrait' as const } : {}),
    });
    if (shouldExitFullscreen) {
      setScreenOrientation('portrait').catch(() => {});
    }

    try {
      await rdpDisconnect(sessionId);
    } catch {
      // Session may already be closed on Go side.
    } finally {
      closingSessionIds.delete(sessionId);
    }
  },

  async closeAllSessions(): Promise<void> {
    for (const tab of state.tabs) {
      markSessionClosed(tab.sessionId);
      launchConfigs.delete(tab.sessionId);
    }
    pendingStateEvents.clear();
    pendingCertEvents.clear();
    const shouldRestore = state.fullscreen || state.orientation !== 'portrait';
    update({
      tabs: [],
      activeSessionId: null,
      certEvents: {},
      fullscreen: false,
      orientation: 'portrait',
    });
    if (shouldRestore) {
      setScreenOrientation('portrait').catch(() => {});
    }
    try {
      await rdpDisconnectAll();
    } catch {
      // Best effort teardown.
    }
  },

  setActiveSession(sessionId: string): void {
    if (state.tabs.some((t) => t.sessionId === sessionId)) {
      update({ activeSessionId: sessionId });
    }
  },

  setInputMode(inputMode: RdpInputMode): void {
    update({ inputMode });
  },

  async setOrientation(orientation: ScreenOrientationMode): Promise<void> {
    update({ orientation });
    try {
      await setScreenOrientation(orientation);
    } catch {
      // Ignore orientation failures on unsupported platforms/tests.
    }
  },

  async enterFullscreen(): Promise<void> {
    update({ fullscreen: true, orientation: 'landscape' });
    try {
      await setScreenOrientation('landscape');
    } catch {
      // Ignore orientation failures on unsupported platforms/tests.
    }
  },

  async exitFullscreen(): Promise<void> {
    if (!state.fullscreen && state.orientation === 'portrait') {
      return;
    }
    update({ fullscreen: false, orientation: 'portrait' });
    try {
      await setScreenOrientation('portrait');
    } catch {
      // Ignore orientation failures on unsupported platforms/tests.
    }
  },

  async toggleOrientation(): Promise<ScreenOrientationMode> {
    const next: ScreenOrientationMode =
      state.orientation === 'landscape' ? 'portrait' : 'landscape';
    await rdpActions.setOrientation(next);
    return next;
  },

  async restorePortraitOrientation(): Promise<void> {
    if (!state.fullscreen && state.orientation === 'portrait') {
      return;
    }
    update({ fullscreen: false, orientation: 'portrait' });
    try {
      await setScreenOrientation('portrait');
    } catch {
      // Ignore orientation failures on unsupported platforms/tests.
    }
  },

  updateTabResolution(sessionId: string, width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    const idx = state.tabs.findIndex((t) => t.sessionId === sessionId);
    if (idx < 0) return;
    const current = state.tabs[idx];
    if (current.width === width && current.height === height) return;
    const tabs = state.tabs.map((t) =>
      t.sessionId === sessionId ? { ...t, width, height } : t,
    );
    update({ tabs });
  },

  async resizeActiveSession(width: number, height: number): Promise<void> {
    const sid = state.activeSessionId;
    if (!sid) return;
    const evenW = Math.max(200, Math.min(4096, Math.round(width) & ~1));
    const clampedH = Math.max(200, Math.min(4096, Math.round(height)));
    await rdpResize(sid, evenW, clampedH);
  },

  async sendSpecialKey(keyName: string): Promise<void> {
    const sid = state.activeSessionId;
    const sc = RDP_SCANCODES[keyName.trim().toLowerCase()];
    if (!sid || !sc) return;
    await rdpSendKeyScancode(sid, sc.code, true, sc.extended);
    await rdpSendKeyScancode(sid, sc.code, false, sc.extended);
  },

  async sendKeyCombo(keys: string[]): Promise<void> {
    const sid = state.activeSessionId;
    if (!sid || keys.length === 0) return;
    const resolved = keys
      .map((k) => RDP_SCANCODES[k.trim().toLowerCase()])
      .filter((v): v is { code: number; extended: boolean } => Boolean(v));
    if (resolved.length === 0) return;
    for (const sc of resolved) {
      await rdpSendKeyScancode(sid, sc.code, true, sc.extended);
    }
    for (let i = resolved.length - 1; i >= 0; i--) {
      const sc = resolved[i];
      await rdpSendKeyScancode(sid, sc.code, false, sc.extended);
    }
  },

  async sendText(text: string): Promise<void> {
    const sid = state.activeSessionId;
    if (!sid || !text) return;
    await rdpSendUnicodeText(sid, text);
  },

  async syncLocalClipboardToRemote(text: string): Promise<void> {
    const sid = state.activeSessionId;
    if (!sid) return;
    await rdpSetClipboard(sid, text);
    update({ lastClipboardNotice: 'Sent text to remote clipboard.' });
  },

  clearClipboardNotice(): void {
    update({ lastClipboardNotice: null });
  },

  getLaunchConfig(sessionId: string): RdpLaunchConfig | undefined {
    return launchConfigs.get(sessionId);
  },

  async trustCertAndReconnect(sessionId: string): Promise<void> {
    const tab = state.tabs.find((t) => t.sessionId === sessionId);
    const certEvt = state.certEvents[sessionId];
    if (!tab || !certEvt?.fingerprint) return;
    const hostPort = certEvt.hostPort || `${tab.host}:${tab.port || 3389}`;
    const launchCfg = launchConfigs.get(sessionId);

    await rdpTrustCert(hostPort, certEvt.fingerprint);
    await rdpActions.closeSession(sessionId);
    await rdpActions.openSession(
      {
        profileId: launchCfg?.profileId,
        host: tab.host,
        port: tab.port || 3389,
        username: tab.username,
        domain: tab.domain,
        password: launchCfg?.password,
        width: tab.width,
        height: tab.height,
        scaleFactor: launchCfg?.scaleFactor,
        acceptUnknownCert: true,
        standardSecurityFallback: launchCfg?.standardSecurityFallback ?? true,
        legacyTlsFallback: launchCfg?.legacyTlsFallback ?? false,
      },
      tab.title,
    );
  },

  handleStateChanged(event: RdpStateChangedEvent): void {
    if (closedSessionIds.has(event.sessionId)) {
      return;
    }
    const idx = state.tabs.findIndex((t) => t.sessionId === event.sessionId);
    if (idx < 0) {
      pendingStateEvents.set(event.sessionId, event);
      return;
    }
    const tabs = state.tabs.map((t) =>
      t.sessionId === event.sessionId
        ? { ...t, state: event.state, detail: event.detail }
        : t,
    );
    update({ tabs });
  },

  handleClipboard(event: RdpClipboardEvent): void {
    if (!event.text || closedSessionIds.has(event.sessionId)) {
      return;
    }
    if (state.activeSessionId === event.sessionId) {
      copyToClipboard(event.text).catch(() => {});
      update({ lastClipboardNotice: 'Copied from remote desktop.' });
    }
  },

  handleCertEvent(event: RdpCertEvent): void {
    if (closedSessionIds.has(event.sessionId)) {
      return;
    }
    const idx = state.tabs.findIndex((t) => t.sessionId === event.sessionId);
    if (idx < 0) {
      pendingCertEvents.set(event.sessionId, event);
      return;
    }
    const certEvents = { ...state.certEvents, [event.sessionId]: event };
    const tabs = state.tabs.map((t) =>
      t.sessionId === event.sessionId
        ? { ...t, certFingerprint: event.fingerprint }
        : t,
    );
    update({ tabs, certEvents });
  },

  clearError(): void {
    update({ lastError: null });
  },

  resetForTest(): void {
    pendingStateEvents.clear();
    pendingCertEvents.clear();
    closingSessionIds.clear();
    closedSessionIds.clear();
    launchConfigs.clear();
    state = { ...initialState };
    emit();
  },
};

export function getRdpState(): RdpStoreState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRdpStore() {
  const snapshot = useSyncExternalStore(subscribe, getRdpState, getRdpState);
  return {
    ...snapshot,
    ...rdpActions,
  };
}
