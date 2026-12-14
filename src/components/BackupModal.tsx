import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  exportEncryptedBackup,
  importEncryptedBackupFromContent,
  inspectEncryptedBackup,
  pickBackupFile,
  type BackupExportResult,
  type BackupImportResult,
  type BackupImportStrategy,
  type BackupPreview,
  type PickedBackupFile,
} from '../services/tsmaxCore';
import { portForwardActions } from '../state/portForwardStore';
import { settingsActions } from '../state/settingsStore';
import { tailscaleActions } from '../state/tailscaleStore';
import { terminalActions } from '../state/terminalStore';
import { colors, monoFont } from '../theme';

export interface BackupModalProps {
  visible: boolean;
  onClose: () => void;
}

type BackupMode = 'export' | 'import';

function formatBackupError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('ERR_BACKUP_WRONG_PASSPHRASE')) {
    return 'Incorrect backup passphrase. Please verify and try again.';
  }
  if (raw.includes('ERR_BACKUP_INVALID_FORMAT')) {
    return 'Invalid or corrupted backup file format.';
  }
  if (raw.includes('ERR_BIOMETRIC_CANCELLED')) {
    return 'Biometric verification was cancelled.';
  }
  if (raw.includes('ERR_BIOMETRIC_FAILED')) {
    return 'Biometric verification failed. Please try again.';
  }
  return raw;
}

export const BackupModal: React.FC<BackupModalProps> = ({ visible, onClose }) => {
  const [mode, setMode] = useState<BackupMode>('export');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Export state
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [includePrivateKeys, setIncludePrivateKeys] = useState(true);
  const [exportResult, setExportResult] = useState<BackupExportResult | null>(null);
  const [exportStatusNote, setExportStatusNote] = useState<string | null>(null);

  // Import state
  const [pickedFile, setPickedFile] = useState<PickedBackupFile | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [strategy, setStrategy] = useState<BackupImportStrategy>('merge');
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  const [importResult, setImportResult] = useState<BackupImportResult | null>(null);

  const prevVisibleRef = useRef(false);

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (justOpened) {
      setMode('export');
      setBusy(false);
      setError(null);
      setExportPassphrase('');
      setConfirmPassphrase('');
      setIncludePrivateKeys(true);
      setExportResult(null);
      setExportStatusNote(null);
      setPickedFile(null);
      setImportPassphrase('');
      setStrategy('merge');
      setPreview(null);
      setImportResult(null);
    }
  }, [visible]);

  const handleExport = async () => {
    setError(null);
    setExportResult(null);
    setExportStatusNote(null);

    if (!exportPassphrase.trim()) {
      setError('Enter a passphrase to encrypt the backup.');
      return;
    }
    if (exportPassphrase !== confirmPassphrase) {
      setError('Passphrases do not match.');
      return;
    }

    setBusy(true);
    try {
      const result = await exportEncryptedBackup({
        passphrase: exportPassphrase,
        includePrivateKeys,
        settingsSnapshotJson: settingsActions.getSettingsSnapshotJson(),
      });
      if (!result.exported) {
        setExportStatusNote('Backup export cancelled.');
      } else {
        setExportResult(result);
        setExportPassphrase('');
        setConfirmPassphrase('');
      }
    } catch (err) {
      setError(formatBackupError(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickBackup = async () => {
    setError(null);
    setPreview(null);
    setImportResult(null);
    try {
      const file = await pickBackupFile();
      if (file) {
        setPickedFile(file);
      }
    } catch (err) {
      setError(formatBackupError(err));
    }
  };

  const handleInspect = async () => {
    setError(null);
    setPreview(null);
    setImportResult(null);

    if (!pickedFile) {
      setError('Choose a .tsmaxbackup file first.');
      return;
    }
    if (!importPassphrase.trim()) {
      setError('Enter the backup passphrase.');
      return;
    }

    setBusy(true);
    try {
      const info = await inspectEncryptedBackup(pickedFile.content, importPassphrase);
      setPreview(info);
    } catch (err) {
      setError(formatBackupError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    setError(null);
    setImportResult(null);

    if (!pickedFile) {
      setError('Choose a .tsmaxbackup file first.');
      return;
    }
    if (!importPassphrase.trim()) {
      setError('Enter the backup passphrase.');
      return;
    }

    setBusy(true);
    try {
      const result = await importEncryptedBackupFromContent(
        pickedFile.content,
        importPassphrase,
        strategy,
      );
      if (result.restoredSettingsJson) {
        settingsActions.applyRestoredSettings(result.restoredSettingsJson);
      }
      if (Array.isArray(result.tailnetServers) && result.tailnetServers.length > 0) {
        settingsActions.mergeCustomControlUrls(result.tailnetServers);
        tailscaleActions.mergeCustomControlUrls(result.tailnetServers);
      }
      await Promise.allSettled([
        terminalActions.loadKeysAndProfiles(),
        portForwardActions.loadRules(),
        tailscaleActions.refreshStatus(),
      ]);
      setImportResult(result);
      setImportPassphrase('');
    } catch (err) {
      setError(formatBackupError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="backup-modal">
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Encrypted Backup</Text>
              <Text style={styles.subtitle}>
                Argon2id + AES-256-GCM configuration &amp; credential archive
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={styles.closeBtn}
              testID="backup-modal-close"
              accessibilityLabel="Close Encrypted Backup"
            >
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <View style={styles.tabsRow}>
            <Pressable
              style={[styles.tabBtn, mode === 'export' && styles.tabBtnActive]}
              onPress={() => {
                setMode('export');
                setError(null);
              }}
              testID="backup-tab-export"
            >
              <Ionicons
                name="cloud-upload-outline"
                size={15}
                color={mode === 'export' ? colors.primary : colors.textMuted}
              />
              <Text style={[styles.tabText, mode === 'export' && styles.tabTextActive]}>
                Export Backup
              </Text>
            </Pressable>

            <Pressable
              style={[styles.tabBtn, mode === 'import' && styles.tabBtnActive]}
              onPress={() => {
                setMode('import');
                setError(null);
              }}
              testID="backup-tab-import"
            >
              <Ionicons
                name="cloud-download-outline"
                size={15}
                color={mode === 'import' ? colors.primary : colors.textMuted}
              />
              <Text style={[styles.tabText, mode === 'import' && styles.tabTextActive]}>
                Import Backup
              </Text>
            </Pressable>
          </View>

          {error ? (
            <View style={styles.errorBanner} testID="backup-modal-error">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
          >
            {mode === 'export' ? (
              <View style={styles.section} testID="backup-export-section">
                <Text style={styles.label}>Backup Passphrase</Text>
                <TextInput
                  style={styles.input}
                  value={exportPassphrase}
                  onChangeText={(val) => {
                    setExportPassphrase(val);
                    setError(null);
                  }}
                  placeholder="Strong backup passphrase"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry
                  testID="backup-export-passphrase-input"
                />

                <Text style={styles.label}>Confirm Passphrase</Text>
                <TextInput
                  style={styles.input}
                  value={confirmPassphrase}
                  onChangeText={(val) => {
                    setConfirmPassphrase(val);
                    setError(null);
                  }}
                  placeholder="Re-enter passphrase"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry
                  testID="backup-export-confirm-input"
                />

                <View style={styles.switchRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.switchTitle}>Include SSH Private Keys</Text>
                    <Text style={styles.switchSub}>
                      Exports encrypted private key PEMs in the bundle
                    </Text>
                  </View>
                  <Switch
                    value={includePrivateKeys}
                    onValueChange={setIncludePrivateKeys}
                    testID="backup-include-keys-switch"
                    trackColor={{ false: colors.border, true: colors.primaryDark }}
                    thumbColor={includePrivateKeys ? colors.primary : colors.textMuted}
                  />
                </View>

                <Pressable
                  style={[styles.primaryBtn, busy && styles.btnDisabled]}
                  onPress={() => {
                    void handleExport();
                  }}
                  disabled={busy}
                  testID="backup-export-submit-btn"
                >
                  {busy ? (
                    <ActivityIndicator size="small" color={colors.bg} />
                  ) : (
                    <Ionicons name="shield-checkmark-outline" size={17} color={colors.bg} />
                  )}
                  <Text style={styles.primaryBtnText}>
                    {busy ? 'Encrypting & Exporting...' : 'Export Encrypted Backup'}
                  </Text>
                </Pressable>

                {exportStatusNote ? (
                  <View style={styles.infoBox}>
                    <Text style={styles.infoText}>{exportStatusNote}</Text>
                  </View>
                ) : null}

                {exportResult ? (
                  <View style={styles.resultBox} testID="backup-export-result">
                    <Text style={styles.resultTitle}>
                      Backup Exported{exportResult.fileName ? `: ${exportResult.fileName}` : ''}
                    </Text>
                    <Text style={styles.resultMeta}>
                      Profiles: {exportResult.profileCount} • SSH Keys: {exportResult.keyCount} •
                      Port Forwards: {exportResult.ruleCount} • Custom Tailnets:{' '}
                      {exportResult.tailnetCount}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={styles.section} testID="backup-import-section">
                <Pressable
                  style={styles.pickBtn}
                  onPress={() => {
                    void handlePickBackup();
                  }}
                  disabled={busy}
                  testID="backup-pick-file-btn"
                >
                  <Ionicons name="document-outline" size={17} color={colors.primary} />
                  <Text style={styles.pickBtnText}>
                    {pickedFile ? 'Change Backup File' : 'Choose Backup File (.tsmaxbackup)'}
                  </Text>
                </Pressable>

                {pickedFile ? (
                  <View style={styles.fileChip} testID="backup-picked-filename">
                    <Ionicons name="checkmark-circle-outline" size={15} color={colors.success} />
                    <Text style={styles.fileChipText} numberOfLines={1}>
                      {pickedFile.name}
                    </Text>
                  </View>
                ) : null}

                <Text style={styles.label}>Backup Passphrase</Text>
                <TextInput
                  style={styles.input}
                  value={importPassphrase}
                  onChangeText={(val) => {
                    setImportPassphrase(val);
                    setError(null);
                  }}
                  placeholder="Enter backup passphrase"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry
                  testID="backup-import-passphrase-input"
                />

                <Text style={styles.label}>Import Strategy</Text>
                <View style={styles.strategyRow}>
                  <Pressable
                    style={[
                      styles.strategyChip,
                      strategy === 'merge' && styles.strategyChipActive,
                    ]}
                    onPress={() => setStrategy('merge')}
                    testID="backup-strategy-merge"
                  >
                    <Text
                      style={[
                        styles.strategyTitle,
                        strategy === 'merge' && styles.strategyTitleActive,
                      ]}
                    >
                      Merge
                    </Text>
                    <Text style={styles.strategySub}>
                      Keep existing, deduplicate keys
                    </Text>
                  </Pressable>

                  <Pressable
                    style={[
                      styles.strategyChip,
                      strategy === 'overwrite' && styles.strategyChipActive,
                    ]}
                    onPress={() => setStrategy('overwrite')}
                    testID="backup-strategy-overwrite"
                  >
                    <Text
                      style={[
                        styles.strategyTitle,
                        strategy === 'overwrite' && styles.strategyTitleActive,
                      ]}
                    >
                      Overwrite
                    </Text>
                    <Text style={styles.strategySub}>
                      Replace existing profiles &amp; rules
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.importActions}>
                  <Pressable
                    style={[styles.secondaryBtn, busy && styles.btnDisabled]}
                    onPress={() => {
                      void handleInspect();
                    }}
                    disabled={busy}
                    testID="backup-inspect-btn"
                  >
                    <Text style={styles.secondaryBtnText}>Preview</Text>
                  </Pressable>

                  <Pressable
                    style={[styles.primaryBtn, { flex: 1 }, busy && styles.btnDisabled]}
                    onPress={() => {
                      void handleImport();
                    }}
                    disabled={busy}
                    testID="backup-import-submit-btn"
                  >
                    {busy ? (
                      <ActivityIndicator size="small" color={colors.bg} />
                    ) : (
                      <Ionicons name="download-outline" size={17} color={colors.bg} />
                    )}
                    <Text style={styles.primaryBtnText}>
                      {busy ? 'Importing...' : 'Restore Backup'}
                    </Text>
                  </Pressable>
                </View>

                {preview ? (
                  <View style={styles.previewBox} testID="backup-preview-card">
                    <Text style={styles.previewTitle}>
                      Backup Preview (v{preview.version})
                    </Text>
                    <Text style={styles.resultMeta}>
                      Exported: {preview.exportedAt}
                    </Text>
                    <Text style={styles.resultMeta}>
                      Profiles: {preview.profileCount} • SSH Keys: {preview.keyCount}{' '}
                      ({preview.includePrivateKeys ? 'with private keys' : 'metadata only'})
                    </Text>
                    <Text style={styles.resultMeta}>
                      Port Forwards: {preview.ruleCount} • Custom Tailnets:{' '}
                      {preview.tailnetServers.length} • Settings:{' '}
                      {preview.hasSettings ? 'Included' : 'No'}
                    </Text>
                  </View>
                ) : null}

                {importResult ? (
                  <View style={styles.resultBox} testID="backup-import-result">
                    <Text style={styles.resultTitle}>
                      Backup Restored ({importResult.strategy})
                    </Text>
                    <Text style={styles.resultMeta}>
                      Profiles: {importResult.profilesImported} • Keys Imported:{' '}
                      {importResult.keysImported} (Skipped: {importResult.keysSkipped}) •
                      Rules: {importResult.rulesImported} • Tailnets:{' '}
                      {importResult.tailnetServersFound}
                    </Text>
                  </View>
                ) : null}
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.8)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: colors.border,
    maxHeight: '90%',
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    padding: 4,
  },
  tabsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingVertical: 9,
  },
  tabBtnActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  tabText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  tabTextActive: {
    color: colors.primary,
    fontWeight: '700',
  },
  errorBanner: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 9,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  scroll: {
    maxHeight: 480,
  },
  scrollContent: {
    paddingBottom: 18,
  },
  section: {
    gap: 10,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    color: colors.text,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 14,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    padding: 11,
  },
  switchTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  switchSub: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  btnDisabled: {
    opacity: 0.65,
  },
  pickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 10,
    paddingVertical: 11,
  },
  pickBtnText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  fileChipText: {
    flex: 1,
    color: colors.text,
    fontSize: 12,
    fontFamily: monoFont,
  },
  strategyRow: {
    flexDirection: 'row',
    gap: 8,
  },
  strategyChip: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    padding: 10,
    gap: 2,
  },
  strategyChipActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  strategyTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '700',
  },
  strategyTitleActive: {
    color: colors.primary,
  },
  strategySub: {
    color: colors.textMuted,
    fontSize: 11,
  },
  importActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 2,
  },
  infoBox: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    padding: 10,
  },
  infoText: {
    color: colors.textMuted,
    fontSize: 12,
  },
  previewBox: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.primaryDark,
    borderRadius: 10,
    padding: 11,
    gap: 4,
  },
  previewTitle: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  resultBox: {
    backgroundColor: colors.successBg,
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: 10,
    padding: 11,
    gap: 4,
  },
  resultTitle: {
    color: colors.success,
    fontSize: 13,
    fontWeight: '700',
  },
  resultMeta: {
    color: colors.text,
    fontSize: 12,
    fontFamily: monoFont,
  },
});
