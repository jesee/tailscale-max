package tsmaxcore

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestKnownHostsTOFUAndMismatchAndTrustHostKey(t *testing.T) {
	dataDir := t.TempDir()
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, dataDir, ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	initialFP := computeFingerprintSHA256(srv.hostKey.PublicKey())

	cfg := SSHConnectConfig{
		Host:              srv.host,
		Port:              srv.port,
		Username:          "root",
		AuthMode:          AuthModeTailscale,
		AcceptUnknownHost: true,
	}
	cfgBytes, _ := json.Marshal(cfg)

	// 1. First connection (TOFU): trusted and persisted to <dataDir>/known_hosts.json.
	sid1, err := ConnectSession(string(cfgBytes))
	if err != nil {
		t.Fatalf("ConnectSession 1: %v", err)
	}
	cb.waitState(t, sid1, StateConnected, 5*time.Second)
	_ = CloseSession(sid1)

	khPath := filepath.Join(dataDir, knownHostsFilename)
	raw, err := os.ReadFile(khPath)
	if err != nil {
		t.Fatalf("read known_hosts.json: %v", err)
	}
	if !strings.Contains(string(raw), initialFP) {
		t.Fatalf("expected known_hosts.json to contain %s, got %s", initialFP, string(raw))
	}

	// Verify snapshot records fingerprint.
	snapJSON, err := GetSessionSnapshot(sid1)
	if err != nil {
		t.Fatalf("GetSessionSnapshot: %v", err)
	}
	var snap SSHSessionInfo
	_ = json.Unmarshal([]byte(snapJSON), &snap)
	if snap.LastHostKeyFingerprint != initialFP {
		t.Fatalf("expected fingerprint %s, got %s", initialFP, snap.LastHostKeyFingerprint)
	}

	// 2. Second connection with same host key -> verified.
	sid2, err := ConnectSession(string(cfgBytes))
	if err != nil {
		t.Fatalf("ConnectSession 2: %v", err)
	}
	cb.waitState(t, sid2, StateConnected, 5*time.Second)
	_ = CloseSession(sid2)

	// Reload manager from disk to ensure persistence across restarts.
	cb2 := newRecordingCallback()
	initTestSSHManager(t, dataDir, ks, cb2)

	// 3. Rotate server host key -> rejected with ERR_HOST_KEY_MISMATCH.
	newSigner := srv.RotateHostKey(t)
	newFP := computeFingerprintSHA256(newSigner.PublicKey())
	if newFP == initialFP {
		t.Fatalf("rotated key unexpectedly matched initial key")
	}

	sid3, err := ConnectSession(string(cfgBytes))
	if err != nil {
		t.Fatalf("ConnectSession 3: %v", err)
	}
	st3 := cb2.waitState(t, sid3, StateError, 5*time.Second)
	if !strings.Contains(st3.Detail, ErrHostKeyMismatch) {
		t.Fatalf("expected %s in error detail, got %q", ErrHostKeyMismatch, st3.Detail)
	}

	// Wrong fingerprint to TrustHostKey is rejected.
	if err := TrustHostKey(srv.hostPort, "SHA256:wrong"); err == nil || !strings.Contains(err.Error(), ErrHostKeyFingerprintDiff) {
		t.Fatalf("expected %s, got %v", ErrHostKeyFingerprintDiff, err)
	}

	// 4. Trust new host key -> next connection succeeds.
	if err := TrustHostKey(srv.hostPort, newFP); err != nil {
		t.Fatalf("TrustHostKey: %v", err)
	}
	sid4, err := ConnectSession(string(cfgBytes))
	if err != nil {
		t.Fatalf("ConnectSession 4: %v", err)
	}
	cb2.waitState(t, sid4, StateConnected, 5*time.Second)
	_ = CloseSession(sid4)
}

func TestKnownHostsRejectUnknownWhenTOFUDisabled(t *testing.T) {
	dataDir := t.TempDir()
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, dataDir, ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfgJSON := `{"host":"` + srv.host + `","port":` + strings.Split(srv.hostPort, ":")[1] + `,"username":"root","authMode":"tailscale","acceptUnknownHost":false}`

	sid, err := ConnectSession(cfgJSON)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	st := cb.waitState(t, sid, StateError, 5*time.Second)
	if !strings.Contains(st.Detail, ErrHostKeyUnknown) {
		t.Fatalf("expected %s, got %q", ErrHostKeyUnknown, st.Detail)
	}
}
