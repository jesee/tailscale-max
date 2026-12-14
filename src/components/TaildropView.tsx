import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTaildropStore, type TaildropTransferItem } from '../state/taildropStore';
import { useTailscaleStore } from '../state/tailscaleStore';
import { colors, monoFont } from '../theme';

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

function formatDateTime(raw: string | number | undefined): string {
  if (!raw) {
    return '';
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) {
    return String(raw);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function getTransferBadgeStyle(state: TaildropTransferItem['state']) {
  switch (state) {
    case 'completed':
      return { bg: colors.successBg, fg: colors.success, label: 'Completed' };
    case 'cancelled':
      return { bg: colors.warningBg, fg: colors.warning, label: 'Cancelled' };
    case 'error':
      return { bg: colors.dangerBg, fg: colors.danger, label: 'Error' };
    case 'receiving':
      return { bg: colors.infoBg, fg: colors.info, label: 'Receiving' };
    case 'running':
    default:
      return { bg: colors.primaryBg, fg: colors.primary, label: 'Sending' };
  }
}

export const TaildropView: React.FC = () => {
  const taildrop = useTaildropStore();
  const tailscale = useTailscaleStore();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    const sub = taildrop.initListeners();
    void taildrop.refreshTargets().catch(() => {});
    void taildrop.refreshReceived().catch(() => {});
    return () => {
      sub.remove();
    };
  }, []);

  const onlineTargets = useMemo(
    () => taildrop.targets.filter((t) => t.online !== false),
    [taildrop.targets],
  );

  const selectedTarget = useMemo(() => {
    if (!taildrop.selectedTargetId) {
      return null;
    }
    return (
      taildrop.targets.find(
        (t) =>
          t.stableId === taildrop.selectedTargetId ||
          t.nodeId === taildrop.selectedTargetId,
      ) ?? null
    );
  }, [taildrop.targets, taildrop.selectedTargetId]);

  const hasFinishedTransfers = useMemo(
    () => taildrop.transfers.some((t) => t.state !== 'running' && t.state !== 'receiving'),
    [taildrop.transfers],
  );

  const handleRefresh = () => {
    setStatusMessage(null);
    void taildrop.refreshTargets().catch(() => {});
    void taildrop.refreshReceived().catch(() => {});
  };

  const handlePickAndSend = async () => {
    setStatusMessage(null);
    try {
      const transferId = await taildrop.pickAndSendToPeer(taildrop.selectedTargetId);
      if (transferId) {
        setStatusMessage(
          `Sending file to ${selectedTarget?.hostName || selectedTarget?.name || taildrop.selectedTargetId}...`,
        );
      }
    } catch {
      // Error surfaced via taildrop.lastError
    }
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.container}
      testID="taildrop-view"
    >
      {taildrop.lastError ? (
        <View style={styles.errorBanner} testID="taildrop-error-banner">
          <Text style={styles.errorText}>{taildrop.lastError}</Text>
          <Pressable onPress={taildrop.clearError} testID="taildrop-dismiss-error-btn">
            <Ionicons name="close" size={16} color={colors.danger} />
          </Pressable>
        </View>
      ) : null}

      {statusMessage ? (
        <View style={styles.statusBanner} testID="taildrop-status-banner">
          <Ionicons name="paper-plane-outline" size={15} color={colors.primary} />
          <Text style={styles.statusBannerText}>{statusMessage}</Text>
          <Pressable onPress={() => setStatusMessage(null)}>
            <Ionicons name="close" size={15} color={colors.primary} />
          </Pressable>
        </View>
      ) : null}

      {/* Send Section */}
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleWrap}>
            <Ionicons name="paper-plane-outline" size={17} color={colors.primary} />
            <Text style={styles.cardTitle}>Send File via Taildrop</Text>
          </View>
          <Pressable
            style={styles.refreshBtn}
            onPress={handleRefresh}
            testID="taildrop-refresh-btn"
          >
            {taildrop.loadingTargets || taildrop.loadingReceived ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Ionicons name="refresh-outline" size={15} color={colors.primary} />
            )}
            <Text style={styles.refreshBtnText}>Refresh</Text>
          </Pressable>
        </View>

        <Text style={styles.sectionLabel}>Target Device</Text>

        {onlineTargets.length === 0 ? (
          <View style={styles.emptyBox} testID="taildrop-no-targets">
            <Text style={styles.emptyText}>
              {tailscale.status.tailnetConnected
                ? 'No online Taildrop target devices available in this Tailnet.'
                : 'Tailscale is not connected. Start Tailscale on the Nodes tab and tap Refresh.'}
            </Text>
          </View>
        ) : (
          <View style={styles.targetsList}>
            {onlineTargets.map((target) => {
              const targetKey = target.stableId || target.nodeId;
              const isSelected =
                Boolean(taildrop.selectedTargetId) &&
                (taildrop.selectedTargetId === target.stableId ||
                  taildrop.selectedTargetId === target.nodeId);

              return (
                <Pressable
                  key={targetKey}
                  style={[styles.targetCard, isSelected && styles.targetCardSelected]}
                  onPress={() => taildrop.selectTarget(targetKey)}
                  testID={`taildrop-target-${targetKey}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                >
                  <View style={styles.targetInfo}>
                    <View style={styles.targetNameRow}>
                      <View style={styles.onlineDot} />
                      <Text style={styles.targetName} numberOfLines={1}>
                        {target.hostName || target.name}
                      </Text>
                      {target.os ? (
                        <View style={styles.osBadge}>
                          <Text style={styles.osBadgeText}>{target.os}</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.targetMeta} numberOfLines={1}>
                      {target.tailscaleIPs[0] || target.dnsName || targetKey}
                    </Text>
                  </View>
                  <Ionicons
                    name={isSelected ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={isSelected ? colors.primary : colors.textDim}
                  />
                </Pressable>
              );
            })}
          </View>
        )}

        <Pressable
          style={styles.sendBtn}
          onPress={() => {
            void handlePickAndSend();
          }}
          testID="taildrop-send-btn"
        >
          <Ionicons name="document-attach-outline" size={17} color={colors.bg} />
          <Text style={styles.sendBtnText}>
            {selectedTarget
              ? `Choose File & Send to ${selectedTarget.hostName || selectedTarget.name}`
              : 'Choose File & Send'}
          </Text>
        </Pressable>
      </View>

      {/* Active & Recent Transfers */}
      {taildrop.transfers.length > 0 ? (
        <View style={styles.card} testID="taildrop-transfers-section">
          <View style={styles.cardHeader}>
            <Text style={styles.cardTitle}>
              Transfers ({taildrop.transfers.length})
            </Text>
            {hasFinishedTransfers ? (
              <Pressable
                onPress={taildrop.clearCompletedTransfers}
                testID="taildrop-clear-transfers-btn"
              >
                <Text style={styles.clearLink}>Clear</Text>
              </Pressable>
            ) : null}
          </View>

          {taildrop.transfers.map((t) => {
            const badge = getTransferBadgeStyle(t.state);
            const pct =
              t.totalBytes > 0
                ? Math.min(100, Math.round((t.bytesTransferred / t.totalBytes) * 100))
                : t.state === 'completed'
                  ? 100
                  : 0;

            return (
              <View
                key={t.transferId}
                style={styles.transferCard}
                testID={`taildrop-transfer-${t.transferId}`}
              >
                <View style={styles.transferTop}>
                  <Ionicons
                    name={
                      t.direction === 'send' ? 'paper-plane-outline' : 'download-outline'
                    }
                    size={15}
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

                <View style={styles.transferBottom}>
                  <View style={styles.transferStatsCol}>
                    <Text style={styles.transferStats}>
                      {t.direction === 'send' ? 'To' : 'From'}{' '}
                      {t.peerName || t.peerId || 'Tailnet peer'} •{' '}
                      {formatBytes(t.bytesTransferred)}
                      {t.totalBytes > 0 ? ` / ${formatBytes(t.totalBytes)} (${pct}%)` : ''}
                    </Text>
                    {t.savedPath ? (
                      <Text style={styles.transferDetail} numberOfLines={1}>
                        Saved: {t.savedPath}
                      </Text>
                    ) : t.detail ? (
                      <Text
                        style={[
                          styles.transferDetail,
                          t.state === 'error' && { color: colors.danger },
                        ]}
                        numberOfLines={2}
                      >
                        {t.detail}
                      </Text>
                    ) : null}
                  </View>

                  {t.direction === 'send' && t.state === 'running' ? (
                    <Pressable
                      style={styles.cancelBtn}
                      onPress={() => {
                        void taildrop.cancelSend(t.transferId).catch(() => {});
                      }}
                      testID={`taildrop-cancel-${t.transferId}`}
                    >
                      <Text style={styles.cancelBtnText}>Cancel</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {/* Received Files */}
      <View style={styles.card} testID="taildrop-received-section">
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleWrap}>
            <Ionicons name="archive-outline" size={17} color={colors.primary} />
            <Text style={styles.cardTitle}>
              Received Files ({taildrop.receivedFiles.length})
            </Text>
          </View>
        </View>

        {taildrop.receivedFiles.length === 0 ? (
          <View style={styles.emptyBox} testID="taildrop-no-received">
            <Text style={styles.emptyText}>
              No received Taildrop files yet. Incoming files from other Tailnet devices are saved automatically.
            </Text>
          </View>
        ) : (
          taildrop.receivedFiles.map((file) => {
            const openTarget = file.localPath || file.exportedUri || '';
            const deleteTarget = file.id || file.localPath;
            return (
              <View
                key={file.id}
                style={styles.receivedCard}
                testID={`taildrop-received-${file.id}`}
              >
                <View style={styles.receivedHeader}>
                  <Ionicons name="document-outline" size={18} color={colors.primary} />
                  <View style={styles.receivedBody}>
                    <Text style={styles.receivedName} numberOfLines={1}>
                      {file.fileName}
                    </Text>
                    <Text style={styles.receivedMeta} numberOfLines={1}>
                      From {file.senderName || file.senderId || 'Peer'} •{' '}
                      {formatBytes(file.size)}
                      {file.receivedAt ? ` • ${formatDateTime(file.receivedAt)}` : ''}
                    </Text>
                    {file.savedPath ? (
                      <Text style={styles.receivedPath} numberOfLines={1}>
                        {file.savedPath}
                      </Text>
                    ) : null}
                  </View>
                </View>

                <View style={styles.receivedActions}>
                  <Pressable
                    style={styles.actionBtn}
                    onPress={() => {
                      void taildrop.openReceived(openTarget).catch(() => {});
                    }}
                    testID={`taildrop-open-${file.id}`}
                  >
                    <Ionicons name="open-outline" size={14} color={colors.primary} />
                    <Text style={styles.actionBtnText}>Open</Text>
                  </Pressable>

                  <Pressable
                    style={styles.actionBtn}
                    onPress={() => {
                      void taildrop
                        .shareReceived(openTarget, file.fileName)
                        .catch(() => {});
                    }}
                    testID={`taildrop-share-${file.id}`}
                  >
                    <Ionicons name="share-outline" size={14} color={colors.text} />
                    <Text style={[styles.actionBtnText, { color: colors.text }]}>Share</Text>
                  </Pressable>

                  <Pressable
                    style={styles.deleteBtn}
                    onPress={() => {
                      void taildrop.deleteReceived(deleteTarget).catch(() => {});
                    }}
                    testID={`taildrop-delete-${file.id}`}
                  >
                    <Ionicons name="trash-outline" size={14} color={colors.danger} />
                    <Text style={styles.deleteBtnText}>Delete</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  container: {
    gap: 12,
    paddingBottom: 24,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  statusBannerText: {
    flex: 1,
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  cardTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  refreshBtnText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  emptyBox: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 12,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 18,
  },
  targetsList: {
    gap: 6,
  },
  targetCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  targetCardSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primaryBg,
  },
  targetInfo: {
    flex: 1,
    gap: 2,
  },
  targetNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  onlineDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  targetName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  osBadge: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  osBadgeText: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'capitalize',
  },
  targetMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    marginLeft: 13,
  },
  sendBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 11,
    paddingHorizontal: 14,
  },
  sendBtnText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
  clearLink: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  transferCard: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    padding: 9,
    gap: 6,
  },
  transferTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  transferName: {
    flex: 1,
    color: colors.text,
    fontSize: 13,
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
  transferBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  transferStatsCol: {
    flex: 1,
    gap: 2,
  },
  transferStats: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  transferDetail: {
    color: colors.textDim,
    fontSize: 11,
    fontFamily: monoFont,
  },
  cancelBtn: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  cancelBtnText: {
    color: colors.danger,
    fontSize: 11,
    fontWeight: '700',
  },
  receivedCard: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    padding: 10,
    gap: 8,
  },
  receivedHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  receivedBody: {
    flex: 1,
    gap: 2,
  },
  receivedName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  receivedMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  receivedPath: {
    color: colors.textDim,
    fontSize: 10,
    fontFamily: monoFont,
  },
  receivedActions: {
    flexDirection: 'row',
    gap: 8,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 7,
    paddingVertical: 6,
  },
  actionBtnText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 7,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  deleteBtnText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
});
