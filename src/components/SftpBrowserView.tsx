import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { SftpFileEntry } from '../services/tsmaxCore';
import type { SftpTransferItem } from '../state/sftpStore';
import { colors, monoFont } from '../theme';

export interface SftpBrowserViewProps {
  currentPath: string;
  entries: SftpFileEntry[];
  loadingDir: boolean;
  isConnected: boolean;
  transfers: SftpTransferItem[];
  onNavigate: (remotePath: string) => Promise<void> | void;
  onUp: () => Promise<void> | void;
  onRefresh: () => Promise<void> | void;
  onMkdir: (folderName: string) => Promise<void>;
  onRename: (oldPath: string, newNameOrPath: string) => Promise<void>;
  onDelete: (remotePath: string, recursive: boolean) => Promise<void>;
  onOpenTextFile: (remotePath: string) => Promise<void> | void;
  onDownload: (remotePath: string) => Promise<unknown>;
  onPickAndUpload: () => Promise<unknown>;
  onCancelTransfer: (transferId: string) => Promise<void> | void;
  onSaveAs: (localPath: string, suggestedName: string) => Promise<boolean>;
  onClearCompletedTransfers: () => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatModTime(raw: string): string {
  if (!raw) {
    return '';
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    return raw;
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function parseBreadcrumbs(remotePath: string): { label: string; path: string }[] {
  const cleaned = (remotePath || '/').trim() || '/';
  const parts = cleaned.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [];
  let acc = '';
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function getTransferStateStyle(state: SftpTransferItem['state']) {
  switch (state) {
    case 'completed':
      return { bg: colors.successBg, fg: colors.success, label: 'Completed' };
    case 'cancelled':
      return { bg: colors.warningBg, fg: colors.warning, label: 'Cancelled' };
    case 'error':
      return { bg: colors.dangerBg, fg: colors.danger, label: 'Error' };
    case 'running':
    default:
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Running' };
  }
}

type BrowserModalState =
  | { kind: 'actions'; entry: SftpFileEntry }
  | { kind: 'mkdir' }
  | { kind: 'rename'; entry: SftpFileEntry }
  | null;

export const SftpBrowserView: React.FC<SftpBrowserViewProps> = ({
  currentPath,
  entries,
  loadingDir,
  isConnected,
  transfers,
  onNavigate,
  onUp,
  onRefresh,
  onMkdir,
  onRename,
  onDelete,
  onOpenTextFile,
  onDownload,
  onPickAndUpload,
  onCancelTransfer,
  onSaveAs,
  onClearCompletedTransfers,
}) => {
  const [activeModal, setActiveModal] = useState<BrowserModalState>(null);
  const [mkdirName, setMkdirName] = useState('');
  const [mkdirBusy, setMkdirBusy] = useState(false);

  const [renameValue, setRenameValue] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const [transfersExpanded, setTransfersExpanded] = useState(true);

  const speedSamplesRef = useRef<
    Record<string, { bytes: number; time: number; bps: number }>
  >({});

  const speedByTransferId = useMemo(() => {
    const now = Date.now();
    const result: Record<string, number> = {};
    for (const t of transfers) {
      if (t.state !== 'running') {
        delete speedSamplesRef.current[t.transferId];
        continue;
      }
      const prev = speedSamplesRef.current[t.transferId];
      if (!prev) {
        speedSamplesRef.current[t.transferId] = {
          bytes: t.bytesTransferred,
          time: now,
          bps: 0,
        };
        result[t.transferId] = 0;
      } else {
        const dtSec = (now - prev.time) / 1000;
        const dBytes = t.bytesTransferred - prev.bytes;
        if (dtSec >= 0.25 && dBytes >= 0) {
          const bps = Math.round(dBytes / dtSec);
          speedSamplesRef.current[t.transferId] = {
            bytes: t.bytesTransferred,
            time: now,
            bps,
          };
          result[t.transferId] = bps;
        } else {
          result[t.transferId] = prev.bps;
        }
      }
    }
    return result;
  }, [transfers]);

  useEffect(() => {
    if (transfers.some((t) => t.state === 'running')) {
      setTransfersExpanded(true);
    }
  }, [transfers]);

  const breadcrumbs = useMemo(() => parseBreadcrumbs(currentPath), [currentPath]);
  const isAtRoot = !currentPath || currentPath === '/';
  const runningTransferCount = useMemo(
    () => transfers.filter((t) => t.state === 'running').length,
    [transfers],
  );
  const hasFinishedTransfers = useMemo(
    () => transfers.some((t) => t.state !== 'running'),
    [transfers],
  );

  const closeActiveModal = () => {
    setActiveModal(null);
  };

  const handleConfirmMkdir = async () => {
    const trimmed = mkdirName.trim();
    if (!trimmed) {
      return;
    }
    setMkdirBusy(true);
    try {
      await onMkdir(trimmed);
      setActiveModal(null);
      setMkdirName('');
    } catch {
      // Error surfaced via sftpStore.lastError
    } finally {
      setMkdirBusy(false);
    }
  };

  const openRenameFor = (entry: SftpFileEntry) => {
    setRenameValue(entry.name);
    setActiveModal({ kind: 'rename', entry });
  };

  const handleConfirmRename = async () => {
    if (activeModal?.kind !== 'rename') {
      return;
    }
    const targetEntry = activeModal.entry;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === targetEntry.name) {
      setActiveModal(null);
      return;
    }
    setRenameBusy(true);
    try {
      await onRename(targetEntry.path, trimmed);
      setActiveModal(null);
      setRenameValue('');
    } catch {
      // Error surfaced via sftpStore.lastError
    } finally {
      setRenameBusy(false);
    }
  };

  const confirmDeleteEntry = (entry: SftpFileEntry) => {
    setActiveModal(null);
    if (entry.isDir) {
      Alert.alert(
        'Delete Directory?',
        `Recursively delete "${entry.name}" and all files and subdirectories inside it? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete Recursively',
            style: 'destructive',
            onPress: () => {
              void Promise.resolve(onDelete(entry.path, true)).catch(() => {});
            },
          },
        ],
      );
    } else {
      Alert.alert(
        'Delete File?',
        `Delete "${entry.name}"? This cannot be undone.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              void Promise.resolve(onDelete(entry.path, false)).catch(() => {});
            },
          },
        ],
      );
    }
  };

  const handleEntryPress = (entry: SftpFileEntry) => {
    if (entry.isDir) {
      void Promise.resolve(onNavigate(entry.path)).catch(() => {});
    } else {
      setActiveModal({ kind: 'actions', entry });
    }
  };

  return (
    <View style={styles.container} testID="sftp-browser-view">
      {/* Breadcrumb Bar */}
      <View style={styles.breadcrumbBar} testID="sftp-breadcrumb-bar">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.breadcrumbScroll}
        >
          <Pressable
            style={[styles.crumbChip, isAtRoot && styles.crumbChipActive]}
            onPress={() => {
              void Promise.resolve(onNavigate('/')).catch(() => {});
            }}
            disabled={!isConnected || loadingDir}
            testID="sftp-breadcrumb-root"
          >
            <Text style={[styles.crumbText, isAtRoot && styles.crumbTextActive]}>/</Text>
          </Pressable>
          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.path}>
                <Ionicons name="chevron-forward" size={13} color={colors.textDim} />
                <Pressable
                  style={[styles.crumbChip, isLast && styles.crumbChipActive]}
                  onPress={() => {
                    void Promise.resolve(onNavigate(crumb.path)).catch(() => {});
                  }}
                  disabled={!isConnected || loadingDir}
                  testID={`sftp-breadcrumb-seg-${idx}`}
                >
                  <Text style={[styles.crumbText, isLast && styles.crumbTextActive]}>
                    {crumb.label}
                  </Text>
                </Pressable>
              </React.Fragment>
            );
          })}
        </ScrollView>
      </View>

      {/* Toolbar */}
      <View style={styles.toolbar} testID="sftp-toolbar">
        <Pressable
          style={[
            styles.toolBtn,
            (!isConnected || loadingDir || isAtRoot) && styles.toolBtnDisabled,
          ]}
          onPress={() => {
            void Promise.resolve(onUp()).catch(() => {});
          }}
          disabled={!isConnected || loadingDir || isAtRoot}
          testID="sftp-up-btn"
        >
          <Ionicons name="arrow-up-outline" size={15} color={colors.text} />
          <Text style={styles.toolBtnText}>Up</Text>
        </Pressable>

        <Pressable
          style={[styles.toolBtn, (!isConnected || loadingDir) && styles.toolBtnDisabled]}
          onPress={() => {
            void Promise.resolve(onRefresh()).catch(() => {});
          }}
          disabled={!isConnected || loadingDir}
          testID="sftp-refresh-btn"
        >
          <Ionicons name="refresh-outline" size={15} color={colors.text} />
          <Text style={styles.toolBtnText}>Refresh</Text>
        </Pressable>

        <Pressable
          style={[styles.toolBtn, !isConnected && styles.toolBtnDisabled]}
          onPress={() => {
            setMkdirName('');
            setActiveModal({ kind: 'mkdir' });
          }}
          disabled={!isConnected}
          testID="sftp-mkdir-btn"
        >
          <Ionicons name="folder-outline" size={15} color={colors.text} />
          <Text style={styles.toolBtnText}>New Folder</Text>
        </Pressable>

        <Pressable
          style={[styles.uploadBtn, !isConnected && styles.toolBtnDisabled]}
          onPress={() => {
            void Promise.resolve(onPickAndUpload()).catch(() => {});
          }}
          disabled={!isConnected}
          testID="sftp-upload-btn"
        >
          <Ionicons name="cloud-upload-outline" size={15} color={colors.bg} />
          <Text style={styles.uploadBtnText}>Upload</Text>
        </Pressable>
      </View>

      {/* Directory Entries */}
      <FlatList
        data={entries}
        keyExtractor={(item) => item.path}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        renderItem={({ item }) => {
          const iconName = item.isDir
            ? 'folder'
            : item.isSymlink
              ? 'link-outline'
              : 'document-text-outline';
          const iconColor = item.isDir
            ? colors.primary
            : item.isSymlink
              ? colors.info
              : colors.textMuted;
          const permDisplay = item.mode || item.modeOctal || '';
          const modDisplay = formatModTime(item.modTime);

          return (
            <Pressable
              style={({ pressed }) => [styles.entryRow, pressed && styles.entryRowPressed]}
              onPress={() => handleEntryPress(item)}
              testID={`sftp-entry-${item.name}`}
            >
              <View style={styles.entryIconWrap}>
                <Ionicons name={iconName} size={20} color={iconColor} />
              </View>

              <View style={styles.entryBody}>
                <View style={styles.entryTitleRow}>
                  <Text style={styles.entryName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.isSymlink && item.linkTarget ? (
                    <View style={styles.symlinkBadge} testID={`sftp-symlink-${item.name}`}>
                      <Text style={styles.symlinkText} numberOfLines={1}>
                        -&gt; {item.linkTarget}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <Text style={styles.entryMeta} numberOfLines={1}>
                  {item.isDir ? 'dir' : formatBytes(item.size)}
                  {permDisplay ? ` • ${permDisplay}` : ''}
                  {modDisplay ? ` • ${modDisplay}` : ''}
                </Text>
              </View>

              <Pressable
                style={styles.entryMenuBtn}
                onPress={() => setActiveModal({ kind: 'actions', entry: item })}
                hitSlop={8}
                testID={`sftp-entry-menu-${item.name}`}
                accessibilityLabel={`Actions for ${item.name}`}
              >
                <Ionicons name="ellipsis-vertical" size={17} color={colors.textMuted} />
              </Pressable>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <View style={styles.emptyDir} testID="sftp-empty-dir">
            {loadingDir ? (
              <>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={styles.emptyDirText}>Loading directory...</Text>
              </>
            ) : (
              <>
                <Ionicons name="folder-open-outline" size={28} color={colors.textDim} />
                <Text style={styles.emptyDirText}>
                  {isConnected ? 'Directory is empty.' : 'Waiting for SFTP connection...'}
                </Text>
              </>
            )}
          </View>
        }
      />

      {/* Collapsible Transfers Section */}
      {transfers.length > 0 ? (
        <View style={styles.transfersSection} testID="sftp-transfers-section">
          <View style={styles.transfersHeader}>
            <Pressable
              style={styles.transfersToggleBtn}
              onPress={() => setTransfersExpanded((prev) => !prev)}
              testID="sftp-transfers-toggle"
            >
              <Ionicons
                name={transfersExpanded ? 'chevron-down' : 'chevron-up'}
                size={16}
                color={colors.textMuted}
              />
              <Text style={styles.transfersTitle}>
                Transfers ({runningTransferCount > 0 ? `${runningTransferCount} active / ` : ''}
                {transfers.length})
              </Text>
            </Pressable>

            {hasFinishedTransfers ? (
              <Pressable
                onPress={onClearCompletedTransfers}
                style={styles.clearTransfersBtn}
                testID="sftp-transfers-clear-btn"
              >
                <Text style={styles.clearTransfersText}>Clear</Text>
              </Pressable>
            ) : null}
          </View>

          {transfersExpanded ? (
            <ScrollView style={styles.transfersList} nestedScrollEnabled>
              {transfers.map((t) => {
                const badge = getTransferStateStyle(t.state);
                const pct =
                  t.totalBytes > 0
                    ? Math.min(100, Math.round((t.bytesTransferred / t.totalBytes) * 100))
                    : t.state === 'completed'
                      ? 100
                      : 0;
                const bps = speedByTransferId[t.transferId] ?? 0;

                return (
                  <View
                    key={t.transferId}
                    style={styles.transferCard}
                    testID={`sftp-transfer-${t.transferId}`}
                  >
                    <View style={styles.transferTopRow}>
                      <Ionicons
                        name={
                          t.direction === 'upload'
                            ? 'cloud-upload-outline'
                            : 'cloud-download-outline'
                        }
                        size={16}
                        color={colors.primary}
                      />
                      <Text style={styles.transferName} numberOfLines={1}>
                        {t.fileName}
                      </Text>
                      <View style={[styles.transferBadge, { backgroundColor: badge.bg }]}>
                        <Text style={[styles.transferBadgeText, { color: badge.fg }]}>
                          {badge.label}
                        </Text>
                      </View>
                    </View>

                    <View style={styles.progressTrack}>
                      <View
                        style={[
                          styles.progressFill,
                          {
                            width: `${pct}%`,
                            backgroundColor:
                              t.state === 'error'
                                ? colors.danger
                                : t.state === 'cancelled'
                                  ? colors.warning
                                  : t.state === 'completed'
                                    ? colors.success
                                    : colors.primary,
                          },
                        ]}
                      />
                    </View>

                    <View style={styles.transferBottomRow}>
                      <View style={styles.transferStatsWrap}>
                        <Text style={styles.transferStatsText}>
                          {formatBytes(t.bytesTransferred)}
                          {t.totalBytes > 0 ? ` / ${formatBytes(t.totalBytes)} (${pct}%)` : ''}
                          {t.state === 'running' && bps > 0 ? ` • ${formatBytes(bps)}/s` : ''}
                        </Text>
                        {t.savedPath ? (
                          <Text style={styles.transferDetailText} numberOfLines={1}>
                            Saved: {t.savedPath}
                          </Text>
                        ) : t.detail ? (
                          <Text
                            style={[
                              styles.transferDetailText,
                              t.state === 'error' && { color: colors.danger },
                            ]}
                            numberOfLines={1}
                          >
                            {t.detail}
                          </Text>
                        ) : null}
                      </View>

                      <View style={styles.transferActions}>
                        {t.state === 'running' ? (
                          <Pressable
                            style={styles.cancelTransferBtn}
                            onPress={() => {
                              void Promise.resolve(onCancelTransfer(t.transferId)).catch(() => {});
                            }}
                            testID={`sftp-transfer-cancel-${t.transferId}`}
                          >
                            <Text style={styles.cancelTransferText}>Cancel</Text>
                          </Pressable>
                        ) : null}

                        {t.direction === 'download' &&
                        t.state === 'completed' &&
                        Boolean(t.localPath) ? (
                          <Pressable
                            style={styles.saveAsBtn}
                            onPress={() => {
                              void Promise.resolve(onSaveAs(t.localPath, t.fileName)).catch(() => {});
                            }}
                            testID={`sftp-transfer-save-as-${t.transferId}`}
                          >
                            <Ionicons name="download-outline" size={13} color={colors.primary} />
                            <Text style={styles.saveAsText}>Save As</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {/* Consolidated Single Modal (Action Sheet / New Folder / Rename) */}
      <Modal
        visible={activeModal !== null}
        transparent
        animationType="none"
        onRequestClose={closeActiveModal}
      >
        {activeModal?.kind === 'actions' ? (
          <Pressable style={styles.modalBackdrop} onPress={closeActiveModal}>
            <Pressable
              style={styles.actionSheet}
              onPress={() => {}}
              testID="sftp-entry-actions-modal"
            >
              <View style={styles.actionHeader}>
                <Text style={styles.actionTitle} numberOfLines={1}>
                  {activeModal.entry.name}
                </Text>
                <Text style={styles.actionSubtitle} numberOfLines={1}>
                  {activeModal.entry.path}
                </Text>
              </View>

              {activeModal.entry.isDir ? (
                <Pressable
                  style={styles.actionItem}
                  onPress={() => {
                    const path = activeModal.entry.path;
                    setActiveModal(null);
                    void Promise.resolve(onNavigate(path)).catch(() => {});
                  }}
                  testID="sftp-action-open"
                >
                  <Ionicons name="folder-open-outline" size={18} color={colors.primary} />
                  <Text style={styles.actionItemText}>Open Folder</Text>
                </Pressable>
              ) : (
                <>
                  <Pressable
                    style={styles.actionItem}
                    onPress={() => {
                      const path = activeModal.entry.path;
                      setActiveModal(null);
                      void Promise.resolve(onOpenTextFile(path)).catch(() => {});
                    }}
                    testID="sftp-action-edit"
                  >
                    <Ionicons name="document-text-outline" size={18} color={colors.primary} />
                    <Text style={styles.actionItemText}>View / Edit Text</Text>
                  </Pressable>

                  <Pressable
                    style={styles.actionItem}
                    onPress={() => {
                      const path = activeModal.entry.path;
                      setActiveModal(null);
                      void Promise.resolve(onDownload(path)).catch(() => {});
                    }}
                    testID="sftp-action-download"
                  >
                    <Ionicons name="cloud-download-outline" size={18} color={colors.success} />
                    <Text style={styles.actionItemText}>Download</Text>
                  </Pressable>
                </>
              )}

              <Pressable
                style={styles.actionItem}
                onPress={() => openRenameFor(activeModal.entry)}
                testID="sftp-action-rename"
              >
                <Ionicons name="create-outline" size={18} color={colors.text} />
                <Text style={styles.actionItemText}>Rename</Text>
              </Pressable>

              <Pressable
                style={styles.actionItem}
                onPress={() => confirmDeleteEntry(activeModal.entry)}
                testID="sftp-action-delete"
              >
                <Ionicons name="trash-outline" size={18} color={colors.danger} />
                <Text style={[styles.actionItemText, { color: colors.danger }]}>
                  {activeModal.entry.isDir ? 'Delete Folder...' : 'Delete File'}
                </Text>
              </Pressable>

              <Pressable
                style={styles.actionCancelBtn}
                onPress={closeActiveModal}
                testID="sftp-action-cancel"
              >
                <Text style={styles.actionCancelText}>Cancel</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        ) : activeModal?.kind === 'mkdir' ? (
          <View style={styles.modalBackdrop}>
            <View style={styles.promptSheet} testID="sftp-mkdir-modal">
              <Text style={styles.promptTitle}>New Folder</Text>
              <Text style={styles.promptSubtitle}>Create inside {currentPath || '/'}</Text>
              <TextInput
                style={styles.promptInput}
                value={mkdirName}
                onChangeText={setMkdirName}
                placeholder="folder-name"
                placeholderTextColor={colors.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                testID="sftp-mkdir-input"
              />
              <View style={styles.promptButtons}>
                <Pressable
                  style={styles.promptCancelBtn}
                  onPress={closeActiveModal}
                  disabled={mkdirBusy}
                >
                  <Text style={styles.promptCancelText}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={styles.promptConfirmBtn}
                  onPress={() => {
                    void handleConfirmMkdir();
                  }}
                  disabled={mkdirBusy || !mkdirName.trim()}
                  testID="sftp-mkdir-confirm-btn"
                >
                  <Text style={styles.promptConfirmText}>
                    {mkdirBusy ? 'Creating...' : 'Create'}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : activeModal?.kind === 'rename' ? (
          <View style={styles.modalBackdrop}>
            <View style={styles.promptSheet} testID="sftp-rename-modal">
              <Text style={styles.promptTitle}>Rename</Text>
              <Text style={styles.promptSubtitle}>{activeModal.entry.path}</Text>
              <TextInput
                style={styles.promptInput}
                value={renameValue}
                onChangeText={setRenameValue}
                placeholder="New name or full path"
                placeholderTextColor={colors.textDim}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                testID="sftp-rename-input"
              />
              <View style={styles.promptButtons}>
                <Pressable
                  style={styles.promptCancelBtn}
                  onPress={closeActiveModal}
                  disabled={renameBusy}
                >
                  <Text style={styles.promptCancelText}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={styles.promptConfirmBtn}
                  onPress={() => {
                    void handleConfirmRename();
                  }}
                  disabled={renameBusy || !renameValue.trim()}
                  testID="sftp-rename-confirm-btn"
                >
                  <Text style={styles.promptConfirmText}>
                    {renameBusy ? 'Renaming...' : 'Rename'}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        ) : null}
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    gap: 8,
  },
  breadcrumbBar: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  breadcrumbScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  crumbChip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    backgroundColor: colors.bg,
  },
  crumbChipActive: {
    backgroundColor: colors.primaryBg,
  },
  crumbText: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
    fontWeight: '600',
  },
  crumbTextActive: {
    color: colors.primary,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  toolBtnDisabled: {
    opacity: 0.45,
  },
  toolBtnText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  uploadBtn: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  uploadBtnText: {
    color: colors.bg,
    fontSize: 12,
    fontWeight: '700',
  },
  list: {
    flex: 1,
  },
  listContent: {
    gap: 6,
    paddingBottom: 10,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    gap: 10,
  },
  entryRowPressed: {
    backgroundColor: colors.surfaceElevated,
  },
  entryIconWrap: {
    width: 28,
    alignItems: 'center',
  },
  entryBody: {
    flex: 1,
    gap: 2,
  },
  entryTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  entryName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  symlinkBadge: {
    backgroundColor: colors.infoBg,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1,
    maxWidth: 160,
  },
  symlinkText: {
    color: colors.info,
    fontSize: 11,
    fontFamily: monoFont,
  },
  entryMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  entryMenuBtn: {
    padding: 4,
  },
  emptyDir: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 34,
    gap: 8,
  },
  emptyDirText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  transfersSection: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 10,
    gap: 8,
    maxHeight: 220,
  },
  transfersHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  transfersToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  transfersTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  clearTransfersBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  clearTransfersText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  transfersList: {
    maxHeight: 165,
  },
  transferCard: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 8,
    marginBottom: 6,
    gap: 6,
  },
  transferTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  transferName: {
    flex: 1,
    color: colors.text,
    fontSize: 12,
    fontWeight: '600',
  },
  transferBadge: {
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  transferBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  progressTrack: {
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.surfaceElevated,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 3,
  },
  transferBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  transferStatsWrap: {
    flex: 1,
    gap: 1,
  },
  transferStatsText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  transferDetailText: {
    color: colors.textDim,
    fontSize: 10,
    fontFamily: monoFont,
  },
  transferActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cancelTransferBtn: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  cancelTransferText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  saveAsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  saveAsText: {
    color: colors.primary,
    fontSize: 11,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.8)',
    justifyContent: 'center',
    padding: 20,
  },
  actionSheet: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 14,
    gap: 6,
  },
  actionHeader: {
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: 2,
  },
  actionTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  actionSubtitle: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  actionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 8,
  },
  actionItemText: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  actionCancelBtn: {
    marginTop: 4,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingVertical: 10,
    alignItems: 'center',
  },
  actionCancelText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  promptSheet: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    padding: 16,
    gap: 10,
  },
  promptTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
  },
  promptSubtitle: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: monoFont,
  },
  promptInput: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 14,
    fontFamily: monoFont,
  },
  promptButtons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
    marginTop: 4,
  },
  promptCancelBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  promptCancelText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  promptConfirmBtn: {
    backgroundColor: colors.primary,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  promptConfirmText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
});
