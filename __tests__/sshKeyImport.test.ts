import {
  deriveKeyNameFromFileName,
  looksLikePublicKey,
  parseImportedSshKeyFile,
} from '../src/utils/sshKeyImport';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64[(triple >> 18) & 0x3f];
    out += B64[(triple >> 12) & 0x3f];
    out += has1 ? B64[(triple >> 6) & 0x3f] : '=';
    out += has2 ? B64[triple & 0x3f] : '=';
  }
  return out;
}

function encodeAscii(str: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    bytes.push(str.charCodeAt(i) & 0xff);
  }
  return bytes;
}

function encodeUint32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function encodeString(str: string): number[] {
  const bytes = encodeAscii(str);
  return [...encodeUint32(bytes.length), ...bytes];
}

function encodeBytes(bytes: number[]): number[] {
  return [...encodeUint32(bytes.length), ...bytes];
}

function buildSyntheticOpenSshEd25519Key(options: {
  comment?: string;
  cipher?: string;
}): string {
  const cipher = options.cipher ?? 'none';
  const comment = options.comment ?? '';
  const magic = encodeAscii('openssh-key-v1\0');
  const pubBlob = [
    ...encodeString('ssh-ed25519'),
    ...encodeBytes(new Array(32).fill(0x11)),
  ];

  const privInner = [
    ...encodeUint32(0x12345678),
    ...encodeUint32(0x12345678),
    ...encodeString('ssh-ed25519'),
    ...encodeBytes(new Array(32).fill(0x11)),
    ...encodeBytes(new Array(64).fill(0x22)),
    ...encodeString(comment),
    1,
    2,
    3,
  ];

  const payload = toBase64([
    ...magic,
    ...encodeString(cipher),
    ...encodeString(cipher === 'none' ? 'none' : 'bcrypt'),
    ...encodeString(''),
    ...encodeUint32(1),
    ...encodeBytes(pubBlob),
    ...encodeBytes(privInner),
  ]);

  const wrapped = payload.match(/.{1,70}/g)?.join('\n') ?? payload;
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${wrapped}\n-----END OPENSSH PRIVATE KEY-----`;
}

describe('sshKeyImport parser', () => {
  it('uses custom file stem as key name and strips common extensions', () => {
    const pem = buildSyntheticOpenSshEd25519Key({ comment: 'alice@macbook' });
    const parsed = parseImportedSshKeyFile('prod-bastion.pem', `\uFEFF\r\n${pem}\r\n`);

    expect(parsed.suggestedName).toBe('prod-bastion');
    expect(parsed.encrypted).toBe(false);
    expect(parsed.comment).toBe('alice@macbook');
    expect(parsed.privateKeyPem).toBe(pem);
    expect(parsed.sourceFileName).toBe('prod-bastion.pem');
  });

  it('uses OpenSSH internal comment when file has a generic name like id_ed25519', () => {
    const pem = buildSyntheticOpenSshEd25519Key({ comment: 'alice@work-laptop' });
    const parsed = parseImportedSshKeyFile('id_ed25519', pem);

    expect(parsed.suggestedName).toBe('alice@work-laptop');
    expect(parsed.encrypted).toBe(false);
    expect(parsed.comment).toBe('alice@work-laptop');
  });

  it('falls back to generic filename when OpenSSH comment is empty', () => {
    const pem = buildSyntheticOpenSshEd25519Key({ comment: '' });
    const parsed = parseImportedSshKeyFile('id_ed25519', pem);

    expect(parsed.suggestedName).toBe('id_ed25519');
    expect(parsed.comment).toBeNull();
  });

  it('detects encrypted OpenSSH and traditional PEM keys', () => {
    const encOpenSsh = buildSyntheticOpenSshEd25519Key({ cipher: 'aes256-ctr' });
    const parsedOpenSsh = parseImportedSshKeyFile('office_vpn.key', encOpenSsh);
    expect(parsedOpenSsh.suggestedName).toBe('office_vpn');
    expect(parsedOpenSsh.encrypted).toBe(true);

    const encPem = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'Proc-Type: 4,ENCRYPTED',
      'DEK-Info: AES-128-CBC,0123456789ABCDEF0123456789ABCDEF',
      '',
      'AAAA',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const parsedPem = parseImportedSshKeyFile('legacy-rsa.pem', encPem);
    expect(parsedPem.suggestedName).toBe('legacy-rsa');
    expect(parsedPem.encrypted).toBe(true);
  });

  it('rejects public keys, PuTTY .ppk files, and empty/non-key files with helpful messages', () => {
    expect(looksLikePublicKey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest user@host')).toBe(true);

    expect(() =>
      parseImportedSshKeyFile('id_ed25519.pub', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest user@host'),
    ).toThrow(/public key/i);

    expect(() =>
      parseImportedSshKeyFile('server.ppk', 'PuTTY-User-Key-File-2: ssh-rsa\nEncryption: none\n'),
    ).toThrow(/PuTTY/i);

    expect(() => parseImportedSshKeyFile('empty.pem', '   \n  ')).toThrow(/empty/i);
    expect(() => parseImportedSshKeyFile('notes.txt', 'hello world')).toThrow(
      /No valid PEM or OpenSSH private key block/i,
    );
  });

  it('normalizes file names cleanly', () => {
    expect(deriveKeyNameFromFileName('/storage/emulated/0/Download/my-server.key')).toBe('my-server');
    expect(deriveKeyNameFromFileName('aws_prod.PEM')).toBe('aws_prod');
    expect(deriveKeyNameFromFileName('id_rsa')).toBe('id_rsa');
  });
});
