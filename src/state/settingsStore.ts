import { useSyncExternalStore } from 'react';
import type { NetworkingMode, NotificationPermissionState } from '../services/tsmaxCore';

export interface SettingsState {
  networkingMode: NetworkingMode;
  fontSize: number;
  defaultKeepaliveSec: number;
  defaultAutoReconnect: boolean;
  defaultUsername: string;
  notificationPermission: NotificationPermissionState | 'unknown';
  customControlUrls: string[];
}

const initialState: SettingsState = {
  networkingMode: 'userspace',
  fontSize: 14,
  defaultKeepaliveSec: 15,
  defaultAutoReconnect: true,
  defaultUsername: 'root',
  notificationPermission: 'unknown',
  customControlUrls: [],
};

let state: SettingsState = { ...initialState };
const listeners = new Set<() => void>();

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

export const settingsActions = {
  setNetworkingMode(networkingMode: NetworkingMode) {
    update({ networkingMode });
  },
  setFontSize(fontSize: number) {
    if (!Number.isFinite(fontSize)) {
      return;
    }
    const clamped = Math.max(10, Math.min(24, Math.round(fontSize)));
    update({ fontSize: clamped });
  },
  setDefaultKeepaliveSec(sec: number) {
    if (!Number.isFinite(sec)) {
      return;
    }
    const normalized = sec <= 0 ? 0 : Math.max(5, Math.round(sec));
    update({ defaultKeepaliveSec: normalized });
  },
  setDefaultAutoReconnect(defaultAutoReconnect: boolean) {
    update({ defaultAutoReconnect });
  },
  setDefaultUsername(defaultUsername: string) {
    update({ defaultUsername });
  },
  commitDefaultUsername() {
    update({ defaultUsername: state.defaultUsername.trim() || 'root' });
  },
  setNotificationPermission(notificationPermission: SettingsState['notificationPermission']) {
    update({ notificationPermission });
  },
  addCustomControlUrl(rawUrl: string) {
    const normalized = normalizeControlUrlPreset(rawUrl);
    if (!normalized || state.customControlUrls.includes(normalized)) {
      return;
    }
    update({ customControlUrls: [...state.customControlUrls, normalized] });
  },
  removeCustomControlUrl(rawUrl: string) {
    const normalized = normalizeControlUrlPreset(rawUrl);
    update({
      customControlUrls: state.customControlUrls.filter((u) => u !== normalized),
    });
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
  getSettingsSnapshotJson(): string {
    return JSON.stringify({
      fontSize: state.fontSize,
      defaultKeepaliveSec: state.defaultKeepaliveSec,
      defaultAutoReconnect: state.defaultAutoReconnect,
      defaultUsername: state.defaultUsername.trim() || 'root',
      customControlUrls: state.customControlUrls,
    });
  },
  applyRestoredSettings(json?: string | null): boolean {
    if (!json || !json.trim()) {
      return false;
    }
    try {
      const parsed = JSON.parse(json) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      if (typeof parsed.fontSize === 'number' && Number.isFinite(parsed.fontSize)) {
        const clamped = Math.max(10, Math.min(24, Math.round(parsed.fontSize)));
        state = { ...state, fontSize: clamped };
      }
      if (
        typeof parsed.defaultKeepaliveSec === 'number' &&
        Number.isFinite(parsed.defaultKeepaliveSec)
      ) {
        const normalized =
          parsed.defaultKeepaliveSec <= 0
            ? 0
            : Math.max(5, Math.round(parsed.defaultKeepaliveSec));
        state = { ...state, defaultKeepaliveSec: normalized };
      }
      if (typeof parsed.defaultAutoReconnect === 'boolean') {
        state = { ...state, defaultAutoReconnect: parsed.defaultAutoReconnect };
      }
      if (typeof parsed.defaultUsername === 'string' && parsed.defaultUsername.trim()) {
        state = { ...state, defaultUsername: parsed.defaultUsername.trim() };
      }
      if (Array.isArray(parsed.customControlUrls)) {
        const urls = parsed.customControlUrls
          .filter((u): u is string => typeof u === 'string')
          .map(normalizeControlUrlPreset)
          .filter(Boolean);
        state = { ...state, customControlUrls: Array.from(new Set(urls)) };
      }
      emit();
      return true;
    } catch {
      return false;
    }
  },
  reset() {
    state = { ...initialState, customControlUrls: [] };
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
