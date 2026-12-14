import { useSyncExternalStore } from 'react';
import {
  addTaildropTransferListener,
  openLocalFile,
  pickLocalFile,
  shareLocalFile,
  taildropCancelSend,
  taildropDeleteReceived,
  taildropListReceived,
  taildropListTargets,
  taildropSendFile,
  type EventSubscription,
  type PickedLocalFile,
  type TaildropReceivedFile,
  type TaildropTarget,
  type TaildropTransferEvent,
} from '../services/tsmaxCore';

export interface TaildropTransferItem extends TaildropTransferEvent {
  updatedAt: number;
}

export interface TaildropFileInput {
  localPath: string;
  name: string;
  size?: number;
}

export interface TaildropStoreState {
  targets: TaildropTarget[];
  loadingTargets: boolean;
  transfers: TaildropTransferItem[];
  receivedFiles: TaildropReceivedFile[];
  loadingReceived: boolean;
  selectedTargetId: string | null;
  requestedFilesSegment: 'sftp' | 'taildrop' | null;
  lastError: string | null;
}

const initialState: TaildropStoreState = {
  targets: [],
  loadingTargets: false,
  transfers: [],
  receivedFiles: [],
  loadingReceived: false,
  selectedTargetId: null,
  requestedFilesSegment: null,
  lastError: null,
};

let state: TaildropStoreState = { ...initialState };
const listeners = new Set<() => void>();
let transferSub: EventSubscription | null = null;
let listenerRefCount = 0;

function emit() {
  for (const listener of listeners) {
    listener();
  }
}

function update(patch: Partial<TaildropStoreState>) {
  state = { ...state, ...patch };
  emit();
}

function upsertTransferFromEvent(
  transfers: TaildropTransferItem[],
  event: TaildropTransferEvent,
): TaildropTransferItem[] {
  const now = Date.now();
  const idx = transfers.findIndex((t) => t.transferId === event.transferId);
  if (idx >= 0) {
    const existing = transfers[idx];
    const updatedItem: TaildropTransferItem = {
      ...existing,
      ...event,
      peerId: event.peerId ?? existing.peerId,
      peerName: event.peerName ?? existing.peerName,
      localPath: event.localPath || existing.localPath,
      totalBytes: event.totalBytes >= 0 ? event.totalBytes : existing.totalBytes,
      savedPath: event.savedPath ?? existing.savedPath,
      exportedUri: event.exportedUri ?? existing.exportedUri,
      createdAt: event.createdAt ?? existing.createdAt,
      updatedAt: now,
    };
    return transfers.map((t, i) => (i === idx ? updatedItem : t));
  }

  const newItem: TaildropTransferItem = {
    ...event,
    createdAt: event.createdAt ?? now,
    updatedAt: now,
  };
  return [newItem, ...transfers];
}

export const taildropActions = {
  initListeners(): EventSubscription {
    listenerRefCount += 1;
    if (!transferSub) {
      transferSub = addTaildropTransferListener((event) => {
        taildropActions.handleTransferProgress(event);
      });
    }
    let removed = false;
    return {
      remove: () => {
        if (removed) {
          return;
        }
        removed = true;
        listenerRefCount = Math.max(0, listenerRefCount - 1);
        if (listenerRefCount === 0 && transferSub) {
          transferSub.remove();
          transferSub = null;
        }
      },
    };
  },

  handleTransferProgress(event: TaildropTransferEvent): void {
    const prev = state.transfers.find((t) => t.transferId === event.transferId);
    const nextTransfers = upsertTransferFromEvent(state.transfers, event);
    update({ transfers: nextTransfers });

    if (
      event.direction === 'receive' &&
      event.state === 'completed' &&
      prev?.state !== 'completed'
    ) {
      taildropActions.refreshReceived().catch(() => {});
    }
  },

  hasActiveTransfers(): boolean {
    return state.transfers.some(
      (t) => t.state === 'running' || t.state === 'receiving',
    );
  },

  async refreshTargets(): Promise<TaildropTarget[]> {
    update({ loadingTargets: true, lastError: null });
    try {
      const targets = await taildropListTargets();
      update({
        targets,
        loadingTargets: false,
      });
      return targets;
    } catch (err) {
      update({
        loadingTargets: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return state.targets;
    }
  },

  async refreshReceived(): Promise<TaildropReceivedFile[]> {
    update({ loadingReceived: true, lastError: null });
    try {
      const receivedFiles = await taildropListReceived();
      update({
        receivedFiles,
        loadingReceived: false,
      });
      return receivedFiles;
    } catch (err) {
      update({
        loadingReceived: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return state.receivedFiles;
    }
  },

  selectTarget(peerId: string | null): void {
    update({ selectedTargetId: peerId });
  },

  async sendFileToPeer(
    peerId: string,
    localPath: string,
    fileName: string,
    totalBytes = 0,
  ): Promise<string> {
    update({ lastError: null });
    try {
      const transferId = await taildropSendFile(peerId, localPath, fileName);
      if (!state.transfers.some((t) => t.transferId === transferId)) {
        const matchedTarget = state.targets.find(
          (t) => t.stableId === peerId || t.nodeId === peerId,
        );
        const now = Date.now();
        const placeholder: TaildropTransferItem = {
          transferId,
          direction: 'send',
          peerId,
          peerName: matchedTarget?.hostName || matchedTarget?.name,
          fileName,
          localPath,
          bytesTransferred: 0,
          totalBytes,
          state: 'running',
          detail: null,
          createdAt: now,
          updatedAt: now,
        };
        update({ transfers: [placeholder, ...state.transfers] });
      }
      return transferId;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
  },

  async sendFilesToPeer(
    peerId: string,
    files: TaildropFileInput[],
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const file of files) {
      const id = await taildropActions.sendFileToPeer(
        peerId,
        file.localPath,
        file.name,
        file.size ?? 0,
      );
      ids.push(id);
    }
    return ids;
  },

  async pickAndSendToPeer(peerId?: string | null): Promise<string | null> {
    const targetId = peerId ?? state.selectedTargetId;
    if (!targetId) {
      update({ lastError: 'Select an online Tailnet device to send files to.' });
      return null;
    }
    update({ lastError: null });
    let picked: PickedLocalFile | null;
    try {
      picked = await pickLocalFile();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
    if (!picked) {
      return null;
    }
    return taildropActions.sendFileToPeer(
      targetId,
      picked.localPath,
      picked.name,
      picked.size,
    );
  },

  async cancelSend(transferId: string): Promise<void> {
    update({ lastError: null });
    try {
      await taildropCancelSend(transferId);
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async cancelAllSends(): Promise<void> {
    const activeSends = state.transfers.filter(
      (t) => t.direction === 'send' && t.state === 'running',
    );
    if (activeSends.length === 0) {
      return;
    }
    await Promise.allSettled(
      activeSends.map((t) => taildropCancelSend(t.transferId).catch(() => {})),
    );
    const activeIds = new Set(activeSends.map((t) => t.transferId));
    const now = Date.now();
    update({
      transfers: state.transfers.map((t) =>
        activeIds.has(t.transferId) && t.state === 'running'
          ? {
              ...t,
              state: 'cancelled' as const,
              detail: 'Cancelled',
              updatedAt: now,
            }
          : t,
      ),
    });
  },

  async deleteReceived(idOrPath: string): Promise<void> {
    update({ lastError: null });
    try {
      await taildropDeleteReceived(idOrPath);
      update({
        receivedFiles: state.receivedFiles.filter(
          (f) => f.id !== idOrPath && f.localPath !== idOrPath && f.fileName !== idOrPath,
        ),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      update({ lastError: msg });
      throw err;
    }
  },

  async openReceived(localPath: string): Promise<boolean> {
    update({ lastError: null });
    try {
      await openLocalFile(localPath);
      return true;
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  },

  async shareReceived(localPath: string, fileName: string): Promise<boolean> {
    update({ lastError: null });
    try {
      await shareLocalFile(localPath, fileName);
      return true;
    } catch (err) {
      update({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  },

  clearCompletedTransfers(): void {
    update({
      transfers: state.transfers.filter(
        (t) => t.state === 'running' || t.state === 'receiving',
      ),
    });
  },

  requestSendToPeer(peerId: string): void {
    update({
      selectedTargetId: peerId,
      requestedFilesSegment: 'taildrop',
    });
  },

  consumeRequestedSegment(): 'sftp' | 'taildrop' | null {
    const requested = state.requestedFilesSegment;
    if (requested !== null) {
      update({ requestedFilesSegment: null });
    }
    return requested;
  },

  resetTargets(): void {
    const now = Date.now();
    const nextTransfers = state.transfers.map((t) =>
      t.direction === 'send' && t.state === 'running'
        ? {
            ...t,
            state: 'cancelled' as const,
            detail: 'Tailnet profile changed',
            updatedAt: now,
          }
        : t,
    );
    update({
      targets: [],
      loadingTargets: false,
      selectedTargetId: null,
      transfers: nextTransfers,
    });
  },

  clearError(): void {
    update({ lastError: null });
  },

  reset(): void {
    if (transferSub) {
      transferSub.remove();
      transferSub = null;
    }
    listenerRefCount = 0;
    state = {
      ...initialState,
      targets: [],
      transfers: [],
      receivedFiles: [],
    };
    emit();
  },
};

export function getTaildropState(): TaildropStoreState {
  return state;
}

export function subscribeTaildrop(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTaildropStore(): TaildropStoreState & typeof taildropActions {
  const snapshot = useSyncExternalStore(
    subscribeTaildrop,
    getTaildropState,
    getTaildropState,
  );
  return { ...snapshot, ...taildropActions };
}
