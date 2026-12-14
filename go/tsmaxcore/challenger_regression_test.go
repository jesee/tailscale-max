package tsmaxcore

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestChallengerCheckModeBannerParsingEdgeCases(t *testing.T) {
	cases := []struct {
		name     string
		banner   string
		wantURL  string
		wantOK   bool
	}{
		{
			name:    "empty banner",
			banner:  "",
			wantOK:  false,
		},
		{
			name:    "non-tailscale MOTD URL",
			banner:  "Welcome!\nSee https://example.com/security and https://status.example.org/help\n",
			wantOK:  false,
		},
		{
			name:    "bare login.tailscale.com root URL ignored",
			banner:  "Tailscale docs: https://login.tailscale.com/\n",
			wantOK:  false,
		},
		{
			name:    "bare root URL followed by custom headscale check URL",
			banner:  "Docs https://login.tailscale.com/ then auth at https://hs.example.com/a/abc12345.",
			wantURL: "https://hs.example.com/a/abc12345",
			wantOK:  true,
		},
		{
			name:    "multiple URLs with non-tailscale URL first",
			banner:  "MOTD https://intranet.corp/readme\nTo authenticate, visit: https://login.tailscale.com/a/check999)",
			wantURL: "https://login.tailscale.com/a/check999",
			wantOK:  true,
		},
		{
			name:    "headscale custom control URL with port",
			banner:  "Check: https://hs.example.com:8443/a/AbCd1234;",
			wantURL: "https://hs.example.com:8443/a/AbCd1234",
			wantOK:  true,
		},
		{
			name:    "headscale custom control URL with hyphen/underscore in token",
			banner:  "Check: https://hs.example.com/a/ab_cd-1234",
			wantURL: "https://hs.example.com/a/ab_cd-1234",
			wantOK:  true,
		},
		{
			name:    "headscale custom control URL mounted under subpath",
			banner:  "Check: https://hs.example.com/headscale/a/AbCd1234",
			wantURL: "https://hs.example.com/headscale/a/AbCd1234",
			wantOK:  true,
		},
		{
			name:    "non-check tailscale KB URL in MOTD should not trigger check mode",
			banner:  "Read https://login.tailscale.com/kb/1193/tailscale-ssh before continuing.\n",
			wantOK:  false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotURL, gotOK := extractTailscaleCheckURL(tc.banner)
			if gotOK != tc.wantOK || gotURL != tc.wantURL {
				t.Errorf("extractTailscaleCheckURL(%q) = (%q, %v), want (%q, %v)",
					tc.banner, gotURL, gotOK, tc.wantURL, tc.wantOK)
			}
		})
	}
}

func TestChallengerMultipleBannerPacketsPartialMOTDThenCheckURL(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	hostKey := generateTestSigner(t)
	gate := make(chan struct{})
	checkURL := "https://hs.example.com/a/ChunkCheck99"

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		var calls atomic.Int32
		srvCfg := &ssh.ServerConfig{
			NoClientAuth: true,
			BannerCallback: func(ssh.ConnMetadata) string {
				if calls.Add(1) == 1 {
					return "Welcome to server\n"
				}
				return "Please approve: " + checkURL + "\n"
			},
			NoClientAuthCallback: func(ssh.ConnMetadata) (*ssh.Permissions, error) {
				<-gate
				return &ssh.Permissions{}, nil
			},
		}
		srvCfg.AddHostKey(hostKey)
		sshConn, chans, reqs, err := ssh.NewServerConn(conn, srvCfg)
		if err != nil {
			return
		}
		defer sshConn.Close()
		go ssh.DiscardRequests(reqs)
		for nc := range chans {
			ch, chReqs, err := nc.Accept()
			if err != nil {
				continue
			}
			go func() {
				defer ch.Close()
				for r := range chReqs {
					if r.WantReply {
						_ = r.Reply(true, nil)
					}
				}
			}()
		}
	}()

	addr := ln.Addr().(*net.TCPAddr)
	cfgJSON := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale"}`, addr.IP.String(), addr.Port)
	sid, err := ConnectSession(cfgJSON)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	// Trigger two auth attempts? Note x/crypto/ssh sends "none" once per NewClientConn;
	// verify single MOTD-only banner does not enter awaiting_check when gate closes immediately.
	close(gate)
	cb.waitState(t, sid, StateConnected, 3*time.Second)
	if cb.stateCount(sid, StateAwaitingCheck) != 0 {
		t.Fatalf("MOTD-only banner triggered awaiting_check")
	}
	_ = CloseSession(sid)
}

func TestChallengerKeepAliveBoundaryValues(t *testing.T) {
	cases := []struct {
		input int32
		want  time.Duration
	}{
		{-100, 0},
		{-1, 0},
		{0, 0},
		{1, 5 * time.Second},
		{4, 5 * time.Second},
		{5, 5 * time.Second},
		{6, 6 * time.Second},
		{15, 15 * time.Second},
	}
	for _, tc := range cases {
		if got := normalizeKeepaliveInterval(tc.input); got != tc.want {
			t.Fatalf("normalizeKeepaliveInterval(%d) = %v, want %v", tc.input, got, tc.want)
		}
		rawJSON := fmt.Sprintf(`{"host":"100.64.0.1","username":"root","authMode":"tailscale","keepaliveIntervalSec":%d}`, tc.input)
		cfg, err := parseConnectConfig(rawJSON)
		if err != nil {
			t.Fatalf("parseConnectConfig(%d): %v", tc.input, err)
		}
		wantSec := int32(tc.want / time.Second)
		if cfg.KeepaliveIntervalSec != wantSec {
			t.Fatalf("parseConnectConfig(%d).KeepaliveIntervalSec = %d, want %d", tc.input, cfg.KeepaliveIntervalSec, wantSec)
		}
	}
}

func TestChallengerNetworkBurstDuringHandshakeAndCloseMidReconnect(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, t.TempDir(), ks, cb)
	mgr.hooksMu.Lock()
	mgr.debounceWindow = 40 * time.Millisecond
	mgr.fastProbeTimeout = 60 * time.Millisecond
	mgr.handoffBudget = 3 * time.Second
	mgr.reconnectBackoffs = []time.Duration{80 * time.Millisecond, 80 * time.Millisecond}
	mgr.hooksMu.Unlock()

	gate := make(chan struct{})
	srv := startTestSSHServer(t, testSSHServerConfig{
		AllowNoAuth: true,
		Banner:      "Visit https://login.tailscale.com/a/handshakeBurst1\n",
		CheckGateCh: gate,
	})
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":5,"autoReconnect":true}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateAwaitingCheck, 3*time.Second)

	// Burst Wi-Fi <-> offline <-> 5G transitions during active handshake.
	for i := 0; i < 10; i++ {
		switch i % 3 {
		case 0:
			NotifyNetworkChanged("wlan0")
		case 1:
			NotifyNetworkChanged("")
		case 2:
			NotifyNetworkChanged("rmnet0")
		}
		time.Sleep(10 * time.Millisecond)
	}
	// Approve handshake -> should finish connecting without spawning reconnect loop.
	close(gate)
	cb.waitState(t, sid, StateConnected, 3*time.Second)

	// Now force reconnect by rejecting connections + dropping active connection.
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.RejectAllConnections = true
		c.IgnoreKeepalives = true
	})
	NotifyNetworkChanged("")
	time.Sleep(80 * time.Millisecond)
	srv.DropActiveConnections()
	cb.waitState(t, sid, StateReconnecting, 3*time.Second)

	// CloseSession mid-reconnect (while offline/reconnecting) must cleanly terminate and emit disconnected/closed.
	if err := CloseSession(sid); err != nil {
		t.Fatalf("CloseSession mid-reconnect: %v", err)
	}
	cb.waitStateDetail(t, sid, StateDisconnected, "closed", 3*time.Second)

	// Ensure subsequent network change does not revive closed session.
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.RejectAllConnections = false
		c.IgnoreKeepalives = false
	})
	before := srv.ConnAttempts()
	NotifyNetworkChanged("wlan0")
	time.Sleep(180 * time.Millisecond)
	if got := srv.ConnAttempts(); got != before {
		t.Fatalf("closed session attempted reconnect after CloseSession (%d -> %d)", before, got)
	}
}

func TestChallengerCloseSessionWhenServerStallsOnChannelOpen(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	hostKey := generateTestSigner(t)

	connClosed := make(chan struct{})
	stallRelease := make(chan struct{})
	defer close(stallRelease)

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer func() {
			_ = conn.Close()
			close(connClosed)
		}()
		srvCfg := &ssh.ServerConfig{NoClientAuth: true}
		srvCfg.AddHostKey(hostKey)
		sshConn, chans, reqs, err := ssh.NewServerConn(conn, srvCfg)
		if err != nil {
			return
		}
		defer sshConn.Close()
		go ssh.DiscardRequests(reqs)
		waitDone := make(chan struct{})
		go func() {
			_ = sshConn.Wait()
			close(waitDone)
		}()
		// Deliberately stall on NewChannel (do not Accept or Reject) until stallRelease or conn closed.
		for {
			select {
			case _, ok := <-chans:
				if !ok {
					return
				}
				select {
				case <-stallRelease:
				case <-waitDone:
					return
				}
			case <-stallRelease:
				return
			case <-waitDone:
				return
			}
		}
	}()

	addr := ln.Addr().(*net.TCPAddr)
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale"}`, addr.IP.String(), addr.Port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}

	// Give client time to finish ssh.NewClientConn and enter client.NewSession() waiting on channel open.
	time.Sleep(150 * time.Millisecond)

	if err := CloseSession(sid); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}

	// CloseSession must close the underlying TCP conn even if NewSession/RequestPty/Shell is in flight!
	select {
	case <-connClosed:
	case <-time.After(1 * time.Second):
		t.Fatalf("BUG: CloseSession left underlying SSH TCP connection open while server stalled in NewSession/Shell after auth")
	}
}

func TestChallengerSSHKeyEdgeCasesAndConcurrency(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	// 1. Corrupt / invalid PEM inputs.
	badInputs := []string{
		"",
		"   \n  ",
		"not a pem at all",
		"-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
		"-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00112233445566778899AABBCCDDEEFF\n\nAAAA\n-----END RSA PRIVATE KEY-----",
	}
	for i, bad := range badInputs {
		if _, err := ImportSSHKey(bad, "pw", fmt.Sprintf("bad-%d", i)); err == nil || !strings.Contains(err.Error(), ErrKeyInvalid) {
			t.Fatalf("bad input %d: expected %s, got %v", i, ErrKeyInvalid, err)
		}
	}

	// 2. Unencrypted Ed25519 key imported and used in real SSH session.
	_, edPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("ed25519 gen: %v", err)
	}
	edBlock, err := ssh.MarshalPrivateKey(edPriv, "raw-ed")
	if err != nil {
		t.Fatalf("marshal ed25519: %v", err)
	}
	edPEM := string(pem.EncodeToMemory(edBlock))
	edMetaJSON, err := ImportSSHKey(edPEM, "encrypt-on-import", "imported-ed")
	if err != nil {
		t.Fatalf("ImportSSHKey ed25519 with new passphrase: %v", err)
	}
	var edMeta SSHKeyMeta
	_ = json.Unmarshal([]byte(edMetaJSON), &edMeta)
	if edMeta.Algorithm != "ed25519" || !edMeta.HasPassphrase {
		t.Fatalf("expected ed25519 with HasPassphrase=true, got %+v", edMeta)
	}

	// Verify wrong/empty passphrase fails on encrypted-at-rest imported Ed25519 key.
	mgr, _ := getManager()
	if _, err := mgr.loadSSHSigner(edMeta.ID, ""); err == nil || !strings.Contains(err.Error(), ErrKeyPassphraseRequired) {
		t.Fatalf("expected %s, got %v", ErrKeyPassphraseRequired, err)
	}
	if _, err := mgr.loadSSHSigner(edMeta.ID, "wrong-pw"); err == nil || !strings.Contains(err.Error(), ErrKeyWrongPassphrase) {
		t.Fatalf("expected %s, got %v", ErrKeyWrongPassphrase, err)
	}

	// 3. ECDSA P-384 key imported and used in real SSH session.
	ecPriv, err := ecdsa.GenerateKey(elliptic.P384(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa P-384 gen: %v", err)
	}
	ecBlock, err := ssh.MarshalPrivateKeyWithPassphrase(ecPriv, "ec-p384", []byte("ec-pass"))
	if err != nil {
		t.Fatalf("marshal ecdsa: %v", err)
	}
	ecPEM := string(pem.EncodeToMemory(ecBlock))
	if _, err := ImportSSHKey(ecPEM, "", "ec-empty-pw"); err == nil || !strings.Contains(err.Error(), ErrKeyPassphraseRequired) {
		t.Fatalf("expected %s for empty passphrase on encrypted ECDSA, got %v", ErrKeyPassphraseRequired, err)
	}
	if _, err := ImportSSHKey(ecPEM, "wrong", "ec-wrong-pw"); err == nil || !strings.Contains(err.Error(), ErrKeyWrongPassphrase) {
		t.Fatalf("expected %s for wrong passphrase on encrypted ECDSA, got %v", ErrKeyWrongPassphrase, err)
	}
	ecMetaJSON, err := ImportSSHKey(ecPEM, "ec-pass", "imported-ecdsa")
	if err != nil {
		t.Fatalf("ImportSSHKey ecdsa: %v", err)
	}
	var ecMeta SSHKeyMeta
	_ = json.Unmarshal([]byte(ecMetaJSON), &ecMeta)
	if ecMeta.Algorithm != "ecdsa" || !ecMeta.HasPassphrase {
		t.Fatalf("unexpected ecdsa meta: %+v", ecMeta)
	}

	ecPub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(ecMeta.PublicKey))
	if err != nil {
		t.Fatalf("ParseAuthorizedKey ecdsa: %v", err)
	}
	edPub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(edMeta.PublicKey))
	if err != nil {
		t.Fatalf("ParseAuthorizedKey ed: %v", err)
	}

	// 4. RSA-2048 key imported and used in real SSH session.
	rsa2048Priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa 2048 gen: %v", err)
	}
	rsa2048Block, err := ssh.MarshalPrivateKey(rsa2048Priv, "rsa-2048")
	if err != nil {
		t.Fatalf("marshal rsa 2048: %v", err)
	}
	rsa2048MetaJSON, err := ImportSSHKey(string(pem.EncodeToMemory(rsa2048Block)), "", "imported-rsa2048")
	if err != nil {
		t.Fatalf("ImportSSHKey rsa2048: %v", err)
	}
	var rsa2048Meta SSHKeyMeta
	_ = json.Unmarshal([]byte(rsa2048MetaJSON), &rsa2048Meta)
	if rsa2048Meta.Algorithm != keyAlgoUnknown {
		t.Fatalf("expected rsa2048 algorithm %q, got %q", keyAlgoUnknown, rsa2048Meta.Algorithm)
	}
	rsa2048Pub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(rsa2048Meta.PublicKey))
	if err != nil {
		t.Fatalf("ParseAuthorizedKey rsa2048: %v", err)
	}

	srv := startTestSSHServer(t, testSSHServerConfig{AuthorizedKeys: []ssh.PublicKey{ecPub, edPub, rsa2048Pub}})
	for _, tc := range []struct {
		keyID string
		pw    string
	}{
		{edMeta.ID, "encrypt-on-import"},
		{ecMeta.ID, "ec-pass"},
		{rsa2048Meta.ID, ""},
	} {
		cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"key","keyId":%q,"keyPassphrase":%q}`, srv.host, srv.port, tc.keyID, tc.pw)
		sid, err := ConnectSession(cfg)
		if err != nil {
			t.Fatalf("ConnectSession key %s: %v", tc.keyID, err)
		}
		cb.waitState(t, sid, StateConnected, 3*time.Second)
		_ = CloseSession(sid)
	}

	// DeleteSSHKey boundary cases.
	if err := DeleteSSHKey("   "); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for empty keyID, got %v", ErrInvalidConfig, err)
	}
	if err := DeleteSSHKey("nonexistent-key-id"); err != nil {
		t.Fatalf("expected nil deleting nonexistent key, got %v", err)
	}

	// 5. Concurrent GenerateSSHKey + ListSSHKeys + DeleteSSHKey stress.
	var wg sync.WaitGroup
	var genIDs sync.Map
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 6; i++ {
				metaStr, err := GenerateSSHKey("ed25519", fmt.Sprintf("w%d-%d", worker, i), "")
				if err != nil {
					t.Errorf("concurrent GenerateSSHKey: %v", err)
					return
				}
				var m SSHKeyMeta
				if err := json.Unmarshal([]byte(metaStr), &m); err != nil {
					t.Errorf("unmarshal meta: %v", err)
					return
				}
				genIDs.Store(m.ID, struct{}{})
				if i%2 == 0 {
					_ = DeleteSSHKey(m.ID)
					genIDs.Delete(m.ID)
				}
			}
		}(g)
	}
	for l := 0; l < 3; l++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 15; i++ {
				listStr, err := ListSSHKeys()
				if err != nil {
					t.Errorf("concurrent ListSSHKeys: %v", err)
					return
				}
				var list []SSHKeyMeta
				if err := json.Unmarshal([]byte(listStr), &list); err != nil {
					t.Errorf("concurrent ListSSHKeys invalid JSON %q: %v", listStr, err)
					return
				}
			}
		}()
	}
	wg.Wait()
}

func TestChallengerKnownHostsIPv6BracketAndNormalization(t *testing.T) {
	dataDir := t.TempDir()
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, dataDir, ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	var mu sync.Mutex
	var dialedAddrs []string
	mgr.hooksMu.Lock()
	mgr.dialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
		mu.Lock()
		dialedAddrs = append(dialedAddrs, addr)
		mu.Unlock()
		if addr != "[fd7a:115c:a1e0::1]:22" {
			return nil, fmt.Errorf("invalid dialed addr %q", addr)
		}
		return (&net.Dialer{Timeout: defaultTCPDialTimeout}).DialContext(ctx, network, srv.hostPort)
	}
	mgr.hooksMu.Unlock()

	// 1. Unbracketed IPv6 Tailscale ULA host works and records "[fd7a:115c:a1e0::1]:22".
	sid1, err := ConnectSession(`{"host":"fd7a:115c:a1e0::1","port":22,"username":"root","authMode":"tailscale"}`)
	if err != nil {
		t.Fatalf("ConnectSession unbracketed IPv6: %v", err)
	}
	cb.waitState(t, sid1, StateConnected, 3*time.Second)
	_ = CloseSession(sid1)

	expectedHostPort := "[fd7a:115c:a1e0::1]:22"
	if _, ok := mgr.knownHosts.getEntry(expectedHostPort); !ok {
		t.Fatalf("expected known_hosts entry for %q", expectedHostPort)
	}

	// 2. Bracketed IPv6 Tailscale ULA host "[fd7a:115c:a1e0::1]" in SSHConnectConfig.Host
	// must normalize to "[fd7a:115c:a1e0::1]:22", NOT "[[fd7a:115c:a1e0::1]]:22".
	sid2, err := ConnectSession(`{"host":"[fd7a:115c:a1e0::1]","port":22,"username":"root","authMode":"tailscale"}`)
	if err != nil {
		t.Fatalf("ConnectSession bracketed IPv6: %v", err)
	}
	st2 := cb.waitForSessionTerminalOrConnected(t, sid2, 3*time.Second)
	if st2.State != StateConnected {
		mu.Lock()
		addrsCopy := append([]string(nil), dialedAddrs...)
		mu.Unlock()
		t.Fatalf("BUG: bracketed IPv6 host \"[fd7a:115c:a1e0::1]\" failed to normalize (state=%s detail=%q dialedAddrs=%v)", st2.State, st2.Detail, addrsCopy)
	}
	_ = CloseSession(sid2)
}

func TestChallengerSessionAPIBoundaryInputs(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	if err := ResizeSession("missing-id", 80, 24); err == nil || !strings.Contains(err.Error(), ErrSessionNotFound) {
		t.Fatalf("expected %s, got %v", ErrSessionNotFound, err)
	}
	if err := ResizeSession("any-id", 0, 24); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for cols=0, got %v", ErrInvalidConfig, err)
	}
	if err := ResizeSession("any-id", 80, -1); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for rows=-1, got %v", ErrInvalidConfig, err)
	}
	if _, err := GetSessionSnapshot("missing-id"); err == nil || !strings.Contains(err.Error(), ErrSessionNotFound) {
		t.Fatalf("expected %s, got %v", ErrSessionNotFound, err)
	}
	if _, err := ConnectSession(`{"host":"   ","username":"root","authMode":"tailscale"}`); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for blank host, got %v", ErrInvalidConfig, err)
	}
	if _, err := ConnectSession(`{"host":"100.64.0.1","username":"root","authMode":"bogus"}`); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
		t.Fatalf("expected %s for invalid authMode, got %v", ErrInvalidConfig, err)
	}
}

func TestChallengerCorruptKnownHostsJSONRecovery(t *testing.T) {
	dataDir := t.TempDir()
	khPath := filepath.Join(dataDir, knownHostsFilename)
	if err := os.WriteFile(khPath, []byte("{corrupt-json-truncated"), 0o600); err != nil {
		t.Fatalf("write corrupt known_hosts.json: %v", err)
	}

	ks := newMockKeyStore()
	cb := newRecordingCallback()
	if err := InitSSHManager(dataDir, ks, cb); err != nil {
		t.Fatalf("BUG: corrupt known_hosts.json prevents InitSSHManager recovery: %v", err)
	}
}

func TestChallengerTrustHostKeyMismatchAndPortNormalization(t *testing.T) {
	dataDir := t.TempDir()
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, dataDir, ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	initialFP := computeFingerprintSHA256(srv.hostKey.PublicKey())

	// Pre-trust with mismatched fingerprint -> ConnectSession rejects with ERR_HOST_KEY_MISMATCH.
	if err := TrustHostKey(srv.hostPort, "SHA256:mismatchedPreTrust"); err != nil {
		t.Fatalf("TrustHostKey pre-trust: %v", err)
	}
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale"}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	st := cb.waitState(t, sid, StateError, 3*time.Second)
	if !strings.Contains(st.Detail, ErrHostKeyMismatch) {
		t.Fatalf("expected %s, got %q", ErrHostKeyMismatch, st.Detail)
	}

	// TrustHostKey with wrong fingerprint while pending is rejected.
	if err := TrustHostKey(srv.hostPort, "SHA256:stillWrong"); err == nil || !strings.Contains(err.Error(), ErrHostKeyFingerprintDiff) {
		t.Fatalf("expected %s, got %v", ErrHostKeyFingerprintDiff, err)
	}

	// TrustHostKey with matching fingerprint resolves pending and allows connection.
	if err := TrustHostKey(srv.hostPort, initialFP); err != nil {
		t.Fatalf("TrustHostKey matching: %v", err)
	}
	sid2, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession 2: %v", err)
	}
	cb.waitState(t, sid2, StateConnected, 3*time.Second)
	_ = CloseSession(sid2)

	// Host normalization: uppercase / trailing dot MagicDNS host should share known_hosts entry or normalize consistently.
	if _, ok := mgr.knownHosts.getEntry(srv.hostPort); !ok {
		t.Fatalf("expected known_hosts entry for %q", srv.hostPort)
	}
}

func (r *recordingCallback) waitForSessionTerminalOrConnected(t *testing.T, sessionID string, timeout time.Duration) recordedState {
	t.Helper()
	var matched recordedState
	r.waitFor(t, timeout, fmt.Sprintf("session %s connected/error/disconnected", sessionID), func() bool {
		for _, st := range r.states {
			if st.SessionID == sessionID && (st.State == StateConnected || st.State == StateError || st.State == StateDisconnected) {
				matched = st
				return true
			}
		}
		return false
	})
	return matched
}

func TestChallengerProbeResizeDuringAwaitingCheckAndHandshake(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	gate := make(chan struct{})
	srv := startTestSSHServer(t, testSSHServerConfig{
		AllowNoAuth: true,
		Banner:      "Approve at https://login.tailscale.com/a/resizeRace1\n",
		CheckGateCh: gate,
	})

	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","cols":80,"rows":24}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateAwaitingCheck, 3*time.Second)

	// User rotates/resizes terminal while awaiting check-mode approval.
	if err := ResizeSession(sid, 132, 45); err != nil {
		t.Fatalf("ResizeSession while awaiting_check: %v", err)
	}

	close(gate)
	cb.waitState(t, sid, StateConnected, 3*time.Second)

	deadline := time.Now().Add(1 * time.Second)
	for time.Now().Before(deadline) {
		c, r := srv.LastWindowSize()
		if c == 132 && r == 45 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	cols, rows := srv.LastWindowSize()
	if cols != 132 || rows != 45 {
		t.Fatalf("BUG: ResizeSession(132, 45) during awaiting_check/handshake was dropped; server PTY size = %dx%d", cols, rows)
	}
	_ = CloseSession(sid)
}

func TestChallengerProbeCloseSessionVsShellExitStateOverwriteRace(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})

	for iter := 0; iter < 15; iter++ {
		cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","autoReconnect":false,"keepaliveIntervalSec":0}`, srv.host, srv.port)
		sid, err := ConnectSession(cfg)
		if err != nil {
			t.Fatalf("iter %d ConnectSession: %v", iter, err)
		}
		cb.waitState(t, sid, StateConnected, 3*time.Second)

		// Race server shell exit ("exit") with client CloseSession(sid).
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			_ = WriteSession(sid, []byte("exit\n"))
		}()
		go func() {
			defer wg.Done()
			_ = CloseSession(sid)
		}()
		wg.Wait()
		time.Sleep(25 * time.Millisecond)

		// Once CloseSession emitted ("disconnected", "closed"), no subsequent disconnected event may overwrite it.
		cb.mu.Lock()
		var afterClosed []recordedState
		sawClosed := false
		for _, st := range cb.states {
			if st.SessionID != sid {
				continue
			}
			if sawClosed {
				afterClosed = append(afterClosed, st)
			}
			if st.State == StateDisconnected && st.Detail == "closed" {
				sawClosed = true
			}
		}
		cb.mu.Unlock()
		if len(afterClosed) > 0 {
			t.Fatalf("BUG (iter %d): state event emitted after CloseSession(\"closed\"): %+v", iter, afterClosed)
		}
	}
}

func TestChallengerProbeConcurrentSessionLifecycleStorm(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})

	// Duplicate active sessionId must be rejected with ERR_SESSION_EXISTS.
	fixedCfg := fmt.Sprintf(`{"sessionId":"dup-1","host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port)
	if _, err := ConnectSession(fixedCfg); err != nil {
		t.Fatalf("ConnectSession dup-1 first: %v", err)
	}
	if _, err := ConnectSession(fixedCfg); err == nil || !strings.Contains(err.Error(), ErrSessionExists) {
		t.Fatalf("expected %s for duplicate active sessionId, got %v", ErrSessionExists, err)
	}
	_ = CloseSession("dup-1")

	// Re-using sessionId after CloseSession must succeed.
	if _, err := ConnectSession(fixedCfg); err != nil {
		t.Fatalf("ConnectSession dup-1 reuse after close: %v", err)
	}
	cb.waitState(t, "dup-1", StateConnected, 3*time.Second)
	_ = CloseSession("dup-1")

	// Parallel Connect / Write / Resize / Snapshot / Close storm across multiple sessions.
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; i < 4; i++ {
				cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port)
				sid, err := ConnectSession(cfg)
				if err != nil {
					t.Errorf("ConnectSession worker %d: %v", worker, err)
					return
				}
				var inner sync.WaitGroup
				inner.Add(3)
				go func() {
					defer inner.Done()
					for j := 0; j < 5; j++ {
						_ = WriteSession(sid, []byte("ping\n"))
						time.Sleep(2 * time.Millisecond)
					}
				}()
				go func() {
					defer inner.Done()
					for j := 0; j < 5; j++ {
						_ = ResizeSession(sid, int32(80+j), int32(24+j))
						_, _ = GetSessionSnapshot(sid)
						time.Sleep(2 * time.Millisecond)
					}
				}()
				go func() {
					defer inner.Done()
					time.Sleep(time.Duration(2+worker%5) * time.Millisecond)
					_ = CloseSession(sid)
				}()
				inner.Wait()
			}
		}(g)
	}
	wg.Wait()
}

func TestChallengerProbeNetworkStormAndInitShutdownRace(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, t.TempDir(), ks, cb)
	mgr.hooksMu.Lock()
	mgr.debounceWindow = 10 * time.Millisecond
	mgr.fastProbeTimeout = 30 * time.Millisecond
	mgr.handoffBudget = 300 * time.Millisecond
	mgr.reconnectBackoffs = []time.Duration{20 * time.Millisecond}
	mgr.hooksMu.Unlock()

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0,"autoReconnect":true}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateConnected, 3*time.Second)

	var wg sync.WaitGroup
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				if (i+id)%2 == 0 {
					NotifyNetworkChanged("")
				} else {
					NotifyNetworkChanged("wlan0")
				}
				time.Sleep(1 * time.Millisecond)
			}
		}(g)
	}
	wg.Wait()

	// Re-init SSHManager while debounce timers may still be pending.
	if err := InitSSHManager(t.TempDir(), ks, cb); err != nil {
		t.Fatalf("re-InitSSHManager during network storm: %v", err)
	}
	time.Sleep(30 * time.Millisecond)
}

func TestChallengerProbeKnownHostsConcurrency(t *testing.T) {
	dataDir := t.TempDir()
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, dataDir, ks, cb)

	srv1 := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	srv2 := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	fp1 := computeFingerprintSHA256(srv1.hostKey.PublicKey())

	var wg sync.WaitGroup
	// Concurrent connections + TrustHostKey calls on srv1 and srv2.
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			target := srv1
			if id%2 == 1 {
				target = srv2
			}
			cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0}`, target.host, target.port)
			for i := 0; i < 3; i++ {
				sid, err := ConnectSession(cfg)
				if err != nil {
					t.Errorf("ConnectSession: %v", err)
					return
				}
				cb.waitForSessionTerminalOrConnected(t, sid, 3*time.Second)
				_ = CloseSession(sid)
			}
		}(g)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 10; i++ {
			_ = TrustHostKey(srv1.hostPort, fp1)
			_, _ = mgr.knownHosts.getEntry(srv1.hostPort)
			_, _ = mgr.knownHosts.getEntry(srv2.hostPort)
		}
	}()
	wg.Wait()
}

type corruptListKeyStore struct {
	*mockKeyStoreBridge
	listOverride string
}

func (c *corruptListKeyStore) ListSecretKeys(prefix string) (string, error) {
	if c.listOverride != "" {
		return c.listOverride, nil
	}
	return c.mockKeyStoreBridge.ListSecretKeys(prefix)
}

func TestChallengerProbeMalformedInputsAndCheckModeEdgeCases(t *testing.T) {
	// 1. Malformed ConnectSession JSON inputs.
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	badJSONs := []string{
		"",
		"null",
		"{not-json",
		`{"host":"100.64.0.1","authMode":"tailscale"}`, // missing username
	}
	for _, j := range badJSONs {
		if _, err := ConnectSession(j); err == nil || !strings.Contains(err.Error(), ErrInvalidConfig) {
			t.Fatalf("ConnectSession(%q) expected %s, got %v", j, ErrInvalidConfig, err)
		}
	}

	// Explicit false / 0 fields must NOT be overridden by defaults.
	cfg, err := parseConnectConfig(`{"host":"100.64.0.1","username":"u","authMode":"tailscale","acceptUnknownHost":false,"autoReconnect":false,"keepaliveIntervalSec":0}`)
	if err != nil {
		t.Fatalf("parseConnectConfig explicit false/0: %v", err)
	}
	if cfg.AcceptUnknownHost || cfg.AutoReconnect || cfg.KeepaliveIntervalSec != 0 {
		t.Fatalf("explicit false/0 overridden by defaults: %+v", cfg)
	}

	// 2. Public key string passed to ImportSSHKey -> ERR_KEY_INVALID.
	if _, err := ImportSSHKey("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey user@host", "", "pub-not-priv"); err == nil || !strings.Contains(err.Error(), ErrKeyInvalid) {
		t.Fatalf("expected %s for public key input, got %v", ErrKeyInvalid, err)
	}

	// 3. ListSSHKeys with corrupt list JSON vs "null" vs corrupt metadata entry.
	corruptKS := &corruptListKeyStore{mockKeyStoreBridge: newMockKeyStore(), listOverride: "{bad-json"}
	initTestSSHManager(t, t.TempDir(), corruptKS, cb)
	if _, err := ListSSHKeys(); err == nil {
		t.Fatalf("expected error when ListSecretKeys returns invalid JSON")
	}
	corruptKS.listOverride = "null"
	if res, err := ListSSHKeys(); err != nil || res != "[]" {
		t.Fatalf("ListSSHKeys with null list = (%q, %v), want (\"[]\", nil)", res, err)
	}
	corruptKS.listOverride = ""
	_ = corruptKS.SaveSecret(keyMetaPrefix+"bad", "{corrupt")
	if res, err := ListSSHKeys(); err != nil || res != "[]" {
		t.Fatalf("ListSSHKeys skipping corrupt entry = (%q, %v), want (\"[]\", nil)", res, err)
	}

	// 4. Tailscale check-mode banner edge cases.
	if u, ok := extractTailscaleCheckURL("Visit https://login.tailscale.com/a/check123\r\n"); !ok || u != "https://login.tailscale.com/a/check123" {
		t.Fatalf("CRLF banner: got (%q, %v)", u, ok)
	}
	if u, ok := extractTailscaleCheckURL("Visit <https://login.tailscale.com/a/check123?x=1>"); !ok || u != "https://login.tailscale.com/a/check123?x=1" {
		t.Fatalf("angle bracket + query banner: got (%q, %v)", u, ok)
	}
	// Empty token after /a/ followed by punctuation must NOT produce a broken empty-token check URL!
	if u, ok := extractTailscaleCheckURL("See https://login.tailscale.com/a/)."); ok {
		t.Fatalf("BUG: empty-token Tailscale URL matched check mode: %q", u)
	}

	// Check-mode URL in password mode must NOT trigger awaiting_check or OnAuthPrompt.
	initTestSSHManager(t, t.TempDir(), newMockKeyStore(), cb)
	srv := startTestSSHServer(t, testSSHServerConfig{
		ExpectedPassword: "pw",
		Banner:           "Notice: https://login.tailscale.com/a/ignoredInPasswordMode\n",
	})
	pwCfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"password","password":"pw","keepaliveIntervalSec":0}`, srv.host, srv.port)
	sidPW, err := ConnectSession(pwCfg)
	if err != nil {
		t.Fatalf("ConnectSession pw: %v", err)
	}
	cb.waitState(t, sidPW, StateConnected, 3*time.Second)
	if cb.stateCount(sidPW, StateAwaitingCheck) != 0 {
		t.Fatalf("password mode falsely entered awaiting_check")
	}
	_ = CloseSession(sidPW)
}
