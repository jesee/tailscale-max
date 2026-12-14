package tsmaxcore

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func TestGenerateListDeleteSSHKeys(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	if err := InitSSHManager(t.TempDir(), ks, cb); err != nil {
		t.Fatalf("InitSSHManager: %v", err)
	}

	// Empty list returns valid JSON array "[]".
	listJSON, err := ListSSHKeys()
	if err != nil {
		t.Fatalf("ListSSHKeys empty: %v", err)
	}
	if listJSON != "[]" {
		t.Fatalf("expected [], got %s", listJSON)
	}

	// Unsupported algorithm fails with ERR_KEY_UNSUPPORTED_ALGORITHM.
	if _, err := GenerateSSHKey("dsa", "bad", ""); err == nil || !strings.Contains(err.Error(), ErrKeyUnsupportedAlgo) {
		t.Fatalf("expected %s, got %v", ErrKeyUnsupportedAlgo, err)
	}

	// Generate Ed25519 without passphrase.
	edMetaJSON, err := GenerateSSHKey("ed25519", "phone-ed25519", "")
	if err != nil {
		t.Fatalf("GenerateSSHKey ed25519: %v", err)
	}
	if strings.Contains(edMetaJSON, "PRIVATE KEY") {
		t.Fatalf("metadata JSON leaked private key: %s", edMetaJSON)
	}
	var edMeta SSHKeyMeta
	if err := json.Unmarshal([]byte(edMetaJSON), &edMeta); err != nil {
		t.Fatalf("unmarshal edMeta: %v", err)
	}
	if edMeta.Algorithm != "ed25519" || edMeta.HasPassphrase || !strings.HasPrefix(edMeta.PublicKey, "ssh-ed25519 ") || !strings.HasPrefix(edMeta.Fingerprint, "SHA256:") {
		t.Fatalf("unexpected edMeta: %+v", edMeta)
	}

	// Generate RSA-4096 with passphrase.
	rsaMetaJSON, err := GenerateSSHKey("rsa4096", "phone-rsa4096", "s3cr3t-pass")
	if err != nil {
		t.Fatalf("GenerateSSHKey rsa4096: %v", err)
	}
	var rsaMeta SSHKeyMeta
	if err := json.Unmarshal([]byte(rsaMetaJSON), &rsaMeta); err != nil {
		t.Fatalf("unmarshal rsaMeta: %v", err)
	}
	if rsaMeta.Algorithm != "rsa4096" || !rsaMeta.HasPassphrase || !strings.HasPrefix(rsaMeta.PublicKey, "ssh-rsa ") {
		t.Fatalf("unexpected rsaMeta: %+v", rsaMeta)
	}

	// ListSSHKeys returns both.
	listJSON, err = ListSSHKeys()
	if err != nil {
		t.Fatalf("ListSSHKeys: %v", err)
	}
	var metas []SSHKeyMeta
	if err := json.Unmarshal([]byte(listJSON), &metas); err != nil {
		t.Fatalf("unmarshal ListSSHKeys: %v", err)
	}
	if len(metas) != 2 {
		t.Fatalf("expected 2 keys, got %d (%s)", len(metas), listJSON)
	}

	// Verify stored private key requires passphrase for RSA-4096.
	mgr, _ := getManager()
	if _, err := mgr.loadSSHSigner(rsaMeta.ID, ""); err == nil || !strings.Contains(err.Error(), ErrKeyPassphraseRequired) {
		t.Fatalf("expected %s, got %v", ErrKeyPassphraseRequired, err)
	}
	if _, err := mgr.loadSSHSigner(rsaMeta.ID, "wrong"); err == nil || !strings.Contains(err.Error(), ErrKeyWrongPassphrase) {
		t.Fatalf("expected %s, got %v", ErrKeyWrongPassphrase, err)
	}
	if _, err := mgr.loadSSHSigner(rsaMeta.ID, "s3cr3t-pass"); err != nil {
		t.Fatalf("loadSSHSigner with right passphrase failed: %v", err)
	}

	// Delete one key.
	if err := DeleteSSHKey(edMeta.ID); err != nil {
		t.Fatalf("DeleteSSHKey: %v", err)
	}
	listJSON, err = ListSSHKeys()
	if err != nil {
		t.Fatalf("ListSSHKeys after delete: %v", err)
	}
	metas = nil
	if err := json.Unmarshal([]byte(listJSON), &metas); err != nil {
		t.Fatalf("unmarshal ListSSHKeys: %v", err)
	}
	if len(metas) != 1 || metas[0].ID != rsaMeta.ID {
		t.Fatalf("expected only rsa key remaining, got %+v", metas)
	}
}

func TestImportSSHKeyValidationAndPassphrases(t *testing.T) {
	ks := newMockKeyStore()
	if err := InitSSHManager(t.TempDir(), ks, newRecordingCallback()); err != nil {
		t.Fatalf("InitSSHManager: %v", err)
	}

	// Empty or garbage PEM -> ERR_KEY_INVALID.
	if _, err := ImportSSHKey("", "", "empty"); err == nil || !strings.Contains(err.Error(), ErrKeyInvalid) {
		t.Fatalf("expected %s, got %v", ErrKeyInvalid, err)
	}
	if _, err := ImportSSHKey("-----BEGIN OPENSSH PRIVATE KEY-----\ngarbage\n-----END OPENSSH PRIVATE KEY-----", "", "bad"); err == nil || !strings.Contains(err.Error(), ErrKeyInvalid) {
		t.Fatalf("expected %s, got %v", ErrKeyInvalid, err)
	}

	// Encrypted OpenSSH ECDSA key.
	ecPriv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa gen: %v", err)
	}
	encBlock, err := ssh.MarshalPrivateKeyWithPassphrase(ecPriv, "ec-test", []byte("correct-horse"))
	if err != nil {
		t.Fatalf("marshal encrypted ecdsa: %v", err)
	}
	encPEM := string(pem.EncodeToMemory(encBlock))

	if _, err := ImportSSHKey(encPEM, "", "my-ecdsa"); err == nil || !strings.Contains(err.Error(), ErrKeyPassphraseRequired) {
		t.Fatalf("expected %s, got %v", ErrKeyPassphraseRequired, err)
	}
	if _, err := ImportSSHKey(encPEM, "wrong-horse", "my-ecdsa"); err == nil || !strings.Contains(err.Error(), ErrKeyWrongPassphrase) {
		t.Fatalf("expected %s, got %v", ErrKeyWrongPassphrase, err)
	}

	metaJSON, err := ImportSSHKey(encPEM, "correct-horse", "my-ecdsa")
	if err != nil {
		t.Fatalf("ImportSSHKey encrypted ecdsa: %v", err)
	}
	var meta SSHKeyMeta
	if err := json.Unmarshal([]byte(metaJSON), &meta); err != nil {
		t.Fatalf("unmarshal meta: %v", err)
	}
	if meta.Algorithm != "ecdsa" || !meta.HasPassphrase {
		t.Fatalf("unexpected ecdsa meta: %+v", meta)
	}

	// Legacy PKCS#1 RSA encrypted PEM.
	rsaPriv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa gen: %v", err)
	}
	der := x509.MarshalPKCS1PrivateKey(rsaPriv)
	//nolint:staticcheck // testing legacy encrypted PEM compatibility
	legacyBlock, err := x509.EncryptPEMBlock(rand.Reader, "RSA PRIVATE KEY", der, []byte("legacy-pw"), x509.PEMCipherAES128)
	if err != nil {
		t.Fatalf("EncryptPEMBlock: %v", err)
	}
	legacyPEM := string(pem.EncodeToMemory(legacyBlock))
	if _, err := ImportSSHKey(legacyPEM, "", "legacy-rsa"); err == nil || !strings.Contains(err.Error(), ErrKeyPassphraseRequired) {
		t.Fatalf("expected %s for legacy PEM, got %v", ErrKeyPassphraseRequired, err)
	}
	if _, err := ImportSSHKey(legacyPEM, "bad-pw", "legacy-rsa"); err == nil || !strings.Contains(err.Error(), ErrKeyWrongPassphrase) {
		t.Fatalf("expected %s for legacy PEM, got %v", ErrKeyWrongPassphrase, err)
	}
	if _, err := ImportSSHKey(legacyPEM, "legacy-pw", "legacy-rsa"); err != nil {
		t.Fatalf("ImportSSHKey legacy PEM: %v", err)
	}
}
