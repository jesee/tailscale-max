import { useSyncExternalStore } from 'react';
import {
  closeAllSshSessions,
  closeSsh,
  connectSsh,
  deleteConnectionProfile,
  deleteSshKey,
  exportSshPrivateKey as nativeExportSshPrivateKey,
  generateSshKey,
  importSshKey,
  listConnectionProfiles,
  listSshKeys,
  pasteTerminalText,
  saveConnectionProfile,
  sendTerminalKey,
  setTerminalModifiers,
  trustHostKey,
  type SshAuthPromptEvent,
  type SshConnectConfig,
  type SshConnectionProfile,
  type SshHostKeyEvent,
  type SshKeyMeta,
  type SshSessionTab,
  type SshStateChangedEvent,
} from '../services/tsmaxCore';
import { settingsActions } from './settingsStore';

export interface ConnectModalPrefill {
  host?: string;
  port?: number;
  username?: string;
  authMode?: SshConnectConfig['authMode'];
  keyId?: string;
  profile?: SshConnectionProfile | null;
}

export interface SessionLaunchConfig {
  profileId?: string;
  keyId?: string;
  acceptUnknownHost: boolean;
  keepaliveIntervalSec?: number;
  autoReconnect?: boolean;
}

export interface TerminalStoreState {
  tabs: SshSessionTab[];
  activeSessionId: string | null;
  ctrlActive: boolean;
  altActive: boolean;
  sshKeys: SshKeyMeta[];
  profiles: SshConnectionProfile[];
  hostKeyEvents: Record<string, SshHostKeyEvent>;
  lastError: string | null;
  connectModalOpen: boolean;
  connectModalPrefill: ConnectModalPrefill | null;
  keyManagerOpen: boolean;
}

const initialState: TerminalStoreState = {
  tabs: [],
  activeSessionId: null,
  ctrlActive: false,
  altActive: false,
  sshKeys: [],
  profiles: [],
  hostKeyEvents: {},
  lastError: null,
  connectModalOpen: false,
  connectModalPrefill: null,
  keyManagerOpen: false,
};

let state: TerminalStoreState = { ...initialState };
const listeners = new Set<() => void>();

// Buffers for native Go events that arrive before connectSsh() resolves across the RN bridge,
// in-flight close guard to prevent duplicate closeSsh() calls on rapid double-tap,
// tombstones for closed sessions so delayed native events do not leak into pending*Events,
// and non-secret launch metadata preserved per sessionId for reconnect.
const MAX_CLOSED_SESSION_IDS = 500;
const pendingStateEvents = new Map<string, SshStateChangedEvent>();
const pendingAuthEvents = new Map<string, SshAuthPromptEvent>();
const pendingHostKeyEvents = new Map<string, SshHostKeyEvent>();
const closingSessionIds = new Set<string>();
const closedSessionIds = new Set<string>();
const launchConfigs = new Map<string, SessionLaunchConfig>();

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

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<TerminalStoreState>) {
  state = { ...state, ...patch };
  emit();
}

function applyStateEventToTab(tab: SshSessionTab, event: SshStateChangedEvent): SshSessionTab {
  return {
    ...tab,
    state: event.state,
    detail: event.detail,
    checkAuthUrl: event.state === 'awaiting_check' ? tab.checkAuthUrl : null,
  };
}

function applyAuthEventToTab(tab: SshSessionTab, event: SshAuthPromptEvent): SshSessionTab {
  return {
    ...tab,
    state: event.authUrl ? ('awaiting_check' as const) : tab.state,
    detail: event.banner || tab.detail,
    checkAuthUrl: event.authUrl ?? tab.checkAuthUrl,
  };
}

export const terminalActions = {
  async loadKeysAndProfiles(): Promise<void> {
    try {
      const [sshKeys, profiles] = await Promise.all([
        listSshKeys(),
        listConnectionProfiles(),
      ]);
      update({ sshKeys, profiles });
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async openSession(config: SshConnectConfig, title?: string): Promise<string> {
    update({ lastError: null });
    if (config.sessionId) {
      closedSessionIds.delete(config.sessionId);
      pendingStateEvents.delete(config.sessionId);
      pendingAuthEvents.delete(config.sessionId);
      pendingHostKeyEvents.delete(config.sessionId);
    }
    let sessionId: string;
    try {
      sessionId = await connectSsh(config);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }

    closedSessionIds.delete(sessionId);
    launchConfigs.set(sessionId, {
      profileId: config.profileId,
      keyId: config.keyId,
      acceptUnknownHost: config.acceptUnknownHost ?? true,
      keepaliveIntervalSec: config.keepaliveIntervalSec,
      autoReconnect: config.autoReconnect,
    });

    const tabTitle = title?.trim() || `${config.username}@${config.host}`;
    let newTab: SshSessionTab = {
      sessionId,
      title: tabTitle,
      host: config.host,
      port: config.port,
      username: config.username,
      authMode: config.authMode,
      state: 'connecting',
      detail: null,
      checkAuthUrl: null,
      lastHostKeyFingerprint: null,
    };

    const bufferedAuth = pendingAuthEvents.get(sessionId);
    if (bufferedAuth) {
      pendingAuthEvents.delete(sessionId);
      newTab = applyAuthEventToTab(newTab, bufferedAuth);
    }

    const bufferedState = pendingStateEvents.get(sessionId);
    if (bufferedState) {
      pendingStateEvents.delete(sessionId);
      newTab = applyStateEventToTab(newTab, bufferedState);
      if (bufferedState.state === 'connected') {
        settingsActions.recordSuccessfulLogin(
          newTab.host,
          newTab.username,
          undefined,
          newTab.authMode,
        );
      }
    }

    let nextHostKeyEvents = state.hostKeyEvents;
    const bufferedHostKey = pendingHostKeyEvents.get(sessionId);
    if (bufferedHostKey) {
      pendingHostKeyEvents.delete(sessionId);
      newTab = { ...newTab, lastHostKeyFingerprint: bufferedHostKey.fingerprint };
      nextHostKeyEvents = {
        ...nextHostKeyEvents,
        [sessionId]: bufferedHostKey,
      };
    }

    const existingIdx = state.tabs.findIndex((t) => t.sessionId === sessionId);
    const nextTabs =
      existingIdx >= 0
        ? state.tabs.map((t, idx) => (idx === existingIdx ? newTab : t))
        : [...state.tabs, newTab];

    update({
      tabs: nextTabs,
      activeSessionId: sessionId,
      hostKeyEvents: nextHostKeyEvents,
    });
    return sessionId;
  },

  getSessionLaunchConfig(sessionId: string): SessionLaunchConfig | undefined {
    return launchConfigs.get(sessionId);
  },

  switchTab(sessionId: string): void {
    if (state.tabs.some((t) => t.sessionId === sessionId)) {
      update({ activeSessionId: sessionId });
    }
  },

  async closeTab(sessionId: string): Promise<void> {
    if (closingSessionIds.has(sessionId)) {
      return;
    }
    const idx = state.tabs.findIndex((t) => t.sessionId === sessionId);
    if (idx === -1) {
      return;
    }

    closingSessionIds.add(sessionId);
    markSessionClosed(sessionId);
    pendingStateEvents.delete(sessionId);
    pendingAuthEvents.delete(sessionId);
    pendingHostKeyEvents.delete(sessionId);
    try {
      try {
        await closeSsh(sessionId);
      } catch {
        // Session may already be disconnected on native side
      }
      pendingStateEvents.delete(sessionId);
      pendingAuthEvents.delete(sessionId);
      pendingHostKeyEvents.delete(sessionId);
      launchConfigs.delete(sessionId);

      const currentIdx = state.tabs.findIndex((t) => t.sessionId === sessionId);
      const nextTabs = state.tabs.filter((t) => t.sessionId !== sessionId);
      let nextActive = state.activeSessionId;
      if (state.activeSessionId === sessionId) {
        if (nextTabs.length === 0) {
          nextActive = null;
        } else {
          const fallbackIdx = Math.min(currentIdx >= 0 ? currentIdx : 0, nextTabs.length - 1);
          nextActive = nextTabs[fallbackIdx].sessionId;
        }
      }
      const nextHostKeys = { ...state.hostKeyEvents };
      delete nextHostKeys[sessionId];
      update({
        tabs: nextTabs,
        activeSessionId: nextActive,
        hostKeyEvents: nextHostKeys,
      });
    } finally {
      closingSessionIds.delete(sessionId);
    }
  },

  hasActiveSessions(): boolean {
    return state.tabs.some((t) => t.state !== 'disconnected' && t.state !== 'error');
  },

  async closeAllSessions(): Promise<void> {
    const tabIds = state.tabs.map((t) => t.sessionId);
    for (const sid of tabIds) {
      closingSessionIds.add(sid);
      markSessionClosed(sid);
    }
    try {
      await closeAllSshSessions();
      pendingStateEvents.clear();
      pendingAuthEvents.clear();
      pendingHostKeyEvents.clear();
      launchConfigs.clear();
      update({
        tabs: [],
        activeSessionId: null,
        hostKeyEvents: {},
        ctrlActive: false,
        altActive: false,
      });
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      for (const sid of tabIds) {
        closingSessionIds.delete(sid);
      }
    }
  },

  handleStateChanged(event: SshStateChangedEvent): void {
    if (closingSessionIds.has(event.sessionId)) {
      return;
    }
    const exists = state.tabs.some((t) => t.sessionId === event.sessionId);
    if (!exists) {
      if (closedSessionIds.has(event.sessionId)) {
        return;
      }
      pendingStateEvents.set(event.sessionId, event);
      return;
    }
    const nextTabs = state.tabs.map((tab) =>
      tab.sessionId === event.sessionId ? applyStateEventToTab(tab, event) : tab,
    );
    update({ tabs: nextTabs });
    if (event.state === 'connected') {
      const connectedTab = nextTabs.find((t) => t.sessionId === event.sessionId);
      if (connectedTab) {
        settingsActions.recordSuccessfulLogin(
          connectedTab.host,
          connectedTab.username,
          undefined,
          connectedTab.authMode,
        );
      }
    }
  },

  handleAuthPrompt(event: SshAuthPromptEvent): void {
    if (closingSessionIds.has(event.sessionId)) {
      return;
    }
    const exists = state.tabs.some((t) => t.sessionId === event.sessionId);
    if (!exists) {
      if (closedSessionIds.has(event.sessionId)) {
        return;
      }
      pendingAuthEvents.set(event.sessionId, event);
      return;
    }
    const nextTabs = state.tabs.map((tab) =>
      tab.sessionId === event.sessionId ? applyAuthEventToTab(tab, event) : tab,
    );
    update({ tabs: nextTabs });
  },

  handleHostKeyEvent(event: SshHostKeyEvent): void {
    if (closingSessionIds.has(event.sessionId)) {
      return;
    }
    const exists = state.tabs.some((t) => t.sessionId === event.sessionId);
    if (!exists) {
      if (closedSessionIds.has(event.sessionId)) {
        return;
      }
      pendingHostKeyEvents.set(event.sessionId, event);
      return;
    }
    const nextTabs = state.tabs.map((tab) =>
      tab.sessionId === event.sessionId
        ? { ...tab, lastHostKeyFingerprint: event.fingerprint }
        : tab,
    );
    update({
      tabs: nextTabs,
      hostKeyEvents: {
        ...state.hostKeyEvents,
        [event.sessionId]: event,
      },
    });
  },

  async trustActiveHostKey(sessionId: string): Promise<void> {
    const evt = state.hostKeyEvents[sessionId];
    if (!evt) {
      return;
    }
    try {
      await trustHostKey(evt.hostPort, evt.fingerprint);
      const nextHostKeys = { ...state.hostKeyEvents };
      delete nextHostKeys[sessionId];
      const nextTabs = state.tabs.map((tab) => {
        if (tab.sessionId !== sessionId) {
          return tab;
        }
        const wasMismatchError =
          tab.state === 'error' &&
          (tab.detail?.includes('ERR_HOST_KEY_MISMATCH') || evt.status === 'mismatch');
        return wasMismatchError
          ? {
              ...tab,
              state: 'disconnected' as const,
              detail: 'Host key trusted. Tap Reconnect to retry.',
            }
          : tab;
      });
      update({ tabs: nextTabs, hostKeyEvents: nextHostKeys, lastError: null });
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  toggleCtrl(): void {
    const nextCtrl = !state.ctrlActive;
    update({ ctrlActive: nextCtrl });
    if (state.activeSessionId) {
      setTerminalModifiers(state.activeSessionId, nextCtrl, state.altActive).catch(() => {});
    }
  },

  toggleAlt(): void {
    const nextAlt = !state.altActive;
    update({ altActive: nextAlt });
    if (state.activeSessionId) {
      setTerminalModifiers(state.activeSessionId, state.ctrlActive, nextAlt).catch(() => {});
    }
  },

  consumeModifiers(): void {
    if (state.ctrlActive || state.altActive) {
      update({ ctrlActive: false, altActive: false });
    }
  },

  async sendKey(key: string): Promise<void> {
    const sessionId = state.activeSessionId;
    if (!sessionId) {
      return;
    }
    const ctrl = state.ctrlActive;
    const alt = state.altActive;
    if (ctrl || alt) {
      update({ ctrlActive: false, altActive: false });
    }
    try {
      await sendTerminalKey(sessionId, key, ctrl, alt);
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async pasteText(text: string): Promise<void> {
    if (!state.activeSessionId || !text) {
      return;
    }
    try {
      await pasteTerminalText(state.activeSessionId, text);
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async generateKey(
    algorithm: 'ed25519' | 'rsa4096',
    name: string,
    passphrase?: string,
  ): Promise<SshKeyMeta> {
    const meta = await generateSshKey(algorithm, name, passphrase);
    update({ sshKeys: [...state.sshKeys, meta] });
    return meta;
  },

  async importKey(
    privateKeyPem: string,
    passphrase: string,
    name: string,
  ): Promise<SshKeyMeta> {
    const meta = await importSshKey(privateKeyPem, passphrase, name);
    update({ sshKeys: [...state.sshKeys, meta] });
    return meta;
  },

  async deleteKey(keyId: string): Promise<void> {
    await deleteSshKey(keyId);
    update({ sshKeys: state.sshKeys.filter((k) => k.id !== keyId) });
  },

  async exportPrivateKey(keyId: string): Promise<string> {
    update({ lastError: null });
    try {
      return await nativeExportSshPrivateKey(keyId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
  },

  exportSshPrivateKey(keyId: string): Promise<string> {
    return terminalActions.exportPrivateKey(keyId);
  },

  async saveProfile(
    profile: SshConnectionProfile,
    password?: string,
  ): Promise<SshConnectionProfile[]> {
    const updated = await saveConnectionProfile(profile, password);
    settingsActions.recordSuccessfulLogin(
      profile.host,
      profile.username,
      undefined,
      profile.authMode,
    );
    update({ profiles: updated });
    return updated;
  },

  async deleteProfile(profileId: string): Promise<SshConnectionProfile[]> {
    const updated = await deleteConnectionProfile(profileId);
    update({ profiles: updated });
    return updated;
  },

  openConnectModal(prefill?: ConnectModalPrefill | null): void {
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

  openKeyManager(): void {
    update({ keyManagerOpen: true });
  },

  closeKeyManager(): void {
    update({ keyManagerOpen: false });
  },

  clearError(): void {
    update({ lastError: null });
  },

  reset(): void {
    pendingStateEvents.clear();
    pendingAuthEvents.clear();
    pendingHostKeyEvents.clear();
    closingSessionIds.clear();
    closedSessionIds.clear();
    launchConfigs.clear();
    state = { ...initialState };
    emit();
  },
};

export function getTerminalState(): TerminalStoreState {
  return state;
}

export function subscribeTerminal(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTerminalStore(): TerminalStoreState & typeof terminalActions {
  const snapshot = useSyncExternalStore(subscribeTerminal, getTerminalState, getTerminalState);
  return { ...snapshot, ...terminalActions };
}
