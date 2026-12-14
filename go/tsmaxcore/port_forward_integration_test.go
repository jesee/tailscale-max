package tsmaxcore

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

type testForwardSSHServerConfig struct {
	AllowNoAuth            bool
	Banner                 string
	CheckGateCh            chan struct{}
	ExpectedPassword       string
	AuthorizedKeys         []ssh.PublicKey
	IgnoreKeepalives       bool
	HangCancelTcpipForward bool
}

type testForwardSSHServer struct {
	listener net.Listener
	hostPort string
	host     string
	port     int32
	hostKey  ssh.Signer

	mu              sync.Mutex
	cfg             testForwardSSHServerConfig
	activeConns     []net.Conn
	remoteListeners []net.Listener
	keepalivesSeen  int
	closed          bool
}

func startTestForwardSSHServer(t *testing.T, cfg testForwardSSHServerConfig) *testForwardSSHServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().(*net.TCPAddr)
	srv := &testForwardSSHServer{
		listener: ln,
		hostPort: addr.String(),
		host:     addr.IP.String(),
		port:     int32(addr.Port),
		hostKey:  generateTestSigner(t),
		cfg:      cfg,
	}
	go srv.serveLoop()
	t.Cleanup(srv.Close)
	return srv
}

func (s *testForwardSSHServer) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	conns := append([]net.Conn(nil), s.activeConns...)
	lns := append([]net.Listener(nil), s.remoteListeners...)
	s.mu.Unlock()

	_ = s.listener.Close()
	for _, ln := range lns {
		_ = ln.Close()
	}
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *testForwardSSHServer) DropActiveConnections() {
	s.mu.Lock()
	conns := append([]net.Conn(nil), s.activeConns...)
	s.activeConns = nil
	s.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *testForwardSSHServer) RotateHostKey(t *testing.T) ssh.Signer {
	t.Helper()
	newKey := generateTestSigner(t)
	s.mu.Lock()
	s.hostKey = newKey
	s.mu.Unlock()
	return newKey
}

func (s *testForwardSSHServer) KeepalivesSeen() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.keepalivesSeen
}

func (s *testForwardSSHServer) serveLoop() {
	for {
		conn, err := s.listener.Accept()
		if err != nil {
			return
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			_ = conn.Close()
			return
		}
		s.activeConns = append(s.activeConns, conn)
		cfg := s.cfg
		hostKey := s.hostKey
		s.mu.Unlock()

		go s.handleConn(conn, hostKey, cfg)
	}
}

type directTCPIPReq struct {
	DestAddr string
	DestPort uint32
	OrigAddr string
	OrigPort uint32
}

type tcpipForwardReq struct {
	BindAddr string
	BindPort uint32
}

type forwardedTCPIPData struct {
	DestAddr string
	DestPort uint32
	OrigAddr string
	OrigPort uint32
}

func (s *testForwardSSHServer) handleConn(raw net.Conn, hostKey ssh.Signer, cfg testForwardSSHServerConfig) {
	defer raw.Close()

	srvCfg := &ssh.ServerConfig{}
	srvCfg.AddHostKey(hostKey)
	if cfg.Banner != "" {
		b := cfg.Banner
		srvCfg.BannerCallback = func(ssh.ConnMetadata) string { return b }
	}
	if cfg.AllowNoAuth {
		srvCfg.NoClientAuth = true
		if cfg.CheckGateCh != nil {
			gate := cfg.CheckGateCh
			srvCfg.NoClientAuthCallback = func(ssh.ConnMetadata) (*ssh.Permissions, error) {
				<-gate
				return &ssh.Permissions{}, nil
			}
		}
	}
	if cfg.ExpectedPassword != "" {
		pw := cfg.ExpectedPassword
		srvCfg.PasswordCallback = func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
			if string(pass) == pw {
				return &ssh.Permissions{}, nil
			}
			return nil, errors.New("invalid password")
		}
	}
	if len(cfg.AuthorizedKeys) > 0 {
		authKeys := cfg.AuthorizedKeys
		srvCfg.PublicKeyCallback = func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			kb := key.Marshal()
			for _, ak := range authKeys {
				if bytes.Equal(kb, ak.Marshal()) {
					return &ssh.Permissions{}, nil
				}
			}
			return nil, errors.New("unauthorized public key")
		}
	}

	sshConn, chans, reqs, err := ssh.NewServerConn(raw, srvCfg)
	if err != nil {
		return
	}
	defer sshConn.Close()

	var fwdMu sync.Mutex
	fwdListeners := make(map[string]net.Listener)
	defer func() {
		fwdMu.Lock()
		for _, ln := range fwdListeners {
			_ = ln.Close()
		}
		fwdMu.Unlock()
	}()

	go func() {
		for req := range reqs {
			switch req.Type {
			case "keepalive@openssh.com":
				s.mu.Lock()
				s.keepalivesSeen++
				ignore := s.cfg.IgnoreKeepalives
				s.mu.Unlock()
				if !ignore && req.WantReply {
					_ = req.Reply(true, nil)
				}
			case "tcpip-forward":
				var freq tcpipForwardReq
				if err := ssh.Unmarshal(req.Payload, &freq); err != nil {
					if req.WantReply {
						_ = req.Reply(false, nil)
					}
					continue
				}
				bindHost := freq.BindAddr
				if bindHost == "" {
					bindHost = "127.0.0.1"
				}
				ln, err := net.Listen("tcp", net.JoinHostPort(bindHost, fmt.Sprintf("%d", freq.BindPort)))
				if err != nil {
					if req.WantReply {
						_ = req.Reply(false, nil)
					}
					continue
				}
				actualPort := uint32(ln.Addr().(*net.TCPAddr).Port)
				key := net.JoinHostPort(freq.BindAddr, fmt.Sprintf("%d", actualPort))

				fwdMu.Lock()
				fwdListeners[key] = ln
				fwdMu.Unlock()

				s.mu.Lock()
				s.remoteListeners = append(s.remoteListeners, ln)
				s.mu.Unlock()

				go func(listener net.Listener, bAddr string, bPort uint32) {
					for {
						c, aErr := listener.Accept()
						if aErr != nil {
							return
						}
						go func(conn net.Conn) {
							defer conn.Close()
							origAddr := "127.0.0.1"
							origPort := uint32(0)
							if ra, ok := conn.RemoteAddr().(*net.TCPAddr); ok {
								origAddr = ra.IP.String()
								origPort = uint32(ra.Port)
							}
							payload := ssh.Marshal(forwardedTCPIPData{
								DestAddr: bAddr,
								DestPort: bPort,
								OrigAddr: origAddr,
								OrigPort: origPort,
							})
							ch, chReqs, oErr := sshConn.OpenChannel("forwarded-tcpip", payload)
							if oErr != nil {
								return
							}
							go ssh.DiscardRequests(chReqs)
							proxyTestStreams(conn, ch)
						}(c)
					}
				}(ln, freq.BindAddr, actualPort)

				if req.WantReply {
					_ = req.Reply(true, ssh.Marshal(struct{ Port uint32 }{actualPort}))
				}

			case "cancel-tcpip-forward":
				s.mu.Lock()
				hang := s.cfg.HangCancelTcpipForward
				s.mu.Unlock()
				if hang {
					// Simulate dead/half-open peer that never replies to cancel-tcpip-forward.
					continue
				}
				var creq tcpipForwardReq
				if err := ssh.Unmarshal(req.Payload, &creq); err == nil {
					key := net.JoinHostPort(creq.BindAddr, fmt.Sprintf("%d", creq.BindPort))
					fwdMu.Lock()
					if ln, ok := fwdListeners[key]; ok {
						_ = ln.Close()
						delete(fwdListeners, key)
					}
					fwdMu.Unlock()
				}
				if req.WantReply {
					_ = req.Reply(true, nil)
				}

			default:
				if req.WantReply {
					_ = req.Reply(false, nil)
				}
			}
		}
	}()

	for newCh := range chans {
		if newCh.ChannelType() != "direct-tcpip" {
			_ = newCh.Reject(ssh.UnknownChannelType, "unsupported channel type")
			continue
		}
		var dreq directTCPIPReq
		if err := ssh.Unmarshal(newCh.ExtraData(), &dreq); err != nil {
			_ = newCh.Reject(ssh.Prohibited, "bad direct-tcpip payload")
			continue
		}
		targetConn, err := net.DialTimeout("tcp", net.JoinHostPort(dreq.DestAddr, fmt.Sprintf("%d", dreq.DestPort)), 2*time.Second)
		if err != nil {
			_ = newCh.Reject(ssh.ConnectionFailed, err.Error())
			continue
		}
		ch, chReqs, err := newCh.Accept()
		if err != nil {
			_ = targetConn.Close()
			continue
		}
		go ssh.DiscardRequests(chReqs)
		go proxyTestStreams(targetConn, ch)
	}
}

func proxyTestStreams(a io.ReadWriteCloser, b io.ReadWriteCloser) {
	defer a.Close()
	defer b.Close()
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_, _ = io.Copy(b, a)
		if cw, ok := b.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		_, _ = io.Copy(a, b)
		if cw, ok := a.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()
	wg.Wait()
}

func TestPortForwardLocalTrafficStatsPortConflictAndRestart(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	// Target HTTP server behind the SSH server.
	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("hello-from-forwarded-http:" + r.URL.Path))
	}))
	defer httpSrv.Close()
	httpAddr := httpSrv.Listener.Addr().(*net.TCPAddr)

	sshSrv := startTestForwardSSHServer(t, testForwardSSHServerConfig{AllowNoAuth: true})

	// 1. Start -L with ephemeral localPort=0.
	cfgJSON := fmt.Sprintf(`{
		"id":"pf-local-1",
		"name":"Web UI",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"ubuntu",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localHost":"127.0.0.1",
		"localPort":0,
		"remoteHost":%q,
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, httpAddr.IP.String(), httpAddr.Port)

	ruleID, err := StartPortForward(cfgJSON)
	if err != nil {
		t.Fatalf("StartPortForward: %v", err)
	}
	if ruleID != "pf-local-1" {
		t.Fatalf("expected ruleId pf-local-1, got %q", ruleID)
	}

	activeSt := p2CB.waitPfState(t, ruleID, PfStateActive, 3*time.Second)
	if activeSt.BoundLocalPort <= 0 || activeSt.BoundRemotePort != int32(httpAddr.Port) {
		t.Fatalf("unexpected bound ports: %+v", activeSt)
	}

	// Duplicate active ruleId rejected with ErrPortForwardExists.
	if _, err := StartPortForward(cfgJSON); err == nil || !strings.Contains(err.Error(), ErrPortForwardExists) {
		t.Fatalf("expected %s, got %v", ErrPortForwardExists, err)
	}

	// Real HTTP traffic through the -L tunnel.
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/status", activeSt.BoundLocalPort))
	if err != nil {
		t.Fatalf("HTTP GET via -L tunnel: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "hello-from-forwarded-http:/status" {
		t.Fatalf("unexpected HTTP body: %q", string(body))
	}

	// Verify status & ListActivePortForwards.
	stJSON, err := GetPortForwardStatus(ruleID)
	if err != nil {
		t.Fatalf("GetPortForwardStatus: %v", err)
	}
	var st PortForwardStatus
	_ = json.Unmarshal([]byte(stJSON), &st)
	if st.TotalConnections < 1 || st.BytesTx == 0 || st.BytesRx == 0 {
		t.Fatalf("expected non-zero connection/byte counters, got %+v", st)
	}

	listJSON, err := ListActivePortForwards()
	if err != nil {
		t.Fatalf("ListActivePortForwards: %v", err)
	}
	var list []PortForwardStatus
	_ = json.Unmarshal([]byte(listJSON), &list)
	if len(list) != 1 || list[0].RuleID != ruleID {
		t.Fatalf("unexpected active forwards list: %+v", list)
	}

	// Single-channel dial failure to unreachable target port must NOT kill rule listener.
	closedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closedPort := closedLn.Addr().(*net.TCPAddr).Port
	_ = closedLn.Close()

	badTargetCfg := fmt.Sprintf(`{
		"id":"pf-single-chan",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"ubuntu",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localPort":0,
		"remoteHost":"127.0.0.1",
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, closedPort)
	badRuleID, err := StartPortForward(badTargetCfg)
	if err != nil {
		t.Fatalf("StartPortForward bad target: %v", err)
	}
	badActive := p2CB.waitPfState(t, badRuleID, PfStateActive, 3*time.Second)
	conn, dialErr := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", badActive.BoundLocalPort), 2*time.Second)
	if dialErr == nil {
		_, _ = io.ReadAll(conn)
		_ = conn.Close()
	}
	time.Sleep(50 * time.Millisecond)
	curBadJSON, _ := GetPortForwardStatus(badRuleID)
	var curBad PortForwardStatus
	_ = json.Unmarshal([]byte(curBadJSON), &curBad)
	if curBad.State != PfStateActive {
		t.Fatalf("single-channel dial failure tore down rule listener: %+v", curBad)
	}
	_ = StopPortForward(badRuleID)

	// Stop rule & verify restart with same ID succeeds.
	if err := StopPortForward(ruleID); err != nil {
		t.Fatalf("StopPortForward: %v", err)
	}
	p2CB.waitPfState(t, ruleID, PfStateStopped, 3*time.Second)

	if _, err := StartPortForward(cfgJSON); err != nil {
		t.Fatalf("restart stopped rule failed: %v", err)
	}
	restartedSt := p2CB.waitPfState(t, ruleID, PfStateActive, 3*time.Second)

	// Port conflict test -> ERR_PORT_IN_USE.
	occupiedLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupiedLn.Close()
	occupiedPort := occupiedLn.Addr().(*net.TCPAddr).Port

	conflictCfg := fmt.Sprintf(`{
		"id":"pf-conflict",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"ubuntu",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localPort":%d,
		"remoteHost":"127.0.0.1",
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, occupiedPort, httpAddr.Port)
	if _, err := StartPortForward(conflictCfg); err != nil {
		t.Fatalf("StartPortForward conflict: %v", err)
	}
	errSt := p2CB.waitPfState(t, "pf-conflict", PfStateError, 3*time.Second)
	if !strings.Contains(errSt.Detail, ErrPortInUse) {
		t.Fatalf("expected %s, got %+v", ErrPortInUse, errSt)
	}

	_ = restartedSt
	_ = StopAllPortForwards()
}

func TestPortForwardRemoteTrafficAndDeadlockFreeTeardown(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	// Local service exposed via -R.
	localHTTP := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("hello-from-remote-forward"))
	}))
	defer localHTTP.Close()
	localAddr := localHTTP.Listener.Addr().(*net.TCPAddr)

	sshSrv := startTestForwardSSHServer(t, testForwardSSHServerConfig{
		AllowNoAuth:            true,
		HangCancelTcpipForward: true, // Prove StopPortForward does NOT hang on cancel-tcpip-forward!
	})

	cfgJSON := fmt.Sprintf(`{
		"id":"pf-remote-1",
		"direction":"remote",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"ubuntu",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localHost":"127.0.0.1",
		"localPort":%d,
		"remoteHost":"127.0.0.1",
		"remotePort":0
	}`, sshSrv.host, sshSrv.port, localAddr.Port)

	ruleID, err := StartPortForward(cfgJSON)
	if err != nil {
		t.Fatalf("StartPortForward -R: %v", err)
	}
	st := p2CB.waitPfState(t, ruleID, PfStateActive, 3*time.Second)
	if st.BoundRemotePort <= 0 {
		t.Fatalf("expected boundRemotePort > 0, got %+v", st)
	}

	// Connect to remote bound port -> reaches localHTTP.
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/", st.BoundRemotePort))
	if err != nil {
		t.Fatalf("HTTP GET via -R tunnel: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if string(body) != "hello-from-remote-forward" {
		t.Fatalf("unexpected -R response: %q", string(body))
	}

	// StopPortForward MUST complete promptly even when server hangs on cancel-tcpip-forward.
	stopDone := make(chan error, 1)
	go func() {
		stopDone <- StopPortForward(ruleID)
	}()
	select {
	case err := <-stopDone:
		if err != nil {
			t.Fatalf("StopPortForward -R: %v", err)
		}
	case <-time.After(1 * time.Second):
		t.Fatalf("StopPortForward -R deadlocked on cancel-tcpip-forward")
	}
	p2CB.waitPfState(t, ruleID, PfStateStopped, 3*time.Second)
}

func TestPortForwardHostKeySecretFallbackReconnectAndTerminalRace(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })

	mgr := initTestSSHManager(t, t.TempDir(), ks, stage1CB)
	mgr.hooksMu.Lock()
	mgr.keepaliveIntervalOverride = 30 * time.Millisecond
	mgr.keepaliveReqTimeout = 40 * time.Millisecond
	mgr.debounceWindow = 20 * time.Millisecond
	mgr.fastProbeTimeout = 40 * time.Millisecond
	mgr.handoffBudget = 3 * time.Second
	mgr.reconnectBackoffs = []time.Duration{30 * time.Millisecond}
	mgr.hooksMu.Unlock()

	echoLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer echoLn.Close()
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

	gate := make(chan struct{})
	checkURL := "https://login.tailscale.com/a/pfCheck99"
	sshSrv := startTestForwardSSHServer(t, testForwardSSHServerConfig{
		AllowNoAuth:      true,
		Banner:           "Check: " + checkURL + "\n",
		CheckGateCh:      gate,
		ExpectedPassword: "rule-secret-pw",
	})

	// 1. Check-mode prompt routes to OnPortForwardAuthPrompt & OnPortForwardHostKeyEvent.
	checkID, err := StartPortForward(fmt.Sprintf(`{
		"id":"pf-check",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"u",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localPort":0,
		"remoteHost":"127.0.0.1",
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, echoAddr.Port))
	if err != nil {
		t.Fatalf("StartPortForward check: %v", err)
	}
	p2CB.waitPfState(t, checkID, PfStateAwaitingCheck, 3*time.Second)
	p2CB.waitFor(t, 3*time.Second, "pf auth prompt", func() bool {
		return len(p2CB.pfAuthPrompts) == 1 && p2CB.pfAuthPrompts[0].ID == checkID && p2CB.pfAuthPrompts[0].AuthURL == checkURL
	})
	close(gate)
	p2CB.waitPfState(t, checkID, PfStateActive, 3*time.Second)
	_ = StopPortForward(checkID)

	p2CB.mu.Lock()
	pfHKCount := len(p2CB.pfHostEvents)
	p2CB.mu.Unlock()
	if pfHKCount == 0 {
		t.Fatalf("expected OnPortForwardHostKeyEvent to be called")
	}

	// 2. Password secret fallback via pf-rule-secret-<ruleId> + auto-reconnect + terminal race guard.
	_ = ks.SaveSecret("pf-rule-secret-pf-pw", "rule-secret-pw")
	pwID, err := StartPortForward(fmt.Sprintf(`{
		"id":"pf-pw",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"u",
		"authMode":"password",
		"keepaliveIntervalSec":5,
		"autoReconnect":true,
		"localPort":0,
		"remoteHost":"127.0.0.1",
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, echoAddr.Port))
	if err != nil {
		t.Fatalf("StartPortForward pf-rule-secret: %v", err)
	}
	p2CB.waitPfState(t, pwID, PfStateActive, 3*time.Second)

	// Drop SSH connections & trigger network change -> reconnecting -> active.
	sshSrv.DropActiveConnections()
	NotifyNetworkChanged("wlan0")
	p2CB.waitPfState(t, pwID, PfStateReconnecting, 3*time.Second)
	p2CB.waitFor(t, 5*time.Second, "pf reconnected active", func() bool {
		cnt := 0
		for _, st := range p2CB.pfStatuses {
			if st.RuleID == pwID && st.State == PfStateActive {
				cnt++
			}
		}
		return cnt >= 2
	})

	// Terminal race test: concurrent StopPortForward vs DropActiveConnections.
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		_ = StopPortForward(pwID)
	}()
	go func() {
		defer wg.Done()
		sshSrv.DropActiveConnections()
	}()
	wg.Wait()
	p2CB.waitPfState(t, pwID, PfStateStopped, 3*time.Second)

	time.Sleep(100 * time.Millisecond)
	p2CB.mu.Lock()
	var afterStopped []PortForwardStatus
	sawStopped := false
	for _, st := range p2CB.pfStatuses {
		if st.RuleID != pwID {
			continue
		}
		if sawStopped {
			afterStopped = append(afterStopped, st)
		}
		if st.State == PfStateStopped {
			sawStopped = true
		}
	}
	p2CB.mu.Unlock()
	if len(afterStopped) > 0 {
		t.Fatalf("status emitted after terminal stopped: %+v", afterStopped)
	}
}
