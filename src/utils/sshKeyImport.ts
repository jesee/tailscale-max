export interface ParsedSshKeyFile {
  privateKeyPem: string;
  suggestedName: string;
  encrypted: boolean;
  comment: string | null;
  sourceFileName: string;
}

const PRIVATE_KEY_BLOCK_REGEX =
  /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----[\r\n]+([\s\S]+?)-----END \1-----/;

const GENERIC_KEY_FILENAMES = new Set([
  'id_ed25519',
  'id_rsa',
  'id_ecdsa',
  'id_dsa',
  'id_ed25519_sk',
  'id_ecdsa_sk',
  'private',
  'private_key',
  'privatekey',
  'privkey',
  'key',
  'ssh_key',
  'sshkey',
  'identity',
]);

const STRIPPABLE_EXTENSIONS = /\.(pem|key|priv|private|openssh|txt|cer)$/i;

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(input: string): Uint8Array | null {
  const cleaned = input.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!cleaned || cleaned.length % 4 !== 0) {
    return null;
  }
  let padding = 0;
  if (cleaned.endsWith('==')) {
    padding = 2;
  } else if (cleaned.endsWith('=')) {
    padding = 1;
  }
  const outLen = (cleaned.length / 4) * 3 - padding;
  if (outLen < 0) {
    return null;
  }
  const bytes = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(cleaned[i]);
    const c2 = BASE64_ALPHABET.indexOf(cleaned[i + 1]);
    const c3 = cleaned[i + 2] === '=' ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 2]);
    const c4 = cleaned[i + 3] === '=' ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 3]);
    if (c1 < 0 || c2 < 0 || c3 < 0 || c4 < 0) {
      return null;
    }
    const triple = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < outLen) bytes[outIdx++] = triple & 0xff;
  }
  return bytes;
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      // Fall back to ASCII/Latin-1 decoding below
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

interface ByteReader {
  bytes: Uint8Array;
  offset: number;
}

function readUint32(reader: ByteReader): number | null {
  if (reader.offset + 4 > reader.bytes.length) {
    return null;
  }
  const b = reader.bytes;
  const o = reader.offset;
  reader.offset += 4;
  return (((b[o] << 24) >>> 0) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function readStringBytes(reader: ByteReader): Uint8Array | null {
  const len = readUint32(reader);
  if (len === null || reader.offset + len > reader.bytes.length) {
    return null;
  }
  const slice = reader.bytes.subarray(reader.offset, reader.offset + len);
  reader.offset += len;
  return slice;
}

function inspectOpenSshBlock(body: string): { encrypted: boolean; comment: string | null } {
  const bytes = decodeBase64(body);
  if (!bytes || bytes.length < 15) {
    return { encrypted: false, comment: null };
  }

  const magic = 'openssh-key-v1\0';
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic.charCodeAt(i)) {
      return { encrypted: false, comment: null };
    }
  }

  const reader: ByteReader = { bytes, offset: magic.length };
  const cipherBytes = readStringBytes(reader);
  const kdfBytes = readStringBytes(reader);
  const kdfOpts = readStringBytes(reader);
  const numKeys = readUint32(reader);
  if (!cipherBytes || !kdfBytes || !kdfOpts || numKeys === null || numKeys < 1) {
    return { encrypted: false, comment: null };
  }

  const cipherName = decodeUtf8(cipherBytes);
  const encrypted = cipherName !== 'none';
  if (encrypted) {
    return { encrypted: true, comment: null };
  }

  // Skip public key blobs
  for (let i = 0; i < numKeys; i++) {
    if (!readStringBytes(reader)) {
      return { encrypted: false, comment: null };
    }
  }

  const privSection = readStringBytes(reader);
  if (!privSection) {
    return { encrypted: false, comment: null };
  }

  const privReader: ByteReader = { bytes: privSection, offset: 0 };
  const check1 = readUint32(privReader);
  const check2 = readUint32(privReader);
  if (check1 === null || check2 === null || check1 !== check2) {
    return { encrypted: false, comment: null };
  }

  const keyTypeBytes = readStringBytes(privReader);
  if (!keyTypeBytes) {
    return { encrypted: false, comment: null };
  }
  const keyType = decodeUtf8(keyTypeBytes);

  let fieldsToSkip = -1;
  if (keyType === 'ssh-ed25519') {
    fieldsToSkip = 2; // pubkey, privkey
  } else if (keyType === 'ssh-rsa') {
    fieldsToSkip = 6; // n, e, d, iqmp, p, q
  } else if (keyType.startsWith('ecdsa-sha2-')) {
    fieldsToSkip = 3; // curve, Q, d
  } else if (keyType === 'ssh-dss') {
    fieldsToSkip = 5; // p, q, g, y, x
  }

  if (fieldsToSkip < 0) {
    return { encrypted: false, comment: null };
  }

  for (let i = 0; i < fieldsToSkip; i++) {
    if (!readStringBytes(privReader)) {
      return { encrypted: false, comment: null };
    }
  }

  const commentBytes = readStringBytes(privReader);
  if (!commentBytes) {
    return { encrypted: false, comment: null };
  }

  const comment = sanitizeKeyName(decodeUtf8(commentBytes));
  return {
    encrypted: false,
    comment: comment || null,
  };
}

export function sanitizeKeyName(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function deriveKeyNameFromFileName(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop()?.trim() ?? '';
  if (!base) {
    return '';
  }
  const stripped = base.replace(STRIPPABLE_EXTENSIONS, '').trim();
  return sanitizeKeyName(stripped || base);
}

export function looksLikePublicKey(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) {
    return false;
  }
  return (
    /^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+/i.test(
      trimmed,
    ) ||
    trimmed.includes('-----BEGIN PUBLIC KEY-----') ||
    trimmed.includes('---- BEGIN SSH2 PUBLIC KEY ----')
  );
}

export function parseImportedSshKeyFile(fileName: string, content: string): ParsedSshKeyFile {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmed = normalized.trim();
  const safeFileName = fileName.split(/[\\/]/).pop()?.trim() || 'key';

  if (!trimmed) {
    throw new Error(`Selected file "${safeFileName}" is empty.`);
  }

  if (trimmed.startsWith('PuTTY-User-Key-File-')) {
    throw new Error(
      'PuTTY (.ppk) keys are not directly supported. Please export or convert it to OpenSSH / PEM format first.',
    );
  }

  const match = normalized.match(PRIVATE_KEY_BLOCK_REGEX);
  if (!match) {
    if (looksLikePublicKey(trimmed) || /\.pub$/i.test(safeFileName)) {
      throw new Error(
        `Selected file "${safeFileName}" looks like a public key (.pub). Please select the private key file instead.`,
      );
    }
    throw new Error(
      `No valid PEM or OpenSSH private key block found in "${safeFileName}".`,
    );
  }

  const headerType = match[1].trim();
  const blockBody = match[2];
  const privateKeyPem = match[0].trim();

  let encrypted =
    headerType === 'ENCRYPTED PRIVATE KEY' ||
    /Proc-Type:\s*4,\s*ENCRYPTED/i.test(blockBody) ||
    /DEK-Info:/i.test(blockBody);
  let comment: string | null = null;

  if (headerType === 'OPENSSH PRIVATE KEY') {
    const info = inspectOpenSshBlock(blockBody);
    encrypted = encrypted || info.encrypted;
    comment = info.comment;
  }

  const fileStem = deriveKeyNameFromFileName(safeFileName);
  const isGenericName = !fileStem || GENERIC_KEY_FILENAMES.has(fileStem.toLowerCase());

  let suggestedName: string;
  if (!isGenericName) {
    suggestedName = fileStem;
  } else if (comment) {
    suggestedName = comment;
  } else if (fileStem) {
    suggestedName = fileStem;
  } else {
    suggestedName = 'Imported SSH Key';
  }

  return {
    privateKeyPem,
    suggestedName,
    encrypted,
    comment,
    sourceFileName: safeFileName,
  };
}
