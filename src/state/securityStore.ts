import { useSyncExternalStore } from 'react';
import {
  authenticateBiometric,
  getSecuritySettings,
  setSecuritySettings,
  type SecuritySettings,
} from '../services/tsmaxCore';

export interface SecurityStoreState {
  settings: SecuritySettings | null;
  locked: boolean;
  biometricPromptInFlight: boolean;
  unlocking: boolean;
  loading: boolean;
  lastError: string | null;
}

const initialState: SecurityStoreState = {
  settings: null,
  locked: false,
  biometricPromptInFlight: false,
  unlocking: false,
  loading: false,
  lastError: null,
};

let state: SecurityStoreState = { ...initialState };
let initialLockEvaluated = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<SecurityStoreState>) {
  state = { ...state, ...patch };
  emit();
}

export const securityActions = {
  async loadSettings(): Promise<SecuritySettings | null> {
    update({ loading: true, lastError: null });
    try {
      const settings = await getSecuritySettings();
      let nextLocked = state.locked;
      if (!initialLockEvaluated) {
        initialLockEvaluated = true;
        nextLocked = Boolean(settings.launchLockEnabled && settings.biometricAvailable);
      } else if (!settings.launchLockEnabled || !settings.biometricAvailable) {
        nextLocked = false;
      }
      update({
        settings,
        locked: nextLocked,
        loading: false,
      });
      return settings;
    } catch (err) {
      update({
        loading: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return state.settings;
    }
  },

  async updateSettings(
    launchLockEnabled: boolean,
    keyProtectEnabled: boolean,
  ): Promise<SecuritySettings | null> {
    update({ loading: true, lastError: null });
    try {
      const settings = await setSecuritySettings(launchLockEnabled, keyProtectEnabled);
      const nextLocked =
        !settings.launchLockEnabled || !settings.biometricAvailable ? false : state.locked;
      update({
        settings,
        locked: nextLocked,
        loading: false,
      });
      return settings;
    } catch (err) {
      update({
        loading: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  async unlockWithBiometric(reason = 'Unlock Tailscale Max'): Promise<boolean> {
    if (state.biometricPromptInFlight || state.unlocking) {
      return false;
    }
    update({
      unlocking: true,
      biometricPromptInFlight: true,
      lastError: null,
    });
    try {
      const res = await authenticateBiometric(reason);
      if (res.success || res.degraded) {
        update({ locked: false, lastError: null });
        return true;
      }
      update({
        lastError: res.errorMessage || 'Biometric authentication was cancelled or failed.',
      });
      return false;
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return false;
    } finally {
      update({
        unlocking: false,
        biometricPromptInFlight: false,
      });
    }
  },

  lockIfEnabled(): void {
    if (
      state.settings?.launchLockEnabled &&
      state.settings.biometricAvailable &&
      !state.biometricPromptInFlight
    ) {
      update({ locked: true, lastError: null });
    }
  },

  clearError(): void {
    update({ lastError: null });
  },

  reset(): void {
    initialLockEvaluated = false;
    state = { ...initialState };
    emit();
  },
};

export function getSecurityState(): SecurityStoreState {
  return state;
}

export function subscribeSecurity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSecurityStore(): SecurityStoreState & typeof securityActions {
  const snapshot = useSyncExternalStore(
    subscribeSecurity,
    getSecurityState,
    getSecurityState,
  );
  return { ...snapshot, ...securityActions };
}
