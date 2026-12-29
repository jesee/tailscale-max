import {
  requireOptionalNativeModule,
  type EventEmitter,
  type EventSubscription,
} from 'expo-modules-core';

import type {
  BackupExportOptions,
  BackupExportResult,
  BackupImportResult,
  BackupImportStrategy,
  BackupPreview,
  BiometricAuthResult,
  NetworkingMode,
  PickedBackupFile,
  PickedLocalFile,
  PickedSshKeyFile,
  PortForwardRuleConfig,
  PortForwardStatus,
  RdpConnectConfig,
  RdpConnectionProfile,
  RdpSessionTab,
  SavedPortForwardRule,
  ScreenOrientationMode,
  SecuritySettings,
  SftpConnectConfig,
  SftpConnectionInfo,
  SftpListResponse,
  SftpTextFileContent,
  SshConnectConfig,
  SshConnectionProfile,
  SshKeyMeta,
  TaildropReceivedFile,
  TaildropTarget,
  TailscaleStatus,
  TsmaxCoreModuleEvents,
} from './TsmaxCore.types';

interface NativeTsmaxCoreModule extends EventEmitter<TsmaxCoreModuleEvents> {
  initCore(): Promise<void>;
  getNetworkingMode(): Promise<NetworkingMode>;
  setNetworkingMode(mode: NetworkingMode): Promise<TailscaleStatus | string>;
  requestVpnPermission(): Promise<boolean>;
  startTailscale(): Promise<void>;
  stopTailscale(): Promise<void>;
  getTailscaleStatus(): Promise<TailscaleStatus | string>;
  startInteractiveLogin(controlUrl?: string | null): Promise<string | null>;
  logoutTailscale(): Promise<void>;
  switchProfile(profileId: string): Promise<void>;
  addProfile(): Promise<void>;
  setExitNode(nodeId: string | null): Promise<void>;
  connectSsh(configJson: string): Promise<string>;
  writeSsh(sessionId: string, dataBase64: string): Promise<void>;
  resizeSsh(sessionId: string, cols: number, rows: number): Promise<void>;
  closeSsh(sessionId: string): Promise<void>;
  sendTerminalKey(sessionId: string, key: string, ctrl: boolean, alt: boolean): Promise<void>;
  pasteTerminalText(sessionId: string, text: string): Promise<void>;
  trustHostKey(hostPort: string, fingerprint: string): Promise<void>;
  listSshKeys(): Promise<SshKeyMeta[] | string>;
  generateSshKey(
    algorithm: 'ed25519' | 'rsa4096',
    name: string,
    passphrase: string
  ): Promise<SshKeyMeta | string>;
  importSshKey(
    privateKeyPem: string,
    passphrase: string,
    name: string
  ): Promise<SshKeyMeta | string>;
  pickSshKeyFile(): Promise<PickedSshKeyFile | string | null>;
  deleteSshKey(keyId: string): Promise<void>;
  listConnectionProfiles(): Promise<SshConnectionProfile[] | string>;
  saveConnectionProfile(
    profileJson: string,
    password: string | null
  ): Promise<SshConnectionProfile[] | string>;
  deleteConnectionProfile(profileId: string): Promise<SshConnectionProfile[] | string>;
  setTerminalModifiers(sessionId: string, ctrl: boolean, alt: boolean): Promise<void>;
  sftpConnect(configJson: string): Promise<string>;
  sftpDisconnect(connId: string): Promise<void>;
  sftpGetSnapshot(connId: string): Promise<SftpConnectionInfo | string>;
  sftpListDir(connId: string, remotePath: string): Promise<SftpListResponse | string>;
  sftpMkdir(connId: string, remotePath: string): Promise<void>;
  sftpRename(connId: string, oldPath: string, newPath: string): Promise<void>;
  sftpDelete(connId: string, remotePath: string, recursive: boolean): Promise<void>;
  sftpReadTextFile(
    connId: string,
    remotePath: string,
    maxBytes: number
  ): Promise<SftpTextFileContent | string>;
  sftpWriteTextFile(connId: string, remotePath: string, content: string): Promise<void>;
  sftpUpload(
    connId: string,
    localPath: string,
    remotePath: string,
    transferId: string | null
  ): Promise<string>;
  sftpDownload(
    connId: string,
    remotePath: string,
    localPath: string | null,
    transferId: string | null
  ): Promise<string>;
  sftpCancelTransfer(transferId: string): Promise<void>;
  pickLocalFile(): Promise<PickedLocalFile | null>;
  saveDownloadedFileAs(localPath: string, suggestedName: string): Promise<boolean>;
  startPortForward(configJson: string): Promise<string>;
  stopPortForward(ruleId: string): Promise<void>;
  stopAllPortForwards(): Promise<void>;
  listActivePortForwards(): Promise<PortForwardStatus[] | string>;
  listPortForwardRules(): Promise<SavedPortForwardRule[] | string>;
  savePortForwardRule(
    ruleJson: string,
    password: string | null
  ): Promise<SavedPortForwardRule[] | string>;
  deletePortForwardRule(ruleId: string): Promise<SavedPortForwardRule[] | string>;
  copyToClipboard(text: string): Promise<void>;
  taildropListTargets(): Promise<TaildropTarget[] | string>;
  taildropSendFile(
    peerId: string,
    localPath: string,
    fileName: string,
    transferId: string | null
  ): Promise<string>;
  taildropCancelSend(transferId: string): Promise<void>;
  taildropListReceived(): Promise<TaildropReceivedFile[] | string>;
  taildropDeleteReceived(idOrPath: string): Promise<void>;
  openLocalFile(localPath: string): Promise<void>;
  shareLocalFile(localPath: string, fileName: string): Promise<void>;
  addTailnetProfile(controlUrl: string | null, authKey: string | null): Promise<string | null>;
  loginWithAuthKey(controlUrl: string | null, authKey: string): Promise<void>;
  deleteTailnetProfile(profileId: string): Promise<void>;
  closeAllSshSessions(): Promise<void>;
  getSecuritySettings(): Promise<SecuritySettings | string>;
  openNotificationSettings(): Promise<boolean>;
  getAppPreferencesJson(): Promise<string>;
  saveAppPreferencesJson(prefsJson: string): Promise<void>;
  setSecuritySettings(
    launchLockEnabled: boolean,
    keyProtectEnabled: boolean
  ): Promise<SecuritySettings | string>;
  authenticateBiometric(reason: string): Promise<BiometricAuthResult | string>;
  exportSshPrivateKey(keyId: string): Promise<string>;
  exportEncryptedBackup(optionsJson: string): Promise<BackupExportResult | string>;
  pickBackupFile(): Promise<PickedBackupFile | string | null>;
  inspectEncryptedBackup(content: string, passphrase: string): Promise<BackupPreview | string>;
  importEncryptedBackupFromContent(
    content: string,
    passphrase: string,
    strategy: BackupImportStrategy
  ): Promise<BackupImportResult | string>;
  rdpConnect(configJson: string): Promise<string>;
  rdpDisconnect(sessionId: string): Promise<void>;
  rdpDisconnectAll(): Promise<void>;
  rdpGetSnapshot(sessionId: string): Promise<RdpSessionTab | string>;
  rdpSendMouseMove(sessionId: string, x: number, y: number): Promise<void>;
  rdpSendMouseButton(
    sessionId: string,
    button: number,
    down: boolean,
    x: number,
    y: number
  ): Promise<void>;
  rdpSendMouseWheel(sessionId: string, x: number, y: number, delta: number): Promise<void>;
  rdpSendKeyScancode(
    sessionId: string,
    code: number,
    down: boolean,
    extended: boolean
  ): Promise<void>;
  rdpSendUnicodeText(sessionId: string, text: string): Promise<void>;
  rdpResize(sessionId: string, width: number, height: number): Promise<void>;
  rdpSetClipboard(sessionId: string, text: string): Promise<void>;
  rdpTrustCert(hostPort: string, fingerprint: string): Promise<void>;
  listRdpProfiles(): Promise<RdpConnectionProfile[] | string>;
  saveRdpProfile(
    profileJson: string,
    password: string | null
  ): Promise<RdpConnectionProfile[] | string>;
  deleteRdpProfile(profileId: string): Promise<RdpConnectionProfile[] | string>;
  setScreenOrientation(orientation: ScreenOrientationMode): Promise<void>;
}

function getNativeModule(): NativeTsmaxCoreModule {
  const mod = requireOptionalNativeModule<NativeTsmaxCoreModule>('TsmaxCore');
  if (!mod) {
    throw new Error(
      "Cannot find native module 'TsmaxCore'. Run on Android with Expo Dev Client / Prebuild."
    );
  }
  return mod;
}

function parseJsonOrValue<T>(value: T | string): T {
  if (typeof value === 'string') {
    return JSON.parse(value) as T;
  }
  return value;
}

export async function initCore(): Promise<void> {
  return getNativeModule().initCore();
}

export async function getNetworkingMode(): Promise<NetworkingMode> {
  return getNativeModule().getNetworkingMode();
}

export async function setNetworkingMode(mode: NetworkingMode): Promise<TailscaleStatus> {
  const result = await getNativeModule().setNetworkingMode(mode);
  return parseJsonOrValue<TailscaleStatus>(result);
}

export async function requestVpnPermission(): Promise<boolean> {
  return getNativeModule().requestVpnPermission();
}

export async function startTailscale(): Promise<void> {
  return getNativeModule().startTailscale();
}

export async function stopTailscale(): Promise<void> {
  return getNativeModule().stopTailscale();
}

export async function getTailscaleStatus(): Promise<TailscaleStatus> {
  const result = await getNativeModule().getTailscaleStatus();
  return parseJsonOrValue<TailscaleStatus>(result);
}

export async function startInteractiveLogin(controlUrl?: string): Promise<string | null> {
  return getNativeModule().startInteractiveLogin(controlUrl ?? null);
}

export async function logoutTailscale(): Promise<void> {
  return getNativeModule().logoutTailscale();
}

export async function switchProfile(profileId: string): Promise<void> {
  return getNativeModule().switchProfile(profileId);
}

export async function addProfile(): Promise<void> {
  return getNativeModule().addProfile();
}

export async function setExitNode(nodeId: string | null): Promise<void> {
  return getNativeModule().setExitNode(nodeId);
}

export async function connectSsh(config: SshConnectConfig): Promise<string> {
  return getNativeModule().connectSsh(JSON.stringify(config));
}

export async function writeSsh(sessionId: string, dataBase64: string): Promise<void> {
  return getNativeModule().writeSsh(sessionId, dataBase64);
}

export async function resizeSsh(sessionId: string, cols: number, rows: number): Promise<void> {
  return getNativeModule().resizeSsh(sessionId, cols, rows);
}

export async function closeSsh(sessionId: string): Promise<void> {
  return getNativeModule().closeSsh(sessionId);
}

export async function sendTerminalKey(
  sessionId: string,
  key: string,
  ctrl: boolean,
  alt: boolean
): Promise<void> {
  return getNativeModule().sendTerminalKey(sessionId, key, ctrl, alt);
}

export async function pasteTerminalText(sessionId: string, text: string): Promise<void> {
  return getNativeModule().pasteTerminalText(sessionId, text);
}

export async function trustHostKey(hostPort: string, fingerprint: string): Promise<void> {
  return getNativeModule().trustHostKey(hostPort, fingerprint);
}

export async function listSshKeys(): Promise<SshKeyMeta[]> {
  const result = await getNativeModule().listSshKeys();
  return parseJsonOrValue<SshKeyMeta[]>(result);
}

export async function generateSshKey(
  algorithm: 'ed25519' | 'rsa4096',
  name: string,
  passphrase = ''
): Promise<SshKeyMeta> {
  const result = await getNativeModule().generateSshKey(algorithm, name, passphrase);
  return parseJsonOrValue<SshKeyMeta>(result);
}

export async function importSshKey(
  privateKeyPem: string,
  passphrase: string,
  name: string
): Promise<SshKeyMeta> {
  const result = await getNativeModule().importSshKey(privateKeyPem, passphrase, name);
  return parseJsonOrValue<SshKeyMeta>(result);
}

export async function pickSshKeyFile(): Promise<PickedSshKeyFile | null> {
  const result = await getNativeModule().pickSshKeyFile();
  if (result == null) {
    return null;
  }
  return parseJsonOrValue<PickedSshKeyFile>(result);
}

export async function deleteSshKey(keyId: string): Promise<void> {
  return getNativeModule().deleteSshKey(keyId);
}

export async function listConnectionProfiles(): Promise<SshConnectionProfile[]> {
  const result = await getNativeModule().listConnectionProfiles();
  return parseJsonOrValue<SshConnectionProfile[]>(result);
}

export async function saveConnectionProfile(
  profile: SshConnectionProfile,
  password?: string
): Promise<SshConnectionProfile[]> {
  const result = await getNativeModule().saveConnectionProfile(
    JSON.stringify(profile),
    password ?? null
  );
  return parseJsonOrValue<SshConnectionProfile[]>(result);
}

export async function deleteConnectionProfile(
  profileId: string
): Promise<SshConnectionProfile[]> {
  const result = await getNativeModule().deleteConnectionProfile(profileId);
  return parseJsonOrValue<SshConnectionProfile[]>(result);
}

export async function setTerminalModifiers(
  sessionId: string,
  ctrl: boolean,
  alt: boolean
): Promise<void> {
  return getNativeModule().setTerminalModifiers(sessionId, ctrl, alt);
}

export async function sftpConnect(config: SftpConnectConfig): Promise<string> {
  return getNativeModule().sftpConnect(JSON.stringify(config));
}

export async function sftpDisconnect(connId: string): Promise<void> {
  return getNativeModule().sftpDisconnect(connId);
}

export async function sftpGetSnapshot(connId: string): Promise<SftpConnectionInfo> {
  const result = await getNativeModule().sftpGetSnapshot(connId);
  return parseJsonOrValue<SftpConnectionInfo>(result);
}

export async function sftpListDir(
  connId: string,
  remotePath: string
): Promise<SftpListResponse> {
  const result = await getNativeModule().sftpListDir(connId, remotePath);
  return parseJsonOrValue<SftpListResponse>(result);
}

export async function sftpMkdir(connId: string, remotePath: string): Promise<void> {
  return getNativeModule().sftpMkdir(connId, remotePath);
}

export async function sftpRename(
  connId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  return getNativeModule().sftpRename(connId, oldPath, newPath);
}

export async function sftpDelete(
  connId: string,
  remotePath: string,
  recursive = false
): Promise<void> {
  return getNativeModule().sftpDelete(connId, remotePath, recursive);
}

export async function sftpReadTextFile(
  connId: string,
  remotePath: string,
  maxBytes = 524288
): Promise<SftpTextFileContent> {
  const result = await getNativeModule().sftpReadTextFile(connId, remotePath, maxBytes);
  return parseJsonOrValue<SftpTextFileContent>(result);
}

export async function sftpWriteTextFile(
  connId: string,
  remotePath: string,
  content: string
): Promise<void> {
  return getNativeModule().sftpWriteTextFile(connId, remotePath, content);
}

export async function sftpUpload(
  connId: string,
  localPath: string,
  remotePath: string,
  transferId?: string
): Promise<string> {
  return getNativeModule().sftpUpload(connId, localPath, remotePath, transferId ?? null);
}

export async function sftpDownload(
  connId: string,
  remotePath: string,
  localPath?: string,
  transferId?: string
): Promise<string> {
  return getNativeModule().sftpDownload(connId, remotePath, localPath ?? null, transferId ?? null);
}

export async function sftpCancelTransfer(transferId: string): Promise<void> {
  return getNativeModule().sftpCancelTransfer(transferId);
}

export async function pickLocalFile(): Promise<PickedLocalFile | null> {
  return getNativeModule().pickLocalFile();
}

export async function saveDownloadedFileAs(
  localPath: string,
  suggestedName: string
): Promise<boolean> {
  return getNativeModule().saveDownloadedFileAs(localPath, suggestedName);
}

export async function startPortForward(config: PortForwardRuleConfig): Promise<string> {
  return getNativeModule().startPortForward(JSON.stringify(config));
}

export async function stopPortForward(ruleId: string): Promise<void> {
  return getNativeModule().stopPortForward(ruleId);
}

export async function stopAllPortForwards(): Promise<void> {
  return getNativeModule().stopAllPortForwards();
}

export async function listActivePortForwards(): Promise<PortForwardStatus[]> {
  const result = await getNativeModule().listActivePortForwards();
  return parseJsonOrValue<PortForwardStatus[]>(result);
}

export async function listPortForwardRules(): Promise<SavedPortForwardRule[]> {
  const result = await getNativeModule().listPortForwardRules();
  return parseJsonOrValue<SavedPortForwardRule[]>(result);
}

export async function savePortForwardRule(
  rule: SavedPortForwardRule,
  password?: string
): Promise<SavedPortForwardRule[]> {
  const result = await getNativeModule().savePortForwardRule(
    JSON.stringify(rule),
    password ?? null
  );
  return parseJsonOrValue<SavedPortForwardRule[]>(result);
}

export async function deletePortForwardRule(
  ruleId: string
): Promise<SavedPortForwardRule[]> {
  const result = await getNativeModule().deletePortForwardRule(ruleId);
  return parseJsonOrValue<SavedPortForwardRule[]>(result);
}

export async function copyToClipboard(text: string): Promise<void> {
  return getNativeModule().copyToClipboard(text);
}

export async function taildropListTargets(): Promise<TaildropTarget[]> {
  const result = await getNativeModule().taildropListTargets();
  return parseJsonOrValue<TaildropTarget[]>(result);
}

export async function taildropSendFile(
  peerId: string,
  localPath: string,
  fileName: string,
  transferId?: string
): Promise<string> {
  return getNativeModule().taildropSendFile(peerId, localPath, fileName, transferId ?? null);
}

export async function taildropCancelSend(transferId: string): Promise<void> {
  return getNativeModule().taildropCancelSend(transferId);
}

export async function taildropListReceived(): Promise<TaildropReceivedFile[]> {
  const result = await getNativeModule().taildropListReceived();
  return parseJsonOrValue<TaildropReceivedFile[]>(result);
}

export async function taildropDeleteReceived(idOrPath: string): Promise<void> {
  return getNativeModule().taildropDeleteReceived(idOrPath);
}

export async function openLocalFile(localPath: string): Promise<void> {
  return getNativeModule().openLocalFile(localPath);
}

export async function shareLocalFile(localPath: string, fileName: string): Promise<void> {
  return getNativeModule().shareLocalFile(localPath, fileName);
}

export async function addTailnetProfile(
  controlUrl?: string | null,
  authKey?: string | null
): Promise<string | null> {
  return getNativeModule().addTailnetProfile(controlUrl ?? null, authKey ?? null);
}

export async function loginWithAuthKey(
  controlUrl: string | null,
  authKey: string
): Promise<void> {
  return getNativeModule().loginWithAuthKey(controlUrl ?? null, authKey);
}

export async function deleteTailnetProfile(profileId: string): Promise<void> {
  return getNativeModule().deleteTailnetProfile(profileId);
}

export async function closeAllSshSessions(): Promise<void> {
  return getNativeModule().closeAllSshSessions();
}

export async function getSecuritySettings(): Promise<SecuritySettings> {
  const result = await getNativeModule().getSecuritySettings();
  return parseJsonOrValue<SecuritySettings>(result);
}

export async function openNotificationSettings(): Promise<boolean> {
  return getNativeModule().openNotificationSettings();
}

export async function getAppPreferencesJson(): Promise<string> {
  return getNativeModule().getAppPreferencesJson();
}

export async function saveAppPreferencesJson(prefsJson: string): Promise<void> {
  return getNativeModule().saveAppPreferencesJson(prefsJson);
}

export async function setSecuritySettings(
  launchLockEnabled: boolean,
  keyProtectEnabled: boolean
): Promise<SecuritySettings> {
  const result = await getNativeModule().setSecuritySettings(launchLockEnabled, keyProtectEnabled);
  return parseJsonOrValue<SecuritySettings>(result);
}

export async function authenticateBiometric(reason: string): Promise<BiometricAuthResult> {
  const result = await getNativeModule().authenticateBiometric(reason);
  return parseJsonOrValue<BiometricAuthResult>(result);
}

export async function exportSshPrivateKey(keyId: string): Promise<string> {
  return getNativeModule().exportSshPrivateKey(keyId);
}

export async function exportEncryptedBackup(
  options: BackupExportOptions
): Promise<BackupExportResult> {
  const result = await getNativeModule().exportEncryptedBackup(JSON.stringify(options));
  return parseJsonOrValue<BackupExportResult>(result);
}

export async function pickBackupFile(): Promise<PickedBackupFile | null> {
  const result = await getNativeModule().pickBackupFile();
  if (result == null) {
    return null;
  }
  return parseJsonOrValue<PickedBackupFile>(result);
}

export async function inspectEncryptedBackup(
  content: string,
  passphrase: string
): Promise<BackupPreview> {
  const result = await getNativeModule().inspectEncryptedBackup(content, passphrase);
  return parseJsonOrValue<BackupPreview>(result);
}

export async function importEncryptedBackupFromContent(
  content: string,
  passphrase: string,
  strategy: BackupImportStrategy
): Promise<BackupImportResult> {
  const result = await getNativeModule().importEncryptedBackupFromContent(
    content,
    passphrase,
    strategy
  );
  return parseJsonOrValue<BackupImportResult>(result);
}

export async function rdpConnect(config: RdpConnectConfig): Promise<string> {
  return getNativeModule().rdpConnect(JSON.stringify(config));
}

export async function rdpDisconnect(sessionId: string): Promise<void> {
  return getNativeModule().rdpDisconnect(sessionId);
}

export async function rdpDisconnectAll(): Promise<void> {
  return getNativeModule().rdpDisconnectAll();
}

export async function rdpGetSnapshot(sessionId: string): Promise<RdpSessionTab> {
  const result = await getNativeModule().rdpGetSnapshot(sessionId);
  return parseJsonOrValue<RdpSessionTab>(result);
}

export async function rdpSendMouseMove(sessionId: string, x: number, y: number): Promise<void> {
  return getNativeModule().rdpSendMouseMove(sessionId, x, y);
}

export async function rdpSendMouseButton(
  sessionId: string,
  button: number,
  down: boolean,
  x: number,
  y: number
): Promise<void> {
  return getNativeModule().rdpSendMouseButton(sessionId, button, down, x, y);
}

export async function rdpSendMouseWheel(
  sessionId: string,
  x: number,
  y: number,
  delta: number
): Promise<void> {
  return getNativeModule().rdpSendMouseWheel(sessionId, x, y, delta);
}

export async function rdpSendKeyScancode(
  sessionId: string,
  code: number,
  down: boolean,
  extended: boolean
): Promise<void> {
  return getNativeModule().rdpSendKeyScancode(sessionId, code, down, extended);
}

export async function rdpSendUnicodeText(sessionId: string, text: string): Promise<void> {
  return getNativeModule().rdpSendUnicodeText(sessionId, text);
}

export async function rdpResize(
  sessionId: string,
  width: number,
  height: number
): Promise<void> {
  return getNativeModule().rdpResize(sessionId, width, height);
}

export async function rdpSetClipboard(sessionId: string, text: string): Promise<void> {
  return getNativeModule().rdpSetClipboard(sessionId, text);
}

export async function rdpTrustCert(hostPort: string, fingerprint: string): Promise<void> {
  return getNativeModule().rdpTrustCert(hostPort, fingerprint);
}

export async function listRdpProfiles(): Promise<RdpConnectionProfile[]> {
  const result = await getNativeModule().listRdpProfiles();
  return parseJsonOrValue<RdpConnectionProfile[]>(result);
}

export async function saveRdpProfile(
  profile: RdpConnectionProfile,
  password?: string
): Promise<RdpConnectionProfile[]> {
  const result = await getNativeModule().saveRdpProfile(
    JSON.stringify(profile),
    password ?? null
  );
  return parseJsonOrValue<RdpConnectionProfile[]>(result);
}

export async function deleteRdpProfile(profileId: string): Promise<RdpConnectionProfile[]> {
  const result = await getNativeModule().deleteRdpProfile(profileId);
  return parseJsonOrValue<RdpConnectionProfile[]>(result);
}

export async function setScreenOrientation(orientation: ScreenOrientationMode): Promise<void> {
  return getNativeModule().setScreenOrientation(orientation);
}

export function addListener<EventName extends keyof TsmaxCoreModuleEvents>(
  eventName: EventName,
  listener: TsmaxCoreModuleEvents[EventName]
): EventSubscription {
  const mod = requireOptionalNativeModule<NativeTsmaxCoreModule>('TsmaxCore');
  if (!mod) {
    return {
      remove: () => {},
    };
  }
  return mod.addListener(eventName, listener);
}

export const TsmaxCoreModule = {
  initCore,
  getNetworkingMode,
  setNetworkingMode,
  requestVpnPermission,
  startTailscale,
  stopTailscale,
  getTailscaleStatus,
  startInteractiveLogin,
  logoutTailscale,
  switchProfile,
  addProfile,
  setExitNode,
  connectSsh,
  writeSsh,
  resizeSsh,
  closeSsh,
  sendTerminalKey,
  pasteTerminalText,
  trustHostKey,
  listSshKeys,
  generateSshKey,
  importSshKey,
  pickSshKeyFile,
  deleteSshKey,
  listConnectionProfiles,
  saveConnectionProfile,
  deleteConnectionProfile,
  setTerminalModifiers,
  sftpConnect,
  sftpDisconnect,
  sftpGetSnapshot,
  sftpListDir,
  sftpMkdir,
  sftpRename,
  sftpDelete,
  sftpReadTextFile,
  sftpWriteTextFile,
  sftpUpload,
  sftpDownload,
  sftpCancelTransfer,
  pickLocalFile,
  saveDownloadedFileAs,
  startPortForward,
  stopPortForward,
  stopAllPortForwards,
  listActivePortForwards,
  listPortForwardRules,
  savePortForwardRule,
  deletePortForwardRule,
  copyToClipboard,
  taildropListTargets,
  taildropSendFile,
  taildropCancelSend,
  taildropListReceived,
  taildropDeleteReceived,
  openLocalFile,
  shareLocalFile,
  addTailnetProfile,
  loginWithAuthKey,
  deleteTailnetProfile,
  closeAllSshSessions,
  getSecuritySettings,
  openNotificationSettings,
  getAppPreferencesJson,
  saveAppPreferencesJson,
  setSecuritySettings,
  authenticateBiometric,
  exportSshPrivateKey,
  exportEncryptedBackup,
  pickBackupFile,
  inspectEncryptedBackup,
  importEncryptedBackupFromContent,
  rdpConnect,
  rdpDisconnect,
  rdpDisconnectAll,
  rdpGetSnapshot,
  rdpSendMouseMove,
  rdpSendMouseButton,
  rdpSendMouseWheel,
  rdpSendKeyScancode,
  rdpSendUnicodeText,
  rdpResize,
  rdpSetClipboard,
  rdpTrustCert,
  listRdpProfiles,
  saveRdpProfile,
  deleteRdpProfile,
  setScreenOrientation,
  addListener,
};

export default TsmaxCoreModule;
