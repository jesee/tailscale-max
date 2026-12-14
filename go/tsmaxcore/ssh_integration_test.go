package tsmaxcore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/types"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/tools/go/packages"
	"tsmaxcore/libtailscale"
)

func TestDefaultDialFuncUsesLibtailscale(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	if err := InitSSHManager(t.TempDir(), ks, cb); err != nil {
		t.Fatalf("InitSSHManager: %v", err)
	}
	sid, err := ConnectSession(`{"host":"100.64.0.1","port":22,"username":"root","authMode":"tailscale"}`)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	st := cb.waitState(t, sid, StateError, 3*time.Second)
	if !strings.Contains(st.Detail, libtailscale.ErrNotInitialized) {
		t.Fatalf("expected default dialer to invoke libtailscale.DialTailscale (%s), got %q", libtailscale.ErrNotInitialized, st.Detail)
	}
}

func TestPasswordAuthPTYWriteResizeClose(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{ExpectedPassword: "hunter2"})
	cfgJSON := fmt.Sprintf(`{"host":%q,"port":%d,"username":"alice","authMode":"password","password":"hunter2","cols":100,"rows":30}`, srv.host, srv.port)

	sid, err := ConnectSession(cfgJSON)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateConnected, 5*time.Second)
	cb.waitOutputContains(t, sid, "welcome-shell", 5*time.Second)

	if err := WriteSession(sid, []byte("hello-pty\n")); err != nil {
		t.Fatalf("WriteSession: %v", err)
	}
	cb.waitOutputContains(t, sid, "echo:hello-pty", 5*time.Second)

	if err := ResizeSession(sid, 132, 42); err != nil {
		t.Fatalf("ResizeSession: %v", err)
	}
	// Give server brief moment to process window-change request.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		cols, rows := srv.LastWindowSize()
		if cols == 132 && rows == 42 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	cols, rows := srv.LastWindowSize()
	if cols != 132 || rows != 42 {
		t.Fatalf("expected window 132x42, got %dx%d", cols, rows)
	}

	if err := CloseSession(sid); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	cb.waitStateDetail(t, sid, StateDisconnected, "closed", 5*time.Second)

	// Writing after close returns ERR_SESSION_NOT_CONNECTED.
	if err := WriteSession(sid, []byte("after")); err == nil || !strings.Contains(err.Error(), ErrSessionNotConnected) {
		t.Fatalf("expected %s after close, got %v", ErrSessionNotConnected, err)
	}
}

func TestKeyboardInteractiveAndProfileSecretFallback(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{
		ExpectedPassword: "pam-secret-password",
		UseKeyboardInter: true,
	})

	// Missing password and missing profile secret -> ERR_PASSWORD_REQUIRED.
	noPwCfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"bob","profileId":"prof-1","authMode":"password"}`, srv.host, srv.port)
	sidMissing, err := ConnectSession(noPwCfg)
	if err != nil {
		t.Fatalf("ConnectSession missing pw: %v", err)
	}
	stMissing := cb.waitState(t, sidMissing, StateError, 5*time.Second)
	if !strings.Contains(stMissing.Detail, ErrPasswordRequired) {
		t.Fatalf("expected %s, got %q", ErrPasswordRequired, stMissing.Detail)
	}

	// Save secret under ssh-profile-secret-<profileId> and retry without inline password.
	if err := ks.SaveSecret("ssh-profile-secret-prof-1", "pam-secret-password"); err != nil {
		t.Fatalf("SaveSecret: %v", err)
	}
	sidOK, err := ConnectSession(noPwCfg)
	if err != nil {
		t.Fatalf("ConnectSession profile secret: %v", err)
	}
	cb.waitState(t, sidOK, StateConnected, 5*time.Second)
	cb.waitOutputContains(t, sidOK, "welcome-shell", 5*time.Second)
	_ = CloseSession(sidOK)
}

func TestKeyAuthEd25519AndRSA4096AndAutoMode(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	edMetaJSON, err := GenerateSSHKey("ed25519", "ed-test", "key-pass-1")
	if err != nil {
		t.Fatalf("GenerateSSHKey ed25519: %v", err)
	}
	var edMeta SSHKeyMeta
	_ = json.Unmarshal([]byte(edMetaJSON), &edMeta)
	edPub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(edMeta.PublicKey))
	if err != nil {
		t.Fatalf("parse ed pub: %v", err)
	}

	rsaMetaJSON, err := GenerateSSHKey("rsa4096", "rsa-test", "")
	if err != nil {
		t.Fatalf("GenerateSSHKey rsa4096: %v", err)
	}
	var rsaMeta SSHKeyMeta
	_ = json.Unmarshal([]byte(rsaMetaJSON), &rsaMeta)
	rsaPub, _, _, _, err := ssh.ParseAuthorizedKey([]byte(rsaMeta.PublicKey))
	if err != nil {
		t.Fatalf("parse rsa pub: %v", err)
	}

	srv := startTestSSHServer(t, testSSHServerConfig{
		AuthorizedKeys: []ssh.PublicKey{edPub, rsaPub},
	})

	// 1. Encrypted Ed25519 key auth.
	cfgEd := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"key","keyId":%q,"keyPassphrase":"key-pass-1"}`, srv.host, srv.port, edMeta.ID)
	sidEd, err := ConnectSession(cfgEd)
	if err != nil {
		t.Fatalf("ConnectSession ed25519: %v", err)
	}
	cb.waitState(t, sidEd, StateConnected, 5*time.Second)
	_ = CloseSession(sidEd)

	// 2. RSA-4096 key auth.
	cfgRSA := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"key","keyId":%q}`, srv.host, srv.port, rsaMeta.ID)
	sidRSA, err := ConnectSession(cfgRSA)
	if err != nil {
		t.Fatalf("ConnectSession rsa4096: %v", err)
	}
	cb.waitState(t, sidRSA, StateConnected, 5*time.Second)
	_ = CloseSession(sidRSA)

	// 3. Auto mode with RSA keyId.
	cfgAuto := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"auto","keyId":%q}`, srv.host, srv.port, rsaMeta.ID)
	sidAuto, err := ConnectSession(cfgAuto)
	if err != nil {
		t.Fatalf("ConnectSession auto: %v", err)
	}
	cb.waitState(t, sidAuto, StateConnected, 5*time.Second)
	_ = CloseSession(sidAuto)
}

func TestTailscaleCheckModeBannerAndNonCheckMOTD(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	// 1. Check-mode banner with Tailscale check URL -> enters awaiting_check, fires OnAuthPrompt, then connects on approval.
	gate := make(chan struct{})
	checkURL := "https://login.tailscale.com/a/check123456"
	srvCheck := startTestSSHServer(t, testSSHServerConfig{
		AllowNoAuth: true,
		Banner:      fmt.Sprintf("# Tailscale SSH check mode\nTo authenticate, visit: %s\n", checkURL),
		CheckGateCh: gate,
	})

	cfgCheck := fmt.Sprintf(`{"host":%q,"port":%d,"username":"ubuntu","authMode":"tailscale"}`, srvCheck.host, srvCheck.port)
	sidCheck, err := ConnectSession(cfgCheck)
	if err != nil {
		t.Fatalf("ConnectSession check: %v", err)
	}

	cb.waitState(t, sidCheck, StateAwaitingCheck, 5*time.Second)
	cb.waitFor(t, 5*time.Second, "auth prompt", func() bool {
		return len(cb.authPrompts) == 1 && cb.authPrompts[0].SessionID == sidCheck && cb.authPrompts[0].AuthURL == checkURL
	})

	snapJSON, _ := GetSessionSnapshot(sidCheck)
	var snap SSHSessionInfo
	_ = json.Unmarshal([]byte(snapJSON), &snap)
	if snap.CheckAuthURL != checkURL || snap.State != StateAwaitingCheck {
		t.Fatalf("unexpected awaiting_check snapshot: %+v", snap)
	}

	// Approve check-mode in "browser" by closing gate.
	// Also fire NotifyNetworkChanged while awaiting_check to confirm check-mode is not blindly retried.
	NotifyNetworkChanged("wlan0")
	time.Sleep(420 * time.Millisecond)
	if cb.stateCount(sidCheck, StateReconnecting) != 0 {
		t.Fatalf("NotifyNetworkChanged interrupted awaiting_check into reconnecting")
	}

	close(gate)
	cb.waitState(t, sidCheck, StateConnected, 5*time.Second)
	_ = CloseSession(sidCheck)

	// 2. Custom Headscale /a/ URL in auto mode also triggers check-mode.
	gate2 := make(chan struct{})
	customURL := "https://hs.example.org/a/AbCd99"
	srvCustom := startTestSSHServer(t, testSSHServerConfig{
		AllowNoAuth: true,
		Banner:      "Verify at " + customURL + ".",
		CheckGateCh: gate2,
	})
	cfgCustom := fmt.Sprintf(`{"host":%q,"port":%d,"username":"ubuntu","authMode":"auto"}`, srvCustom.host, srvCustom.port)
	sidCustom, err := ConnectSession(cfgCustom)
	if err != nil {
		t.Fatalf("ConnectSession custom check: %v", err)
	}
	cb.waitState(t, sidCustom, StateAwaitingCheck, 5*time.Second)
	cb.waitFor(t, 5*time.Second, "custom auth prompt", func() bool {
		for _, p := range cb.authPrompts {
			if p.SessionID == sidCustom && p.AuthURL == customURL {
				return true
			}
		}
		return false
	})
	close(gate2)
	cb.waitState(t, sidCustom, StateConnected, 5*time.Second)
	_ = CloseSession(sidCustom)

	// 3. Ordinary MOTD banner (even containing non-check URL) must NOT enter awaiting_check or fire OnAuthPrompt.
	srvMOTD := startTestSSHServer(t, testSSHServerConfig{
		AllowNoAuth: true,
		Banner:      "Authorized users only. Docs at https://example.com/security\n",
	})
	cfgMOTD := fmt.Sprintf(`{"host":%q,"port":%d,"username":"ubuntu","authMode":"tailscale"}`, srvMOTD.host, srvMOTD.port)
	sidMOTD, err := ConnectSession(cfgMOTD)
	if err != nil {
		t.Fatalf("ConnectSession MOTD: %v", err)
	}
	cb.waitState(t, sidMOTD, StateConnected, 5*time.Second)
	if cb.stateCount(sidMOTD, StateAwaitingCheck) != 0 {
		t.Fatalf("MOTD banner falsely entered awaiting_check")
	}
	cb.mu.Lock()
	for _, p := range cb.authPrompts {
		if p.SessionID == sidMOTD {
			cb.mu.Unlock()
			t.Fatalf("MOTD banner falsely fired OnAuthPrompt: %+v", p)
		}
	}
	cb.mu.Unlock()
	_ = CloseSession(sidMOTD)
}

func TestSeparatedDialTimeoutAndClearedHandshakeDeadline(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, t.TempDir(), ks, cb)

	// Verify dial timeout bounds dialing even when DialFunc hangs.
	mgr.hooksMu.Lock()
	mgr.tcpDialTimeout = 80 * time.Millisecond
	mgr.dialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	mgr.hooksMu.Unlock()

	sidFail, err := ConnectSession(`{"host":"100.64.0.99","port":22,"username":"root","authMode":"tailscale"}`)
	if err != nil {
		t.Fatalf("ConnectSession hang dial: %v", err)
	}
	stFail := cb.waitState(t, sidFail, StateError, 2*time.Second)
	if !strings.Contains(stFail.Detail, context.DeadlineExceeded.Error()) {
		t.Fatalf("expected deadline exceeded from TCP dial, got %q", stFail.Detail)
	}
	if !strings.Contains(stFail.Detail, ErrTailscaleSSHUnavailable) || !strings.Contains(stFail.Detail, "sudo tailscale set --ssh") {
		t.Fatalf("expected Tailscale SSH guidance in timeout error, got %q", stFail.Detail)
	}

	// Verify handshake deadline is cleared right after ssh.NewClientConn succeeds:
	// Set short handshake deadline (120ms), connect, stay idle for 300ms -> still connected!
	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	mgr.hooksMu.Lock()
	mgr.dialFunc = (&net.Dialer{Timeout: 2 * time.Second}).DialContext
	mgr.tcpDialTimeout = 2 * time.Second
	mgr.authHandshakeTimeout = 120 * time.Millisecond
	mgr.hooksMu.Unlock()

	cfgOK := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"password","password":"x"}`, srv.host, srv.port)
	_ = cfgOK
	cfgTS := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port)
	sidOK, err := ConnectSession(cfgTS)
	if err != nil {
		t.Fatalf("ConnectSession ok: %v", err)
	}
	cb.waitState(t, sidOK, StateConnected, 2*time.Second)
	time.Sleep(300 * time.Millisecond)

	if err := WriteSession(sidOK, []byte("still-alive\n")); err != nil {
		t.Fatalf("session died after authHandshakeTimeout (deadline was not cleared): %v", err)
	}
	cb.waitOutputContains(t, sidOK, "echo:still-alive", 2*time.Second)
	_ = CloseSession(sidOK)
}

func TestKeepAliveSuccessAndTimeoutReconnectAndDisconnect(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, t.TempDir(), ks, cb)
	mgr.hooksMu.Lock()
	mgr.keepaliveIntervalOverride = 35 * time.Millisecond
	mgr.keepaliveReqTimeout = 40 * time.Millisecond
	mgr.reconnectBackoffs = []time.Duration{20 * time.Millisecond}
	mgr.handoffBudget = 2 * time.Second
	mgr.hooksMu.Unlock()

	// Verify interval clamping rules directly.
	if got := normalizeKeepaliveInterval(0); got != 0 {
		t.Fatalf("expected 0 for disabled keepalive, got %v", got)
	}
	if got := normalizeKeepaliveInterval(2); got != 5*time.Second {
		t.Fatalf("expected 5s clamped minimum, got %v", got)
	}

	// 1. KeepAlive succeeds while server replies.
	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfgNoReconn := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":5,"autoReconnect":false}`, srv.host, srv.port)
	sid1, err := ConnectSession(cfgNoReconn)
	if err != nil {
		t.Fatalf("ConnectSession 1: %v", err)
	}
	cb.waitState(t, sid1, StateConnected, 3*time.Second)

	cb.waitFor(t, 3*time.Second, "keepalives received", func() bool {
		return srv.KeepalivesSeen() >= 2
	})

	// 2. Ignore keepalives -> >= 3 misses transitions to disconnected (autoReconnect=false).
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = true
	})
	cb.waitStateDetail(t, sid1, StateDisconnected, "keepalive_timeout", 5*time.Second)

	// 3. With autoReconnect=true, keepalive timeout transitions to reconnecting then back to connected once server replies.
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = false
	})
	cfgReconn := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":5,"autoReconnect":true}`, srv.host, srv.port)
	sid2, err := ConnectSession(cfgReconn)
	if err != nil {
		t.Fatalf("ConnectSession 2: %v", err)
	}
	cb.waitState(t, sid2, StateConnected, 3*time.Second)

	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = true
	})
	cb.waitState(t, sid2, StateReconnecting, 5*time.Second)

	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = false
	})
	cb.waitFor(t, 5*time.Second, "reconnected after keepalive timeout", func() bool {
		return cb.stateCountLocked(sid2, StateConnected) >= 2
	})
	_ = CloseSession(sid2)
}

func TestNotifyNetworkChangedDebounceOfflineGapAndSingleFlight(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	mgr := initTestSSHManager(t, t.TempDir(), ks, cb)

	// Use faster probe/backoff while preserving real 350ms debounce for debounce test.
	mgr.hooksMu.Lock()
	mgr.fastProbeTimeout = 150 * time.Millisecond
	mgr.handoffBudget = 3 * time.Second
	mgr.reconnectBackoffs = []time.Duration{500 * time.Millisecond, 500 * time.Millisecond}
	mgr.hooksMu.Unlock()

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":0,"autoReconnect":true}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateConnected, 3*time.Second)

	// Simulate Wi-Fi loss where packets blackhole (fast keepalive probe fails) and new dials fail while offline.
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = true
		c.RejectAllConnections = true
	})

	// Rapid burst within 350ms debounce window ending with "" (offline):
	// Should coalesce so final state is waiting_for_network and RejectAllConnections receives 0 blind retries while offline.
	beforeAttempts := srv.ConnAttempts()
	NotifyNetworkChanged("wlan0")
	time.Sleep(50 * time.Millisecond)
	NotifyNetworkChanged("rmnet0")
	time.Sleep(50 * time.Millisecond)
	NotifyNetworkChanged("")

	// Wait past 350ms debounce + 150ms fast probe.
	cb.waitStateDetail(t, sid, StateReconnecting, "waiting_for_network", 3*time.Second)
	time.Sleep(300 * time.Millisecond)

	if got := srv.ConnAttempts(); got != beforeAttempts {
		t.Fatalf("expected 0 reconnect dial attempts while offline (waiting_for_network), got %d new attempts", got-beforeAttempts)
	}

	// Now bring network back online ("rmnet_data0") while triggering concurrent NotifyNetworkChanged calls (single-flight test).
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.IgnoreKeepalives = false
		c.RejectAllConnections = false
	})
	for i := 0; i < 5; i++ {
		NotifyNetworkChanged("rmnet_data0")
	}

	cb.waitFor(t, 4*time.Second, "reconnected after network online", func() bool {
		return cb.stateCountLocked(sid, StateConnected) >= 2
	})

	// Verify session works after reconnect.
	if err := WriteSession(sid, []byte("after-handoff\n")); err != nil {
		t.Fatalf("WriteSession after reconnect: %v", err)
	}
	cb.waitOutputContains(t, sid, "echo:after-handoff", 3*time.Second)
	_ = CloseSession(sid)
}

func TestConcurrencyRaceSafety(t *testing.T) {
	ks := newMockKeyStore()
	cb := newRecordingCallback()
	initTestSSHManager(t, t.TempDir(), ks, cb)

	srv := startTestSSHServer(t, testSSHServerConfig{AllowNoAuth: true})
	cfg := fmt.Sprintf(`{"host":%q,"port":%d,"username":"root","authMode":"tailscale","keepaliveIntervalSec":5}`, srv.host, srv.port)
	sid, err := ConnectSession(cfg)
	if err != nil {
		t.Fatalf("ConnectSession: %v", err)
	}
	cb.waitState(t, sid, StateConnected, 3*time.Second)

	var wg sync.WaitGroup
	var stopFlag atomic.Bool

	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			for !stopFlag.Load() {
				_ = WriteSession(sid, []byte(fmt.Sprintf("msg-%d\n", idx)))
				time.Sleep(5 * time.Millisecond)
			}
		}(i)
	}

	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			for !stopFlag.Load() {
				_ = ResizeSession(sid, int32(80+idx), int32(24+idx))
				_, _ = GetSessionSnapshot(sid)
				time.Sleep(7 * time.Millisecond)
			}
		}(i)
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 5; i++ {
			NotifyNetworkChanged("wlan0")
			time.Sleep(10 * time.Millisecond)
		}
	}()

	time.Sleep(150 * time.Millisecond)
	stopFlag.Store(true)
	wg.Wait()

	if err := CloseSession(sid); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	cb.waitStateDetail(t, sid, StateDisconnected, "closed", 3*time.Second)
}

func TestCloseSessionUnblocksStalledChannelOpen(t *testing.T) {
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
	channelRequested := make(chan struct{})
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
		for {
			select {
			case nc, ok := <-chans:
				if !ok {
					return
				}
				_ = nc
				select {
				case <-channelRequested:
				default:
					close(channelRequested)
				}
				select {
				case <-stallRelease:
				case <-waitDone:
					return
				}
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

	select {
	case <-channelRequested:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for client to send channel open")
	}

	if err := CloseSession(sid); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}

	select {
	case <-connClosed:
	case <-time.After(1 * time.Second):
		t.Fatalf("CloseSession did not close underlying TCP connection while channel open was stalled")
	}
	cb.waitStateDetail(t, sid, StateDisconnected, "closed", 3*time.Second)
}

func TestGomobileBindCompatibility(t *testing.T) {
	pkgs, err := packages.Load(&packages.Config{
		Mode: packages.NeedName | packages.NeedTypes | packages.NeedTypesInfo,
	}, ".")
	if err != nil {
		t.Fatalf("packages.Load: %v", err)
	}
	if len(pkgs) != 1 || len(pkgs[0].Errors) > 0 {
		t.Fatalf("packages.Load errors: %+v", pkgs)
	}
	pkg := pkgs[0].Types

	var checkExportedType func(ctx string, tp types.Type)
	checkExportedType = func(ctx string, tp types.Type) {
		switch u := tp.(type) {
		case *types.Basic:
			switch u.Kind() {
			case types.Uint, types.Uint8, types.Uint16, types.Uint32, types.Uint64, types.Uintptr, types.Complex64, types.Complex128:
				t.Errorf("gobind forbids basic type %s in %s", u.String(), ctx)
			}
		case *types.Slice:
			if b, ok := u.Elem().(*types.Basic); ok && b.Kind() == types.Byte {
				return
			}
			t.Errorf("gobind forbids non-byte slice %s in %s", u.String(), ctx)
		case *types.Map, *types.Chan, *types.Pointer, *types.Signature:
			t.Errorf("gobind forbids type %s in %s", u.String(), ctx)
		case *types.Named:
			if u.Obj().Pkg() != nil && u.Obj().Pkg().Path() == "context" {
				t.Errorf("gobind forbids context.Context in %s", ctx)
			}
			if u.Obj().Name() == "error" {
				return
			}
			switch under := u.Underlying().(type) {
			case *types.Struct:
				for i := 0; i < under.NumFields(); i++ {
					fld := under.Field(i)
					if fld.Exported() {
						checkExportedType(ctx+"."+fld.Name(), fld.Type())
					}
				}
			case *types.Interface:
				for i := 0; i < under.NumMethods(); i++ {
					m := under.Method(i)
					sig := m.Type().(*types.Signature)
					for j := 0; j < sig.Params().Len(); j++ {
						checkExportedType(ctx+"."+m.Name()+".param", sig.Params().At(j).Type())
					}
					for j := 0; j < sig.Results().Len(); j++ {
						checkExportedType(ctx+"."+m.Name()+".result", sig.Results().At(j).Type())
					}
				}
			default:
				checkExportedType(ctx, under)
			}
		case *types.Struct:
			for i := 0; i < u.NumFields(); i++ {
				fld := u.Field(i)
				if fld.Exported() {
					checkExportedType(ctx+"."+fld.Name(), fld.Type())
				}
			}
		}
	}

	scope := pkg.Scope()
	for _, name := range scope.Names() {
		obj := scope.Lookup(name)
		if !obj.Exported() {
			continue
		}
		switch o := obj.(type) {
		case *types.Func:
			sig := o.Type().(*types.Signature)
			for i := 0; i < sig.Params().Len(); i++ {
				checkExportedType(name+".param", sig.Params().At(i).Type())
			}
			for i := 0; i < sig.Results().Len(); i++ {
				checkExportedType(name+".result", sig.Results().At(i).Type())
			}
		case *types.TypeName:
			checkExportedType(name, o.Type())
		}
	}
}

var _ = errors.New
