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
import { enrichPeersWithCachedEndpoints } from '../utils/peerEndpoints';

export const DEFAULT_CONTROL_URL = 'https://controlplane.tailscale.com';

export interface ControlUrlValidationResult {
  valid: boolean;
  normalized: string;
  error: string | null;
}

export interface ParsedHttpUrl {
  protocol: 'http:' | 'https:';
  hostname: string;
  port: string;
}

/**
 * Parses http:// and https:// URLs without relying on global.URL,
 * avoiding React Native / Hermes URL polyfill discrepancies where
 * `URL.hostname` or Unicode regexes can fail at runtime.
 */
function parseHttpUrlStrict(rawUrl: string): ParsedHttpUrl | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }

  const schemeMatch = /^(https?):\/\/(.+)$/i.exec(trimmed);
  if (!schemeMatch) {
    return null;
  }

  const protocol = `${schemeMatch[1].toLowerCase()}:` as 'http:' | 'https:';
  const rest = schemeMatch[2];
  const delimIdx = rest.search(/[/?#]/);
  const authority = delimIdx === -1 ? rest : rest.slice(0, delimIdx);

  if (!authority || authority.includes('\\')) {
    return null;
  }

  let hostPort = authority;
  const atIdx = authority.indexOf('@');
  if (atIdx !== -1) {
    if (authority.indexOf('@', atIdx + 1) !== -1) {
      return null;
    }
    hostPort = authority.slice(atIdx + 1);
  }

  if (!hostPort) {
    return null;
  }

  if (hostPort.startsWith('[')) {
    const closeIdx = hostPort.indexOf(']');
    if (closeIdx === -1) {
      return null;
    }
    const ipv6Inner = hostPort.slice(1, closeIdx);
    if (!ipv6Inner || !ipv6Inner.includes(':') || !/^[0-9a-fA-F:.%]+$/.test(ipv6Inner)) {
      return null;
    }
    const afterBracket = hostPort.slice(closeIdx + 1);
    let port = '';
    if (afterBracket) {
      const portMatch = /^:(\d{1,5})$/.exec(afterBracket);
      if (!portMatch) {
        return null;
      }
      const portNum = Number(portMatch[1]);
      if (portNum < 1 || portNum > 65535) {
        return null;
      }
      port = portMatch[1];
    }
    return {
      protocol,
      hostname: `[${ipv6Inner}]`,
      port,
    };
  }

  if (/[\[\]]/.test(hostPort)) {
    return null;
  }

  const colonIdx = hostPort.indexOf(':');
  let hostname = hostPort;
  let port = '';
  if (colonIdx !== -1) {
    if (hostPort.indexOf(':', colonIdx + 1) !== -1) {
      return null;
    }
    hostname = hostPort.slice(0, colonIdx);
    const rawPort = hostPort.slice(colonIdx + 1);
    if (!hostname || !/^\d{1,5}$/.test(rawPort)) {
      return null;
    }
    const portNum = Number(rawPort);
    if (portNum < 1 || portNum > 65535) {
      return null;
    }
    port = rawPort;
  }

  if (
    !hostname ||
    hostname === '.' ||
    hostname.startsWith('.') ||
    hostname.includes('..') ||
    /[\s\u0000-\u001f\u007f<>"{}|\\^`:@/?#[\];,=&+!$'*()%~]/.test(hostname)
  ) {
    return null;
  }

  return { protocol, hostname, port };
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
  if (!parseHttpUrlStrict(trimmed)) {
    return {
      valid: false,
      normalized: '',
      error: 'Control URL must include a valid host name.',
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
  cachedEndpointPeerIds: Record<string, boolean>;
  coreReady: boolean;
  busy: boolean;
  actionError: string | null;
  notificationDeniedBanner: boolean;
  customControlUrls: string[];
}

const initialState: TailscaleStoreState = {
  status: EMPTY_TAILSCALE_STATUS,
  cachedEndpointPeerIds: {},
  coreReady: false,
  busy: false,
  actionError: null,
  notificationDeniedBanner: false,
  customControlUrls: [],
};

let state: TailscaleStoreState = { ...initialState };
const listeners = new Set<() => void>();
settingsActions.setPeersResolver(() => state.status.peers);
settingsActions.setOnCachedEndpointsRestored(() => {
  tailscaleActions.reapplyCachedEndpoints();
});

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
  return parseHttpUrlStrict(url) !== null;
}

function normalizeTailscaleStatus(
  next: TailscaleStatus,
  fallbackMode: NetworkingMode,
): TailscaleStatus {
  const mode: NetworkingMode = next.networkingMode ?? fallbackMode;
  const authUrl =
    typeof next.authUrl === 'string' && isAllowedExternalUrl(next.authUrl)
      ? next.authUrl.trim()
      : null;
  const controlValidation =
    typeof next.controlUrl === 'string' && next.controlUrl !== 'null'
      ? validateControlUrl(next.controlUrl)
      : null;
  const controlUrl =
    controlValidation?.valid && controlValidation.normalized
      ? controlValidation.normalized
      : null;

  return {
    ...next,
    networkingMode: mode,
    tailnetConnected: next.tailnetConnected ?? next.backendState === 'Running',
    authUrl,
    controlUrl,
  };
}

function prepareStatusWithEndpointCache(
  next: TailscaleStatus,
  fallbackMode: NetworkingMode,
): { status: TailscaleStatus; cachedEndpointPeerIds: Record<string, boolean> } {
  const normalized = normalizeTailscaleStatus(next, fallbackMode);
  settingsActions.cachePeerEndpoints(normalized.peers);
  const { peers, cachedPeerIds } = enrichPeersWithCachedEndpoints(
    normalized.peers,
    getSettingsState().nodeCachedEndpoints,
  );
  return {
    status: {
      ...normalized,
      peers,
    },
    cachedEndpointPeerIds: cachedPeerIds,
  };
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
  reapplyCachedEndpoints(): void;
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
      const prepared = prepareStatusWithEndpointCache(next, 'userspace');
      settingsActions.setNetworkingMode(prepared.status.networkingMode);
      const nextUrls = collectCustomControlUrls(state.customControlUrls, prepared.status);
      settingsActions.mergeCustomControlUrls(nextUrls);
      update({
        status: prepared.status,
        cachedEndpointPeerIds: prepared.cachedEndpointPeerIds,
        customControlUrls: nextUrls,
        actionError: null,
      });
      return prepared.status;
    } catch (err) {
      update({
        actionError: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  applyStatusUpdate(next: TailscaleStatus): void {
    const prepared = prepareStatusWithEndpointCache(
      next,
      state.status.networkingMode ?? 'userspace',
    );
    settingsActions.setNetworkingMode(prepared.status.networkingMode);
    const nextUrls = collectCustomControlUrls(state.customControlUrls, prepared.status);
    settingsActions.mergeCustomControlUrls(nextUrls);
    update({
      status: prepared.status,
      cachedEndpointPeerIds: prepared.cachedEndpointPeerIds,
      customControlUrls: nextUrls,
    });
  },

  async switchNetworkingMode(mode: NetworkingMode): Promise<void> {
    if (state.busy || state.status.networkingMode === mode) {
      return;
    }
    update({ busy: true, actionError: null });
    try {
      const next = await nativeSetNetworkingMode(mode);
      const prepared = prepareStatusWithEndpointCache(next, mode);
      settingsActions.setNetworkingMode(prepared.status.networkingMode);
      update({
        status: prepared.status,
        cachedEndpointPeerIds: prepared.cachedEndpointPeerIds,
      });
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
      const permStatus = await requestNotificationPermission();
      settingsActions.setNotificationPermission(permStatus);
      update({ notificationDeniedBanner: permStatus === 'denied' });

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

  reapplyCachedEndpoints(): void {
    if (state.status.peers.length === 0) {
      return;
    }
    const { peers, cachedPeerIds } = enrichPeersWithCachedEndpoints(
      state.status.peers,
      getSettingsState().nodeCachedEndpoints,
    );
    const hasNewCached = Object.keys(cachedPeerIds).some(
      (id) => !state.cachedEndpointPeerIds[id],
    );
    if (!hasNewCached) {
      return;
    }
    update({
      status: {
        ...state.status,
        peers,
      },
      cachedEndpointPeerIds: {
        ...state.cachedEndpointPeerIds,
        ...cachedPeerIds,
      },
    });
  },

  dismissNotificationBanner(): void {
    update({ notificationDeniedBanner: false });
  },

  clearError(): void {
    update({ actionError: null });
  },

  reset(): void {
    state = { ...initialState, cachedEndpointPeerIds: {}, customControlUrls: [] };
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
