import { useSyncExternalStore } from 'react';
import {
  pickLocalFile,
  saveDownloadedFileAs as nativeSaveDownloadedFileAs,
  sftpCancelTransfer,
  sftpConnect,
  sftpDelete,
  sftpDisconnect,
  sftpDownload,
  sftpListDir,
  sftpMkdir,
  sftpReadTextFile,
  sftpRename,
  sftpUpload,
  sftpWriteTextFile,
  trustHostKey as nativeTrustHostKey,
  type PickedLocalFile,
  type SftpAuthPromptEvent,
  type SftpConnectConfig,
  type SftpFileEntry,
  type SftpHostKeyEvent,
  type SftpStateChangedEvent,
  type SftpTransferDirection,
  type SftpTransferProgressEvent,
  type SftpTransferState,
  type SshAuthMode,
  type SshConnectionProfile,
  type SshSessionState,
} from '../services/tsmaxCore';
import { settingsActions } from './settingsStore';

export const SFTP_TEXT_MAX_BYTES = 524288;

export interface SftpConnectModalPrefill {
  host?: string;
  port?: number;
  username?: string;
  authMode?: SshAuthMode;
  keyId?: string;
  profile?: SshConnectionProfile | null;
}

export interface SftpLaunchConfig {
  profileId?: string;
  keyId?: string;
  acceptUnknownHost: boolean;
  keepaliveIntervalSec?: number;
  autoReconnect?: boolean;
}

export interface SftpTransferItem {
  transferId: string;
  connId: string;
  direction: SftpTransferDirection;
  remotePath: string;
  localPath: string;
  fileName: string;
  bytesTransferred: number;
  totalBytes: number;
  state: SftpTransferState;
  detail: string | null;
  savedPath?: string;
  exportedUri?: string;
  updatedAt: number;
}

export interface SftpEditorState {
  open: boolean;
  path: string;
  content: string;
  originalContent: string;
  size: number;
  modeOctal: string;
  modTime: string;
  saving: boolean;
  loading: boolean;
  error: string | null;
}

export interface SftpStoreState {
  connId: string | null;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  profileId?: string;
  keyId?: string;
  state: SshSessionState;
  detail: string | null;
  homeDir: string;
  checkAuthUrl: string | null;
  hostKeyEvent: SftpHostKeyEvent | null;
  currentPath: string;
  entries: SftpFileEntry[];
  loadingDir: boolean;
  transfers: SftpTransferItem[];
  editorState: SftpEditorState;
  lastError: string | null;
  connectModalOpen: boolean;
  connectModalPrefill: SftpConnectModalPrefill | null;
}

const initialEditorState: SftpEditorState = {
  open: false,
  path: '',
  content: '',
  originalContent: '',
  size: 0,
  modeOctal: '',
  modTime: '',
  saving: false,
  loading: false,
  error: null,
};

const initialState: SftpStoreState = {
  connId: null,
  host: '',
  port: 22,
  username: '',
  authMode: 'tailscale',
  profileId: undefined,
  keyId: undefined,
  state: 'disconnected',
  detail: null,
  homeDir: '',
  checkAuthUrl: null,
  hostKeyEvent: null,
  currentPath: '',
  entries: [],
  loadingDir: false,
  transfers: [],
  editorState: { ...initialEditorState },
  lastError: null,
  connectModalOpen: false,
  connectModalPrefill: null,
};

let state: SftpStoreState = { ...initialState };
const listeners = new Set<() => void>();

const MAX_CLOSED_CONN_IDS = 500;
const pendingStateEvents = new Map<string, SftpStateChangedEvent>();
const pendingAuthEvents = new Map<string, SftpAuthPromptEvent>();
const pendingHostKeyEvents = new Map<string, SftpHostKeyEvent>();
const closingConnIds = new Set<string>();
const closedConnIds = new Set<string>();
let activeLaunchConfig: SftpLaunchConfig | null = null;
let hasLoadedInitialDir = false;
let connectSeq = 0;

function markConnClosed(connId: string): void {
  closedConnIds.delete(connId);
  closedConnIds.add(connId);
  if (closedConnIds.size > MAX_CLOSED_CONN_IDS) {
    const oldest = closedConnIds.values().next().value;
    if (oldest !== undefined) {
      closedConnIds.delete(oldest);
    }
  }
}

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<SftpStoreState>) {
  state = { ...state, ...patch };
  emit();
}

function joinPosixPath(baseDir: string, name: string): string {
  if (name.startsWith('/')) {
    return name;
  }
  const cleanBase = baseDir.trim() || '/';
  if (cleanBase === '/') {
    return `/${name.replace(/^\/+/, '')}`;
  }
  return `${cleanBase.replace(/\/+$/, '')}/${name.replace(/^\/+/, '')}`;
}

function parentPosixPath(remotePath: string): string {
  const trimmed = remotePath.trim();
  if (!trimmed || trimmed === '/') {
    return '/';
  }
  const withoutTrailing = trimmed.replace(/\/+$/, '') || '/';
  if (withoutTrailing === '/') {
    return '/';
  }
  const lastSlash = withoutTrailing.lastIndexOf('/');
  if (lastSlash <= 0) {
    return '/';
  }
  return withoutTrailing.slice(0, lastSlash);
}

function basenamePosix(remotePath: string): string {
  const trimmed = remotePath.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') {
    return 'file';
  }
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return unescape(encodeURIComponent(str)).length;
}

function applyStateEvent(current: SftpStoreState, event: SftpStateChangedEvent): SftpStoreState {
  const nextHomeDir =
    event.state === 'connected' && event.detail ? event.detail : current.homeDir;
  return {
    ...current,
    state: event.state,
    detail: event.detail,
    homeDir: nextHomeDir,
    checkAuthUrl: event.state === 'awaiting_check' ? current.checkAuthUrl : null,
  };
}

function applyAuthEvent(current: SftpStoreState, event: SftpAuthPromptEvent): SftpStoreState {
  return {
    ...current,
    state: event.authUrl ? ('awaiting_check' as const) : current.state,
    detail: event.banner || current.detail,
    checkAuthUrl: event.authUrl ?? current.checkAuthUrl,
  };
}

function upsertTransferFromProgress(
  transfers: SftpTransferItem[],
  event: SftpTransferProgressEvent,
): SftpTransferItem[] {
  const idx = transfers.findIndex((t) => t.transferId === event.transferId);
  if (idx >= 0) {
    const existing = transfers[idx];
    const updatedItem: SftpTransferItem = {
      ...existing,
      localPath: event.localPath || existing.localPath,
      bytesTransferred: event.bytesTransferred,
      totalBytes: event.totalBytes,
      state: event.state,
      detail: event.detail,
      savedPath: event.savedPath ?? existing.savedPath,
      exportedUri: event.exportedUri ?? existing.exportedUri,
      updatedAt: Date.now(),
    };
    return transfers.map((t, i) => (i === idx ? updatedItem : t));
  }

  const newItem: SftpTransferItem = {
    transferId: event.transferId,
    connId: event.connId,
    direction: event.direction,
    remotePath: event.remotePath,
    localPath: event.localPath,
    fileName: basenamePosix(event.remotePath),
    bytesTransferred: event.bytesTransferred,
    totalBytes: event.totalBytes,
    state: event.state,
    detail: event.detail,
    savedPath: event.savedPath,
    exportedUri: event.exportedUri,
    updatedAt: Date.now(),
  };
  return [newItem, ...transfers];
}

function maybeAutoLoadInitialDir(connId: string, nextState: SshSessionState): void {
  if (nextState === 'connected' && !hasLoadedInitialDir && !state.loadingDir) {
    hasLoadedInitialDir = true;
    void sftpActions.listDir(connId, '~').catch(() => {});
  }
}

export const sftpActions = {
  async connect(config: SftpConnectConfig): Promise<string> {
    const myConnectSeq = ++connectSeq;
    if (state.connId) {
      await sftpActions.disconnect();
    }
    if (myConnectSeq !== connectSeq) {
      return state.connId ?? '';
    }

    update({ lastError: null });
    if (config.connId) {
      closedConnIds.delete(config.connId);
      pendingStateEvents.delete(config.connId);
      pendingAuthEvents.delete(config.connId);
      pendingHostKeyEvents.delete(config.connId);
    }

    let connId: string;
    try {
      connId = await sftpConnect(config);
    } catch (err) {
      if (myConnectSeq === connectSeq) {
        const msg = err instanceof Error ? err.message : String(err);
        update({ lastError: msg });
      }
      throw err;
    }

    if (myConnectSeq !== connectSeq) {
      markConnClosed(connId);
      pendingStateEvents.delete(connId);
      pendingAuthEvents.delete(connId);
      pendingHostKeyEvents.delete(connId);
      await sftpDisconnect(connId).catch(() => {});
      return state.connId ?? connId;
    }

    closedConnIds.delete(connId);
    hasLoadedInitialDir = false;
    activeLaunchConfig = {
      profileId: config.profileId,
      keyId: config.keyId,
      acceptUnknownHost: config.acceptUnknownHost ?? true,
      keepaliveIntervalSec: config.keepaliveIntervalSec,
      autoReconnect: config.autoReconnect,
    };

    let nextState: SftpStoreState = {
      ...state,
      connId,
      host: config.host,
      port: config.port || 22,
      username: config.username,
      authMode: config.authMode,
      profileId: config.profileId,
      keyId: config.keyId,
      state: 'connecting',
      detail: null,
      homeDir: '',
      checkAuthUrl: null,
      hostKeyEvent: null,
      currentPath: '',
      entries: [],
      loadingDir: false,
      editorState: { ...initialEditorState },
      lastError: null,
    };

    const bufferedAuth = pendingAuthEvents.get(connId);
    if (bufferedAuth) {
      pendingAuthEvents.delete(connId);
      nextState = applyAuthEvent(nextState, bufferedAuth);
    }

    const bufferedState = pendingStateEvents.get(connId);
    if (bufferedState) {
      pendingStateEvents.delete(connId);
      nextState = applyStateEvent(nextState, bufferedState);
    }

    const bufferedHostKey = pendingHostKeyEvents.get(connId);
    if (bufferedHostKey) {
      pendingHostKeyEvents.delete(connId);
      nextState = {
        ...nextState,
        hostKeyEvent: bufferedHostKey,
      };
    }

    state = nextState;
    emit();

    if (state.state === 'connected') {
      settingsActions.recordSuccessfulLogin(
        state.host,
        state.username,
        undefined,
        state.authMode,
      );
    }
    maybeAutoLoadInitialDir(connId, state.state);
    return connId;
  },

  async disconnect(): Promise<void> {
    const connId = state.connId;
    if (!connId || closingConnIds.has(connId)) {
      return;
    }

    closingConnIds.add(connId);
    markConnClosed(connId);
    pendingStateEvents.delete(connId);
    pendingAuthEvents.delete(connId);
    pendingHostKeyEvents.delete(connId);
    hasLoadedInitialDir = false;

    try {
      try {
        await sftpDisconnect(connId);
      } catch {
        // Connection may already be closed on native side
      }
      pendingStateEvents.delete(connId);
      pendingAuthEvents.delete(connId);
      pendingHostKeyEvents.delete(connId);
      activeLaunchConfig = null;
      const disconnectedAt = Date.now();
      const nextTransfers = state.transfers.map((t) =>
        t.connId === connId && t.state === 'running'
          ? {
              ...t,
              state: 'cancelled' as const,
              detail: 'Disconnected',
              updatedAt: disconnectedAt,
            }
          : t,
      );

      update({
        connId: null,
        host: '',
        port: 22,
        username: '',
        authMode: 'tailscale',
        profileId: undefined,
        keyId: undefined,
        state: 'disconnected',
        detail: null,
        homeDir: '',
        checkAuthUrl: null,
        hostKeyEvent: null,
        currentPath: '',
        entries: [],
        loadingDir: false,
        transfers: nextTransfers,
        editorState: { ...initialEditorState },
      });
    } finally {
      closingConnIds.delete(connId);
    }
  },

  hasActiveSessions(): boolean {
    return (
      Boolean(state.connId && state.state !== 'disconnected' && state.state !== 'error') ||
      state.transfers.some((t) => t.state === 'running')
    );
  },

  hasActiveSession(): boolean {
    return sftpActions.hasActiveSessions();
  },

  async disconnectAll(): Promise<void> {
    if (state.connId) {
      await sftpActions.disconnect();
    }
    const now = Date.now();
    const hasRunning = state.transfers.some((t) => t.state === 'running');
    update({
      connectModalOpen: false,
      connectModalPrefill: null,
      lastError: null,
      ...(hasRunning
        ? {
            transfers: state.transfers.map((t) =>
              t.state === 'running'
                ? {
                    ...t,
                    state: 'cancelled' as const,
                    detail: 'Session closed',
                    updatedAt: now,
                  }
                : t,
            ),
          }
        : {}),
    });
  },

  async reconnect(overrides?: Partial<SftpConnectConfig>): Promise<string | null> {
    if (!state.host && !overrides?.host) {
      return null;
    }
    const config: SftpConnectConfig = {
      profileId: overrides?.profileId ?? state.profileId ?? activeLaunchConfig?.profileId,
      host: overrides?.host ?? state.host,
      port: overrides?.port ?? (state.port || 22),
      username: overrides?.username ?? state.username,
      authMode: overrides?.authMode ?? state.authMode,
      password: overrides?.password,
      keyId: overrides?.keyId ?? state.keyId ?? activeLaunchConfig?.keyId,
      keyPassphrase: overrides?.keyPassphrase,
      acceptUnknownHost:
        overrides?.acceptUnknownHost ?? activeLaunchConfig?.acceptUnknownHost ?? true,
      keepaliveIntervalSec:
        overrides?.keepaliveIntervalSec ?? activeLaunchConfig?.keepaliveIntervalSec,
      autoReconnect: overrides?.autoReconnect ?? activeLaunchConfig?.autoReconnect,
    };
    return sftpActions.connect(config);
  },

  async listDir(connIdOverride?: string, remotePath = '~'): Promise<void> {
    const connId = connIdOverride ?? state.connId;
    if (!connId) {
      return;
    }
    update({ loadingDir: true, lastError: null });
    try {
      const res = await sftpListDir(connId, remotePath);
      if (state.connId !== connId) {
        return;
      }
      hasLoadedInitialDir = true;
      update({
        currentPath: res.path,
        entries: res.entries,
        loadingDir: false,
        homeDir:
          remotePath === '~' && (!state.homeDir || state.homeDir === '/')
            ? res.path
            : state.homeDir,
      });
    } catch (err) {
      if (state.connId !== connId) {
        return;
      }
      update({
        loadingDir: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  },

  async navigateUp(): Promise<void> {
    if (!state.connId) {
      return;
    }
    const parent = parentPosixPath(state.currentPath || state.homeDir || '/');
    await sftpActions.listDir(state.connId, parent);
  },

  async refreshDir(): Promise<void> {
    if (!state.connId) {
      return;
    }
    const target = state.currentPath || '~';
    await sftpActions.listDir(state.connId, target);
  },

  async mkdir(nameOrPath: string): Promise<void> {
    if (!state.connId) {
      return;
    }
    const trimmed = nameOrPath.trim();
    if (!trimmed) {
      return;
    }
    const targetPath = joinPosixPath(state.currentPath || state.homeDir || '/', trimmed);
    update({ lastError: null });
    try {
      await sftpMkdir(state.connId, targetPath);
      await sftpActions.refreshDir();
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  async rename(oldPath: string, newPathOrName: string): Promise<void> {
    if (!state.connId) {
      return;
    }
    const trimmedNew = newPathOrName.trim();
    if (!trimmedNew) {
      return;
    }
    const resolvedNew = trimmedNew.startsWith('/')
      ? trimmedNew
      : joinPosixPath(parentPosixPath(oldPath), trimmedNew);
    update({ lastError: null });
    try {
      await sftpRename(state.connId, oldPath, resolvedNew);
      await sftpActions.refreshDir();
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  async remove(remotePath: string, recursive = false): Promise<void> {
    if (!state.connId) {
      return;
    }
    update({ lastError: null });
    try {
      await sftpDelete(state.connId, remotePath, recursive);
      await sftpActions.refreshDir();
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  async openTextFile(remotePath: string): Promise<void> {
    const connId = state.connId;
    if (!connId) {
      return;
    }
    update({
      editorState: {
        open: true,
        path: remotePath,
        content: '',
        originalContent: '',
        size: 0,
        modeOctal: '',
        modTime: '',
        saving: false,
        loading: true,
        error: null,
      },
    });
    try {
      const res = await sftpReadTextFile(connId, remotePath, SFTP_TEXT_MAX_BYTES);
      if (
        state.connId !== connId ||
        !state.editorState.open ||
        state.editorState.path !== remotePath
      ) {
        return;
      }
      update({
        editorState: {
          open: true,
          path: res.path,
          content: res.content,
          originalContent: res.content,
          size: res.size,
          modeOctal: res.modeOctal,
          modTime: res.modTime,
          saving: false,
          loading: false,
          error: null,
        },
      });
    } catch (err) {
      if (
        state.connId !== connId ||
        !state.editorState.open ||
        state.editorState.path !== remotePath
      ) {
        return;
      }
      update({
        editorState: {
          ...state.editorState,
          open: true,
          path: remotePath,
          loading: false,
          saving: false,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  },

  updateEditorContent(content: string): void {
    update({
      editorState: {
        ...state.editorState,
        content,
        error: null,
      },
    });
  },

  async saveTextFile(): Promise<boolean> {
    const connId = state.connId;
    const editor = state.editorState;
    if (!connId || !editor.open || !editor.path) {
      return false;
    }
    update({
      editorState: {
        ...editor,
        saving: true,
        error: null,
      },
    });
    try {
      await sftpWriteTextFile(connId, editor.path, editor.content);
      const nextSize = utf8ByteLength(editor.content);
      update({
        editorState: {
          ...state.editorState,
          originalContent: editor.content,
          size: nextSize,
          modTime: new Date().toISOString(),
          saving: false,
          error: null,
        },
      });
      if (parentPosixPath(editor.path) === state.currentPath) {
        sftpActions.refreshDir().catch(() => {});
      }
      return true;
    } catch (err) {
      update({
        editorState: {
          ...state.editorState,
          saving: false,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      return false;
    }
  },

  closeTextEditor(): void {
    update({
      editorState: { ...initialEditorState },
    });
  },

  async pickAndUpload(remoteDir?: string): Promise<string | null> {
    const connId = state.connId;
    if (!connId) {
      return null;
    }
    update({ lastError: null });
    let picked: PickedLocalFile | null;
    try {
      picked = await pickLocalFile();
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    if (!picked) {
      return null;
    }
    const targetDir = remoteDir ?? (state.currentPath || state.homeDir || '/');
    const remotePath = joinPosixPath(targetDir, picked.name);
    return sftpActions.uploadLocalPath(picked.localPath, remotePath);
  },

  async uploadLocalPath(localPath: string, remotePath: string): Promise<string> {
    const connId = state.connId;
    if (!connId) {
      throw new Error('No active SFTP connection.');
    }
    update({ lastError: null });
    try {
      const transferId = await sftpUpload(connId, localPath, remotePath);
      if (!state.transfers.some((t) => t.transferId === transferId)) {
        const placeholder: SftpTransferItem = {
          transferId,
          connId,
          direction: 'upload',
          remotePath,
          localPath,
          fileName: basenamePosix(remotePath),
          bytesTransferred: 0,
          totalBytes: 0,
          state: 'running',
          detail: null,
          updatedAt: Date.now(),
        };
        update({ transfers: [placeholder, ...state.transfers] });
      }
      return transferId;
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  async downloadFile(remotePath: string, localPath?: string): Promise<string> {
    const connId = state.connId;
    if (!connId) {
      throw new Error('No active SFTP connection.');
    }
    update({ lastError: null });
    try {
      const transferId = await sftpDownload(connId, remotePath, localPath);
      if (!state.transfers.some((t) => t.transferId === transferId)) {
        const placeholder: SftpTransferItem = {
          transferId,
          connId,
          direction: 'download',
          remotePath,
          localPath: localPath ?? '',
          fileName: basenamePosix(remotePath),
          bytesTransferred: 0,
          totalBytes: 0,
          state: 'running',
          detail: null,
          updatedAt: Date.now(),
        };
        update({ transfers: [placeholder, ...state.transfers] });
      }
      return transferId;
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  async saveDownloadedFileAs(localPath: string, suggestedName: string): Promise<boolean> {
    update({ lastError: null });
    try {
      return await nativeSaveDownloadedFileAs(localPath, suggestedName);
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
      return false;
    }
  },

  async cancelTransfer(transferId: string): Promise<void> {
    try {
      await sftpCancelTransfer(transferId);
    } catch (err) {
      update({ lastError: err instanceof Error ? err.message : String(err) });
    }
  },

  clearCompletedTransfers(): void {
    update({
      transfers: state.transfers.filter((t) => t.state === 'running'),
    });
  },

  handleStateChanged(event: SftpStateChangedEvent): void {
    if (closingConnIds.has(event.connId)) {
      return;
    }
    if (state.connId !== event.connId) {
      if (closedConnIds.has(event.connId)) {
        return;
      }
      pendingStateEvents.set(event.connId, event);
      return;
    }
    state = applyStateEvent(state, event);
    emit();
    if (event.state === 'connected') {
      settingsActions.recordSuccessfulLogin(
        state.host,
        state.username,
        undefined,
        state.authMode,
      );
    }
    maybeAutoLoadInitialDir(event.connId, event.state);
  },

  handleAuthPrompt(event: SftpAuthPromptEvent): void {
    if (closingConnIds.has(event.connId)) {
      return;
    }
    if (state.connId !== event.connId) {
      if (closedConnIds.has(event.connId)) {
        return;
      }
      pendingAuthEvents.set(event.connId, event);
      return;
    }
    state = applyAuthEvent(state, event);
    emit();
  },

  handleHostKeyEvent(event: SftpHostKeyEvent): void {
    if (closingConnIds.has(event.connId)) {
      return;
    }
    if (state.connId !== event.connId) {
      if (closedConnIds.has(event.connId)) {
        return;
      }
      pendingHostKeyEvents.set(event.connId, event);
      return;
    }
    update({ hostKeyEvent: event });
  },

  handleTransferProgress(event: SftpTransferProgressEvent): void {
    if (closingConnIds.has(event.connId) || closedConnIds.has(event.connId)) {
      return;
    }
    const prev = state.transfers.find((t) => t.transferId === event.transferId);
    const nextTransfers = upsertTransferFromProgress(state.transfers, event);
    update({ transfers: nextTransfers });

    if (
      event.direction === 'upload' &&
      event.state === 'completed' &&
      prev?.state !== 'completed' &&
      state.connId === event.connId &&
      parentPosixPath(event.remotePath) === state.currentPath
    ) {
      sftpActions.refreshDir().catch(() => {});
    }
  },

  async trustHostKey(): Promise<void> {
    const evt = state.hostKeyEvent;
    if (!evt) {
      return;
    }
    try {
      await nativeTrustHostKey(evt.hostPort, evt.fingerprint);
      const wasMismatchError =
        state.state === 'error' &&
        (Boolean(state.detail?.includes('ERR_HOST_KEY_MISMATCH')) ||
          evt.status === 'mismatch');
      update({
        hostKeyEvent: null,
        lastError: null,
        ...(wasMismatchError
          ? {
              state: 'disconnected' as const,
              detail: 'Host key trusted. Tap Reconnect to retry.',
            }
          : {}),
      });
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  getLaunchConfig(): SftpLaunchConfig | null {
    return activeLaunchConfig;
  },

  openConnectModal(prefill?: SftpConnectModalPrefill | null): void {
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

  clearError(): void {
    update({ lastError: null });
  },

  reset(): void {
    pendingStateEvents.clear();
    pendingAuthEvents.clear();
    pendingHostKeyEvents.clear();
    closingConnIds.clear();
    closedConnIds.clear();
    activeLaunchConfig = null;
    hasLoadedInitialDir = false;
    connectSeq += 1;
    state = {
      ...initialState,
      editorState: { ...initialEditorState },
      transfers: [],
      entries: [],
    };
    emit();
  },
};

export function getSftpState(): SftpStoreState {
  return state;
}

export function subscribeSftp(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSftpStore(): SftpStoreState & typeof sftpActions {
  const snapshot = useSyncExternalStore(subscribeSftp, getSftpState, getSftpState);
  return { ...snapshot, ...sftpActions };
}
