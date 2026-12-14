import { useSyncExternalStore } from 'react';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import {
  addProfile as nativeAddProfile,
  addTailnetProfile as nativeAddTailnetProfile,
  deleteTailnetProfile as nativeDeleteTailnetProfile,
  getNetworkingMode,
  getTailscaleStatus,
  initCore,
  loginWithAuthKey as nativeLoginWithAuthKey,
  logoutTailscale,
  requestNotificationPermission,
  requestVpnPermission,
  setExitNode as nativeSetExitNode,
  setNetworkingMode as nativeSetNetworkingMode,
  startInteractiveLogin,
  startTailscale,
  stopTailscale,
  switchProfile as nativeSwitchProfile,
  type NetworkingMode,
  type TailscaleStatus,
} from '../services/tsmaxCore';
import { portForwardActions } from './portForwardStore';
import { getSettingsState, settingsActions } from './settingsStore';
import { sftpActions } from './sftpStore';
import { taildropActions } from './taildropStore';
import { terminalActions } from './terminalStore';

export const DEFAULT_CONTROL_URL = 'https://controlplane.tailscale.com';

export interface ControlUrlValidationResult {
  valid: boolean;
  normalized: string;
  error: string | null;
}

export function validateControlUrl(rawUrl: string): ControlUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true, normalized: '', error: null };
  }
  if (/\s/.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      error: 'Control URL must not contain spaces or whitespace.',
    };
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      normalized: '',
      error: 'Control URL must start with http:// or https://.',
    };
  }
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname
    ) {
      return {
        valid: false,
        normalized: '',
        error: 'Control URL must include a valid host name.',
      };
    }
  } catch {
    return {
      valid: false,
      normalized: '',
      error: 'Control URL format is invalid.',
    };
  }
  return {
    valid: true,
    normalized: trimmed.replace(/\/+$/, ''),
    error: null,
  };
}

export const EMPTY_TAILSCALE_STATUS: TailscaleStatus = {
  backendState: 'Stopped',
  networkingMode: 'userspace',
  vpnActive: false,
  tailnetConnected: false,
  authUrl: null,
  selfNode: null,
  tailnetName: null,
  currentAccount: null,
  controlUrl: null,
  customControlUrls: [],
  exitNodeId: null,
  peers: [],
  profiles: [],
  error: null,
};

export interface TailscaleStoreState {
  status: TailscaleStatus;
  coreReady: boolean;
  busy: boolean;
  actionError: string | null;
  notificationDeniedBanner: boolean;
  customControlUrls: string[];
}

const initialState: TailscaleStoreState = {
  status: EMPTY_TAILSCALE_STATUS,
  coreReady: false,
  busy: false,
  actionError: null,
  notificationDeniedBanner: false,
  customControlUrls: [],
};

let state: TailscaleStoreState = { ...initialState };
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<TailscaleStoreState>) {
  state = { ...state, ...patch };
  emit();
}

export function isAllowedExternalUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!isAllowedExternalUrl(trimmed)) {
    throw new Error(
      'Blocked unsafe external URL scheme. Only http:// and https:// URLs are allowed.',
    );
  }
  try {
    await WebBrowser.openBrowserAsync(trimmed);
  } catch {
    await Linking.openURL(trimmed);
  }
}

function collectCustomControlUrls(
  existing: string[],
  status?: TailscaleStatus,
  extra?: string | null,
  extraList?: string[],
): string[] {
  const merged = new Set<string>();
  const addIfCustom = (raw?: string | null) => {
    if (!raw) {
      return;
    }
    const validation = validateControlUrl(raw);
    if (
      validation.valid &&
      validation.normalized &&
      validation.normalized.toLowerCase() !== DEFAULT_CONTROL_URL
    ) {
      merged.add(validation.normalized);
    }
  };
  for (const url of existing) {
    addIfCustom(url);
  }
  for (const url of getSettingsState().customControlUrls) {
    addIfCustom(url);
  }
  if (extraList) {
    for (const url of extraList) {
      addIfCustom(url);
    }
  }
  addIfCustom(extra);
  if (status) {
    addIfCustom(status.controlUrl);
    for (const url of status.customControlUrls ?? []) {
      addIfCustom(url);
    }
    for (const p of status.profiles ?? []) {
      addIfCustom(p.controlUrl);
    }
  }
  return Array.from(merged);
}

export interface TailscaleActions {
  init(): Promise<void>;
  refreshStatus(): Promise<TailscaleStatus | null>;
  applyStatusUpdate(next: TailscaleStatus): void;
  switchNetworkingMode(mode: NetworkingMode): Promise<void>;
  toggleTailscale(): Promise<void>;
  startLogin(controlUrl?: string): Promise<string | null>;
  openAuthUrl(url: string): Promise<void>;
  hasActiveSessions(): boolean;
  teardownActiveSessions(): Promise<void>;
  switchProfile(profileId: string): Promise<void>;
  switchProfileWithCleanup(
    profileId: string,
    tearDownActiveSessions?: boolean,
  ): Promise<boolean>;
  addProfile(): Promise<void>;
  addProfile(
    controlUrl: string | null | undefined,
    authKey?: string | null,
  ): Promise<string | null>;
  addTailnetProfile(
    controlUrl?: string | null,
    authKey?: string | null,
  ): Promise<string | null>;
  loginWithAuthKey(controlUrl: string | null, authKey: string): Promise<boolean>;
  deleteProfile(profileId: string, tearDownActiveSessions?: boolean): Promise<boolean>;
  addCustomControlUrl(rawUrl: string): boolean;
  mergeCustomControlUrls(urls: string[]): void;
  logout(): Promise<void>;
  toggleExitNode(nodeId: string | null): Promise<void>;
  dismissNotificationBanner(): void;
  clearError(): void;
  reset(): void;
}

export const tailscaleActions: TailscaleActions = {
  async init(): Promise<void> {
    if (state.busy) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      await initCore();
      let mode: NetworkingMode = 'userspace';
      try {
        mode = await getNetworkingMode();
      } catch {
        mode = 'userspace';
      }
      settingsActions.setNetworkingMode(mode);
      update({
        coreReady: true,
        actionError: null,
        status: { ...state.status, networkingMode: mode },
      });
      await tailscaleActions.refreshStatus();
    } catch (err) {
      update({
        coreReady: false,
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  async refreshStatus(): Promise<TailscaleStatus | null> {
    try {
      const next = await getTailscaleStatus();
      const mode: NetworkingMode = next.networkingMode ?? 'userspace';
      const normalized: TailscaleStatus = {
        ...next,
        networkingMode: mode,
        tailnetConnected: next.tailnetConnected ?? next.backendState === 'Running',
      };
      settingsActions.setNetworkingMode(mode);
      const nextUrls = collectCustomControlUrls(state.customControlUrls, normalized);
      settingsActions.mergeCustomControlUrls(nextUrls);
      update({ status: normalized, customControlUrls: nextUrls, actionError: null });
      return normalized;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  applyStatusUpdate(next: TailscaleStatus): void {
    const mode: NetworkingMode = next.networkingMode ?? state.status.networkingMode ?? 'userspace';
    const normalized: TailscaleStatus = {
      ...next,
      networkingMode: mode,
      tailnetConnected: next.tailnetConnected ?? next.backendState === 'Running',
    };
    settingsActions.setNetworkingMode(mode);
    const nextUrls = collectCustomControlUrls(state.customControlUrls, normalized);
    settingsActions.mergeCustomControlUrls(nextUrls);
    update({ status: normalized, customControlUrls: nextUrls });
  },

  async switchNetworkingMode(mode: NetworkingMode): Promise<void> {
    if (state.busy || state.status.networkingMode === mode) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      const next = await nativeSetNetworkingMode(mode);
      const normalized: TailscaleStatus = {
        ...next,
        networkingMode: next.networkingMode ?? mode,
        tailnetConnected: next.tailnetConnected ?? next.backendState === 'Running',
      };
      settingsActions.setNetworkingMode(normalized.networkingMode);
      update({ status: normalized });
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  async toggleTailscale(): Promise<void> {
    if (state.busy) {
      return;
    }
    const isRunning =
      state.status.tailnetConnected ||
      state.status.vpnActive ||
      state.status.backendState === 'Running' ||
      state.status.backendState === 'Starting';

    update({ busy: true, actionError: null });
    try {
      if (isRunning) {
        await stopTailscale();
      } else {
        const permStatus = await requestNotificationPermission();
        settingsActions.setNotificationPermission(permStatus);
        if (permStatus === 'denied') {
          update({ notificationDeniedBanner: true });
        } else {
          update({ notificationDeniedBanner: false });
        }

        // Only request Android VpnService.prepare consent when in 'vpn' mode.
        // Default 'userspace' mode coexists with Clash/v2ray without touching VpnService.
        if (state.status.networkingMode === 'vpn') {
          const vpnGranted = await requestVpnPermission();
          if (!vpnGranted) {
            update({
              actionError:
                'Android VPN permission was declined. Allow VPN access or switch to Userspace (Coexist) mode.',
            });
            return;
          }
        }
        await startTailscale();
      }
      await tailscaleActions.refreshStatus();
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  async startLogin(controlUrl?: string): Promise<string | null> {
    const validation = validateControlUrl(controlUrl ?? '');
    if (!validation.valid) {
      update({ actionError: validation.error });
      return null;
    }
    if (state.busy) {
      return null;
    }
    update({ busy: true, actionError: null });
    try {
      const url = await startInteractiveLogin(validation.normalized || undefined);
      if (validation.normalized) {
        const nextUrls = collectCustomControlUrls(
          state.customControlUrls,
          undefined,
          validation.normalized,
        );
        settingsActions.mergeCustomControlUrls(nextUrls);
        update({ customControlUrls: nextUrls });
      }
      const targetUrl = url || state.status.authUrl;
      if (targetUrl) {
        await openExternalUrl(targetUrl);
      }
      await tailscaleActions.refreshStatus();
      return targetUrl ?? null;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      update({ busy: false });
    }
  },

  async openAuthUrl(url: string): Promise<void> {
    try {
      await openExternalUrl(url);
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  hasActiveSessions(): boolean {
    return (
      terminalActions.hasActiveSessions() ||
      sftpActions.hasActiveSessions() ||
      portForwardActions.hasActiveTunnels() ||
      taildropActions.hasActiveTransfers()
    );
  },

  async teardownActiveSessions(): Promise<void> {
    await Promise.allSettled([
      terminalActions.closeAllSessions(),
      sftpActions.disconnectAll(),
      portForwardActions.stopAll(),
      taildropActions.cancelAllSends(),
    ]);
    taildropActions.resetTargets();
  },

  async switchProfile(profileId: string): Promise<void> {
    if (state.busy) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      await nativeSwitchProfile(profileId);
      taildropActions.resetTargets();
      await tailscaleActions.refreshStatus();
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  async switchProfileWithCleanup(
    profileId: string,
    tearDownActiveSessions = true,
  ): Promise<boolean> {
    if (state.busy) {
      return false;
    }
    update({ busy: true, actionError: null });
    try {
      if (tearDownActiveSessions) {
        await tailscaleActions.teardownActiveSessions();
      } else {
        taildropActions.resetTargets();
      }
      await nativeSwitchProfile(profileId);
      await tailscaleActions.refreshStatus();
      return true;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      update({ busy: false });
    }
  },

  async addProfile(
    controlUrl?: string | null,
    authKey?: string | null,
  ): Promise<any> {
    const hasArgs = controlUrl !== undefined || authKey !== undefined;
    if (!hasArgs) {
      if (state.busy) {
        return;
      }
      update({ busy: true, actionError: null });
      try {
        await nativeAddProfile();
        taildropActions.resetTargets();
        const next = await tailscaleActions.refreshStatus();
        if (next?.authUrl) {
          await openExternalUrl(next.authUrl);
        }
      } catch (err) {
        update({
          actionError: err instanceof Error ? err.message : String(err),
        });
      } finally {
        update({ busy: false });
      }
      return;
    }

    return tailscaleActions.addTailnetProfile(controlUrl, authKey);
  },

  async addTailnetProfile(
    controlUrl?: string | null,
    authKey?: string | null,
  ): Promise<string | null> {
    const validation = validateControlUrl(controlUrl ?? '');
    if (!validation.valid) {
      update({ actionError: validation.error });
      return null;
    }
    if (state.busy) {
      return null;
    }
    update({ busy: true, actionError: null });
    try {
      const trimmedAuthKey = authKey?.trim() || null;
      const authUrl = await nativeAddTailnetProfile(
        validation.normalized || null,
        trimmedAuthKey,
      );
      if (validation.normalized) {
        const nextUrls = collectCustomControlUrls(
          state.customControlUrls,
          undefined,
          validation.normalized,
        );
        settingsActions.mergeCustomControlUrls(nextUrls);
        update({ customControlUrls: nextUrls });
      }
      taildropActions.resetTargets();
      if (authUrl) {
        await openExternalUrl(authUrl);
      }
      await tailscaleActions.refreshStatus();
      return authUrl ?? null;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      update({ busy: false });
    }
  },

  async loginWithAuthKey(controlUrl: string | null, authKey: string): Promise<boolean> {
    const validation = validateControlUrl(controlUrl ?? '');
    if (!validation.valid) {
      update({ actionError: validation.error });
      return false;
    }
    const trimmedKey = authKey.trim();
    if (!trimmedKey) {
      update({ actionError: 'AuthKey / PreAuthKey is required.' });
      return false;
    }
    if (state.busy) {
      return false;
    }
    update({ busy: true, actionError: null });
    try {
      await nativeLoginWithAuthKey(validation.normalized || null, trimmedKey);
      if (validation.normalized) {
        const nextUrls = collectCustomControlUrls(
          state.customControlUrls,
          undefined,
          validation.normalized,
        );
        settingsActions.mergeCustomControlUrls(nextUrls);
        update({ customControlUrls: nextUrls });
      }
      await tailscaleActions.refreshStatus();
      return true;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      update({ busy: false });
    }
  },

  async deleteProfile(
    profileId: string,
    tearDownActiveSessions = true,
  ): Promise<boolean> {
    if (state.busy) {
      return false;
    }
    update({ busy: true, actionError: null });
    try {
      const isCurrent = Boolean(
        state.status.profiles.find((p) => p.id === profileId)?.current,
      );
      if (isCurrent && tearDownActiveSessions) {
        await tailscaleActions.teardownActiveSessions();
      }
      await nativeDeleteTailnetProfile(profileId);
      if (isCurrent) {
        taildropActions.resetTargets();
      }
      await tailscaleActions.refreshStatus();
      return true;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      update({ busy: false });
    }
  },

  addCustomControlUrl(rawUrl: string): boolean {
    const validation = validateControlUrl(rawUrl);
    if (!validation.valid || !validation.normalized) {
      if (validation.error) {
        update({ actionError: validation.error });
      }
      return false;
    }
    const nextUrls = collectCustomControlUrls(
      state.customControlUrls,
      undefined,
      validation.normalized,
    );
    settingsActions.mergeCustomControlUrls(nextUrls);
    update({ customControlUrls: nextUrls, actionError: null });
    return true;
  },

  mergeCustomControlUrls(urls: string[]): void {
    const nextUrls = collectCustomControlUrls(
      state.customControlUrls,
      undefined,
      null,
      urls,
    );
    settingsActions.mergeCustomControlUrls(nextUrls);
    update({ customControlUrls: nextUrls });
  },

  async logout(): Promise<void> {
    if (state.busy) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      await logoutTailscale();
      taildropActions.resetTargets();
      await tailscaleActions.refreshStatus();
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  async toggleExitNode(nodeId: string | null): Promise<void> {
    if (state.busy) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      const nextId = nodeId && state.status.exitNodeId === nodeId ? null : nodeId;
      await nativeSetExitNode(nextId);
      await tailscaleActions.refreshStatus();
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
    } finally {
      update({ busy: false });
    }
  },

  dismissNotificationBanner(): void {
    update({ notificationDeniedBanner: false });
  },

  clearError(): void {
    update({ actionError: null });
  },

  reset(): void {
    state = { ...initialState, customControlUrls: [] };
    emit();
  },
};

export function getTailscaleState(): TailscaleStoreState {
  return state;
}

export function subscribeTailscale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTailscaleStore(): TailscaleStoreState & typeof tailscaleActions {
  const snapshot = useSyncExternalStore(subscribeTailscale, getTailscaleState, getTailscaleState);
  return { ...snapshot, ...tailscaleActions };
}
