import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SFTP_TEXT_MAX_BYTES } from '../state/sftpStore';
import { colors, monoFont } from '../theme';

export interface SftpTextEditorModalProps {
  visible: boolean;
  path: string;
  content: string;
  originalContent: string;
  size: number;
  modeOctal?: string;
  modTime?: string;
  loading: boolean;
  saving: boolean;
  error: string | null;
  onChangeContent: (content: string) => void;
  onSave: () => Promise<boolean | void>;
  onClose: () => void;
}

function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return unescape(encodeURIComponent(str)).length;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatFriendlyError(raw: string): string {
  if (raw.includes('ERR_SFTP_FILE_TOO_LARGE')) {
    return `File exceeds the ${formatBytes(SFTP_TEXT_MAX_BYTES)} safe text editor limit. Download the file instead. (${raw})`;
  }
  if (raw.includes('ERR_SFTP_BINARY_FILE')) {
    return `Binary files cannot be opened in the text editor. Download the file instead. (${raw})`;
  }
  return raw;
}

export const SftpTextEditorModal: React.FC<SftpTextEditorModalProps> = ({
  visible,
  path,
  content,
  originalContent,
  size,
  modeOctal,
  modTime,
  loading,
  saving,
  error,
  onChangeContent,
  onSave,
  onClose,
}) => {
  const isDirty = content !== originalContent;
  const currentBytes = useMemo(() => utf8ByteLength(content), [content]);
  const exceedsLimit = currentBytes > SFTP_TEXT_MAX_BYTES;
  const loadFailed = Boolean(error) && !loading && !modeOctal && originalContent.length === 0 && content.length === 0;
  const fileName = useMemo(() => {
    const trimmed = path.trim().replace(/\/+$/, '');
    if (!trimmed) {
      return 'Editor';
    }
    const idx = trimmed.lastIndexOf('/');
    return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
  }, [path]);

  const handleRequestClose = () => {
    if (saving) {
      return;
    }
    if (!isDirty) {
      onClose();
      return;
    }
    Alert.alert(
      'Discard Unsaved Changes?',
      `You have unsaved edits to ${fileName}. Discard them?`,
      [
        { text: 'Keep Editing', style: 'cancel' },
        {
          text: 'Discard',
          style: 'destructive',
          onPress: onClose,
        },
      ],
    );
  };

  const handlePressSave = () => {
    if (loading || saving || loadFailed || exceedsLimit || !isDirty) {
      return;
    }
    Alert.alert(
      'Overwrite Remote File?',
      `Save changes to ${path} (${formatBytes(currentBytes)})?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Overwrite',
          style: 'destructive',
          onPress: () => {
            void onSave();
          },
        },
      ],
    );
  };

  const saveDisabled = loading || saving || loadFailed || exceedsLimit || !isDirty;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={handleRequestClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.sheet} testID="sftp-text-editor-modal">
          <View style={styles.header}>
            <View style={styles.titleBlock}>
              <View style={styles.titleRow}>
                <Ionicons name="document-text-outline" size={18} color={colors.primary} />
                <Text style={styles.title} numberOfLines={1}>
                  {fileName}
                </Text>
                {isDirty ? (
                  <View style={styles.dirtyBadge} testID="sftp-editor-dirty-badge">
                    <Text style={styles.dirtyBadgeText}>Modified</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.pathText} numberOfLines={1}>
                {path}
              </Text>
            </View>
            <Pressable
              onPress={handleRequestClose}
              style={styles.closeBtn}
              testID="sftp-editor-close-btn"
            >
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </Pressable>
          </View>

          <View style={styles.metaBar}>
            <Text style={styles.metaText}>
              {formatBytes(loading ? size : currentBytes)} / {formatBytes(SFTP_TEXT_MAX_BYTES)} max
            </Text>
            {modeOctal ? <Text style={styles.metaText}>mode {modeOctal}</Text> : null}
            {modTime ? (
              <Text style={styles.metaText} numberOfLines={1}>
                {modTime}
              </Text>
            ) : null}
          </View>

          {error ? (
            <View style={styles.errorBanner} testID="sftp-editor-error">
              <Ionicons name="alert-circle-outline" size={16} color={colors.danger} />
              <Text style={styles.errorText}>{formatFriendlyError(error)}</Text>
            </View>
          ) : null}

          {exceedsLimit ? (
            <View style={styles.errorBanner} testID="sftp-editor-size-warning">
              <Ionicons name="warning-outline" size={16} color={colors.danger} />
              <Text style={styles.errorText}>
                Content exceeds the {formatBytes(SFTP_TEXT_MAX_BYTES)} safe text limit. Reduce size before saving.
              </Text>
            </View>
          ) : null}

          {loading ? (
            <View style={styles.loadingBox} testID="sftp-editor-loading">
              <ActivityIndicator size="large" color={colors.primary} />
              <Text style={styles.loadingText}>Loading remote file...</Text>
            </View>
          ) : loadFailed ? (
            <View style={styles.failedBox} testID="sftp-editor-load-failed">
              <Ionicons name="ban-outline" size={34} color={colors.danger} />
              <Text style={styles.failedText}>Unable to open file in text editor.</Text>
            </View>
          ) : (
            <TextInput
              style={styles.editorInput}
              value={content}
              onChangeText={onChangeContent}
              multiline
              scrollEnabled
              textAlignVertical="top"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              editable={!saving}
              placeholder="(empty file)"
              placeholderTextColor={colors.textDim}
              testID="sftp-editor-input"
            />
          )}

          <View style={styles.footer}>
            <Pressable
              style={styles.secondaryBtn}
              onPress={handleRequestClose}
              disabled={saving}
              testID="sftp-editor-cancel-btn"
            >
              <Text style={styles.secondaryBtnText}>Close</Text>
            </Pressable>

            <Pressable
              style={[styles.primaryBtn, saveDisabled && styles.primaryBtnDisabled]}
              onPress={handlePressSave}
              disabled={saveDisabled}
              testID="sftp-editor-save-btn"
            >
              <Ionicons name="save-outline" size={16} color={colors.bg} />
              <Text style={styles.primaryBtnText}>
                {saving ? 'Saving...' : 'Save Remote File'}
              </Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.85)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderTopWidth: 1,
    borderColor: colors.border,
    height: '88%',
    padding: 16,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleBlock: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  dirtyBadge: {
    backgroundColor: colors.warningBg,
    borderWidth: 1,
    borderColor: colors.warning,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  dirtyBadgeText: {
    color: colors.warning,
    fontSize: 11,
    fontWeight: '700',
  },
  pathText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  closeBtn: {
    padding: 4,
  },
  metaBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    backgroundColor: colors.bg,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  metaText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: monoFont,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.dangerBg,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: 8,
    padding: 10,
  },
  errorText: {
    flex: 1,
    color: colors.danger,
    fontSize: 12,
    fontWeight: '600',
  },
  loadingBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: colors.terminalBg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  loadingText: {
    color: colors.textMuted,
    fontSize: 13,
  },
  failedBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: colors.terminalBg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 20,
  },
  failedText: {
    color: colors.textMuted,
    fontSize: 13,
    textAlign: 'center',
  },
  editorInput: {
    flex: 1,
    backgroundColor: colors.terminalBg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    color: colors.text,
    fontFamily: monoFont,
    fontSize: 13,
    lineHeight: 19,
    padding: 12,
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 4,
  },
  secondaryBtn: {
    backgroundColor: colors.bg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: colors.primary,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  primaryBtnDisabled: {
    opacity: 0.45,
  },
  primaryBtnText: {
    color: colors.bg,
    fontSize: 13,
    fontWeight: '700',
  },
});
