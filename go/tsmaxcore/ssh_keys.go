package tsmaxcore

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	keyPrivPrefix          = "ssh-key-priv-"
	keyMetaPrefix          = "ssh-key-meta-"
	profileSecretPrefix    = "ssh-profile-secret-"
	keyAlgoEd25519         = "ed25519"
	keyAlgoRSA4096         = "rsa4096"
	keyAlgoECDSA           = "ecdsa"
	keyAlgoUnknown         = "unknown"
)

func generateRandomID(prefix string, numBytes int) (string, error) {
	b := make([]byte, numBytes)
	if _, err := rand.Read(b); err != nil {
		return "", fmt.Errorf("rand.Read: %w", err)
	}
	return prefix + hex.EncodeToString(b), nil
}

func sanitizeKeyComment(s string) string {
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func detectAlgorithm(rawKey any) string {
	switch k := rawKey.(type) {
	case ed25519.PrivateKey, *ed25519.PrivateKey:
		return keyAlgoEd25519
	case *rsa.PrivateKey:
		if k != nil && k.N != nil && k.N.BitLen() >= 4096 {
			return keyAlgoRSA4096
		}
		return keyAlgoUnknown
	case *ecdsa.PrivateKey:
		return keyAlgoECDSA
	default:
		return keyAlgoUnknown
	}
}

func parsePrivateKeyWithErrorCodes(pemBytes []byte, passphrase string) (any, ssh.Signer, bool, error) {
	rawKey, err := ssh.ParseRawPrivateKey(pemBytes)
	hasPassphrase := false
	if err != nil {
		var missing *ssh.PassphraseMissingError
		if errors.As(err, &missing) {
			hasPassphrase = true
			if passphrase == "" {
				return nil, nil, true, fmt.Errorf("%s: private key requires a passphrase", ErrKeyPassphraseRequired)
			}
			rawKey, err = ssh.ParseRawPrivateKeyWithPassphrase(pemBytes, []byte(passphrase))
			if err != nil {
				if errors.Is(err, x509.IncorrectPasswordError) {
					return nil, nil, true, fmt.Errorf("%s: incorrect key passphrase", ErrKeyWrongPassphrase)
				}
				return nil, nil, true, fmt.Errorf("%s: failed to decrypt private key: %v", ErrKeyInvalid, err)
			}
		} else {
			return nil, nil, false, fmt.Errorf("%s: invalid private key: %v", ErrKeyInvalid, err)
		}
	}

	signer, err := ssh.NewSignerFromKey(rawKey)
	if err != nil {
		return nil, nil, hasPassphrase, fmt.Errorf("%s: unsupported private key: %v", ErrKeyInvalid, err)
	}
	return rawKey, signer, hasPassphrase, nil
}

func marshalOpenSSHPEM(rawKey crypto.PrivateKey, comment string, passphrase string) (string, error) {
	var block *pem.Block
	var err error
	if passphrase != "" {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(rawKey, comment, []byte(passphrase))
	} else {
		block, err = ssh.MarshalPrivateKey(rawKey, comment)
	}
	if err != nil {
		return "", err
	}
	return string(pem.EncodeToMemory(block)), nil
}

func (m *sshManager) generateSSHKey(algorithm string, name string, passphrase string) (string, error) {
	if m.keys == nil {
		return "", fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	algo := strings.ToLower(strings.TrimSpace(algorithm))
	cleanName := sanitizeKeyComment(name)
	if cleanName == "" {
		cleanName = algo
	}

	var privKey crypto.PrivateKey
	var err error
	switch algo {
	case keyAlgoEd25519:
		_, privKey, err = ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return "", fmt.Errorf("generate ed25519 key: %w", err)
		}
	case keyAlgoRSA4096:
		privKey, err = rsa.GenerateKey(rand.Reader, 4096)
		if err != nil {
			return "", fmt.Errorf("generate rsa4096 key: %w", err)
		}
	default:
		return "", fmt.Errorf("%s: unsupported algorithm %q (expected ed25519 or rsa4096)", ErrKeyUnsupportedAlgo, algorithm)
	}

	signer, err := ssh.NewSignerFromKey(privKey)
	if err != nil {
		return "", fmt.Errorf("create signer: %w", err)
	}
	pemStr, err := marshalOpenSSHPEM(privKey, cleanName, passphrase)
	if err != nil {
		return "", fmt.Errorf("marshal private key: %w", err)
	}

	keyID, err := generateRandomID("key_", 8)
	if err != nil {
		return "", err
	}

	pubStr := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	meta := SSHKeyMeta{
		ID:            keyID,
		Name:          cleanName,
		Algorithm:     algo,
		PublicKey:     pubStr,
		Fingerprint:   computeFingerprintSHA256(signer.PublicKey()),
		HasPassphrase: passphrase != "",
		CreatedAt:     time.Now().UTC().Format(time.RFC3339),
	}

	metaBytes, err := json.Marshal(meta)
	if err != nil {
		return "", fmt.Errorf("marshal key metadata: %w", err)
	}

	if err := m.keys.SaveSecret(keyPrivPrefix+keyID, pemStr); err != nil {
		return "", fmt.Errorf("save private key: %w", err)
	}
	if err := m.keys.SaveSecret(keyMetaPrefix+keyID, string(metaBytes)); err != nil {
		_ = m.keys.DeleteSecret(keyPrivPrefix + keyID)
		return "", fmt.Errorf("save key metadata: %w", err)
	}

	return string(metaBytes), nil
}

func (m *sshManager) importSSHKey(privateKeyPEM string, passphrase string, name string) (string, error) {
	if m.keys == nil {
		return "", fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	trimmedPEM := strings.TrimSpace(privateKeyPEM)
	if trimmedPEM == "" {
		return "", fmt.Errorf("%s: private key PEM is empty", ErrKeyInvalid)
	}

	rawKey, signer, hasPassphrase, err := parsePrivateKeyWithErrorCodes([]byte(trimmedPEM), passphrase)
	if err != nil {
		return "", err
	}

	algo := detectAlgorithm(rawKey)
	cleanName := sanitizeKeyComment(name)
	if cleanName == "" {
		cleanName = "imported-" + algo
	}

	normalizedPEM := trimmedPEM
	if hasPassphrase {
		if mPEM, mErr := marshalOpenSSHPEM(rawKey, cleanName, passphrase); mErr == nil {
			normalizedPEM = mPEM
		}
	} else if passphrase != "" {
		// Unencrypted key imported with a passphrase: encrypt at rest if requested.
		if mPEM, mErr := marshalOpenSSHPEM(rawKey, cleanName, passphrase); mErr == nil {
			normalizedPEM = mPEM
			hasPassphrase = true
		}
	} else {
		if mPEM, mErr := marshalOpenSSHPEM(rawKey, cleanName, ""); mErr == nil {
			normalizedPEM = mPEM
		}
	}

	keyID, err := generateRandomID("key_", 8)
	if err != nil {
		return "", err
	}

	pubStr := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(signer.PublicKey())))
	meta := SSHKeyMeta{
		ID:            keyID,
		Name:          cleanName,
		Algorithm:     algo,
		PublicKey:     pubStr,
		Fingerprint:   computeFingerprintSHA256(signer.PublicKey()),
		HasPassphrase: hasPassphrase,
		CreatedAt:     time.Now().UTC().Format(time.RFC3339),
	}

	metaBytes, err := json.Marshal(meta)
	if err != nil {
		return "", fmt.Errorf("marshal key metadata: %w", err)
	}

	if err := m.keys.SaveSecret(keyPrivPrefix+keyID, normalizedPEM); err != nil {
		return "", fmt.Errorf("save private key: %w", err)
	}
	if err := m.keys.SaveSecret(keyMetaPrefix+keyID, string(metaBytes)); err != nil {
		_ = m.keys.DeleteSecret(keyPrivPrefix + keyID)
		return "", fmt.Errorf("save key metadata: %w", err)
	}

	return string(metaBytes), nil
}

func (m *sshManager) deleteSSHKey(keyID string) error {
	if m.keys == nil {
		return fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	keyID = strings.TrimSpace(keyID)
	if keyID == "" {
		return fmt.Errorf("%s: keyID is required", ErrInvalidConfig)
	}
	errPriv := m.keys.DeleteSecret(keyPrivPrefix + keyID)
	errMeta := m.keys.DeleteSecret(keyMetaPrefix + keyID)
	if errPriv != nil {
		return errPriv
	}
	return errMeta
}

func (m *sshManager) listSSHKeys() (string, error) {
	if m.keys == nil {
		return "", fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	keysJSON, err := m.keys.ListSecretKeys(keyMetaPrefix)
	if err != nil {
		return "", fmt.Errorf("list key metadata keys: %w", err)
	}
	var secretKeys []string
	if strings.TrimSpace(keysJSON) != "" {
		if err := json.Unmarshal([]byte(keysJSON), &secretKeys); err != nil {
			return "", fmt.Errorf("parse key list JSON: %w", err)
		}
	}

	metas := make([]SSHKeyMeta, 0, len(secretKeys))
	for _, sk := range secretKeys {
		rawMeta, err := m.keys.LoadSecret(sk)
		if err != nil || strings.TrimSpace(rawMeta) == "" {
			continue
		}
		var meta SSHKeyMeta
		if err := json.Unmarshal([]byte(rawMeta), &meta); err != nil {
			continue
		}
		metas = append(metas, meta)
	}

	sort.Slice(metas, func(i, j int) bool {
		if metas[i].CreatedAt != metas[j].CreatedAt {
			return metas[i].CreatedAt < metas[j].CreatedAt
		}
		return metas[i].ID < metas[j].ID
	})

	out, err := json.Marshal(metas)
	if err != nil {
		return "", fmt.Errorf("marshal key metadata list: %w", err)
	}
	return string(out), nil
}

func (m *sshManager) loadSSHSigner(keyID string, passphrase string) (ssh.Signer, error) {
	if m.keys == nil {
		return nil, fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	keyID = strings.TrimSpace(keyID)
	if keyID == "" {
		return nil, fmt.Errorf("%s: keyId is required for key authentication", ErrKeyNotFound)
	}
	pemStr, err := m.keys.LoadSecret(keyPrivPrefix + keyID)
	if err != nil || strings.TrimSpace(pemStr) == "" {
		return nil, fmt.Errorf("%s: ssh key %q not found", ErrKeyNotFound, keyID)
	}
	_, signer, _, err := parsePrivateKeyWithErrorCodes([]byte(pemStr), passphrase)
	if err != nil {
		return nil, err
	}
	return signer, nil
}

func (m *sshManager) exportSSHPrivateKey(keyID string) (string, error) {
	if m.keys == nil {
		return "", fmt.Errorf("%s: key store bridge is not initialized", ErrNotInitialized)
	}
	keyID = strings.TrimSpace(keyID)
	if keyID == "" {
		return "", fmt.Errorf("%s: keyID is required", ErrInvalidConfig)
	}
	pemStr, err := m.keys.LoadSecret(keyPrivPrefix + keyID)
	if err != nil || strings.TrimSpace(pemStr) == "" {
		return "", fmt.Errorf("%s: ssh key %q not found", ErrKeyNotFound, keyID)
	}
	return pemStr, nil
}
