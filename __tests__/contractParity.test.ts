declare const require: (id: string) => any;
declare const __dirname: string;

const fs = require('node:fs') as {
  existsSync: (p: string) => boolean;
  readFileSync: (p: string, enc: string) => string;
  readdirSync: (p: string) => string[];
};
const path = require('node:path') as {
  resolve: (...parts: string[]) => string;
  join: (...parts: string[]) => string;
};

const ROOT = path.resolve(__dirname, '..');

function readText(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('tsmax-core static contract parity (TS <-> Kotlin <-> Go)', () => {
  const tsModulePath = 'modules/tsmax-core/src/TsmaxCoreModule.ts';
  const tsTypesPath = 'modules/tsmax-core/src/TsmaxCore.types.ts';
  const ktModulePath =
    'modules/tsmax-core/android/src/main/java/expo/modules/tsmaxcore/TsmaxCoreModule.kt';

  it('matches every TS native method, dual-mode contract & event in TsmaxCoreModule.kt', () => {
    const tsModuleSrc = readText(tsModulePath);
    const tsTypesSrc = readText(tsTypesPath);

    // Verify dual-mode TS types per SPEC §4.2
    expect(tsTypesSrc).toContain("export type NetworkingMode = 'userspace' | 'vpn'");
    expect(tsTypesSrc).toContain('networkingMode: NetworkingMode');
    expect(tsTypesSrc).toContain('tailnetConnected: boolean');

    // Extract method names from interface NativeTsmaxCoreModule
    const ifaceMatch = tsModuleSrc.match(
      /interface NativeTsmaxCoreModule[^{]*\{([\s\S]*?)\n\}/,
    );
    expect(ifaceMatch).not.toBeNull();
    const ifaceBody = ifaceMatch![1];
    const tsMethods = Array.from(ifaceBody.matchAll(/^\s*([a-zA-Z0-9_]+)\s*\(/gm)).map(
      (m) => m[1],
    );
    expect(tsMethods.length).toBeGreaterThanOrEqual(44);

    // Dual-mode methods present and legacy startVpn/stopVpn removed
    expect(tsMethods).toContain('getNetworkingMode');
    expect(tsMethods).toContain('setNetworkingMode');
    expect(tsMethods).toContain('startTailscale');
    expect(tsMethods).toContain('stopTailscale');
    expect(tsMethods).not.toContain('startVpn');
    expect(tsMethods).not.toContain('stopVpn');

    // Phase 2 SFTP, SAF, Port Forwarding & Clipboard methods present
    for (const p2Method of [
      'sftpConnect',
      'sftpDisconnect',
      'sftpGetSnapshot',
      'sftpListDir',
      'sftpMkdir',
      'sftpRename',
      'sftpDelete',
      'sftpReadTextFile',
      'sftpWriteTextFile',
      'sftpUpload',
      'sftpDownload',
      'sftpCancelTransfer',
      'pickLocalFile',
      'saveDownloadedFileAs',
      'startPortForward',
      'stopPortForward',
      'stopAllPortForwards',
      'listActivePortForwards',
      'listPortForwardRules',
      'savePortForwardRule',
      'deletePortForwardRule',
      'copyToClipboard',
    ]) {
      expect(tsMethods).toContain(p2Method);
    }

    // Phase 3 Taildrop, Multi-Tailnet, Biometric Security & Encrypted Backup methods present
    for (const p3Method of [
      'taildropListTargets',
      'taildropSendFile',
      'taildropCancelSend',
      'taildropListReceived',
      'taildropDeleteReceived',
      'openLocalFile',
      'shareLocalFile',
      'addTailnetProfile',
      'loginWithAuthKey',
      'deleteTailnetProfile',
      'closeAllSshSessions',
      'getSecuritySettings',
      'setSecuritySettings',
      'authenticateBiometric',
      'exportSshPrivateKey',
      'exportEncryptedBackup',
      'pickBackupFile',
      'inspectEncryptedBackup',
      'importEncryptedBackupFromContent',
    ]) {
      expect(tsMethods).toContain(p3Method);
    }

    // Built-in RDP Remote Desktop methods present
    for (const rdpMethod of [
      'rdpConnect',
      'rdpDisconnect',
      'rdpDisconnectAll',
      'rdpGetSnapshot',
      'rdpSendMouseMove',
      'rdpSendMouseButton',
      'rdpSendMouseWheel',
      'rdpSendKeyScancode',
      'rdpSendUnicodeText',
      'rdpResize',
      'rdpSetClipboard',
      'rdpTrustCert',
      'listRdpProfiles',
      'saveRdpProfile',
      'deleteRdpProfile',
      'setScreenOrientation',
    ]) {
      expect(tsMethods).toContain(rdpMethod);
    }

    // Verify modules/tsmax-core/index.ts and src/services/tsmaxCore.ts re-export every method
    const tsIndexSrc = readText('modules/tsmax-core/index.ts');
    const tsServiceSrc = readText('src/services/tsmaxCore.ts');
    for (const method of tsMethods) {
      expect(tsModuleSrc).toMatch(new RegExp(`export\\s+async\\s+function\\s+${method}\\b`));
      expect(tsIndexSrc).toMatch(new RegExp(`\\b${method}\\b`));
      expect(tsServiceSrc).toMatch(new RegExp(`export\\s+async\\s+function\\s+${method}\\b`));
    }

    // Extract event names from TsmaxCoreModuleEvents
    const eventsMatch = tsTypesSrc.match(
      /export type TsmaxCoreModuleEvents\s*=\s*\{([\s\S]*?)\n\};/,
    );
    expect(eventsMatch).not.toBeNull();
    const tsEvents = Array.from(eventsMatch![1].matchAll(/^\s*([a-zA-Z0-9_]+)\s*:/gm)).map(
      (m) => m[1],
    );
    expect(tsEvents).toEqual([
      'onTailscaleStatusChanged',
      'onSshStateChanged',
      'onSshAuthPrompt',
      'onSshHostKeyEvent',
      'onSftpStateChanged',
      'onSftpAuthPrompt',
      'onSftpHostKeyEvent',
      'onSftpTransferProgress',
      'onPortForwardStatusChanged',
      'onPortForwardAuthPrompt',
      'onPortForwardHostKeyEvent',
      'onTaildropTransferProgress',
      'onRdpStateChanged',
      'onRdpClipboard',
      'onRdpCertEvent',
    ]);

    // Verify Kotlin Expo module implements every TS method and emits every TS event (100% parity)
    expect(fs.existsSync(path.join(ROOT, ktModulePath))).toBe(true);
    const ktSrc = readText(ktModulePath);

    const ktFunctions = new Set(
      Array.from(ktSrc.matchAll(/(?:AsyncFunction|Function)\(\s*"([^"]+)"/g)).map(
        (m) => m[1],
      ),
    );
    for (const method of tsMethods) {
      expect(ktFunctions.has(method)).toBe(true);
    }
    expect(ktFunctions.size).toBe(tsMethods.length);

    const ktEventsBlock = ktSrc.match(/Events\(([\s\S]*?)\)/);
    expect(ktEventsBlock).not.toBeNull();
    const ktEvents = new Set(
      Array.from(ktEventsBlock![1].matchAll(/"([^"]+)"/g)).map((m) => m[1]),
    );
    for (const evt of tsEvents) {
      expect(ktEvents.has(evt)).toBe(true);
    }
    expect(ktEvents.size).toBe(tsEvents.length);
  });

  it('matches Go tsmaxcore exported API symbols against SPEC and TS types', () => {
    const goDir = path.join(ROOT, 'go/tsmaxcore');
    const goFiles = fs
      .readdirSync(goDir)
      .filter((f: string) => f.endsWith('.go') && !f.endsWith('_test.go'));
    const goCombined = goFiles
      .map((f: string) => fs.readFileSync(path.join(goDir, f), 'utf8'))
      .join('\n');

    const expectedGoFuncs = [
      'InitSSHManager',
      'ConnectSession',
      'WriteSession',
      'ResizeSession',
      'CloseSession',
      'GetSessionSnapshot',
      'NotifyNetworkChanged',
      'TrustHostKey',
      'GenerateSSHKey',
      'ImportSSHKey',
      'DeleteSSHKey',
      'ListSSHKeys',
      'ExportSSHPrivateKey',
      'CloseAllSSHSessions',
      'SetPhase2EventCallback',
      'CancelAllSftpTransfers',
      'DisconnectAllSftp',
      'StopAllPortForwards',
      'SftpConnect',
      'SftpDisconnect',
      'SftpGetSnapshot',
      'SftpListDir',
      'SftpMkdir',
      'SftpRename',
      'SftpDelete',
      'SftpReadTextFile',
      'SftpWriteTextFile',
      'SftpUpload',
      'SftpDownload',
      'SftpCancelTransfer',
      'StartPortForward',
      'StopPortForward',
      'ListActivePortForwards',
      'GetPortForwardStatus',
      'SetPhase3EventCallback',
      'TaildropListTargets',
      'TaildropSendFile',
      'TaildropCancelSend',
      'TaildropCancelAllSends',
      'TaildropListReceivedFiles',
      'TaildropDeleteReceivedFile',
      'ValidateControlURL',
      'EncryptBackupBundle',
      'DecryptBackupBundle',
      'SetRdpEventCallback',
      'RdpConnect',
      'RdpDisconnect',
      'RdpDisconnectAll',
      'RdpGetSnapshot',
      'RdpSendMouseMove',
      'RdpSendMouseButton',
      'RdpSendMouseWheel',
      'RdpSendKeyScancode',
      'RdpSendUnicodeText',
      'RdpResize',
      'RdpSetClipboard',
      'RdpTrustCert',
    ];
    for (const fn of expectedGoFuncs) {
      expect(goCombined).toMatch(new RegExp(`func\\s+${fn}\\s*\\(`));
    }

    const expectedCallbacks = [
      'OnSessionOutput',
      'OnSessionStateChanged',
      'OnAuthPrompt',
      'OnHostKeyEvent',
      'OnSftpStateChanged',
      'OnSftpAuthPrompt',
      'OnSftpHostKeyEvent',
      'OnSftpTransferProgress',
      'OnPortForwardStatusChanged',
      'OnPortForwardAuthPrompt',
      'OnPortForwardHostKeyEvent',
      'OnTaildropSendProgress',
      'OnTaildropReceiveProgress',
      'OnRdpStateChanged',
      'OnRdpFrame',
      'OnRdpClipboard',
      'OnRdpCertEvent',
    ];
    for (const cb of expectedCallbacks) {
      expect(goCombined).toMatch(new RegExp(`\\b${cb}\\s*\\(`));
    }

    const tsTypesSrc = readText(tsTypesPath);
    for (const mode of ['tailscale', 'password', 'key', 'auto']) {
      expect(goCombined).toContain(`"${mode}"`);
      expect(tsTypesSrc).toContain(`'${mode}'`);
    }
    for (const state of [
      'connecting',
      'awaiting_check',
      'connected',
      'reconnecting',
      'disconnected',
      'error',
    ]) {
      expect(goCombined).toContain(`"${state}"`);
      expect(tsTypesSrc).toContain(`'${state}'`);
    }
    for (const dir of ['upload', 'download', 'local', 'remote']) {
      expect(goCombined).toContain(`"${dir}"`);
      expect(tsTypesSrc).toContain(`'${dir}'`);
    }
    for (const xferState of ['running', 'completed', 'cancelled', 'error']) {
      expect(goCombined).toContain(`"${xferState}"`);
      expect(tsTypesSrc).toContain(`'${xferState}'`);
    }
    for (const tdState of ['running', 'receiving', 'completed', 'cancelled', 'error']) {
      expect(goCombined).toContain(`"${tdState}"`);
      expect(tsTypesSrc).toContain(`'${tdState}'`);
    }
    for (const pfState of [
      'starting',
      'active',
      'awaiting_check',
      'reconnecting',
      'stopped',
      'error',
    ]) {
      expect(goCombined).toContain(`"${pfState}"`);
      expect(tsTypesSrc).toContain(`'${pfState}'`);
    }
    for (const errCode of [
      'ERR_TAILDROP_UNAVAILABLE',
      'ERR_TAILDROP_TARGET_NOT_FOUND',
      'ERR_TAILDROP_TRANSFER_NOT_FOUND',
      'ERR_TAILDROP_CANCELLED',
      'ERR_INVALID_CONTROL_URL',
      'ERR_BACKUP_INVALID_FORMAT',
      'ERR_BACKUP_WRONG_PASSPHRASE',
    ]) {
      expect(goCombined).toContain(`"${errCode}"`);
    }
  });
});
