package tsmaxcore

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func initTestSSHManager(t *testing.T, dataDir string, ks KeyStoreBridge, cb SSHEventCallback) *sshManager {
	t.Helper()
	if err := InitSSHManager(dataDir, ks, cb); err != nil {
		t.Fatalf("InitSSHManager: %v", err)
	}
	mgr, err := getManager()
	if err != nil {
		t.Fatalf("getManager: %v", err)
	}
	mgr.hooksMu.Lock()
	mgr.dialFunc = (&net.Dialer{Timeout: defaultTCPDialTimeout}).DialContext
	mgr.hooksMu.Unlock()
	return mgr
}

type mockKeyStoreBridge struct {
	mu      sync.Mutex
	secrets map[string]string
}

func newMockKeyStore() *mockKeyStoreBridge {
	return &mockKeyStoreBridge{secrets: make(map[string]string)}
}

func (k *mockKeyStoreBridge) SaveSecret(key string, value string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.secrets[key] = value
	return nil
}

func (k *mockKeyStoreBridge) LoadSecret(key string) (string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	v, ok := k.secrets[key]
	if !ok {
		return "", errors.New("not found")
	}
	return v, nil
}

func (k *mockKeyStoreBridge) DeleteSecret(key string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.secrets, key)
	return nil
}

func (k *mockKeyStoreBridge) ListSecretKeys(prefix string) (string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	keys := make([]string, 0)
	for key := range k.secrets {
		if strings.HasPrefix(key, prefix) {
			keys = append(keys, key)
		}
	}
	b, err := json.Marshal(keys)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

type recordedState struct {
	SessionID string
	State     string
	Detail    string
}

type recordedAuthPrompt struct {
	SessionID string
	Banner    string
	AuthURL   string
}

type recordedHostKeyEvent struct {
	SessionID   string
	HostPort    string
	KeyType     string
	Fingerprint string
	Status      string
}

type recordingCallback struct {
	mu          sync.Mutex
	outputs     map[string][]byte
	states      []recordedState
	authPrompts []recordedAuthPrompt
	hostEvents  []recordedHostKeyEvent
	notifyCh    chan struct{}
}

func newRecordingCallback() *recordingCallback {
	return &recordingCallback{
		outputs:  make(map[string][]byte),
		notifyCh: make(chan struct{}),
	}
}

func (r *recordingCallback) signal() {
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
}

func (r *recordingCallback) OnSessionOutput(sessionID string, data []byte) {
	r.mu.Lock()
	r.outputs[sessionID] = append(r.outputs[sessionID], data...)
	r.signal()
	r.mu.Unlock()
}

func (r *recordingCallback) OnSessionStateChanged(sessionID string, state string, detail string) {
	r.mu.Lock()
	r.states = append(r.states, recordedState{SessionID: sessionID, State: state, Detail: detail})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingCallback) OnAuthPrompt(sessionID string, banner string, authURL string) {
	r.mu.Lock()
	r.authPrompts = append(r.authPrompts, recordedAuthPrompt{SessionID: sessionID, Banner: banner, AuthURL: authURL})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingCallback) OnHostKeyEvent(sessionID string, hostPort string, keyType string, fingerprint string, status string) {
	r.mu.Lock()
	r.hostEvents = append(r.hostEvents, recordedHostKeyEvent{
		SessionID:   sessionID,
		HostPort:    hostPort,
		KeyType:     keyType,
		Fingerprint: fingerprint,
		Status:      status,
	})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingCallback) waitFor(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		r.mu.Lock()
		ok := pred()
		ch := r.notifyCh
		r.mu.Unlock()
		if ok {
			return
		}
		rem := time.Until(deadline)
		if rem <= 0 {
			r.mu.Lock()
			states := append([]recordedState(nil), r.states...)
			r.mu.Unlock()
			t.Fatalf("timed out waiting for %s (states=%+v)", desc, states)
		}
		timer := time.NewTimer(rem)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (r *recordingCallback) waitState(t *testing.T, sessionID, wantState string, timeout time.Duration) recordedState {
	t.Helper()
	var matched recordedState
	r.waitFor(t, timeout, fmt.Sprintf("session %s state=%s", sessionID, wantState), func() bool {
		for _, st := range r.states {
			if st.SessionID == sessionID && st.State == wantState {
				matched = st
				return true
			}
		}
		return false
	})
	return matched
}

func (r *recordingCallback) waitStateDetail(t *testing.T, sessionID, wantState, wantDetail string, timeout time.Duration) {
	t.Helper()
	r.waitFor(t, timeout, fmt.Sprintf("session %s state=%s detail=%s", sessionID, wantState, wantDetail), func() bool {
		for _, st := range r.states {
			if st.SessionID == sessionID && st.State == wantState && strings.Contains(st.Detail, wantDetail) {
				return true
			}
		}
		return false
	})
}

func (r *recordingCallback) waitOutputContains(t *testing.T, sessionID, substr string, timeout time.Duration) string {
	t.Helper()
	var out string
	r.waitFor(t, timeout, fmt.Sprintf("session %s output containing %q", sessionID, substr), func() bool {
		out = string(r.outputs[sessionID])
		return strings.Contains(out, substr)
	})
	return out
}

func (r *recordingCallback) stateCountLocked(sessionID, state string) int {
	n := 0
	for _, st := range r.states {
		if st.SessionID == sessionID && st.State == state {
			n++
		}
	}
	return n
}

func (r *recordingCallback) stateCount(sessionID, state string) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.stateCountLocked(sessionID, state)
}

type testSSHServerConfig struct {
	AllowNoAuth          bool
	Banner               string
	CheckGateCh          chan struct{} // if non-nil, NoClientAuth blocks until closed
	ExpectedPassword     string
	UseKeyboardInter     bool
	AuthorizedKeys       []ssh.PublicKey
	IgnoreKeepalives     bool
	DropAfterFirstShell  bool
	RejectAllConnections bool
}

type testSSHServer struct {
	listener net.Listener
	hostPort string
	host     string
	port     int32
	hostKey  ssh.Signer

	mu              sync.Mutex
	cfg             testSSHServerConfig
	keepalivesSeen  int
	lastWindowCols  int
	lastWindowRows  int
	activeConns     []net.Conn
	connAttempts    int
	closed          bool
}

func generateTestSigner(t *testing.T) ssh.Signer {
	t.Helper()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("new signer: %v", err)
	}
	return signer
}

func startTestSSHServer(t *testing.T, cfg testSSHServerConfig) *testSSHServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().(*net.TCPAddr)
	srv := &testSSHServer{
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

func (s *testSSHServer) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	conns := append([]net.Conn(nil), s.activeConns...)
	s.mu.Unlock()
	_ = s.listener.Close()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *testSSHServer) DropActiveConnections() {
	s.mu.Lock()
	conns := append([]net.Conn(nil), s.activeConns...)
	s.activeConns = nil
	s.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *testSSHServer) RotateHostKey(t *testing.T) ssh.Signer {
	t.Helper()
	newSigner := generateTestSigner(t)
	s.mu.Lock()
	s.hostKey = newSigner
	s.mu.Unlock()
	return newSigner
}

func (s *testSSHServer) UpdateConfig(fn func(*testSSHServerConfig)) {
	s.mu.Lock()
	fn(&s.cfg)
	s.mu.Unlock()
}

func (s *testSSHServer) KeepalivesSeen() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.keepalivesSeen
}

func (s *testSSHServer) LastWindowSize() (cols, rows int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastWindowCols, s.lastWindowRows
}

func (s *testSSHServer) ConnAttempts() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.connAttempts
}

func (s *testSSHServer) serveLoop() {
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
		s.connAttempts++
		if s.cfg.RejectAllConnections {
			s.mu.Unlock()
			_ = conn.Close()
			continue
		}
		s.activeConns = append(s.activeConns, conn)
		cfg := s.cfg
		hostKey := s.hostKey
		s.mu.Unlock()

		go s.handleConn(conn, hostKey, cfg)
	}
}

func (s *testSSHServer) handleConn(raw net.Conn, hostKey ssh.Signer, cfg testSSHServerConfig) {
	defer raw.Close()

	srvCfg := &ssh.ServerConfig{}
	srvCfg.AddHostKey(hostKey)

	if cfg.Banner != "" {
		banner := cfg.Banner
		srvCfg.BannerCallback = func(ssh.ConnMetadata) string {
			return banner
		}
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
		if cfg.UseKeyboardInter {
			srvCfg.KeyboardInteractiveCallback = func(conn ssh.ConnMetadata, client ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
				answers, err := client("PAM", "Enter password", []string{"Password: "}, []bool{false})
				if err != nil || len(answers) != 1 || answers[0] != pw {
					return nil, errors.New("invalid keyboard-interactive password")
				}
				return &ssh.Permissions{}, nil
			}
		} else {
			srvCfg.PasswordCallback = func(c ssh.ConnMetadata, pass []byte) (*ssh.Permissions, error) {
				if string(pass) == pw {
					return &ssh.Permissions{}, nil
				}
				return nil, errors.New("invalid password")
			}
		}
	}

	if len(cfg.AuthorizedKeys) > 0 {
		authKeys := cfg.AuthorizedKeys
		srvCfg.PublicKeyCallback = func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			keyBytes := key.Marshal()
			for _, ak := range authKeys {
				if bytes.Equal(keyBytes, ak.Marshal()) {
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

	go func() {
		for req := range reqs {
			if req.Type == "keepalive@openssh.com" {
				s.mu.Lock()
				s.keepalivesSeen++
				ignore := s.cfg.IgnoreKeepalives
				s.mu.Unlock()
				if ignore {
					continue
				}
				if req.WantReply {
					_ = req.Reply(true, nil)
				}
				continue
			}
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}()

	for newCh := range chans {
		if newCh.ChannelType() != "session" {
			_ = newCh.Reject(ssh.UnknownChannelType, "unknown channel type")
			continue
		}
		ch, chReqs, err := newCh.Accept()
		if err != nil {
			continue
		}
		go s.handleSessionChannel(raw, ch, chReqs)
	}
}

func (s *testSSHServer) handleSessionChannel(raw net.Conn, ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	for req := range reqs {
		switch req.Type {
		case "pty-req":
			if len(req.Payload) >= 4 {
				termLen := int(binary.BigEndian.Uint32(req.Payload[0:4]))
				off := 4 + termLen
				if len(req.Payload) >= off+8 {
					cols := int(binary.BigEndian.Uint32(req.Payload[off : off+4]))
					rows := int(binary.BigEndian.Uint32(req.Payload[off+4 : off+8]))
					s.mu.Lock()
					s.lastWindowCols = cols
					s.lastWindowRows = rows
					s.mu.Unlock()
				}
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "window-change":
			if len(req.Payload) >= 8 {
				cols := int(binary.BigEndian.Uint32(req.Payload[0:4]))
				rows := int(binary.BigEndian.Uint32(req.Payload[4:8]))
				s.mu.Lock()
				s.lastWindowCols = cols
				s.lastWindowRows = rows
				s.mu.Unlock()
			}
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
		case "shell":
			if req.WantReply {
				_ = req.Reply(true, nil)
			}
			_, _ = ch.Write([]byte("welcome-shell\r\n"))
			go func() {
				buf := make([]byte, 1024)
				for {
					n, err := ch.Read(buf)
					if n > 0 {
						line := string(buf[:n])
						if strings.Contains(line, "exit") {
							_, _ = ch.SendRequest("exit-status", false, []byte{0, 0, 0, 0})
							_ = ch.Close()
							return
						}
						if strings.Contains(line, "drop-conn") {
							_ = raw.Close()
							return
						}
						_, _ = ch.Write([]byte("echo:" + line))
					}
					if err != nil {
						return
					}
				}
			}()
		default:
			if req.WantReply {
				_ = req.Reply(false, nil)
			}
		}
	}
}

var _ = io.EOF
