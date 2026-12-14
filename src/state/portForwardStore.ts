import { useSyncExternalStore } from 'react';
import {
  deletePortForwardRule,
  listActivePortForwards,
  listPortForwardRules,
  savePortForwardRule,
  startPortForward,
  stopAllPortForwards,
  stopPortForward,
  trustHostKey as nativeTrustHostKey,
  type PortForwardAuthPromptEvent,
  type PortForwardDirection,
  type PortForwardHostKeyEvent,
  type PortForwardRuleConfig,
  type PortForwardRuntimeState,
  type PortForwardStatus,
  type SavedPortForwardRule,
  type SshAuthMode,
} from '../services/tsmaxCore';
import { settingsActions } from './settingsStore';

export const ACTIVE_PORT_FORWARD_STATES: ReadonlySet<PortForwardRuntimeState> = new Set([
  'starting',
  'active',
  'awaiting_check',
  'reconnecting',
]);

export function getActiveTunnelCount(statuses: Record<string, PortForwardStatus>): number {
  let count = 0;
  for (const status of Object.values(statuses)) {
    if (ACTIVE_PORT_FORWARD_STATES.has(status.state)) {
      count += 1;
    }
  }
  return count;
}

export interface PortForwardModalPrefill {
  rule?: SavedPortForwardRule | null;
  direction?: PortForwardDirection;
  sshHost?: string;
  sshPort?: number;
  sshUsername?: string;
  authMode?: SshAuthMode;
  profileId?: string;
  keyId?: string;
  localHost?: string;
  localPort?: number;
  remoteHost?: string;
  remotePort?: number;
}

export interface PortForwardStoreState {
  rules: SavedPortForwardRule[];
  statuses: Record<string, PortForwardStatus>;
  authPrompts: Record<string, PortForwardAuthPromptEvent>;
  hostKeyEvents: Record<string, PortForwardHostKeyEvent>;
  modalOpen: boolean;
  modalPrefill: PortForwardModalPrefill | null;
  busy: boolean;
  lastError: string | null;
}

const initialState: PortForwardStoreState = {
  rules: [],
  statuses: {},
  authPrompts: {},
  hostKeyEvents: {},
  modalOpen: false,
  modalPrefill: null,
  busy: false,
  lastError: null,
};

let state: PortForwardStoreState = { ...initialState };
const listeners = new Set<() => void>();
const statusSeqByRuleId = new Map<string, number>();
const startedRuleTargets = new Map<
  string,
  { sshHost: string; sshUsername: string; authMode?: SshAuthMode }
>();

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<PortForwardStoreState>) {
  state = { ...state, ...patch };
  emit();
}

function isRuleActive(ruleId: string): boolean {
  const st = state.statuses[ruleId];
  return Boolean(st && ACTIVE_PORT_FORWARD_STATES.has(st.state));
}

function didRuleTunnelConfigChange(
  prev: SavedPortForwardRule,
  next: SavedPortForwardRule,
  password?: string,
): boolean {
  if (password && password.length > 0) {
    return true;
  }
  return (
    prev.direction !== next.direction ||
    prev.sshHost !== next.sshHost ||
    prev.sshPort !== next.sshPort ||
    prev.sshUsername !== next.sshUsername ||
    prev.authMode !== next.authMode ||
    (prev.profileId ?? '') !== (next.profileId ?? '') ||
    (prev.keyId ?? '') !== (next.keyId ?? '') ||
    Boolean(prev.hasSavedPassword) !== Boolean(next.hasSavedPassword) ||
    prev.localHost !== next.localHost ||
    prev.localPort !== next.localPort ||
    prev.remoteHost !== next.remoteHost ||
    prev.remotePort !== next.remotePort ||
    prev.keepaliveIntervalSec !== next.keepaliveIntervalSec ||
    prev.autoReconnect !== next.autoReconnect
  );
}

function toRuleConfig(
  rule: SavedPortForwardRule,
  overrides?: { password?: string; keyPassphrase?: string },
): PortForwardRuleConfig {
  return {
    id: rule.id,
    name: rule.name,
    direction: rule.direction,
    sshHost: rule.sshHost,
    sshPort: rule.sshPort || 22,
    sshUsername: rule.sshUsername,
    authMode: rule.authMode,
    profileId: rule.profileId,
    password: overrides?.password,
    keyId: rule.keyId,
    keyPassphrase: overrides?.keyPassphrase,
    acceptUnknownHost: true,
    keepaliveIntervalSec: rule.keepaliveIntervalSec,
    autoReconnect: rule.autoReconnect,
    localHost: rule.localHost || '127.0.0.1',
    localPort: rule.localPort,
    remoteHost: rule.remoteHost || '127.0.0.1',
    remotePort: rule.remotePort,
  };
}

export const portForwardActions = {
  async loadRules(): Promise<SavedPortForwardRule[]> {
    try {
      const rules = await listPortForwardRules();
      update({ rules });
      return rules;
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return state.rules;
    }
  },

  async refreshActiveStatuses(): Promise<PortForwardStatus[]> {
    try {
      const activeList = await listActivePortForwards();
      const activeById = new Map<string, PortForwardStatus>();
      for (const item of activeList) {
        activeById.set(item.ruleId, item);
      }
      const nextStatuses: Record<string, PortForwardStatus> = {};
      for (const [ruleId, existing] of Object.entries(state.statuses)) {
        if (activeById.has(ruleId)) {
          nextStatuses[ruleId] = activeById.get(ruleId)!;
        } else if (ACTIVE_PORT_FORWARD_STATES.has(existing.state)) {
          nextStatuses[ruleId] = {
            ...existing,
            state: 'stopped',
            activeConnections: 0,
          };
        } else {
          nextStatuses[ruleId] = existing;
        }
      }
      for (const [ruleId, item] of activeById.entries()) {
        nextStatuses[ruleId] = item;
      }
      update({ statuses: nextStatuses });
      return activeList;
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  },

  async saveRule(
    rule: SavedPortForwardRule,
    password?: string,
  ): Promise<SavedPortForwardRule[]> {
    update({ busy: true, lastError: null });
    try {
      const existing = state.rules.find((r) => r.id === rule.id);
      if (
        existing &&
        isRuleActive(rule.id) &&
        didRuleTunnelConfigChange(existing, rule, password)
      ) {
        await stopPortForward(rule.id);
        const existingStatus = state.statuses[rule.id];
        if (existingStatus) {
          const nextStatuses = {
            ...state.statuses,
            [rule.id]: {
              ...existingStatus,
              state: 'stopped' as const,
              activeConnections: 0,
              detail: 'Stopped due to rule update',
            },
          };
          update({ statuses: nextStatuses });
        }
      }
      const updated = await savePortForwardRule(rule, password);
      update({ rules: updated });
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    } finally {
      update({ busy: false });
    }
  },

  async deleteRule(ruleId: string): Promise<SavedPortForwardRule[]> {
    update({ busy: true, lastError: null });
    try {
      if (isRuleActive(ruleId)) {
        await stopPortForward(ruleId);
      }
      const updated = await deletePortForwardRule(ruleId);
      const nextStatuses = { ...state.statuses };
      delete nextStatuses[ruleId];
      const nextAuthPrompts = { ...state.authPrompts };
      delete nextAuthPrompts[ruleId];
      const nextHostKeyEvents = { ...state.hostKeyEvents };
      delete nextHostKeyEvents[ruleId];
      update({
        rules: updated,
        statuses: nextStatuses,
        authPrompts: nextAuthPrompts,
        hostKeyEvents: nextHostKeyEvents,
      });
      return updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    } finally {
      update({ busy: false });
    }
  },

  async startRule(
    ruleOrIdOrConfig: SavedPortForwardRule | PortForwardRuleConfig | string,
    overrides?: { password?: string; keyPassphrase?: string },
  ): Promise<string> {
    update({ lastError: null });
    let config: PortForwardRuleConfig;
    if (typeof ruleOrIdOrConfig === 'string') {
      const found = state.rules.find((r) => r.id === ruleOrIdOrConfig);
      if (!found) {
        const err = new Error(`Port forward rule not found: ${ruleOrIdOrConfig}`);
        update({ lastError: err.message });
        throw err;
      }
      config = toRuleConfig(found, overrides);
    } else if ('createdAt' in ruleOrIdOrConfig) {
      config = toRuleConfig(ruleOrIdOrConfig, overrides);
    } else {
      config = {
        ...ruleOrIdOrConfig,
        password: overrides?.password ?? ruleOrIdOrConfig.password,
        keyPassphrase: overrides?.keyPassphrase ?? ruleOrIdOrConfig.keyPassphrase,
      };
    }

    const prevRuleId = config.id;
    const seqBefore = prevRuleId ? (statusSeqByRuleId.get(prevRuleId) ?? 0) : 0;
    if (prevRuleId) {
      const nextHostKeys = { ...state.hostKeyEvents };
      delete nextHostKeys[prevRuleId];
      const nextAuths = { ...state.authPrompts };
      delete nextAuths[prevRuleId];
      update({ hostKeyEvents: nextHostKeys, authPrompts: nextAuths });
    }

    let ruleId: string;
    try {
      ruleId = await startPortForward(config);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }

    startedRuleTargets.set(ruleId, {
      sshHost: config.sshHost,
      sshUsername: config.sshUsername,
      authMode: config.authMode,
    });

    const seqAfter = statusSeqByRuleId.get(ruleId) ?? 0;
    const existing = state.statuses[ruleId];
    if (
      seqAfter === seqBefore &&
      (!existing || existing.state === 'stopped' || existing.state === 'error')
    ) {
      update({
        statuses: {
          ...state.statuses,
          [ruleId]: {
            ruleId,
            direction: config.direction,
            state: 'starting',
            detail: null,
            boundLocalPort: config.localPort,
            boundRemotePort: config.remotePort,
            activeConnections: 0,
            totalConnections: existing?.totalConnections ?? 0,
            bytesTx: existing?.bytesTx ?? 0,
            bytesRx: existing?.bytesRx ?? 0,
            checkAuthUrl: null,
            lastHostKeyFingerprint: existing?.lastHostKeyFingerprint ?? null,
          },
        },
      });
    }
    return ruleId;
  },

  async stopRule(ruleId: string): Promise<void> {
    update({ lastError: null });
    try {
      await stopPortForward(ruleId);
      const existing = state.statuses[ruleId];
      const nextAuthPrompts = { ...state.authPrompts };
      delete nextAuthPrompts[ruleId];
      if (existing) {
        update({
          statuses: {
            ...state.statuses,
            [ruleId]: {
              ...existing,
              state: 'stopped',
              activeConnections: 0,
              checkAuthUrl: null,
            },
          },
          authPrompts: nextAuthPrompts,
        });
      } else {
        update({ authPrompts: nextAuthPrompts });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
  },

  hasActiveTunnels(): boolean {
    return getActiveTunnelCount(state.statuses) > 0;
  },

  hasActiveSessions(): boolean {
    return portForwardActions.hasActiveTunnels();
  },

  async stopAll(): Promise<void> {
    update({ busy: true, lastError: null });
    try {
      await stopAllPortForwards();
      const nextStatuses: Record<string, PortForwardStatus> = {};
      for (const [ruleId, st] of Object.entries(state.statuses)) {
        nextStatuses[ruleId] = ACTIVE_PORT_FORWARD_STATES.has(st.state)
          ? {
              ...st,
              state: 'stopped',
              activeConnections: 0,
              checkAuthUrl: null,
            }
          : st;
      }
      update({
        statuses: nextStatuses,
        authPrompts: {},
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    } finally {
      update({ busy: false });
    }
  },

  handleStatusChanged(status: PortForwardStatus): void {
    statusSeqByRuleId.set(status.ruleId, (statusSeqByRuleId.get(status.ruleId) ?? 0) + 1);
    const nextAuthPrompts = { ...state.authPrompts };
    if (status.state !== 'awaiting_check') {
      delete nextAuthPrompts[status.ruleId];
    } else if (status.checkAuthUrl && !nextAuthPrompts[status.ruleId]) {
      nextAuthPrompts[status.ruleId] = {
        ruleId: status.ruleId,
        banner: status.detail || 'Tailscale SSH Check Required',
        authUrl: status.checkAuthUrl,
      };
    }

    update({
      statuses: {
        ...state.statuses,
        [status.ruleId]: status,
      },
      authPrompts: nextAuthPrompts,
    });
    if (status.state === 'active') {
      const target =
        startedRuleTargets.get(status.ruleId) ??
        state.rules.find((r) => r.id === status.ruleId);
      if (target) {
        settingsActions.recordSuccessfulLogin(
          target.sshHost,
          target.sshUsername,
          undefined,
          target.authMode,
        );
      }
    }
  },

  handleAuthPrompt(event: PortForwardAuthPromptEvent): void {
    const existing = state.statuses[event.ruleId];
    const nextStatuses = existing
      ? {
          ...state.statuses,
          [event.ruleId]: {
            ...existing,
            state: event.authUrl ? ('awaiting_check' as const) : existing.state,
            detail: event.banner || existing.detail,
            checkAuthUrl: event.authUrl ?? existing.checkAuthUrl,
          },
        }
      : state.statuses;

    update({
      statuses: nextStatuses,
      authPrompts: {
        ...state.authPrompts,
        [event.ruleId]: event,
      },
    });
  },

  handleHostKeyEvent(event: PortForwardHostKeyEvent): void {
    const existing = state.statuses[event.ruleId];
    const nextStatuses = existing
      ? {
          ...state.statuses,
          [event.ruleId]: {
            ...existing,
            lastHostKeyFingerprint: event.fingerprint,
          },
        }
      : state.statuses;

    update({
      statuses: nextStatuses,
      hostKeyEvents: {
        ...state.hostKeyEvents,
        [event.ruleId]: event,
      },
    });
  },

  async trustHostKey(ruleId: string): Promise<void> {
    const evt = state.hostKeyEvents[ruleId];
    if (!evt) {
      return;
    }
    try {
      await nativeTrustHostKey(evt.hostPort, evt.fingerprint);
      const nextHostKeys = { ...state.hostKeyEvents };
      delete nextHostKeys[ruleId];
      const existingStatus = state.statuses[ruleId];
      const wasMismatchError =
        existingStatus &&
        existingStatus.state === 'error' &&
        (Boolean(existingStatus.detail?.includes('ERR_HOST_KEY_MISMATCH')) ||
          evt.status === 'mismatch');
      const nextStatuses = wasMismatchError
        ? {
            ...state.statuses,
            [ruleId]: {
              ...existingStatus,
              state: 'stopped' as const,
              detail: 'Host key trusted. Tap Start to retry.',
            },
          }
        : state.statuses;
      update({
        hostKeyEvents: nextHostKeys,
        statuses: nextStatuses,
        lastError: null,
      });
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  openModal(prefill?: PortForwardModalPrefill | null): void {
    update({
      modalOpen: true,
      modalPrefill: prefill ?? null,
    });
  },

  closeModal(): void {
    update({
      modalOpen: false,
      modalPrefill: null,
    });
  },

  clearError(): void {
    update({ lastError: null });
  },

  reset(): void {
    statusSeqByRuleId.clear();
    startedRuleTargets.clear();
    state = {
      ...initialState,
      rules: [],
      statuses: {},
      authPrompts: {},
      hostKeyEvents: {},
    };
    emit();
  },
};

export function getPortForwardState(): PortForwardStoreState {
  return state;
}

export function subscribePortForward(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePortForwardStore(): PortForwardStoreState & typeof portForwardActions {
  const snapshot = useSyncExternalStore(
    subscribePortForward,
    getPortForwardState,
    getPortForwardState,
  );
  return { ...snapshot, ...portForwardActions };
}
