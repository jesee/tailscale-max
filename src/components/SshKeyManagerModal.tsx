import React, { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import {
  copyToClipboard,
  pickSshKeyFile,
  type PickedSshKeyFile,
  type SshKeyMeta,
} from '../services/tsmaxCore';
import { terminalActions } from '../state/terminalStore';
import { colors, monoFont } from '../theme';
import { parseImportedSshKeyFile } from '../utils/sshKeyImport';

export interface SshKeyManagerModalProps {
  visible: boolean;
  keys: SshKeyMeta[];
  onClose: () => void;
  onGenerateKey: (
    algorithm: 'ed25519' | 'rsa4096',
    name: string,
    passphrase?: string,
  ) => Promise<SshKeyMeta>;
  onImportKey: (
    privateKeyPem: string,
    passphrase: string,
    name: string,
  ) => Promise<SshKeyMeta>;
  onDeleteKey: (keyId: string) => Promise<void>;
  onExportPrivateKey?: (keyId: string) => Promise<string>;
  onPickKeyFile?: () => Promise<PickedSshKeyFile | null>;
}

type ManagerMode = 'list' | 'generate' | 'import';

export const SshKeyManagerModal: React.FC<SshKeyManagerModalProps> = ({
  visible,
  keys,
  onClose,
  onGenerateKey,
  onImportKey,
  onDeleteKey,
  onExportPrivateKey,
  onPickKeyFile,
}) => {
  const [mode, setMode] = useState<ManagerMode>('list');
  const [algorithm, setAlgorithm] = useState<'ed25519' | 'rsa4096'>('ed25519');
  const [keyName, setKeyName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [pemInput, setPemInput] = useState('');
  const [pickingFile, setPickingFile] = useState(false);
  const [importedFileMeta, setImportedFileMeta] = useState<{
    fileName: string;
    encrypted: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [expandedPubKeyId, setExpandedPubKeyId] = useState<string | null>(null);
  const [exportedPrivateKey, setExportedPrivateKey] = useState<{
    keyId: string;
    pem: string;
  } | null>(null);
  const [exportingKeyId, setExportingKeyId] = useState<string | null>(null);

  const prevVisibleRef = useRef(false);

  const resetForms = () => {
    setKeyName('');
    setPassphrase('');
    setPemInput('');
    setImportedFileMeta(null);
    setError(null);
  };

  useEffect(() => {
    const justOpened = visible && !prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (justOpened) {
      setMode('list');
      setAlgorithm('ed25519');
      setStatusMessage(null);
      setExpandedPubKeyId(null);
      setExportedPrivateKey(null);
      setExportingKeyId(null);
      resetForms();
    } else if (!visible) {
      setExportedPrivateKey(null);
      setExportingKeyId(null);
    }
  }, [visible]);

  const handleGenerate = async () => {
    const trimmedName = keyName.trim();
    if (!trimmedName) {
      setError('Key name is required.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const created = await onGenerateKey(algorithm, trimmedName, passphrase || undefined);
      setStatusMessage(`Generated ${created.algorithm} key "${created.name}".`);
      resetForms();
      setMode('list');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePickKeyFile = async () => {
    setPickingFile(true);
    setError(null);
    setStatusMessage(null);
    try {
      const picker = onPickKeyFile ?? pickSshKeyFile;
      const picked = await picker();
      if (!picked) {
        return;
      }
      const parsed = parseImportedSshKeyFile(picked.name, picked.content);
      setKeyName(parsed.suggestedName);
      setPemInput(parsed.privateKeyPem);
      setImportedFileMeta({
        fileName: parsed.sourceFileName,
        encrypted: parsed.encrypted,
      });
      if (parsed.encrypted) {
        setStatusMessage(
          `Loaded "${parsed.suggestedName}" from ${parsed.sourceFileName}. Enter passphrase below, then tap Import Key.`,
        );
      } else {
        setStatusMessage(
          `Loaded "${parsed.suggestedName}" from ${parsed.sourceFileName}. Review or tap Import Key to save.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPickingFile(false);
    }
  };

  const handleImport = async () => {
    const trimmedName = keyName.trim();
    const trimmedPem = pemInput.trim();
    if (!trimmedName) {
      setError('Key name is required.');
      return;
    }
    if (!trimmedPem || !trimmedPem.includes('PRIVATE KEY')) {
      setError('Paste a valid PEM or OpenSSH private key block.');
      return;
    }
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    try {
      const imported = await onImportKey(trimmedPem, passphrase, trimmedName);
      setStatusMessage(`Imported key "${imported.name}" (${imported.fingerprint}).`);
      resetForms();
      setMode('list');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (keyId: string) => {
    setError(null);
    setStatusMessage(null);
    if (exportedPrivateKey?.keyId === keyId) {
      setExportedPrivateKey(null);
    }
    try {
      await onDeleteKey(keyId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTogglePrivateKey = async (key: SshKeyMeta) => {
    if (exportedPrivateKey?.keyId === key.id) {
      setExportedPrivateKey(null);
      return;
    }
    setError(null);
    setStatusMessage(null);
    setExportingKeyId(key.id);
    try {
      const exporter = onExportPrivateKey ?? ((id: string) => terminalActions.exportSshPrivateKey(id));
      const pem = await exporter(key.id);
      setExportedPrivateKey({ keyId: key.id, pem });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      if (raw.includes('ERR_BIOMETRIC_CANCELLED')) {
        setError('Biometric verification cancelled. Private key export was blocked.');
      } else if (raw.includes('ERR_BIOMETRIC_FAILED')) {
        setError('Biometric verification failed. Unable to export private key.');
      } else {
        setError(raw);
      }
    } finally {
      setExportingKeyId(null);
    }
  };

  const handleCopyPrivateKey = async (key: SshKeyMeta, pem: string) => {
    setError(null);
    try {
      await copyToClipboard(pem);
      setStatusMessage(`Copied private key "${key.name}" to clipboard.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSharePublicKey = async (key: SshKeyMeta) => {
    setExpandedPubKeyId(expandedPubKeyId === key.id ? null : key.id);
    try {
      await Share.share({
        message: key.publicKey,
        title: `${key.name} Public Key`,
      });
    } catch {
      // Fallback: public key remains selectable in expanded view
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="ssh-key-manager-modal">
          <View style={styles.header}>
            <Text style={styles.title}>SSH Key Manager</Text>
            <Pressable onPress={onClose} testID="key-manager-close">
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <View style={styles.tabsRow}>
            {(['list', 'generate', 'import'] as const).map((m) => (
              <Pressable
                key={m}
                style={[styles.modeTab, mode === m && styles.modeTabActive]}
                onPress={() => {
                  setMode(m);
                  setError(null);
                }}
                testID={`key-tab-${m}`}
              >
                <Text style={[styles.modeTabText, mode === m && styles.modeTabTextActive]}>
                  {m === 'list' ? `Keys (${keys.length})` : m === 'generate' ? 'Generate' : 'Import'}
                </Text>
              </Pressable>
            ))}
          </View>

          {error ? (
            <View style={styles.errorBanner} testID="key-manager-error">
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {statusMessage ? (
            <View style={styles.successBanner} testID="key-manager-status">
              <Text style={styles.successText}>{statusMessage}</Text>
            </View>
          ) : null}

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            {mode === 'list' ? (
              keys.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Text style={styles.emptyText}>
                    No SSH keys stored. Generate an Ed25519 or RSA-4096 key, or import an existing PEM/OpenSSH key.
                  </Text>
                </View>
              ) : (
                keys.map((item) => (
                  <View key={item.id} style={styles.keyCard} testID={`ssh-key-item-${item.id}`}>
                    <View style={styles.keyHeader}>
                      <View style={{ flex: 1 }}>
                        <View style={styles.keyTitleRow}>
                          <Text style={styles.keyName}>{item.name}</Text>
                          <View style={styles.algoBadge}>
                            <Text style={styles.algoText}>{item.algorithm}</Text>
                          </View>
                          {item.hasPassphrase ? (
                            <Ionicons name="lock-closed" size={13} color={colors.warning} />
                          ) : null}
                        </View>
                        <Text style={styles.fingerprint} numberOfLines={1}>
                          {item.fingerprint}
                        </Text>
                      </View>
                    </View>

                    {expandedPubKeyId === item.id ? (
                      <Text selectable style={styles.pubKeyBox}>
                        {item.publicKey}
                      </Text>
                    ) : null}

                    {exportedPrivateKey?.keyId === item.id ? (
                      <View style={styles.privKeyWrap}>
                        <Text selectable style={styles.privKeyBox} testID={`private-key-pem-${item.id}`}>
                          {exportedPrivateKey.pem}
                        </Text>
                        <Pressable
                          style={styles.copyPrivBtn}
                          onPress={() => {
                            void handleCopyPrivateKey(item, exportedPrivateKey.pem);
                          }}
                          testID={`copy-private-key-${item.id}`}
                        >
                          <Ionicons name="clipboard-outline" size={13} color={colors.warning} />
                          <Text style={styles.copyPrivBtnText}>Copy Private Key PEM</Text>
                        </Pressable>
                      </View>
                    ) : null}

                    <View style={styles.keyActions}>
                      <Pressable
                        style={styles.copyBtn}
                        onPress={() => handleSharePublicKey(item)}
                        testID={`copy-key-${item.id}`}
                      >
                        <Ionicons name="copy-outline" size={14} color={colors.primary} />
                        <Text style={styles.copyBtnText}>
                          {expandedPubKeyId === item.id ? 'Hide Public Key' : 'Share / Copy Public Key'}
                        </Text>
                      </Pressable>

                      <Pressable
                        style={styles.privBtn}
                        onPress={() => {
                          void handleTogglePrivateKey(item);
                        }}
                        disabled={exportingKeyId === item.id}
                        testID={`export-private-key-${item.id}`}
                      >
                        <Ionicons name="key-outline" size={14} color={colors.warning} />
                        <Text style={styles.privBtnText}>
                          {exportingKeyId === item.id
                            ? 'Verifying...'
                            : exportedPrivateKey?.keyId === item.id
                              ? 'Hide Private'
                              : 'Private Key'}
                        </Text>
                      </Pressable>

                      <Pressable
                        style={styles.deleteBtn}
                        onPress={() => handleDelete(item.id)}
                        testID={`delete-key-${item.id}`}
                      >
                        <Ionicons name="trash-outline" size={14} color={colors.danger} />
                        <Text style={styles.deleteBtnText}>Delete</Text>
                      </Pressable>
                    </View>
                  </View>
                ))
              )
            ) : null}

            {mode === 'generate' ? (
              <View style={styles.form} testID="generate-key-form">
                <Text style={styles.label}>Algorithm</Text>
                <View style={styles.algoRow}>
                  {(['ed25519', 'rsa4096'] as const).map((alg) => (
                    <Pressable
                      key={alg}
                      style={[styles.algoChoice, algorithm === alg && styles.algoChoiceActive]}
                      onPress={() => setAlgorithm(alg)}
                      testID={`algo-${alg}`}
                    >
                      <Text
                        style={[
                          styles.algoChoiceText,
                          algorithm === alg && styles.algoChoiceTextActive,
                        ]}
                      >
                        {alg === 'ed25519' ? 'Ed25519 (Recommended)' : 'RSA-4096'}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <Text style={styles.label}>Key Name</Text>
                <TextInput
                  style={styles.input}
                  value={keyName}
                  onChangeText={setKeyName}
                  placeholder="e.g. Pixel 9 Key"
                  placeholderTextColor={colors.textDim}
                  testID="gen-key-name-input"
                />

                <Text style={styles.label}>Passphrase (Optional)</Text>
                <TextInput
                  style={styles.input}
                  value={passphrase}
                  onChangeText={setPassphrase}
                  placeholder="Leave blank for passwordless key"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry
                  testID="gen-key-passphrase-input"
                />
              </View>
            ) : null}

            {mode === 'import' ? (
              <View style={styles.form} testID="import-key-form">
                <Pressable
                  style={styles.fileImportBtn}
                  onPress={() => {
                    void handlePickKeyFile();
                  }}
                  disabled={busy || pickingFile}
                  testID="import-key-pick-file-btn"
                >
                  <Ionicons name="document-text-outline" size={18} color={colors.primary} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.fileImportTitle}>
                      {pickingFile ? 'Reading Key File...' : 'Import from Key File'}
                    </Text>
                    <Text style={styles.fileImportSub}>
                      Pick .pem, .key, id_ed25519, or id_rsa — auto-fills name &amp; private key
                    </Text>
                  </View>
                  <Ionicons name="folder-open-outline" size={16} color={colors.primary} />
                </Pressable>

                {importedFileMeta ? (
                  <View style={styles.fileBadgeRow} testID="import-key-file-badge">
                    <Ionicons
                      name={importedFileMeta.encrypted ? 'lock-closed-outline' : 'checkmark-circle-outline'}
                      size={14}
                      color={importedFileMeta.encrypted ? colors.warning : colors.success}
                    />
                    <Text style={styles.fileBadgeText} numberOfLines={1}>
                      {importedFileMeta.fileName}
                      {importedFileMeta.encrypted ? ' (Encrypted — passphrase required)' : ' (Ready to import)'}
                    </Text>
                  </View>
                ) : null}

                <Text style={styles.label}>Key Name</Text>
                <TextInput
                  style={styles.input}
                  value={keyName}
                  onChangeText={setKeyName}
                  placeholder="e.g. Work Laptop Key"
                  placeholderTextColor={colors.textDim}
                  testID="import-key-name-input"
                />

                <Text style={styles.label}>Private Key (PEM / OpenSSH)</Text>
                <TextInput
                  style={[styles.input, styles.pemInput]}
                  value={pemInput}
                  onChangeText={setPemInput}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  placeholderTextColor={colors.textDim}
                  multiline
                  scrollEnabled
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="import-key-pem-input"
                />

                <Text style={styles.label}>Passphrase (if encrypted)</Text>
                <TextInput
                  style={styles.input}
                  value={passphrase}
                  onChangeText={setPassphrase}
                  placeholder="Passphrase"
                  placeholderTextColor={colors.textDim}
                  secureTextEntry
                  testID="import-key-passphrase-input"
                />
              </View>
            ) : null}
          </ScrollView>

          {mode === 'generate' ? (
            <View style={styles.footer}>
              <Pressable
                style={styles.primaryBtn}
                onPress={handleGenerate}
                disabled={busy}
                testID="gen-key-submit-btn"
              >
                <Text style={styles.primaryBtnText}>
                  {busy ? 'Generating...' : 'Generate Key'}
                </Text>
              </Pressable>
            </View>
          ) : null}

          {mode === 'import' ? (
            <View style={styles.footer}>
              <Pressable
                style={styles.primaryBtn}
                onPress={handleImport}
                disabled={busy}
                testID="import-key-submit-btn"
              >
                <Text style={styles.primaryBtnText}>
                  {busy ? 'Importing...' : 'Import Key'}
                </Text>
              </Pressable>
            </View>
          ) : null}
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
    maxHeight: '88%',
    padding: 18,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  title: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '700',
  },
  tabsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  modeTab: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
  },
  modeTabActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  modeTabText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: '600',
  },
  modeTabTextActive: {
    color: colors.primary,
  },
  errorBanner: {
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  successBanner: {
    backgroundColor: colors.successBg,
    borderWidth: 1,
    borderColor: colors.success,
    borderRadius: 8,
    padding: 10,
  },
  successText: {
    color: colors.success,
    fontSize: 12,
    fontWeight: '600',
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  scrollContent: {
    gap: 10,
    paddingBottom: 12,
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 10,
  },
  emptyBox: {
    backgroundColor: colors.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 16,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 13,
    lineHeight: 19,
  },
  keyCard: {
    backgroundColor: colors.bg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 8,
  },
  keyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  keyTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  keyName: {
    color: colors.text,
    fontSize: 14,
    fontWeight: '700',
  },
  algoBadge: {
    backgroundColor: colors.infoBg,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  algoText: {
    color: colors.info,
    fontSize: 11,
    fontWeight: '700',
  },
  fingerprint: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
    marginTop: 3,
  },
  pubKeyBox: {
    backgroundColor: colors.surface,
    borderRadius: 6,
    padding: 8,
    color: colors.text,
    fontFamily: monoFont,
    fontSize: 11,
  },
  privKeyWrap: {
    gap: 6,
  },
  privKeyBox: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: 6,
    padding: 8,
    color: colors.warning,
    fontFamily: monoFont,
    fontSize: 11,
  },
  copyPrivBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: colors.warningBg,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: 7,
    paddingVertical: 6,
  },
  copyPrivBtnText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  keyActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  privBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: colors.warningBg,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  privBtnText: {
    color: colors.warning,
    fontSize: 12,
    fontWeight: '600',
  },
  copyBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: colors.primaryBg,
    borderRadius: 8,
    paddingVertical: 7,
  },
  copyBtnText: {
    color: colors.primary,
    fontSize: 12,
    fontWeight: '600',
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.dangerBg,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  deleteBtnText: {
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  form: {
    gap: 10,
  },
  fileImportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: colors.primaryBg,
    borderWidth: 1,
    borderColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  fileImportTitle: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  fileImportSub: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  fileBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  fileBadgeText: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 12,
  },
  label: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  algoRow: {
    flexDirection: 'row',
    gap: 8,
  },
  algoChoice: {
    flex: 1,
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: 9,
    alignItems: 'center',
  },
  algoChoiceActive: {
    backgroundColor: colors.primaryBg,
    borderColor: colors.primary,
  },
  algoChoiceText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  algoChoiceTextActive: {
    color: colors.primary,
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
  pemInput: {
    minHeight: 96,
    maxHeight: 150,
    textAlignVertical: 'top',
    fontFamily: monoFont,
    fontSize: 12,
  },
  primaryBtn: {
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 14,
    fontWeight: '700',
  },
});
