import type { StyleProp, ViewStyle } from 'react-native';

export type NetworkingMode = 'userspace' | 'vpn';

export type VpnBackendState =
  | 'NoState'
  | 'NeedsLogin'
  | 'NeedsMachineAuth'
  | 'Stopped'
  | 'Starting'
  | 'Running';

export interface TailnetProfile {
  id: string;
  name: string;
  tailnetName: string;
  current: boolean;
  controlUrl?: string;
}

export interface TailscalePeer {
  id: string;
  hostName: string;
  dnsName: string;
  tailscaleIPs: string[];
  os: string;
  online: boolean;
  active: boolean;
  exitNode: boolean;
  exitNodeOption: boolean;
  sshHostKeys: string[];
  tags: string[];
  curAddr?: string;
  endpoints?: string[];
}

export interface TailscaleStatus {
  backendState: VpnBackendState;
  networkingMode: NetworkingMode;
  vpnActive: boolean;
  tailnetConnected: boolean;
  authUrl: string | null;
  selfNode: TailscalePeer | null;
  tailnetName: string | null;
  currentAccount: string | null;
  controlUrl?: string | null;
  customControlUrls?: string[];
  exitNodeId: string | null;
  peers: TailscalePeer[];
  profiles: TailnetProfile[];
  error: string | null;
}

export type SshAuthMode = 'tailscale' | 'password' | 'key' | 'auto';

export type SshSessionState =
  | 'connecting'
  | 'awaiting_check'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface SshConnectConfig {
  sessionId?: string;
  profileId?: string;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  password?: string;
  keyId?: string;
  keyPassphrase?: string;
  acceptUnknownHost?: boolean;
  keepaliveIntervalSec?: number;
  autoReconnect?: boolean;
  cols?: number;
  rows?: number;
}

export interface SshKeyMeta {
  id: string;
  name: string;
  algorithm: 'ed25519' | 'rsa4096' | 'ecdsa' | 'unknown';
  publicKey: string;
  fingerprint: string;
  hasPassphrase: boolean;
  createdAt: string;
}

export interface SshConnectionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  keyId?: string;
  hasSavedPassword?: boolean;
  keepaliveIntervalSec: number;
  autoReconnect: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SshSessionTab {
  sessionId: string;
  title: string;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  state: SshSessionState;
  detail: string | null;
  checkAuthUrl: string | null;
  lastHostKeyFingerprint: string | null;
}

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

export interface SftpConnectConfig {
  connId?: string;
  profileId?: string;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  password?: string;
  keyId?: string;
  keyPassphrase?: string;
  acceptUnknownHost?: boolean;
  keepaliveIntervalSec?: number;
  autoReconnect?: boolean;
}

export interface SftpFileEntry {
  name: string;
  path: string;
  size: number;
  mode: string;
  modeOctal: string;
  modTime: string;
  isDir: boolean;
  isSymlink: boolean;
  linkTarget: string;
}

export interface SftpListResponse {
  path: string;
  entries: SftpFileEntry[];
}

export interface SftpTextFileContent {
  path: string;
  content: string;
  size: number;
  modeOctal: string;
  modTime: string;
}

export interface SftpConnectionInfo {
  connId: string;
  host: string;
  port: number;
  username: string;
  authMode: SshAuthMode;
  state: SshSessionState;
  detail: string | null;
  homeDir: string;
  checkAuthUrl: string | null;
  lastHostKeyFingerprint: string | null;
}

export type SftpTransferDirection = 'upload' | 'download';

export type SftpTransferState = 'running' | 'completed' | 'cancelled' | 'error';

export interface SftpStateChangedEvent {
  connId: string;
  state: SshSessionState;
  detail: string | null;
}

export interface SftpAuthPromptEvent {
  connId: string;
  banner: string;
  authUrl: string | null;
}

export interface SftpHostKeyEvent {
  connId: string;
  hostPort: string;
  keyType: string;
  fingerprint: string;
  status: string;
}

export interface SftpTransferProgressEvent {
  transferId: string;
  connId: string;
  direction: SftpTransferDirection;
  remotePath: string;
  localPath: string;
  bytesTransferred: number;
  totalBytes: number;
  state: SftpTransferState;
  detail: string | null;
  savedPath?: string;
  exportedUri?: string;
}

export interface PickedLocalFile {
  uri: string;
  name: string;
  size: number;
  localPath: string;
}

export type PortForwardDirection = 'local' | 'remote';

export type PortForwardRuntimeState =
  | 'starting'
  | 'active'
  | 'awaiting_check'
  | 'reconnecting'
  | 'stopped'
  | 'error';

export interface PortForwardRuleConfig {
  id?: string;
  name?: string;
  direction: PortForwardDirection;
  sshHost: string;
  sshPort: number;
  sshUsername: string;
  authMode: SshAuthMode;
  profileId?: string;
  password?: string;
  keyId?: string;
  keyPassphrase?: string;
  acceptUnknownHost?: boolean;
  keepaliveIntervalSec?: number;
  autoReconnect?: boolean;
  localHost?: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

export interface SavedPortForwardRule {
  id: string;
  name: string;
  direction: PortForwardDirection;
  sshHost: string;
  sshPort: number;
  sshUsername: string;
  authMode: SshAuthMode;
  profileId?: string;
  keyId?: string;
  hasSavedPassword?: boolean;
  keepaliveIntervalSec: number;
  autoReconnect: boolean;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  createdAt: string;
  updatedAt: string;
}

export interface PortForwardStatus {
  ruleId: string;
  direction: PortForwardDirection;
  state: PortForwardRuntimeState;
  detail: string | null;
  boundLocalPort: number;
  boundRemotePort: number;
  activeConnections: number;
  totalConnections: number;
  bytesTx: number;
  bytesRx: number;
  checkAuthUrl: string | null;
  lastHostKeyFingerprint: string | null;
}

export interface PortForwardAuthPromptEvent {
  ruleId: string;
  banner: string;
  authUrl: string | null;
}

export interface PortForwardHostKeyEvent {
  ruleId: string;
  hostPort: string;
  keyType: string;
  fingerprint: string;
  status: string;
}

export interface TaildropTarget {
  stableId: string;
  nodeId: string;
  name: string;
  hostName: string;
  dnsName: string;
  tailscaleIPs: string[];
  os: string;
  online: boolean;
}

export type TaildropDirection = 'send' | 'receive';

export type TaildropTransferState =
  | 'running'
  | 'receiving'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface TaildropTransferEvent {
  transferId: string;
  direction: TaildropDirection;
  peerId?: string;
  peerName?: string;
  fileName: string;
  localPath: string;
  bytesTransferred: number;
  totalBytes: number;
  state: TaildropTransferState;
  detail: string | null;
  savedPath?: string;
  exportedUri?: string;
  createdAt?: number | string;
}

export interface TaildropReceivedFile {
  id: string;
  fileName: string;
  senderName: string;
  senderId: string;
  localPath: string;
  size: number;
  receivedAt: string;
  savedPath?: string;
  exportedUri?: string;
}

export type BiometricStatusCode =
  | 'available'
  | 'no_hardware'
  | 'none_enrolled'
  | 'unavailable';

export interface SecuritySettings {
  biometricAvailable: boolean;
  hasHardware: boolean;
  enrolled: boolean;
  deviceCredentialAvailable: boolean;
  statusCode: BiometricStatusCode;
  launchLockEnabled: boolean;
  keyProtectEnabled: boolean;
}

export interface BiometricAuthResult {
  success: boolean;
  degraded?: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export type BackupImportStrategy = 'merge' | 'overwrite';

export interface BackupExportOptions {
  passphrase: string;
  includePrivateKeys: boolean;
  settingsSnapshotJson?: string;
}

export interface BackupExportResult {
  exported: boolean;
  fileName?: string;
  profileCount: number;
  keyCount: number;
  ruleCount: number;
  tailnetCount: number;
}

export interface BackupPreview {
  version: number;
  exportedAt: string;
  includePrivateKeys: boolean;
  profileCount: number;
  keyCount: number;
  ruleCount: number;
  tailnetServers: string[];
  hasSettings: boolean;
}

export interface BackupImportResult {
  strategy: BackupImportStrategy;
  profilesImported: number;
  keysImported: number;
  keysSkipped: number;
  rulesImported: number;
  tailnetServersFound: number;
  tailnetServers: string[];
  settingsImported: boolean;
  restoredSettingsJson?: string;
}

export interface PickedBackupFile {
  uri: string;
  name: string;
  content: string;
}

export interface PickedSshKeyFile {
  uri: string;
  name: string;
  content: string;
}

export type RdpSessionState = 'connecting' | 'connected' | 'disconnected' | 'error';

export type RdpInputMode = 'trackpad' | 'touch';

export type ScreenOrientationMode = 'portrait' | 'landscape' | 'auto';

export interface RdpConnectConfig {
  sessionId?: string;
  profileId?: string;
  host: string;
  port: number;
  username: string;
  password?: string;
  domain?: string;
  width?: number;
  height?: number;
  scaleFactor?: number;
  certFingerprint?: string;
  acceptUnknownCert?: boolean;
  standardSecurityFallback?: boolean;
  legacyTlsFallback?: boolean;
}

export interface RdpConnectionProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  domain?: string;
  width: number;
  height: number;
  scaleFactor?: number;
  hasSavedPassword?: boolean;
  standardSecurityFallback?: boolean;
  legacyTlsFallback?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RdpSessionTab {
  sessionId: string;
  title: string;
  host: string;
  port: number;
  username: string;
  domain?: string;
  width: number;
  height: number;
  state: RdpSessionState;
  detail: string | null;
  certFingerprint: string | null;
}

export interface RdpStateChangedEvent {
  sessionId: string;
  state: RdpSessionState;
  detail: string | null;
}

export interface RdpClipboardEvent {
  sessionId: string;
  text: string;
}

export interface RdpCertEvent {
  sessionId: string;
  hostPort: string;
  fingerprint: string;
  status: string;
}

export interface TsmaxRdpViewProps {
  sessionId: string | null;
  inputMode?: RdpInputMode;
  keyboardRequestToken?: number;
  resetZoomToken?: number;
  style?: StyleProp<ViewStyle>;
  onDesktopResolutionChanged?: (event: { width: number; height: number }) => void;
}

export type TsmaxCoreModuleEvents = {
  onTailscaleStatusChanged: (status: TailscaleStatus) => void;
  onSshStateChanged: (event: SshStateChangedEvent) => void;
  onSshAuthPrompt: (event: SshAuthPromptEvent) => void;
  onSshHostKeyEvent: (event: SshHostKeyEvent) => void;
  onSftpStateChanged: (event: SftpStateChangedEvent) => void;
  onSftpAuthPrompt: (event: SftpAuthPromptEvent) => void;
  onSftpHostKeyEvent: (event: SftpHostKeyEvent) => void;
  onSftpTransferProgress: (event: SftpTransferProgressEvent) => void;
  onPortForwardStatusChanged: (status: PortForwardStatus) => void;
  onPortForwardAuthPrompt: (event: PortForwardAuthPromptEvent) => void;
  onPortForwardHostKeyEvent: (event: PortForwardHostKeyEvent) => void;
  onTaildropTransferProgress: (event: TaildropTransferEvent) => void;
  onRdpStateChanged: (event: RdpStateChangedEvent) => void;
  onRdpClipboard: (event: RdpClipboardEvent) => void;
  onRdpCertEvent: (event: RdpCertEvent) => void;
};

export interface TsmaxTerminalViewProps {
  sessionId: string | null;
  fontSize: number;
  ctrlActive?: boolean;
  altActive?: boolean;
  style?: StyleProp<ViewStyle>;
  onTerminalBell?: () => void;
  onTerminalTitleChanged?: (title: string) => void;
  onModifiersConsumed?: () => void;
}
