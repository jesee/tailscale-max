import { useSyncExternalStore } from 'react';
import {
  getAppPreferencesJson,
  saveAppPreferencesJson,
  type NetworkingMode,
  type NotificationPermissionState,
  type SshAuthMode,
  type TailscalePeer,
} from '../services/tsmaxCore';
import {
  findMatchingPeerForHost,
  getPeerIdentityKeys,
  normalizeHostKey,
} from '../utils/nodeUsername';
import {
  extractPeerPhysicalEndpoints,
  getPeerEndpointCacheKeys,
  stripEndpointPort,
} from '../utils/peerEndpoints';

export interface SettingsState {
  networkingMode: NetworkingMode;
  fontSize: number;
  defaultKeepaliveSec: number;
  defaultAutoReconnect: boolean;
  defaultUsername: string;
  notificationPermission: NotificationPermissionState | 'unknown';
  customControlUrls: string[];
  nodeUsernames: Record<string, string>;
  nodePreferredHosts: Record<string, string>;
  nodeCachedEndpoints: Record<string, string[]>;
  usernameHistory: string[];
}

const MAX_USERNAME_HISTORY = 12;

const initialState: SettingsState = {
  networkingMode: 'userspace',
  fontSize: 10,
  defaultKeepaliveSec: 15,
  defaultAutoReconnect: true,
  defaultUsername: 'root',
  notificationPermission: 'unknown',
  customControlUrls: [],
  nodeUsernames: {},
  nodePreferredHosts: {},
  nodeCachedEndpoints: {},
  usernameHistory: [],
};

let state: SettingsState = { ...initialState };
const listeners = new Set<() => void>();
let peersResolver: () => TailscalePeer[] = () => [];
let cachedEndpointsRestoredListener: (() => void) | null = null;
const dirtyPreferenceKeys = new Set<string>();
let persistInFlight = false;
let pendingSnapshot: string | null = null;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<SettingsState>) {
  state = { ...state, ...patch };
  emit();
}

function normalizeControlUrlPreset(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function sanitizeNodeUsernames(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && typeof v === 'string') {
      const key = k.trim();
      const val = v.trim();
      if (key && val) {
        out[key] = val;
      }
    }
  }
  return out;
}

function sanitizeUsernameHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const val = item.trim();
      if (val && !out.includes(val)) {
        out.push(val);
        if (out.length >= MAX_USERNAME_HISTORY) {
          break;
        }
      }
    }
  }
  return out;
}

function sanitizeNodeCachedEndpoints(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = typeof k === 'string' ? k.trim() : '';
    if (!key || !Array.isArray(v)) {
      continue;
    }
    const cleanIps: string[] = [];
    for (const item of v) {
      if (typeof item !== 'string') {
        continue;
      }
      const host = stripEndpointPort(item);
      if (host && !cleanIps.includes(host)) {
        cleanIps.push(host);
        if (cleanIps.length >= 8) {
          break;
        }
      }
    }
    if (cleanIps.length > 0) {
      out[key] = cleanIps;
    }
  }
  return out;
}

function sameStringArray(a: string[] | undefined, b: string[]): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function pushUsernameHistory(existing: string[], username: string): string[] {
  const clean = username.trim();
  if (!clean) {
    return existing;
  }
  return [clean, ...existing.filter((u) => u !== clean)].slice(0, MAX_USERNAME_HISTORY);
}

function flushPersistSnapshot(snapshot: string): void {
  if (persistInFlight) {
    pendingSnapshot = snapshot;
    return;
  }
  persistInFlight = true;
  void saveAppPreferencesJson(snapshot)
    .catch(() => {})
    .finally(() => {
      persistInFlight = false;
      const queued = pendingSnapshot;
      if (queued !== null) {
        pendingSnapshot = null;
        flushPersistSnapshot(queued);
      }
    });
}

function persistCurrentPreferences(dirtyKey?: string): void {
  if (dirtyKey) {
    dirtyPreferenceKeys.add(dirtyKey);
  }
  flushPersistSnapshot(settingsActions.getSettingsSnapshotJson());
}

export const settingsActions = {
  setPeersResolver(resolver: () => TailscalePeer[]) {
    peersResolver = resolver;
  },
  setOnCachedEndpointsRestored(listener: (() => void) | null) {
    cachedEndpointsRestoredListener = listener;
  },
  cachePeerEndpoints(peers: TailscalePeer[]) {
    if (!Array.isArray(peers) || peers.length === 0) {
      return;
    }
    let nextMap: Record<string, string[]> | null = null;
    for (const peer of peers) {
      const physical = extractPeerPhysicalEndpoints(peer, 8);
      if (physical.length === 0) {
        continue;
      }
      const hosts = physical.map((ep) => ep.host);
      for (const key of getPeerEndpointCacheKeys(peer)) {
        const current = (nextMap ?? state.nodeCachedEndpoints)[key];
        if (!sameStringArray(current, hosts)) {
          if (!nextMap) {
            nextMap = { ...state.nodeCachedEndpoints };
          }
          nextMap[key] = hosts;
        }
      }
    }
    if (!nextMap) {
      return;
    }
    update({ nodeCachedEndpoints: nextMap });
    persistCurrentPreferences('nodeCachedEndpoints');
  },
  setNetworkingMode(networkingMode: NetworkingMode) {
    update({ networkingMode });
  },
  setFontSize(fontSize: number) {
    if (!Number.isFinite(fontSize)) {
      return;
    }
    const clamped = Math.max(10, Math.min(24, Math.round(fontSize)));
    update({ fontSize: clamped });
    persistCurrentPreferences('fontSize');
  },
  setDefaultKeepaliveSec(sec: number) {
    if (!Number.isFinite(sec)) {
      return;
    }
    const normalized = sec <= 0 ? 0 : Math.max(5, Math.round(sec));
    update({ defaultKeepaliveSec: normalized });
    persistCurrentPreferences('defaultKeepaliveSec');
  },
  setDefaultAutoReconnect(defaultAutoReconnect: boolean) {
    update({ defaultAutoReconnect });
    persistCurrentPreferences('defaultAutoReconnect');
  },
  setDefaultUsername(defaultUsername: string) {
    update({ defaultUsername });
  },
  commitDefaultUsername() {
    update({ defaultUsername: state.defaultUsername.trim() || 'root' });
    persistCurrentPreferences('defaultUsername');
  },
  setNotificationPermission(notificationPermission: SettingsState['notificationPermission']) {
    update({ notificationPermission });
  },
  setNodeUsernameForPeer(peer: TailscalePeer, username: string) {
    const cleanUser = username.trim();
    const keys = getPeerIdentityKeys(peer);
    if (keys.length === 0) {
      return;
    }
    const nextMap = { ...state.nodeUsernames };
    if (!cleanUser) {
      for (const k of keys) {
        delete nextMap[k];
      }
      update({ nodeUsernames: nextMap });
    } else {
      for (const k of keys) {
        nextMap[k] = cleanUser;
      }
      update({
        nodeUsernames: nextMap,
        usernameHistory: pushUsernameHistory(state.usernameHistory, cleanUser),
      });
    }
    persistCurrentPreferences('nodeUsernames');
  },
  recordSuccessfulLogin(
    host: string,
    username: string,
    explicitPeers?: TailscalePeer[],
    authMode?: SshAuthMode,
  ) {
    const cleanHost = host.trim();
    const normHost = normalizeHostKey(cleanHost);
    const cleanUser = username.trim();
    const peers = explicitPeers ?? peersResolver();
    const matchedPeer = normHost ? findMatchingPeerForHost(normHost, peers) : undefined;

    let nextUserMap = state.nodeUsernames;
    let nextHistory = state.usernameHistory;
    if (cleanUser) {
      nextUserMap = { ...state.nodeUsernames };
      if (normHost) {
        nextUserMap[`host:${normHost}`] = cleanUser;
      }
      if (matchedPeer) {
        for (const k of getPeerIdentityKeys(matchedPeer)) {
          nextUserMap[k] = cleanUser;
        }
      }
      nextHistory = pushUsernameHistory(state.usernameHistory, cleanUser);
    }

    let nextPreferredHosts = state.nodePreferredHosts;
    if (matchedPeer && cleanHost && authMode && authMode !== 'tailscale') {
      nextPreferredHosts = {
        ...state.nodePreferredHosts,
        [`peer:${matchedPeer.id}`]: cleanHost,
      };
    }

    if (!cleanUser && nextPreferredHosts === state.nodePreferredHosts) {
      return;
    }

    update({
      nodeUsernames: nextUserMap,
      nodePreferredHosts: nextPreferredHosts,
      usernameHistory: nextHistory,
    });
    persistCurrentPreferences(
      nextPreferredHosts !== state.nodePreferredHosts ? 'nodePreferredHosts' : 'nodeUsernames',
    );
  },
  recordUsernameUsed(username: string) {
    const cleanUser = username.trim();
    if (!cleanUser) {
      return;
    }
    update({
      usernameHistory: pushUsernameHistory(state.usernameHistory, cleanUser),
    });
    persistCurrentPreferences('usernameHistory');
  },
  addCustomControlUrl(rawUrl: string) {
    const normalized = normalizeControlUrlPreset(rawUrl);
    if (!normalized || state.customControlUrls.includes(normalized)) {
      return;
    }
    update({ customControlUrls: [...state.customControlUrls, normalized] });
    persistCurrentPreferences('customControlUrls');
  },
  removeCustomControlUrl(rawUrl: string) {
    const normalized = normalizeControlUrlPreset(rawUrl);
    update({
      customControlUrls: state.customControlUrls.filter((u) => u !== normalized),
    });
    persistCurrentPreferences('customControlUrls');
  },
  mergeCustomControlUrls(urls: string[]) {
    if (!Array.isArray(urls) || urls.length === 0) {
      return;
    }
    const merged = new Set(state.customControlUrls);
    let changed = false;
    for (const raw of urls) {
      if (typeof raw !== 'string') {
        continue;
      }
      const normalized = normalizeControlUrlPreset(raw);
      if (normalized && !merged.has(normalized)) {
        merged.add(normalized);
        changed = true;
      }
    }
    if (changed) {
      update({ customControlUrls: Array.from(merged) });
    }
  },
  async loadPreferences(): Promise<void> {
    try {
      const hadDirtyBeforeLoad = dirtyPreferenceKeys.size > 0;
      const json = await getAppPreferencesJson();
      if (json && json.trim() && json.trim() !== '{}') {
        settingsActions.applyRestoredSettings(json, { respectDirtyKeys: true });
      }
      if (hadDirtyBeforeLoad || dirtyPreferenceKeys.size > 0) {
        persistCurrentPreferences();
      }
    } catch {
      // Ignore on environments without native module
    }
  },
  getSettingsSnapshotJson(): string {
    return JSON.stringify({
      fontSize: state.fontSize,
      defaultKeepaliveSec: state.defaultKeepaliveSec,
      defaultAutoReconnect: state.defaultAutoReconnect,
      defaultUsername: state.defaultUsername.trim() || 'root',
      customControlUrls: state.customControlUrls,
      nodeUsernames: state.nodeUsernames,
      nodePreferredHosts: state.nodePreferredHosts,
      nodeCachedEndpoints: state.nodeCachedEndpoints,
      usernameHistory: state.usernameHistory,
    });
  },
  applyRestoredSettings(
    json?: string | null,
    options?: { respectDirtyKeys?: boolean },
  ): boolean {
    if (!json || !json.trim()) {
      return false;
    }
    const respectDirty = Boolean(options?.respectDirtyKeys);
    try {
      const parsed = JSON.parse(json) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      if (
        (!respectDirty || !dirtyPreferenceKeys.has('fontSize')) &&
        typeof parsed.fontSize === 'number' &&
        Number.isFinite(parsed.fontSize)
      ) {
        const clamped = Math.max(10, Math.min(24, Math.round(parsed.fontSize)));
        state = { ...state, fontSize: clamped };
      }
      if (
        (!respectDirty || !dirtyPreferenceKeys.has('defaultKeepaliveSec')) &&
        typeof parsed.defaultKeepaliveSec === 'number' &&
        Number.isFinite(parsed.defaultKeepaliveSec)
      ) {
        const normalized =
          parsed.defaultKeepaliveSec <= 0
            ? 0
            : Math.max(5, Math.round(parsed.defaultKeepaliveSec));
        state = { ...state, defaultKeepaliveSec: normalized };
      }
      if (
        (!respectDirty || !dirtyPreferenceKeys.has('defaultAutoReconnect')) &&
        typeof parsed.defaultAutoReconnect === 'boolean'
      ) {
        state = { ...state, defaultAutoReconnect: parsed.defaultAutoReconnect };
      }
      if (
        (!respectDirty || !dirtyPreferenceKeys.has('defaultUsername')) &&
        typeof parsed.defaultUsername === 'string' &&
        parsed.defaultUsername.trim()
      ) {
        state = { ...state, defaultUsername: parsed.defaultUsername.trim() };
      }
      if (
        (!respectDirty || !dirtyPreferenceKeys.has('customControlUrls')) &&
        Array.isArray(parsed.customControlUrls)
      ) {
        const urls = parsed.customControlUrls
          .filter((u): u is string => typeof u === 'string')
          .map(normalizeControlUrlPreset)
          .filter(Boolean);
        state = { ...state, customControlUrls: Array.from(new Set(urls)) };
      }
      if ('nodeUsernames' in parsed) {
        state = {
          ...state,
          nodeUsernames: {
            ...sanitizeNodeUsernames(parsed.nodeUsernames),
            ...state.nodeUsernames,
          },
        };
      }
      if ('nodePreferredHosts' in parsed) {
        state = {
          ...state,
          nodePreferredHosts: {
            ...sanitizeNodeUsernames(parsed.nodePreferredHosts),
            ...state.nodePreferredHosts,
          },
        };
      }
      let restoredCachedEndpoints = false;
      if ('nodeCachedEndpoints' in parsed) {
        const restored = sanitizeNodeCachedEndpoints(parsed.nodeCachedEndpoints);
        if (Object.keys(restored).length > 0) {
          state = {
            ...state,
            nodeCachedEndpoints: {
              ...restored,
              ...state.nodeCachedEndpoints,
            },
          };
          restoredCachedEndpoints = true;
        }
      }
      if ('usernameHistory' in parsed) {
        const restoredHistory = sanitizeUsernameHistory(parsed.usernameHistory);
        const merged = [...state.usernameHistory];
        for (const u of restoredHistory) {
          if (!merged.includes(u) && merged.length < MAX_USERNAME_HISTORY) {
            merged.push(u);
          }
        }
        state = { ...state, usernameHistory: merged };
      }
      emit();
      if (restoredCachedEndpoints) {
        cachedEndpointsRestoredListener?.();
      }
      return true;
    } catch {
      return false;
    }
  },
  reset() {
    dirtyPreferenceKeys.clear();
    persistInFlight = false;
    pendingSnapshot = null;
    state = {
      ...initialState,
      customControlUrls: [],
      nodeUsernames: {},
      nodePreferredHosts: {},
      nodeCachedEndpoints: {},
      usernameHistory: [],
    };
    emit();
  },
};

export function getSettingsState(): SettingsState {
  return state;
}

export function subscribeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSettingsStore(): SettingsState & typeof settingsActions {
  const snapshot = useSyncExternalStore(subscribeSettings, getSettingsState, getSettingsState);
  return { ...snapshot, ...settingsActions };
}
