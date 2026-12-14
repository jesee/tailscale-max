package tsmaxcore

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

const (
	backupMagic        = "TSMAX_BACKUP"
	backupVersion      = 1
	backupKDFArgon2id  = "argon2id"
	backupCipherAESGCM = "aes-256-gcm"
	backupAAD          = "tsmax-backup-v1"

	backupArgonTime    uint32 = 3
	backupArgonMemory  uint32 = 65536 // KiB (64 MiB)
	backupArgonThreads uint8  = 4
	backupKeyLen              = 32
	backupSaltLen             = 16
	backupNonceLen            = 12

	minArgonTime    uint32 = 1
	maxArgonTime    uint32 = 10
	minArgonMemory  uint32 = 8192   // 8 MiB
	maxArgonMemory  uint32 = 262144 // 256 MiB
	minArgonThreads uint8  = 1
	maxArgonThreads uint8  = 16
)

type backupKDFParams struct {
	Time      uint32 `json:"time"`
	MemoryKiB uint32 `json:"memoryKiB"`
	Threads   uint8  `json:"threads"`
}

type backupEnvelope struct {
	Magic      string          `json:"magic"`
	Version    int             `json:"version"`
	KDF        string          `json:"kdf"`
	KDFParams  backupKDFParams `json:"kdfParams"`
	Cipher     string          `json:"cipher"`
	AAD        string          `json:"aad"`
	Salt       string          `json:"salt"`
	Nonce      string          `json:"nonce"`
	Ciphertext string          `json:"ciphertext"`
}

// EncryptBackupBundle encrypts payloadJSON with passphrase using Argon2id + AES-256-GCM.
func EncryptBackupBundle(payloadJSON string, passphrase string) (string, error) {
	if strings.TrimSpace(passphrase) == "" {
		return "", fmt.Errorf("%s: backup passphrase cannot be empty", ErrInvalidConfig)
	}
	if strings.TrimSpace(payloadJSON) == "" || !json.Valid([]byte(payloadJSON)) {
		return "", fmt.Errorf("%s: payloadJSON must be valid non-empty JSON", ErrInvalidConfig)
	}

	salt := make([]byte, backupSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("generate backup salt: %w", err)
	}
	nonce := make([]byte, backupNonceLen)
	if _, err := rand.Read(nonce); err != nil {
		return "", fmt.Errorf("generate backup nonce: %w", err)
	}

	key := argon2.IDKey(
		[]byte(passphrase),
		salt,
		backupArgonTime,
		backupArgonMemory,
		backupArgonThreads,
		backupKeyLen,
	)

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("create AES cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("create AES-GCM: %w", err)
	}
	ciphertext := aead.Seal(nil, nonce, []byte(payloadJSON), []byte(backupAAD))

	env := backupEnvelope{
		Magic:   backupMagic,
		Version: backupVersion,
		KDF:     backupKDFArgon2id,
		KDFParams: backupKDFParams{
			Time:      backupArgonTime,
			MemoryKiB: backupArgonMemory,
			Threads:   backupArgonThreads,
		},
		Cipher:     backupCipherAESGCM,
		AAD:        backupAAD,
		Salt:       base64.StdEncoding.EncodeToString(salt),
		Nonce:      base64.StdEncoding.EncodeToString(nonce),
		Ciphertext: base64.StdEncoding.EncodeToString(ciphertext),
	}

	out, err := json.Marshal(env)
	if err != nil {
		return "", fmt.Errorf("marshal backup envelope: %w", err)
	}
	return string(out), nil
}

// DecryptBackupBundle validates the backup envelope, enforces Argon2id parameter bounds,
// verifies the AES-GCM authentication tag, and returns the decrypted plaintext payloadJSON.
func DecryptBackupBundle(bundleJSON string, passphrase string) (string, error) {
	if strings.TrimSpace(passphrase) == "" {
		return "", fmt.Errorf("%s: backup passphrase cannot be empty", ErrInvalidConfig)
	}

	var env backupEnvelope
	if err := json.Unmarshal([]byte(bundleJSON), &env); err != nil {
		return "", fmt.Errorf("%s: invalid backup JSON: %w", ErrBackupInvalidFormat, err)
	}

	if env.Magic != backupMagic || env.Version != backupVersion {
		return "", fmt.Errorf("%s: unsupported backup format or version", ErrBackupInvalidFormat)
	}
	if env.KDF != backupKDFArgon2id || env.Cipher != backupCipherAESGCM || env.AAD != backupAAD {
		return "", fmt.Errorf("%s: unsupported backup KDF or cipher parameters", ErrBackupInvalidFormat)
	}
	if env.KDFParams.Time < minArgonTime || env.KDFParams.Time > maxArgonTime ||
		env.KDFParams.MemoryKiB < minArgonMemory || env.KDFParams.MemoryKiB > maxArgonMemory ||
		env.KDFParams.Threads < minArgonThreads || env.KDFParams.Threads > maxArgonThreads {
		return "", fmt.Errorf("%s: Argon2id parameters out of safe bounds", ErrBackupInvalidFormat)
	}

	salt, err := base64.StdEncoding.DecodeString(env.Salt)
	if err != nil || len(salt) < 16 || len(salt) > 64 {
		return "", fmt.Errorf("%s: invalid backup salt", ErrBackupInvalidFormat)
	}
	nonce, err := base64.StdEncoding.DecodeString(env.Nonce)
	if err != nil || len(nonce) != backupNonceLen {
		return "", fmt.Errorf("%s: invalid backup nonce", ErrBackupInvalidFormat)
	}
	ciphertext, err := base64.StdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		return "", fmt.Errorf("%s: invalid backup ciphertext encoding", ErrBackupInvalidFormat)
	}

	key := argon2.IDKey(
		[]byte(passphrase),
		salt,
		env.KDFParams.Time,
		env.KDFParams.MemoryKiB,
		env.KDFParams.Threads,
		backupKeyLen,
	)

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("create AES cipher: %w", err)
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("create AES-GCM: %w", err)
	}
	if len(ciphertext) < aead.Overhead() {
		return "", fmt.Errorf("%s: truncated backup ciphertext", ErrBackupInvalidFormat)
	}

	plaintext, err := aead.Open(nil, nonce, ciphertext, []byte(env.AAD))
	if err != nil {
		return "", fmt.Errorf("%s: incorrect backup passphrase or tampered data", ErrBackupWrongPassphrase)
	}
	return string(plaintext), nil
}
