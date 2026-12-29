import { Linking, PermissionsAndroid, Platform } from 'react-native';
import * as TsmaxCorePkg from 'tsmax-core';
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
  PortForwardAuthPromptEvent,
  PortForwardHostKeyEvent,
  PortForwardRuleConfig,
  PortForwardStatus,
  RdpCertEvent,
  RdpClipboardEvent,
  RdpConnectConfig,
  RdpConnectionProfile,
  RdpSessionTab,
  RdpStateChangedEvent,
  SavedPortForwardRule,
  ScreenOrientationMode,
  SecuritySettings,
  SftpAuthPromptEvent,
  SftpConnectConfig,
  SftpConnectionInfo,
  SftpHostKeyEvent,
  SftpListResponse,
  SftpStateChangedEvent,
  SftpTextFileContent,
  SftpTransferProgressEvent,
  SshAuthMode,
  SshConnectConfig,
  SshConnectionProfile,
  SshKeyMeta,
  SshSessionState,
  TaildropReceivedFile,
  TaildropTarget,
  TaildropTransferEvent,
  TailscaleStatus,
} from 'tsmax-core';

export type {
  BackupExportOptions,
  BackupExportResult,
  BackupImportResult,
  BackupImportStrategy,
  BackupPreview,
  BiometricAuthResult,
  BiometricStatusCode,
  NetworkingMode,
  PickedBackupFile,
  PickedLocalFile,
  PickedSshKeyFile,
  PortForwardAuthPromptEvent,
  PortForwardDirection,
  PortForwardHostKeyEvent,
  PortForwardRuleConfig,
  PortForwardRuntimeState,
  PortForwardStatus,
  RdpCertEvent,
  RdpClipboardEvent,
  RdpConnectConfig,
  RdpConnectionProfile,
  RdpInputMode,
  RdpSessionState,
  RdpSessionTab,
  RdpStateChangedEvent,
  SavedPortForwardRule,
  ScreenOrientationMode,
  SecuritySettings,
  SftpAuthPromptEvent,
  SftpConnectConfig,
  SftpConnectionInfo,
  SftpFileEntry,
  SftpHostKeyEvent,
  SftpListResponse,
  SftpStateChangedEvent,
  SftpTextFileContent,
  SftpTransferDirection,
  SftpTransferProgressEvent,
  SftpTransferState,
  SshAuthMode,
  SshConnectConfig,
  SshConnectionProfile,
  SshKeyMeta,
  SshSessionState,
  SshSessionTab,
  TaildropDirection,
  TaildropReceivedFile,
  TaildropTarget,
  TaildropTransferEvent,
  TaildropTransferState,
  TailnetProfile,
  TailscalePeer,
  TailscaleStatus,
  VpnBackendState,
} from 'tsmax-core';

export { TsmaxTerminalView, TsmaxRdpView } from 'tsmax-core';

export interface SshStateChangedEvent {
  sessionId: string;
  state: SshSessionState;
  detail: string | null;
}

export interface SshAuthPromptEvent {
  sessionId: string;
  banner: string;
  authUrl: string | null;
}

export interface SshHostKeyEvent {
  sessionId: string;
  hostPort: string;
  keyType: string;
  fingerprint: string;
  status: string;
}

export interface EventSubscription {
  remove: () => void;
}

interface NativeApi {
  initCore(): Promise<void>;
  getNetworkingMode(): Promise<NetworkingMode>;
  setNetworkingMode(mode: NetworkingMode): Promise<TailscaleStatus>;
  requestVpnPermission(): Promise<boolean>;
  startTailscale(): Promise<void>;
  stopTailscale(): Promise<void>;
  getTailscaleStatus(): Promise<TailscaleStatus>;
  startInteractiveLogin(controlUrl?: string): Promise<string | null>;
  logoutTailscale(): Promise<void>;
  switchProfile(profileId: string): Promise<void>;
  addProfile(): Promise<void>;
  setExitNode(nodeId: string | null): Promise<void>;
  connectSsh(config: SshConnectConfig): Promise<string>;
  writeSsh(sessionId: string, dataBase64: string): Promise<void>;
  resizeSsh(sessionId: string, cols: number, rows: number): Promise<void>;
  closeSsh(sessionId: string): Promise<void>;
  sendTerminalKey(sessionId: string, key: string, ctrl: boolean, alt: boolean): Promise<void>;
  pasteTerminalText(sessionId: string, text: string): Promise<void>;
  trustHostKey(hostPort: string, fingerprint: string): Promise<void>;
  listSshKeys(): Promise<SshKeyMeta[]>;
  generateSshKey(algorithm: 'ed25519' | 'rsa4096', name: string, passphrase?: string): Promise<SshKeyMeta>;
  importSshKey(privateKeyPem: string, passphrase: string, name: string): Promise<SshKeyMeta>;
  pickSshKeyFile(): Promise<PickedSshKeyFile | string | null>;
  deleteSshKey(keyId: string): Promise<void>;
  listConnectionProfiles(): Promise<SshConnectionProfile[]>;
  saveConnectionProfile(profile: SshConnectionProfile, password?: string): Promise<SshConnectionProfile[]>;
  deleteConnectionProfile(profileId: string): Promise<SshConnectionProfile[]>;
  setTerminalModifiers(sessionId: string, ctrl: boolean, alt: boolean): Promise<void>;
  sftpConnect(config: SftpConnectConfig): Promise<string>;
  sftpDisconnect(connId: string): Promise<void>;
  sftpGetSnapshot(connId: string): Promise<SftpConnectionInfo>;
  sftpListDir(connId: string, remotePath: string): Promise<SftpListResponse>;
  sftpMkdir(connId: string, remotePath: string): Promise<void>;
  sftpRename(connId: string, oldPath: string, newPath: string): Promise<void>;
  sftpDelete(connId: string, remotePath: string, recursive?: boolean): Promise<void>;
  sftpReadTextFile(
    connId: string,
    remotePath: string,
    maxBytes?: number,
  ): Promise<SftpTextFileContent>;
  sftpWriteTextFile(connId: string, remotePath: string, content: string): Promise<void>;
  sftpUpload(
    connId: string,
    localPath: string,
    remotePath: string,
    transferId?: string,
  ): Promise<string>;
  sftpDownload(
    connId: string,
    remotePath: string,
    localPath?: string,
    transferId?: string,
  ): Promise<string>;
  sftpCancelTransfer(transferId: string): Promise<void>;
  pickLocalFile(): Promise<PickedLocalFile | null>;
  saveDownloadedFileAs(localPath: string, suggestedName: string): Promise<boolean>;
  startPortForward(config: PortForwardRuleConfig): Promise<string>;
  stopPortForward(ruleId: string): Promise<void>;
  stopAllPortForwards(): Promise<void>;
  listActivePortForwards(): Promise<PortForwardStatus[]>;
  listPortForwardRules(): Promise<SavedPortForwardRule[]>;
  savePortForwardRule(
    rule: SavedPortForwardRule,
    password?: string,
  ): Promise<SavedPortForwardRule[]>;
  deletePortForwardRule(ruleId: string): Promise<SavedPortForwardRule[]>;
  copyToClipboard(text: string): Promise<void>;
  taildropListTargets(): Promise<TaildropTarget[] | string>;
  taildropSendFile(
    peerId: string,
    localPath: string,
    fileName: string,
    transferId?: string,
  ): Promise<string>;
  taildropCancelSend(transferId: string): Promise<void>;
  taildropListReceived(): Promise<TaildropReceivedFile[] | string>;
  taildropDeleteReceived(idOrPath: string): Promise<void>;
  openLocalFile(localPath: string): Promise<void>;
  shareLocalFile(localPath: string, fileName: string): Promise<void>;
  addTailnetProfile(controlUrl?: string | null, authKey?: string | null): Promise<string | null>;
  loginWithAuthKey(controlUrl: string | null, authKey: string): Promise<void>;
  deleteTailnetProfile(profileId: string): Promise<void>;
  closeAllSshSessions(): Promise<void>;
  getSecuritySettings(): Promise<SecuritySettings | string>;
  openNotificationSettings?: () => Promise<boolean>;
  getAppPreferencesJson?: () => Promise<string>;
  saveAppPreferencesJson?: (prefsJson: string) => Promise<void>;
  setSecuritySettings(
    launchLockEnabled: boolean,
    keyProtectEnabled: boolean,
  ): Promise<SecuritySettings | string>;
  authenticateBiometric(reason: string): Promise<BiometricAuthResult | string>;
  exportSshPrivateKey(keyId: string): Promise<string>;
  exportEncryptedBackup(options: BackupExportOptions): Promise<BackupExportResult | string>;
  pickBackupFile(): Promise<PickedBackupFile | string | null>;
  inspectEncryptedBackup(content: string, passphrase: string): Promise<BackupPreview | string>;
  importEncryptedBackupFromContent(
    content: string,
    passphrase: string,
    strategy: BackupImportStrategy,
  ): Promise<BackupImportResult | string>;
  rdpConnect?(config: RdpConnectConfig): Promise<string>;
  rdpDisconnect?(sessionId: string): Promise<void>;
  rdpDisconnectAll?(): Promise<void>;
  rdpGetSnapshot?(sessionId: string): Promise<RdpSessionTab | string>;
  rdpSendMouseMove?(sessionId: string, x: number, y: number): Promise<void>;
  rdpSendMouseButton?(
    sessionId: string,
    button: number,
    down: boolean,
    x: number,
    y: number,
  ): Promise<void>;
  rdpSendMouseWheel?(sessionId: string, x: number, y: number, delta: number): Promise<void>;
  rdpSendKeyScancode?(
    sessionId: string,
    code: number,
    down: boolean,
    extended: boolean,
  ): Promise<void>;
  rdpSendUnicodeText?(sessionId: string, text: string): Promise<void>;
  rdpResize?(sessionId: string, width: number, height: number): Promise<void>;
  rdpSetClipboard?(sessionId: string, text: string): Promise<void>;
  rdpTrustCert?(hostPort: string, fingerprint: string): Promise<void>;
  listRdpProfiles?(): Promise<RdpConnectionProfile[] | string>;
  saveRdpProfile?(
    profile: RdpConnectionProfile,
    password?: string,
  ): Promise<RdpConnectionProfile[] | string>;
  deleteRdpProfile?(profileId: string): Promise<RdpConnectionProfile[] | string>;
  setScreenOrientation?(orientation: ScreenOrientationMode): Promise<void>;
  addListener?: (eventName: string, listener: (event: any) => void) => EventSubscription;
}

function parseJsonIfNeeded<T>(value: T | string): T {
  if (typeof value === 'string') {
    return JSON.parse(value) as T;
  }
  return value;
}

function getNativeModule(): NativeApi {
  const pkg = TsmaxCorePkg as unknown as {
    default?: NativeApi;
    TsmaxCoreModule?: NativeApi;
  } & Partial<NativeApi>;

  if (pkg.TsmaxCoreModule && typeof pkg.TsmaxCoreModule.initCore === 'function') {
    return pkg.TsmaxCoreModule;
  }
  if (pkg.default && typeof pkg.default.initCore === 'function') {
    return pkg.default;
  }
  return pkg as NativeApi;
}

export async function initCore(): Promise<void> {
  return getNativeModule().initCore();
}

export async function getNetworkingMode(): Promise<NetworkingMode> {
  return getNativeModule().getNetworkingMode();
}

export async function setNetworkingMode(mode: NetworkingMode): Promise<TailscaleStatus> {
  return getNativeModule().setNetworkingMode(mode);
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
  return getNativeModule().getTailscaleStatus();
}

export async function startInteractiveLogin(controlUrl?: string): Promise<string | null> {
  return getNativeModule().startInteractiveLogin(controlUrl);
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
  return getNativeModule().connectSsh(config);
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
  alt: boolean,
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
  return getNativeModule().listSshKeys();
}

export async function generateSshKey(
  algorithm: 'ed25519' | 'rsa4096',
  name: string,
  passphrase?: string,
): Promise<SshKeyMeta> {
  return getNativeModule().generateSshKey(algorithm, name, passphrase);
}

export async function importSshKey(
  privateKeyPem: string,
  passphrase: string,
  name: string,
): Promise<SshKeyMeta> {
  return getNativeModule().importSshKey(privateKeyPem, passphrase, name);
}

export async function pickSshKeyFile(): Promise<PickedSshKeyFile | null> {
  const result = await getNativeModule().pickSshKeyFile();
  if (result == null) {
    return null;
  }
  return parseJsonIfNeeded<PickedSshKeyFile>(result);
}

export async function deleteSshKey(keyId: string): Promise<void> {
  return getNativeModule().deleteSshKey(keyId);
}

export async function listConnectionProfiles(): Promise<SshConnectionProfile[]> {
  return getNativeModule().listConnectionProfiles();
}

export async function saveConnectionProfile(
  profile: SshConnectionProfile,
  password?: string,
): Promise<SshConnectionProfile[]> {
  return getNativeModule().saveConnectionProfile(profile, password);
}

export async function deleteConnectionProfile(profileId: string): Promise<SshConnectionProfile[]> {
  return getNativeModule().deleteConnectionProfile(profileId);
}

export async function setTerminalModifiers(
  sessionId: string,
  ctrl: boolean,
  alt: boolean,
): Promise<void> {
  return getNativeModule().setTerminalModifiers(sessionId, ctrl, alt);
}

export async function sftpConnect(config: SftpConnectConfig): Promise<string> {
  return getNativeModule().sftpConnect(config);
}

export async function sftpDisconnect(connId: string): Promise<void> {
  return getNativeModule().sftpDisconnect(connId);
}

export async function sftpGetSnapshot(connId: string): Promise<SftpConnectionInfo> {
  return getNativeModule().sftpGetSnapshot(connId);
}

export async function sftpListDir(
  connId: string,
  remotePath: string,
): Promise<SftpListResponse> {
  return getNativeModule().sftpListDir(connId, remotePath);
}

export async function sftpMkdir(connId: string, remotePath: string): Promise<void> {
  return getNativeModule().sftpMkdir(connId, remotePath);
}

export async function sftpRename(
  connId: string,
  oldPath: string,
  newPath: string,
): Promise<void> {
  return getNativeModule().sftpRename(connId, oldPath, newPath);
}

export async function sftpDelete(
  connId: string,
  remotePath: string,
  recursive = false,
): Promise<void> {
  return getNativeModule().sftpDelete(connId, remotePath, recursive);
}

export async function sftpReadTextFile(
  connId: string,
  remotePath: string,
  maxBytes = 524288,
): Promise<SftpTextFileContent> {
  return getNativeModule().sftpReadTextFile(connId, remotePath, maxBytes);
}

export async function sftpWriteTextFile(
  connId: string,
  remotePath: string,
  content: string,
): Promise<void> {
  return getNativeModule().sftpWriteTextFile(connId, remotePath, content);
}

export async function sftpUpload(
  connId: string,
  localPath: string,
  remotePath: string,
  transferId?: string,
): Promise<string> {
  return getNativeModule().sftpUpload(connId, localPath, remotePath, transferId);
}

export async function sftpDownload(
  connId: string,
  remotePath: string,
  localPath?: string,
  transferId?: string,
): Promise<string> {
  return getNativeModule().sftpDownload(connId, remotePath, localPath, transferId);
}

export async function sftpCancelTransfer(transferId: string): Promise<void> {
  return getNativeModule().sftpCancelTransfer(transferId);
}

export async function pickLocalFile(): Promise<PickedLocalFile | null> {
  return getNativeModule().pickLocalFile();
}

export async function saveDownloadedFileAs(
  localPath: string,
  suggestedName: string,
): Promise<boolean> {
  return getNativeModule().saveDownloadedFileAs(localPath, suggestedName);
}

export async function startPortForward(config: PortForwardRuleConfig): Promise<string> {
  return getNativeModule().startPortForward(config);
}

export async function stopPortForward(ruleId: string): Promise<void> {
  return getNativeModule().stopPortForward(ruleId);
}

export async function stopAllPortForwards(): Promise<void> {
  return getNativeModule().stopAllPortForwards();
}

export async function listActivePortForwards(): Promise<PortForwardStatus[]> {
  return getNativeModule().listActivePortForwards();
}

export async function listPortForwardRules(): Promise<SavedPortForwardRule[]> {
  return getNativeModule().listPortForwardRules();
}

export async function savePortForwardRule(
  rule: SavedPortForwardRule,
  password?: string,
): Promise<SavedPortForwardRule[]> {
  return getNativeModule().savePortForwardRule(rule, password);
}

export async function deletePortForwardRule(
  ruleId: string,
): Promise<SavedPortForwardRule[]> {
  return getNativeModule().deletePortForwardRule(ruleId);
}

export async function copyToClipboard(text: string): Promise<void> {
  return getNativeModule().copyToClipboard(text);
}

export async function taildropListTargets(): Promise<TaildropTarget[]> {
  const result = await getNativeModule().taildropListTargets();
  return parseJsonIfNeeded<TaildropTarget[]>(result);
}

export async function taildropSendFile(
  peerId: string,
  localPath: string,
  fileName: string,
  transferId?: string,
): Promise<string> {
  return getNativeModule().taildropSendFile(peerId, localPath, fileName, transferId);
}

export async function taildropCancelSend(transferId: string): Promise<void> {
  return getNativeModule().taildropCancelSend(transferId);
}

export async function taildropListReceived(): Promise<TaildropReceivedFile[]> {
  const result = await getNativeModule().taildropListReceived();
  return parseJsonIfNeeded<TaildropReceivedFile[]>(result);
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
  authKey?: string | null,
): Promise<string | null> {
  return getNativeModule().addTailnetProfile(controlUrl ?? null, authKey ?? null);
}

export async function loginWithAuthKey(
  controlUrl: string | null,
  authKey: string,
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
  return parseJsonIfNeeded<SecuritySettings>(result);
}

export async function getAppPreferencesJson(): Promise<string> {
  const mod = getNativeModule();
  if (typeof mod.getAppPreferencesJson === 'function') {
    return mod.getAppPreferencesJson();
  }
  return '{}';
}

export async function saveAppPreferencesJson(prefsJson: string): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.saveAppPreferencesJson === 'function') {
    return mod.saveAppPreferencesJson(prefsJson);
  }
}

export async function setSecuritySettings(
  launchLockEnabled: boolean,
  keyProtectEnabled: boolean,
): Promise<SecuritySettings> {
  const result = await getNativeModule().setSecuritySettings(launchLockEnabled, keyProtectEnabled);
  return parseJsonIfNeeded<SecuritySettings>(result);
}

export async function authenticateBiometric(reason: string): Promise<BiometricAuthResult> {
  const result = await getNativeModule().authenticateBiometric(reason);
  return parseJsonIfNeeded<BiometricAuthResult>(result);
}

export async function exportSshPrivateKey(keyId: string): Promise<string> {
  return getNativeModule().exportSshPrivateKey(keyId);
}

export async function exportEncryptedBackup(
  options: BackupExportOptions,
): Promise<BackupExportResult> {
  const result = await getNativeModule().exportEncryptedBackup(options);
  return parseJsonIfNeeded<BackupExportResult>(result);
}

export async function pickBackupFile(): Promise<PickedBackupFile | null> {
  const result = await getNativeModule().pickBackupFile();
  if (result == null) {
    return null;
  }
  return parseJsonIfNeeded<PickedBackupFile>(result);
}

export async function inspectEncryptedBackup(
  content: string,
  passphrase: string,
): Promise<BackupPreview> {
  const result = await getNativeModule().inspectEncryptedBackup(content, passphrase);
  return parseJsonIfNeeded<BackupPreview>(result);
}

export async function importEncryptedBackupFromContent(
  content: string,
  passphrase: string,
  strategy: BackupImportStrategy,
): Promise<BackupImportResult> {
  const result = await getNativeModule().importEncryptedBackupFromContent(
    content,
    passphrase,
    strategy,
  );
  return parseJsonIfNeeded<BackupImportResult>(result);
}

export async function rdpConnect(config: RdpConnectConfig): Promise<string> {
  const mod = getNativeModule();
  if (typeof mod.rdpConnect !== 'function') {
    throw new Error('Remote Desktop native module is unavailable in this build.');
  }
  return mod.rdpConnect(config);
}

export async function rdpDisconnect(sessionId: string): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpDisconnect !== 'function') return;
  return mod.rdpDisconnect(sessionId);
}

export async function rdpDisconnectAll(): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpDisconnectAll !== 'function') return;
  return mod.rdpDisconnectAll();
}

export async function rdpGetSnapshot(sessionId: string): Promise<RdpSessionTab> {
  const mod = getNativeModule();
  if (typeof mod.rdpGetSnapshot !== 'function') {
    throw new Error('Remote Desktop native module is unavailable in this build.');
  }
  const result = await mod.rdpGetSnapshot(sessionId);
  return parseJsonIfNeeded<RdpSessionTab>(result);
}

export async function rdpSendMouseMove(sessionId: string, x: number, y: number): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSendMouseMove !== 'function') return;
  return mod.rdpSendMouseMove(sessionId, x, y);
}

export async function rdpSendMouseButton(
  sessionId: string,
  button: number,
  down: boolean,
  x: number,
  y: number,
): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSendMouseButton !== 'function') return;
  return mod.rdpSendMouseButton(sessionId, button, down, x, y);
}

export async function rdpSendMouseWheel(
  sessionId: string,
  x: number,
  y: number,
  delta: number,
): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSendMouseWheel !== 'function') return;
  return mod.rdpSendMouseWheel(sessionId, x, y, delta);
}

export async function rdpSendKeyScancode(
  sessionId: string,
  code: number,
  down: boolean,
  extended: boolean,
): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSendKeyScancode !== 'function') return;
  return mod.rdpSendKeyScancode(sessionId, code, down, extended);
}

export async function rdpSendUnicodeText(sessionId: string, text: string): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSendUnicodeText !== 'function') return;
  return mod.rdpSendUnicodeText(sessionId, text);
}

export async function rdpResize(
  sessionId: string,
  width: number,
  height: number,
): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpResize !== 'function') return;
  return mod.rdpResize(sessionId, width, height);
}

export async function rdpSetClipboard(sessionId: string, text: string): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpSetClipboard !== 'function') return;
  return mod.rdpSetClipboard(sessionId, text);
}

export async function rdpTrustCert(hostPort: string, fingerprint: string): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.rdpTrustCert !== 'function') return;
  return mod.rdpTrustCert(hostPort, fingerprint);
}

export async function listRdpProfiles(): Promise<RdpConnectionProfile[]> {
  const mod = getNativeModule();
  if (typeof mod.listRdpProfiles !== 'function') return [];
  const result = await mod.listRdpProfiles();
  return parseJsonIfNeeded<RdpConnectionProfile[]>(result);
}

export async function saveRdpProfile(
  profile: RdpConnectionProfile,
  password?: string,
): Promise<RdpConnectionProfile[]> {
  const mod = getNativeModule();
  if (typeof mod.saveRdpProfile !== 'function') return [];
  const result = await mod.saveRdpProfile(profile, password);
  return parseJsonIfNeeded<RdpConnectionProfile[]>(result);
}

export async function deleteRdpProfile(profileId: string): Promise<RdpConnectionProfile[]> {
  const mod = getNativeModule();
  if (typeof mod.deleteRdpProfile !== 'function') return [];
  const result = await mod.deleteRdpProfile(profileId);
  return parseJsonIfNeeded<RdpConnectionProfile[]>(result);
}

export async function setScreenOrientation(orientation: ScreenOrientationMode): Promise<void> {
  const mod = getNativeModule();
  if (typeof mod.setScreenOrientation !== 'function') return;
  return mod.setScreenOrientation(orientation);
}

function subscribe<T>(eventName: string, handler: (payload: T) => void): EventSubscription {
  const pkg = TsmaxCorePkg as unknown as {
    addListener?: (event: string, listener: (payload: T) => void) => EventSubscription;
  };
  const mod = getNativeModule();

  if (typeof mod.addListener === 'function') {
    return mod.addListener(eventName, handler);
  }
  if (typeof pkg.addListener === 'function') {
    return pkg.addListener(eventName, handler);
  }
  return { remove: () => {} };
}

export function addTailscaleStatusListener(
  handler: (status: TailscaleStatus) => void,
): EventSubscription {
  return subscribe<TailscaleStatus>('onTailscaleStatusChanged', handler);
}

export function addSshStateListener(
  handler: (event: SshStateChangedEvent) => void,
): EventSubscription {
  return subscribe<SshStateChangedEvent>('onSshStateChanged', handler);
}

export function addSshAuthPromptListener(
  handler: (event: SshAuthPromptEvent) => void,
): EventSubscription {
  return subscribe<SshAuthPromptEvent>('onSshAuthPrompt', handler);
}

export function addSshHostKeyListener(
  handler: (event: SshHostKeyEvent) => void,
): EventSubscription {
  return subscribe<SshHostKeyEvent>('onSshHostKeyEvent', handler);
}

export function addSftpStateListener(
  handler: (event: SftpStateChangedEvent) => void,
): EventSubscription {
  return subscribe<SftpStateChangedEvent>('onSftpStateChanged', handler);
}

export function addSftpAuthPromptListener(
  handler: (event: SftpAuthPromptEvent) => void,
): EventSubscription {
  return subscribe<SftpAuthPromptEvent>('onSftpAuthPrompt', handler);
}

export function addSftpHostKeyListener(
  handler: (event: SftpHostKeyEvent) => void,
): EventSubscription {
  return subscribe<SftpHostKeyEvent>('onSftpHostKeyEvent', handler);
}

export function addSftpTransferProgressListener(
  handler: (event: SftpTransferProgressEvent) => void,
): EventSubscription {
  return subscribe<SftpTransferProgressEvent>('onSftpTransferProgress', handler);
}

export function addPortForwardStatusListener(
  handler: (status: PortForwardStatus) => void,
): EventSubscription {
  return subscribe<PortForwardStatus>('onPortForwardStatusChanged', handler);
}

export function addPortForwardAuthPromptListener(
  handler: (event: PortForwardAuthPromptEvent) => void,
): EventSubscription {
  return subscribe<PortForwardAuthPromptEvent>('onPortForwardAuthPrompt', handler);
}

export function addPortForwardHostKeyListener(
  handler: (event: PortForwardHostKeyEvent) => void,
): EventSubscription {
  return subscribe<PortForwardHostKeyEvent>('onPortForwardHostKeyEvent', handler);
}

export function addTaildropTransferListener(
  handler: (event: TaildropTransferEvent) => void,
): EventSubscription {
  return subscribe<TaildropTransferEvent>('onTaildropTransferProgress', handler);
}

export function addRdpStateListener(
  handler: (event: RdpStateChangedEvent) => void,
): EventSubscription {
  return subscribe<RdpStateChangedEvent>('onRdpStateChanged', handler);
}

export function addRdpClipboardListener(
  handler: (event: RdpClipboardEvent) => void,
): EventSubscription {
  return subscribe<RdpClipboardEvent>('onRdpClipboard', handler);
}

export function addRdpCertListener(
  handler: (event: RdpCertEvent) => void,
): EventSubscription {
  return subscribe<RdpCertEvent>('onRdpCertEvent', handler);
}

export type NotificationPermissionState = 'granted' | 'denied' | 'not_required';

export interface NotificationPermissionResult {
  status: NotificationPermissionState;
  blocked: boolean;
}

export async function openNotificationSettings(): Promise<boolean> {
  try {
    const mod = getNativeModule();
    if (typeof mod.openNotificationSettings === 'function') {
      const opened = await mod.openNotificationSettings();
      if (opened) {
        return true;
      }
    }
  } catch {
    // Fallback to Linking.openSettings below
  }
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}

export async function checkNotificationPermission(): Promise<NotificationPermissionState> {
  if (Platform.OS !== 'android') {
    return 'not_required';
  }
  const sdkInt =
    typeof Platform.Version === 'number'
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);
  if (Number.isNaN(sdkInt) || sdkInt < 33) {
    return 'not_required';
  }
  const permission =
    PermissionsAndroid?.PERMISSIONS?.POST_NOTIFICATIONS ??
    ('android.permission.POST_NOTIFICATIONS' as const);
  try {
    const granted = await PermissionsAndroid.check(permission);
    return granted ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

export async function requestNotificationPermissionDetailed(): Promise<NotificationPermissionResult> {
  if (Platform.OS !== 'android') {
    return { status: 'not_required', blocked: false };
  }
  const sdkInt =
    typeof Platform.Version === 'number'
      ? Platform.Version
      : parseInt(String(Platform.Version), 10);
  if (Number.isNaN(sdkInt) || sdkInt < 33) {
    return { status: 'not_required', blocked: false };
  }

  const permission =
    PermissionsAndroid?.PERMISSIONS?.POST_NOTIFICATIONS ??
    ('android.permission.POST_NOTIFICATIONS' as const);
  const grantedResult = PermissionsAndroid?.RESULTS?.GRANTED ?? 'granted';
  const neverAskResult = PermissionsAndroid?.RESULTS?.NEVER_ASK_AGAIN ?? 'never_ask_again';

  try {
    const alreadyGranted = await PermissionsAndroid.check(permission);
    if (alreadyGranted) {
      return { status: 'granted', blocked: false };
    }
    const startedAt = Date.now();
    const result = await PermissionsAndroid.request(permission, {
      title: 'Tailscale Max Notification',
      message:
        'Allow notifications so Android displays the active Tailscale status and one-tap Disconnect button.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not Now',
    });
    const elapsedMs = Date.now() - startedAt;
    if (result === grantedResult) {
      return { status: 'granted', blocked: false };
    }
    // On Android 13+ / HyperOS, after denial Android suppresses the prompt and immediately
    // returns NEVER_ASK_AGAIN (or DENIED within milliseconds without showing any dialog).
    const blocked = result === neverAskResult || elapsedMs < 200;
    return { status: 'denied', blocked };
  } catch {
    return { status: 'denied', blocked: false };
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const res = await requestNotificationPermissionDetailed();
  return res.status;
}
