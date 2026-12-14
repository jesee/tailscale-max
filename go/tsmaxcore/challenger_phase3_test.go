package tsmaxcore

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestChallengerPhase3BackupBundleAdversarialProbes(t *testing.T) {
	payload := `{"version":1,"exportedAt":"2026-12-14T00:00:00Z","includePrivateKeys":false,"connectionProfiles":[],"portForwardRules":[],"sshKeys":[],"tailnetServers":[]}`

	// Empty & whitespace passphrases rejected for both Encrypt and Decrypt.
	for _, badPass := range []string{"", " ", "   \t\n  "} {
		if _, err := EncryptBackupBundle(payload, badPass); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
			t.Fatalf("EncryptBackupBundle(%q) expected %s, got %v", badPass, ErrInvalidConfig, err)
		}
		if _, err := DecryptBackupBundle("{}", badPass); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
			t.Fatalf("DecryptBackupBundle(%q) expected %s, got %v", badPass, ErrInvalidConfig, err)
		}
	}

	bundle, err := EncryptBackupBundle(payload, "correct-horse-battery-staple")
	if err != nil {
		t.Fatalf("EncryptBackupBundle: %v", err)
	}

	var env backupEnvelope
	if err := json.Unmarshal([]byte(bundle), &env); err != nil {
		t.Fatal(err)
	}

	// Flip 1 bit in ciphertext (including tag) -> ErrBackupWrongPassphrase.
	ctBytes, err := base64.StdEncoding.DecodeString(env.Ciphertext)
	if err != nil {
		t.Fatal(err)
	}
	for _, idx := range []int{0, len(ctBytes) / 2, len(ctBytes) - 1} {
		tampered := append([]byte(nil), ctBytes...)
		tampered[idx] ^= 0x01
		badEnv := env
		badEnv.Ciphertext = base64.StdEncoding.EncodeToString(tampered)
		b, _ := json.Marshal(badEnv)
		if _, err := DecryptBackupBundle(string(b), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupWrongPassphrase) {
			t.Fatalf("tampered ciphertext idx=%d expected %s, got %v", idx, ErrBackupWrongPassphrase, err)
		}
	}

	// Flip 1 bit in nonce -> ErrBackupWrongPassphrase; wrong nonce length -> ErrBackupInvalidFormat.
	nonceBytes, _ := base64.StdEncoding.DecodeString(env.Nonce)
	nonceFlip := append([]byte(nil), nonceBytes...)
	nonceFlip[0] ^= 0x80
	badNonceEnv := env
	badNonceEnv.Nonce = base64.StdEncoding.EncodeToString(nonceFlip)
	b, _ := json.Marshal(badNonceEnv)
	if _, err := DecryptBackupBundle(string(b), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupWrongPassphrase) {
		t.Fatalf("flipped nonce expected %s, got %v", ErrBackupWrongPassphrase, err)
	}

	for _, badNonceLen := range [][]byte{nonceBytes[:11], append(append([]byte(nil), nonceBytes...), 0)} {
		e2 := env
		e2.Nonce = base64.StdEncoding.EncodeToString(badNonceLen)
		b2, _ := json.Marshal(e2)
		if _, err := DecryptBackupBundle(string(b2), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
			t.Fatalf("bad nonce len=%d expected %s, got %v", len(badNonceLen), ErrBackupInvalidFormat, err)
		}
	}

	// Flip 1 bit in salt -> ErrBackupWrongPassphrase; invalid salt lengths -> ErrBackupInvalidFormat.
	saltBytes, _ := base64.StdEncoding.DecodeString(env.Salt)
	saltFlip := append([]byte(nil), saltBytes...)
	saltFlip[0] ^= 0x01
	eSalt := env
	eSalt.Salt = base64.StdEncoding.EncodeToString(saltFlip)
	bSalt, _ := json.Marshal(eSalt)
	if _, err := DecryptBackupBundle(string(bSalt), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupWrongPassphrase) {
		t.Fatalf("flipped salt expected %s, got %v", ErrBackupWrongPassphrase, err)
	}
	for _, badSaltLen := range []int{0, 15, 65} {
		e2 := env
		e2.Salt = base64.StdEncoding.EncodeToString(make([]byte, badSaltLen))
		b2, _ := json.Marshal(e2)
		if _, err := DecryptBackupBundle(string(b2), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
			t.Fatalf("bad salt len=%d expected %s, got %v", badSaltLen, ErrBackupInvalidFormat, err)
		}
	}

	// Truncated ciphertext (< GCM overhead 16 bytes) -> ErrBackupInvalidFormat.
	eTrunc := env
	eTrunc.Ciphertext = base64.StdEncoding.EncodeToString(ctBytes[:15])
	bTrunc, _ := json.Marshal(eTrunc)
	if _, err := DecryptBackupBundle(string(bTrunc), "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
		t.Fatalf("truncated ciphertext expected %s, got %v", ErrBackupInvalidFormat, err)
	}

	// Out-of-bounds Argon2id parameters via raw JSON (including huge memoryKiB=999999999, threads=999, version=2).
	rawMutated := []string{
		strings.Replace(bundle, `"memoryKiB":65536`, `"memoryKiB":999999999`, 1),
		strings.Replace(bundle, `"memoryKiB":65536`, `"memoryKiB":0`, 1),
		strings.Replace(bundle, `"time":3`, `"time":0`, 1),
		strings.Replace(bundle, `"threads":4`, `"threads":0`, 1),
		strings.Replace(bundle, `"threads":4`, `"threads":999`, 1),
		strings.Replace(bundle, `"version":1`, `"version":2`, 1),
		strings.Replace(bundle, `"aad":"tsmax-backup-v1"`, `"aad":"tsmax-backup-v2"`, 1),
	}
	for _, raw := range rawMutated {
		if _, err := DecryptBackupBundle(raw, "correct-horse-battery-staple"); err == nil || !strings.Contains(err.Error(), ErrBackupInvalidFormat) {
			t.Fatalf("mutated bundle expected %s, got %v (bundle=%s)", ErrBackupInvalidFormat, err, raw)
		}
	}
}

func TestChallengerPhase3Bug05PortForwardTransientDropZeroesActiveConnections(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })

	mgr := initTestSSHManager(t, t.TempDir(), ks, stage1CB)
	mgr.hooksMu.Lock()
	mgr.reconnectBackoffs = []time.Duration{250 * time.Millisecond}
	mgr.handoffBudget = 300 * time.Millisecond
	mgr.hooksMu.Unlock()

	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = echoLn.Close() })
	go func() {
		for {
			c, err := echoLn.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(conn, conn)
			}(c)
		}
	}()
	echoAddr := echoLn.Addr().(*net.TCPAddr)

	srv := startTestForwardSSHServer(t, testForwardSSHServerConfig{AllowNoAuth: true})
	cfg := fmt.Sprintf(
		`{"id":"pf-challenger-bug05","direction":"local","sshHost":%q,"sshPort":%d,"sshUsername":"u","authMode":"tailscale","keepaliveIntervalSec":0,"autoReconnect":true,"localHost":"127.0.0.1","localPort":0,"remoteHost":"127.0.0.1","remotePort":%d}`,
		srv.host, srv.port, echoAddr.Port,
	)

	ruleID, err := StartPortForward(cfg)
	if err != nil {
		t.Fatalf("StartPortForward: %v", err)
	}
	t.Cleanup(func() { _ = StopPortForward(ruleID) })

	activeSt := p2CB.waitPfState(t, ruleID, PfStateActive, 3*time.Second)

	// Open a live forwarded socket through the rule so activeConnsCount == 1.
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", activeSt.BoundLocalPort), 2*time.Second)
	if err != nil {
		t.Fatalf("dial forwarded port: %v", err)
	}
	defer conn.Close()
	if _, err := conn.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(conn, buf); err != nil {
		t.Fatal(err)
	}

	p2CB.waitFor(t, 3*time.Second, "pf active conns == 1", func() bool {
		for _, st := range p2CB.pfStatuses {
			if st.RuleID == ruleID && st.State == PfStateActive && st.ActiveConnections == 1 {
				return true
			}
		}
		return false
	})

	// Drop the underlying SSH server mid-connection to trigger Reconnecting -> Error.
	srv.Close()

	reconnSt := p2CB.waitPfState(t, ruleID, PfStateReconnecting, 3*time.Second)
	if reconnSt.ActiveConnections != 0 {
		t.Fatalf("PfStateReconnecting emitted ActiveConnections=%d, want 0", reconnSt.ActiveConnections)
	}

	errSt := p2CB.waitPfState(t, ruleID, PfStateError, 3*time.Second)
	if errSt.ActiveConnections != 0 {
		t.Fatalf("PfStateError emitted ActiveConnections=%d, want 0", errSt.ActiveConnections)
	}
}
