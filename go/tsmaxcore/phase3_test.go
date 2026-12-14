package tsmaxcore

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"tsmaxcore/libtailscale"
)

type recordedPhase3Event struct {
	Kind             string // "send" | "receive"
	TransferID       string
	PeerOrSenderID   string
	PeerOrSenderName string
	FileName         string
	LocalPath        string
	BytesTransferred int64
	TotalBytes       int64
	State            string
	Detail           string
}

type recordingPhase3Callback struct {
	mu       sync.Mutex
	events   []recordedPhase3Event
	notifyCh chan struct{}
}

func newRecordingPhase3Callback() *recordingPhase3Callback {
	return &recordingPhase3Callback{notifyCh: make(chan struct{})}
}

func (r *recordingPhase3Callback) OnTaildropSendProgress(
	transferID, peerID, peerName, fileName, localPath string,
	bytesTransferred, totalBytes int64,
	state, detail string,
) {
	r.mu.Lock()
	r.events = append(r.events, recordedPhase3Event{
		Kind:             "send",
		TransferID:       transferID,
		PeerOrSenderID:   peerID,
		PeerOrSenderName: peerName,
		FileName:         fileName,
		LocalPath:        localPath,
		BytesTransferred: bytesTransferred,
		TotalBytes:       totalBytes,
		State:            state,
		Detail:           detail,
	})
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
	r.mu.Unlock()
}

func (r *recordingPhase3Callback) OnTaildropReceiveProgress(
	transferID, fileName, senderName, senderID, localPath string,
	bytesTransferred, totalBytes int64,
	state, detail string,
) {
	r.mu.Lock()
	r.events = append(r.events, recordedPhase3Event{
		Kind:             "receive",
		TransferID:       transferID,
		PeerOrSenderID:   senderID,
		PeerOrSenderName: senderName,
		FileName:         fileName,
		LocalPath:        localPath,
		BytesTransferred: bytesTransferred,
		TotalBytes:       totalBytes,
		State:            state,
		Detail:           detail,
	})
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
	r.mu.Unlock()
}

func (r *recordingPhase3Callback) waitFor(t *testing.T, timeout time.Duration, pred func([]recordedPhase3Event) bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		r.mu.Lock()
		ok := pred(r.events)
		ch := r.notifyCh
		r.mu.Unlock()
		if ok {
			return
		}
		rem := time.Until(deadline)
		if rem <= 0 {
			r.mu.Lock()
			evs := append([]recordedPhase3Event(nil), r.events...)
			r.mu.Unlock()
			t.Fatalf("timed out waiting for phase3 callback (events=%+v)", evs)
		}
		timer := time.NewTimer(rem)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func TestBug05PortForwardSnapshotClampsActiveConnsWhenNotActive(t *testing.T) {
	r := &portForwardRule{
		id:  "pf-bug05",
		cfg: PortForwardRuleConfig{Direction: PortForwardDirLocal},
	}
	r.activeConnsCount.Store(3)

	// Only PfStateActive with !closed should surface ActiveConnections > 0.
	r.mu.Lock()
	r.state = PfStateActive
	stActive := r.snapshotLocked()
	r.mu.Unlock()
	if stActive.ActiveConnections != 3 {
		t.Fatalf("expected ActiveConnections=3 when active, got %d", stActive.ActiveConnections)
	}

	nonActiveStates := []string{
		PfStateStarting,
		PfStateAwaitingCheck,
		PfStateReconnecting,
		PfStateError,
		PfStateStopped,
	}
	for _, stName := range nonActiveStates {
		r.mu.Lock()
		r.state = stName
		st := r.snapshotLocked()
		r.mu.Unlock()
		if st.ActiveConnections != 0 {
			t.Fatalf("state=%q emitted ActiveConnections=%d, want 0", stName, st.ActiveConnections)
		}
	}

	// Even if state was PfStateActive, closed=true must clamp ActiveConnections to 0.
	r.mu.Lock()
	r.state = PfStateActive
	r.closed = true
	stClosed := r.snapshotLocked()
	r.mu.Unlock()
	if stClosed.ActiveConnections != 0 {
		t.Fatalf("closed=true emitted ActiveConnections=%d, want 0", stClosed.ActiveConnections)
	}
}

func TestTaildropManagerListDeleteAndPhase3Callbacks(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p3CB := newRecordingPhase3Callback()
	SetPhase3EventCallback(p3CB)
	t.Cleanup(func() { SetPhase3EventCallback(nil) })

	mgr := initTestSSHManager(t, t.TempDir(), ks, stage1CB)
	tdDir := t.TempDir()
	mgr.hooksMu.Lock()
	mgr.taildropDirOverride = tdDir
	mgr.taildropListTargetsFn = func() (string, error) {
		return `[{"stableId":"n1","nodeId":"1","name":"peer1","hostName":"peer1","dnsName":"peer1.ts.net","tailscaleIPs":["100.64.0.2"],"os":"linux","online":true}]`, nil
	}
	mgr.taildropSendFn = func(peerID, localPath, fileName, transferID string, cb libtailscale.TaildropSendCallback) (string, error) {
		cb.OnTaildropSendProgress("tx-1", peerID, "peer1", fileName, localPath, 5, 10, TaildropStateRunning, "")
		cb.OnTaildropSendProgress("tx-1", peerID, "peer1", fileName, localPath, 10, 10, TaildropStateCompleted, "")
		return "tx-1", nil
	}
	mgr.hooksMu.Unlock()

	targetsJSON, err := TaildropListTargets()
	if err != nil || !strings.Contains(targetsJSON, `"stableId":"n1"`) {
		t.Fatalf("TaildropListTargets = (%q, %v)", targetsJSON, err)
	}

	tid, err := TaildropSendFile("n1", "/tmp/a.txt", "a.txt", "")
	if err != nil || tid != "tx-1" {
		t.Fatalf("TaildropSendFile = (%q, %v)", tid, err)
	}
	p3CB.waitFor(t, time.Second, func(evs []recordedPhase3Event) bool {
		return len(evs) >= 2 && evs[1].Kind == "send" && evs[1].State == TaildropStateCompleted
	})

	// Receive callback bridge from libtailscale -> Phase3EventCallback.
	(phase3ReceiveBridge{}).OnTaildropReceiveEvent("rx-1", "doc.pdf", "laptop", "nLaptop", filepath.Join(tdDir, "doc.pdf"), 100, 100, TaildropStateCompleted, "")
	p3CB.waitFor(t, time.Second, func(evs []recordedPhase3Event) bool {
		for _, e := range evs {
			if e.Kind == "receive" && e.TransferID == "rx-1" && e.State == TaildropStateCompleted {
				return true
			}
		}
		return false
	})

	// Populate received files + partial + deleted + subdir.
	if err := os.WriteFile(filepath.Join(tdDir, "alpha.txt"), []byte("12345"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tdDir, "inflight.txt.n1.partial"), []byte("12"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tdDir, "gone.txt.deleted"), []byte{}, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(tdDir, "subdir"), 0o700); err != nil {
		t.Fatal(err)
	}

	listJSON, err := TaildropListReceivedFiles()
	if err != nil {
		t.Fatalf("TaildropListReceivedFiles: %v", err)
	}
	var listed []TaildropReceivedFileInfo
	if err := json.Unmarshal([]byte(listJSON), &listed); err != nil {
		t.Fatalf("unmarshal received files: %v (%s)", err, listJSON)
	}
	if len(listed) != 1 || listed[0].Name != "alpha.txt" || listed[0].Size != 5 {
		t.Fatalf("unexpected listed files: %+v", listed)
	}

	// Path traversal prevention on delete.
	outsideFile := filepath.Join(filepath.Dir(tdDir), "outside.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", ".", "..", "../outside.txt", "subdir/alpha.txt", `a\b`, "alpha\x00.txt"} {
		if err := TaildropDeleteReceivedFile(bad); err == nil {
			t.Fatalf("TaildropDeleteReceivedFile(%q) should fail", bad)
		}
	}
	if _, err := os.Stat(outsideFile); err != nil {
		t.Fatalf("outside file must still exist: %v", err)
	}

	if err := TaildropDeleteReceivedFile("alpha.txt"); err != nil {
		t.Fatalf("TaildropDeleteReceivedFile(alpha.txt): %v", err)
	}
	listAfter, err := TaildropListReceivedFiles()
	if err != nil || listAfter != "[]" {
		t.Fatalf("expected empty list after delete, got (%q, %v)", listAfter, err)
	}

	// ValidateControlURL exported from tsmaxcore.
	if norm, err := ValidateControlURL("https://hs.example.com/"); err != nil || norm != "https://hs.example.com" {
		t.Fatalf("tsmaxcore.ValidateControlURL failed: (%q, %v)", norm, err)
	}
	if _, err := ValidateControlURL("ftp://bad"); err == nil || !strings.Contains(err.Error(), ErrInvalidControlUrl) {
		t.Fatalf("expected %s, got %v", ErrInvalidControlUrl, err)
	}
}

func TestCloseAllSSHSessions(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfg := func(id string) string {
		return fmt.Sprintf(`{"sessionId":%q,"host":%q,"port":%d,"username":"tester","authMode":"tailscale","keepaliveIntervalSec":0}`, id, srv.host, srv.port)
	}

	id1, err := ConnectSession(cfg("sess-close-1"))
	if err != nil {
		t.Fatalf("ConnectSession 1: %v", err)
	}
	id2, err := ConnectSession(cfg("sess-close-2"))
	if err != nil {
		t.Fatalf("ConnectSession 2: %v", err)
	}

	cb.waitState(t, id1, StateConnected, 3*time.Second)
	cb.waitState(t, id2, StateConnected, 3*time.Second)

	CloseAllSSHSessions()

	cb.waitState(t, id1, StateDisconnected, 3*time.Second)
	cb.waitState(t, id2, StateDisconnected, 3*time.Second)
}

func TestExportSSHPrivateKey(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	metaJSON, err := GenerateSSHKey("ed25519", "phone-key", "")
	if err != nil {
		t.Fatalf("GenerateSSHKey: %v", err)
	}
	var meta SSHKeyMeta
	if err := json.Unmarshal([]byte(metaJSON), &meta); err != nil {
		t.Fatal(err)
	}

	pemOut, err := ExportSSHPrivateKey(meta.ID)
	if err != nil {
		t.Fatalf("ExportSSHPrivateKey: %v", err)
	}
	signer, err := ssh.ParsePrivateKey([]byte(pemOut))
	if err != nil {
		t.Fatalf("ParsePrivateKey on exported PEM: %v", err)
	}
	if computeFingerprintSHA256(signer.PublicKey()) != meta.Fingerprint {
		t.Fatalf("exported key fingerprint mismatch")
	}

	if _, err := ExportSSHPrivateKey(""); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for empty keyID, got %v", ErrInvalidConfig, err)
	}
	if _, err := ExportSSHPrivateKey("key_missing"); err == nil || !strings.Contains(err.Error(), ErrKeyNotFound) {
		t.Fatalf("expected %s for missing keyID, got %v", ErrKeyNotFound, err)
	}
}

func TestEncryptAndDecryptBackupBundle(t *testing.T) {
	payload := `{"version":1,"exportedAt":"2026-12-14T00:00:00Z","includePrivateKeys":true,"connectionProfiles":[{"id":"p1","name":"prod","host":"100.64.0.10","port":22,"username":"root","authMode":"key","keyId":"k1","password":"secret"}],"portForwardRules":[],"sshKeys":[{"id":"k1","name":"k","algorithm":"ed25519","publicKey":"ssh-ed25519 AAAA","fingerprint":"SHA256:x","hasPassphrase":false,"createdAt":"2026-12-14T00:00:00Z","privateKeyPem":"PEM"}],"tailnetServers":["https://hs.example.com"]}`

	// Reject empty/whitespace passphrase or invalid payload.
	if _, err := EncryptBackupBundle(payload, "   "); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for whitespace passphrase, got %v", ErrInvalidConfig, err)
	}
	if _, err := EncryptBackupBundle("not-json", "strong-pass-123"); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for invalid payload JSON, got %v", ErrInvalidConfig, err)
	}

	bundle, err := EncryptBackupBundle(payload, "strong-pass-123")
	if err != nil {
		t.Fatalf("EncryptBackupBundle: %v", err)
	}

	// Ensure plaintext secrets do not leak in envelope.
	if strings.Contains(bundle, "100.64.0.10") || strings.Contains(bundle, "hs.example.com") {
		t.Fatalf("plaintext leaked into encrypted bundle")
	}

	// Round-trip decrypt.
	decrypted, err := DecryptBackupBundle(bundle, "strong-pass-123")
	if err != nil {
		t.Fatalf("DecryptBackupBundle: %v", err)
	}
	if decrypted != payload {
		t.Fatalf("decrypted payload mismatch:\ngot:  %s\nwant: %s", decrypted, payload)
	}

	// Wrong passphrase.
	if _, err := DecryptBackupBundle(bundle, "wrong-pass"); err == nil || !strings.Contains(err.Error(), ErrBackupWrongPassphrase) {
		t.Fatalf("expected %s, got %v", ErrBackupWrongPassphrase, err)
	}

	// Invalid format cases.
	for _, bad := range []string{"", "{bad json", `{"magic":"OTHER","version":1}`} {
		if _, err := DecryptBackupBundle(bad, "strong-pass-123"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
			t.Fatalf("expected %s for %q, got %v", ErrBackupInvalidFormat, bad, err)
		}
	}

	// Argon2id parameter bounds enforcement on decrypt.
	var baseEnv backupEnvelope
	if err := json.Unmarshal([]byte(bundle), &baseEnv); err != nil {
		t.Fatal(err)
	}
	mutateAndCheckInvalid := func(mutate func(*backupEnvelope)) {
		t.Helper()
		env := baseEnv
		mutate(&env)
		b, _ := json.Marshal(env)
		if _, err := DecryptBackupBundle(string(b), "strong-pass-123"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
			t.Fatalf("expected %s for mutated envelope %+v, got %v", ErrBackupInvalidFormat, env, err)
		}
	}
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.Time = 0 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.Time = 11 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.MemoryKiB = 4096 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.MemoryKiB = 524288 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.Threads = 0 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.KDFParams.Threads = 17 })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.AAD = "tampered-aad" })
	mutateAndCheckInvalid(func(e *backupEnvelope) { e.Cipher = "aes-128-gcm" })
}
