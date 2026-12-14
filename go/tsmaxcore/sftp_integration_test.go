package tsmaxcore

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

type recordedSftpState struct {
	ConnID string
	State  string
	Detail string
}

type recordedTransferProgress struct {
	TransferID       string
	ConnID           string
	Direction        string
	RemotePath       string
	LocalPath        string
	BytesTransferred int64
	TotalBytes       int64
	State            string
	Detail           string
}

type recordedPhase2AuthPrompt struct {
	ID      string
	Banner  string
	AuthURL string
}

type recordedPhase2HostKeyEvent struct {
	ID          string
	HostPort    string
	KeyType     string
	Fingerprint string
	Status      string
}

type recordingPhase2Callback struct {
	mu               sync.Mutex
	sftpStates       []recordedSftpState
	sftpAuthPrompts  []recordedPhase2AuthPrompt
	sftpHostEvents   []recordedPhase2HostKeyEvent
	transfers        []recordedTransferProgress
	pfStatuses       []PortForwardStatus
	pfAuthPrompts    []recordedPhase2AuthPrompt
	pfHostEvents     []recordedPhase2HostKeyEvent
	notifyCh         chan struct{}
}

func newRecordingPhase2Callback() *recordingPhase2Callback {
	return &recordingPhase2Callback{
		notifyCh: make(chan struct{}),
	}
}

func (r *recordingPhase2Callback) signal() {
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
}

func (r *recordingPhase2Callback) OnSftpStateChanged(connID string, state string, detail string) {
	r.mu.Lock()
	r.sftpStates = append(r.sftpStates, recordedSftpState{ConnID: connID, State: state, Detail: detail})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnSftpAuthPrompt(connID string, banner string, authURL string) {
	r.mu.Lock()
	r.sftpAuthPrompts = append(r.sftpAuthPrompts, recordedPhase2AuthPrompt{ID: connID, Banner: banner, AuthURL: authURL})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnSftpHostKeyEvent(connID string, hostPort string, keyType string, fingerprint string, status string) {
	r.mu.Lock()
	r.sftpHostEvents = append(r.sftpHostEvents, recordedPhase2HostKeyEvent{
		ID:          connID,
		HostPort:    hostPort,
		KeyType:     keyType,
		Fingerprint: fingerprint,
		Status:      status,
	})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnSftpTransferProgress(
	transferID string,
	connID string,
	direction string,
	remotePath string,
	localPath string,
	bytesTransferred int64,
	totalBytes int64,
	state string,
	detail string,
) {
	r.mu.Lock()
	r.transfers = append(r.transfers, recordedTransferProgress{
		TransferID:       transferID,
		ConnID:           connID,
		Direction:        direction,
		RemotePath:       remotePath,
		LocalPath:        localPath,
		BytesTransferred: bytesTransferred,
		TotalBytes:       totalBytes,
		State:            state,
		Detail:           detail,
	})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnPortForwardStatusChanged(statusJSON string) {
	var st PortForwardStatus
	if err := json.Unmarshal([]byte(statusJSON), &st); err != nil {
		return
	}
	r.mu.Lock()
	r.pfStatuses = append(r.pfStatuses, st)
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnPortForwardAuthPrompt(ruleID string, banner string, authURL string) {
	r.mu.Lock()
	r.pfAuthPrompts = append(r.pfAuthPrompts, recordedPhase2AuthPrompt{ID: ruleID, Banner: banner, AuthURL: authURL})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) OnPortForwardHostKeyEvent(ruleID string, hostPort string, keyType string, fingerprint string, status string) {
	r.mu.Lock()
	r.pfHostEvents = append(r.pfHostEvents, recordedPhase2HostKeyEvent{
		ID:          ruleID,
		HostPort:    hostPort,
		KeyType:     keyType,
		Fingerprint: fingerprint,
		Status:      status,
	})
	r.signal()
	r.mu.Unlock()
}

func (r *recordingPhase2Callback) waitFor(t *testing.T, timeout time.Duration, desc string, pred func() bool) {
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
			sftpStates := append([]recordedSftpState(nil), r.sftpStates...)
			pfStates := append([]PortForwardStatus(nil), r.pfStatuses...)
			r.mu.Unlock()
			t.Fatalf("timed out waiting for %s (sftpStates=%+v pfStates=%+v)", desc, sftpStates, pfStates)
		}
		timer := time.NewTimer(rem)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (r *recordingPhase2Callback) waitSftpState(t *testing.T, connID, wantState string, timeout time.Duration) recordedSftpState {
	t.Helper()
	var matched recordedSftpState
	r.waitFor(t, timeout, fmt.Sprintf("sftp %s state=%s", connID, wantState), func() bool {
		for _, st := range r.sftpStates {
			if st.ConnID == connID && st.State == wantState {
				matched = st
				return true
			}
		}
		return false
	})
	return matched
}

func (r *recordingPhase2Callback) waitTransferState(t *testing.T, transferID, wantState string, timeout time.Duration) recordedTransferProgress {
	t.Helper()
	var matched recordedTransferProgress
	r.waitFor(t, timeout, fmt.Sprintf("transfer %s state=%s", transferID, wantState), func() bool {
		for _, tr := range r.transfers {
			if tr.TransferID == transferID && tr.State == wantState {
				matched = tr
				return true
			}
		}
		return false
	})
	return matched
}

func (r *recordingPhase2Callback) waitPfState(t *testing.T, ruleID, wantState string, timeout time.Duration) PortForwardStatus {
	t.Helper()
	var matched PortForwardStatus
	r.waitFor(t, timeout, fmt.Sprintf("pf %s state=%s", ruleID, wantState), func() bool {
		for _, st := range r.pfStatuses {
			if st.RuleID == ruleID && st.State == wantState {
				matched = st
				return true
			}
		}
		return false
	})
	return matched
}

// testSFTPServer is a real SSH + SFTP server rooted at workDir.
type testSFTPServer struct {
	listener net.Listener
	hostPort string
	host     string
	port     int32
	hostKey  ssh.Signer
	workDir  string

	mu              sync.Mutex
	cfg             testSSHServerConfig
	activeConns     []net.Conn
	keepalivesSeen  int
	closed          bool
}

func startTestSFTPServer(t *testing.T, workDir string, cfg testSSHServerConfig) *testSFTPServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().(*net.TCPAddr)
	srv := &testSFTPServer{
		listener: ln,
		hostPort: addr.String(),
		host:     addr.IP.String(),
		port:     int32(addr.Port),
		hostKey:  generateTestSigner(t),
		workDir:  workDir,
		cfg:      cfg,
	}
	go srv.serveLoop()
	t.Cleanup(srv.Close)
	return srv
}

func (s *testSFTPServer) Close() {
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

func (s *testSFTPServer) DropActiveConnections() {
	s.mu.Lock()
	conns := append([]net.Conn(nil), s.activeConns...)
	s.activeConns = nil
	s.mu.Unlock()
	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *testSFTPServer) RotateHostKey(t *testing.T) ssh.Signer {
	t.Helper()
	newKey := generateTestSigner(t)
	s.mu.Lock()
	s.hostKey = newKey
	s.mu.Unlock()
	return newKey
}

func (s *testSFTPServer) UpdateConfig(fn func(*testSSHServerConfig)) {
	s.mu.Lock()
	fn(&s.cfg)
	s.mu.Unlock()
}

func (s *testSFTPServer) KeepalivesSeen() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.keepalivesSeen
}

func (s *testSFTPServer) serveLoop() {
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

func (s *testSFTPServer) handleConn(raw net.Conn, hostKey ssh.Signer, cfg testSSHServerConfig) {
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

	go func() {
		for req := range reqs {
			if req.Type == "keepalive@openssh.com" {
				s.mu.Lock()
				s.keepalivesSeen++
				ignore := s.cfg.IgnoreKeepalives
				s.mu.Unlock()
				if !ignore && req.WantReply {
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
		go s.handleSessionChannel(ch, chReqs)
	}
}

func (s *testSFTPServer) handleSessionChannel(ch ssh.Channel, reqs <-chan *ssh.Request) {
	defer ch.Close()
	for req := range reqs {
		if req.Type == "subsystem" && len(req.Payload) >= 4 {
			subLen := int(binary.BigEndian.Uint32(req.Payload[0:4]))
			if len(req.Payload) >= 4+subLen && string(req.Payload[4:4+subLen]) == "sftp" {
				if req.WantReply {
					_ = req.Reply(true, nil)
				}
				server, err := sftp.NewServer(ch, sftp.WithServerWorkingDirectory(s.workDir))
				if err != nil {
					return
				}
				_ = server.Serve()
				_ = server.Close()
				return
			}
		}
		if req.WantReply {
			_ = req.Reply(false, nil)
		}
	}
}

func TestSftpConnectAuthHostKeyAndCallbackPreservation(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()

	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })

	dataDir := t.TempDir()
	initTestSSHManager(t, dataDir, ks, stage1CB)
	// Re-init SSHManager to verify phase2Callback is preserved across InitSSHManager.
	initTestSSHManager(t, dataDir, ks, stage1CB)

	rootDir := t.TempDir()
	edMetaJSON, err := GenerateSSHKey("ed25519", "sftp-ed", "")
	if err != nil {
		t.Fatalf("GenerateSSHKey: %v", err)
	}
	var edMeta SSHKeyMeta
	_ = json.Unmarshal([]byte(edMetaJSON), &edMeta)
	edPub, _, _, _, _ := ssh.ParseAuthorizedKey([]byte(edMeta.PublicKey))

	gate := make(chan struct{})
	checkURL := "https://login.tailscale.com/a/sftpCheck01"
	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{
		AllowNoAuth:      true,
		Banner:           "Authenticate at " + checkURL + "\n",
		CheckGateCh:      gate,
		ExpectedPassword: "pw-secret",
		AuthorizedKeys:   []ssh.PublicKey{edPub},
	})

	// 1. Check-mode prompt routes to OnSftpAuthPrompt & OnSftpHostKeyEvent (NOT Stage 1 cb).
	connCheck, err := SftpConnect(fmt.Sprintf(`{"connId":"sftp-check","host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect check: %v", err)
	}
	p2CB.waitSftpState(t, connCheck, StateAwaitingCheck, 3*time.Second)
	p2CB.waitFor(t, 3*time.Second, "sftp auth prompt", func() bool {
		return len(p2CB.sftpAuthPrompts) == 1 && p2CB.sftpAuthPrompts[0].ID == connCheck && p2CB.sftpAuthPrompts[0].AuthURL == checkURL
	})
	close(gate)
	p2CB.waitSftpState(t, connCheck, StateConnected, 3*time.Second)

	// Stage 1 callback must not receive SFTP host key events.
	stage1CB.mu.Lock()
	s1HostCount := len(stage1CB.hostEvents)
	stage1CB.mu.Unlock()
	if s1HostCount != 0 {
		t.Fatalf("Stage 1 OnHostKeyEvent received %d events from SFTP", s1HostCount)
	}
	p2CB.mu.Lock()
	sftpHKCount := len(p2CB.sftpHostEvents)
	p2CB.mu.Unlock()
	if sftpHKCount == 0 {
		t.Fatalf("expected OnSftpHostKeyEvent to be called")
	}

	// Duplicate active connId rejected with ErrSessionExists.
	if _, err := SftpConnect(fmt.Sprintf(`{"connId":"sftp-check","host":%q,"port":%d,"username":"u","authMode":"tailscale"}`, srv.host, srv.port)); err == nil || !strings.Contains(err.Error(), ErrSessionExists) {
		t.Fatalf("expected %s, got %v", ErrSessionExists, err)
	}

	// Snapshot includes resolved homeDir.
	snapJSON, err := SftpGetSnapshot(connCheck)
	if err != nil {
		t.Fatalf("SftpGetSnapshot: %v", err)
	}
	var snap SftpConnectionInfo
	if err := json.Unmarshal([]byte(snapJSON), &snap); err != nil {
		t.Fatalf("unmarshal snapshot: %v", err)
	}
	if snap.HomeDir != filepath.Clean(rootDir) || snap.State != StateConnected {
		t.Fatalf("unexpected snapshot: %+v", snap)
	}

	if err := SftpDisconnect(connCheck); err != nil {
		t.Fatalf("SftpDisconnect: %v", err)
	}
	p2CB.waitSftpState(t, connCheck, StateDisconnected, 3*time.Second)

	// 2. Host key mismatch & TrustHostKey recovery + Key auth.
	newSigner := srv.RotateHostKey(t)
	newFP := computeFingerprintSHA256(newSigner.PublicKey())
	srv.UpdateConfig(func(c *testSSHServerConfig) {
		c.AllowNoAuth = false
		c.CheckGateCh = nil
		c.Banner = ""
	})

	connMismatch, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"key","keyId":%q,"keepaliveIntervalSec":0}`, srv.host, srv.port, edMeta.ID))
	if err != nil {
		t.Fatalf("SftpConnect mismatch: %v", err)
	}
	stErr := p2CB.waitSftpState(t, connMismatch, StateError, 3*time.Second)
	if !strings.Contains(stErr.Detail, ErrHostKeyMismatch) {
		t.Fatalf("expected %s, got %q", ErrHostKeyMismatch, stErr.Detail)
	}

	if err := TrustHostKey(srv.hostPort, newFP); err != nil {
		t.Fatalf("TrustHostKey: %v", err)
	}
	// Profile secret fallback for password mode.
	_ = ks.SaveSecret("ssh-profile-secret-sftp-prof", "pw-secret")
	connOK, err := SftpConnect(fmt.Sprintf(`{"profileId":"sftp-prof","host":%q,"port":%d,"username":"u","authMode":"password","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect after TrustHostKey: %v", err)
	}
	p2CB.waitSftpState(t, connOK, StateConnected, 3*time.Second)
	_ = SftpDisconnect(connOK)
}

func TestSftpDirectoryAndFileOperations(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	rootDir := t.TempDir()
	// Populate test tree.
	subDir := filepath.Join(rootDir, "alpha-dir")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}
	externalDir := t.TempDir()
	externalKeep := filepath.Join(externalDir, "keep.txt")
	if err := os.WriteFile(externalKeep, []byte("must-survive"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "zebra.txt"), []byte("z"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "bin.dat"), []byte{0x00, 0xff, 0xfe, 0x01}, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(externalDir, filepath.Join(rootDir, "link-to-ext")); err != nil {
		t.Fatal(err)
	}

	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{AllowNoAuth: true})
	connID, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect: %v", err)
	}
	t.Cleanup(func() { _ = SftpDisconnect(connID) })
	p2CB.waitSftpState(t, connID, StateConnected, 3*time.Second)

	// 1. SftpListDir with "~" sorts directories before files & resolves symlink target.
	listJSON, err := SftpListDir(connID, "~")
	if err != nil {
		t.Fatalf("SftpListDir: %v", err)
	}
	var listResp sftpListResponse
	if err := json.Unmarshal([]byte(listJSON), &listResp); err != nil {
		t.Fatalf("unmarshal list: %v", err)
	}
	if listResp.Path != filepath.Clean(rootDir) || len(listResp.Entries) != 4 {
		t.Fatalf("unexpected list response: %+v", listResp)
	}
	if !listResp.Entries[0].IsDir || listResp.Entries[0].Name != "alpha-dir" {
		t.Fatalf("expected dir first, got %+v", listResp.Entries[0])
	}
	if !listResp.Entries[1].IsSymlink || !listResp.Entries[1].IsDir || listResp.Entries[1].LinkTarget != externalDir {
		t.Fatalf("expected symlink-to-dir metadata, got %+v", listResp.Entries[1])
	}

	// List regular file -> ErrSftpNotDir; missing -> ErrSftpNotFound.
	if _, err := SftpListDir(connID, filepath.Join(rootDir, "zebra.txt")); err == nil || !strings.Contains(err.Error(), ErrSftpNotDir) {
		t.Fatalf("expected %s, got %v", ErrSftpNotDir, err)
	}
	if _, err := SftpListDir(connID, filepath.Join(rootDir, "missing")); err == nil || !strings.Contains(err.Error(), ErrSftpNotFound) {
		t.Fatalf("expected %s, got %v", ErrSftpNotFound, err)
	}

	// 2. SftpMkdir & duplicate check.
	newDir := filepath.Join(rootDir, "created-dir")
	if err := SftpMkdir(connID, newDir); err != nil {
		t.Fatalf("SftpMkdir: %v", err)
	}
	if err := SftpMkdir(connID, newDir); err == nil || !strings.Contains(err.Error(), ErrSftpAlreadyExists) {
		t.Fatalf("expected %s, got %v", ErrSftpAlreadyExists, err)
	}

	// 3. SftpRename & invalid root path.
	renamedDir := filepath.Join(rootDir, "renamed-dir")
	if err := SftpRename(connID, newDir, renamedDir); err != nil {
		t.Fatalf("SftpRename: %v", err)
	}
	if err := SftpRename(connID, "/", renamedDir); err == nil || !strings.Contains(err.Error(), ErrSftpInvalidPath) {
		t.Fatalf("expected %s for '/', got %v", ErrSftpInvalidPath, err)
	}

	// 4. SftpWriteTextFile & SftpReadTextFile (preserves mode, rejects binary/dir/oversize).
	cfgFile := filepath.Join(rootDir, "zebra.txt")
	if err := SftpWriteTextFile(connID, cfgFile, "server_name localhost;\n"); err != nil {
		t.Fatalf("SftpWriteTextFile: %v", err)
	}
	stAfter, _ := os.Stat(cfgFile)
	if stAfter.Mode().Perm() != 0o600 {
		t.Fatalf("expected existing mode 0600 preserved, got %04o", stAfter.Mode().Perm())
	}
	txtJSON, err := SftpReadTextFile(connID, cfgFile, 0)
	if err != nil {
		t.Fatalf("SftpReadTextFile: %v", err)
	}
	var txt SftpTextFileContent
	_ = json.Unmarshal([]byte(txtJSON), &txt)
	if txt.Content != "server_name localhost;\n" || txt.ModeOctal != "0600" {
		t.Fatalf("unexpected text content: %+v", txt)
	}

	if _, err := SftpReadTextFile(connID, filepath.Join(rootDir, "bin.dat"), 0); err == nil || !strings.Contains(err.Error(), ErrSftpBinaryFile) {
		t.Fatalf("expected %s, got %v", ErrSftpBinaryFile, err)
	}
	if _, err := SftpReadTextFile(connID, renamedDir, 0); err == nil || !strings.Contains(err.Error(), ErrSftpIsDir) {
		t.Fatalf("expected %s, got %v", ErrSftpIsDir, err)
	}
	if _, err := SftpReadTextFile(connID, cfgFile, 5); err == nil || !strings.Contains(err.Error(), ErrSftpFileTooLarge) {
		t.Fatalf("expected %s, got %v", ErrSftpFileTooLarge, err)
	}
	if err := SftpWriteTextFile(connID, cfgFile, strings.Repeat("a", int(hardSftpTextMaxBytes)+1)); err == nil || !strings.Contains(err.Error(), ErrSftpFileTooLarge) {
		t.Fatalf("expected %s for oversize write, got %v", ErrSftpFileTooLarge, err)
	}

	// 5. Symlink-safe SftpDelete: deleting symlink (or dir containing symlink) must NOT delete externalDir!
	if err := os.WriteFile(filepath.Join(renamedDir, "inner.txt"), []byte("bye"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(externalDir, filepath.Join(renamedDir, "inner-link")); err != nil {
		t.Fatal(err)
	}
	if err := SftpDelete(connID, renamedDir, false); err == nil {
		t.Fatalf("expected error deleting non-empty dir without recursive=true")
	}
	if err := SftpDelete(connID, renamedDir, true); err != nil {
		t.Fatalf("SftpDelete recursive: %v", err)
	}
	if _, err := os.Stat(renamedDir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected %s deleted, stat err=%v", renamedDir, err)
	}
	if _, err := os.Stat(externalKeep); err != nil {
		t.Fatalf("symlink target was deleted! err=%v", err)
	}
	if err := SftpDelete(connID, filepath.Join(rootDir, "link-to-ext"), false); err != nil {
		t.Fatalf("SftpDelete symlink: %v", err)
	}
	if _, err := os.Stat(externalKeep); err != nil {
		t.Fatalf("direct symlink delete touched target! err=%v", err)
	}
	if err := SftpDelete(connID, "/", true); err == nil || !strings.Contains(err.Error(), ErrSftpInvalidPath) {
		t.Fatalf("expected %s for '/', got %v", ErrSftpInvalidPath, err)
	}
}

func TestSftpUploadDownloadZeroByteAndCancellation(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	rootDir := t.TempDir()
	localDir := t.TempDir()

	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{AllowNoAuth: true})
	connID, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect: %v", err)
	}
	t.Cleanup(func() { _ = SftpDisconnect(connID) })
	p2CB.waitSftpState(t, connID, StateConnected, 3*time.Second)

	// 1. Multi-chunk upload & download with SHA-256 verification.
	payload := make([]byte, 512*1024+123)
	if _, err := rand.Read(payload); err != nil {
		t.Fatal(err)
	}
	wantSum := sha256.Sum256(payload)
	localSrc := filepath.Join(localDir, "upload.bin")
	if err := os.WriteFile(localSrc, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	remoteDst := filepath.Join(rootDir, "uploaded.bin")
	upID, err := SftpUpload(connID, localSrc, remoteDst, "")
	if err != nil {
		t.Fatalf("SftpUpload: %v", err)
	}
	upDone := p2CB.waitTransferState(t, upID, SftpTransferStateCompleted, 10*time.Second)
	if upDone.BytesTransferred != int64(len(payload)) || upDone.TotalBytes != int64(len(payload)) {
		t.Fatalf("unexpected upload completion: %+v", upDone)
	}

	localDownload := filepath.Join(localDir, "sub", "downloaded.bin")
	dlID, err := SftpDownload(connID, remoteDst, localDownload, "")
	if err != nil {
		t.Fatalf("SftpDownload: %v", err)
	}
	dlDone := p2CB.waitTransferState(t, dlID, SftpTransferStateCompleted, 10*time.Second)
	if dlDone.BytesTransferred != int64(len(payload)) {
		t.Fatalf("unexpected download completion: %+v", dlDone)
	}
	gotBytes, err := os.ReadFile(localDownload)
	if err != nil {
		t.Fatal(err)
	}
	if sha256.Sum256(gotBytes) != wantSum {
		t.Fatalf("downloaded payload checksum mismatch")
	}

	// 2. 0-byte upload & download.
	emptyLocal := filepath.Join(localDir, "empty.txt")
	if err := os.WriteFile(emptyLocal, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	emptyRemote := filepath.Join(rootDir, "empty-remote.txt")
	emptyUpID, err := SftpUpload(connID, emptyLocal, emptyRemote, "xfer-empty-up")
	if err != nil {
		t.Fatalf("SftpUpload 0-byte: %v", err)
	}
	p2CB.waitTransferState(t, emptyUpID, SftpTransferStateCompleted, 5*time.Second)

	emptyDlPath := filepath.Join(localDir, "empty-dl.txt")
	emptyDlID, err := SftpDownload(connID, emptyRemote, emptyDlPath, "xfer-empty-dl")
	if err != nil {
		t.Fatalf("SftpDownload 0-byte: %v", err)
	}
	p2CB.waitTransferState(t, emptyDlID, SftpTransferStateCompleted, 5*time.Second)
	if st, err := os.Stat(emptyDlPath); err != nil || st.Size() != 0 {
		t.Fatalf("expected 0-byte downloaded file, stat=(%v, %v)", st, err)
	}

	// 3. Cancellation cleanup:
	//    a) Download cancel removes .part file & never creates target file.
	//    b) Upload cancel to NEW remote file removes partial remote file.
	//    c) Upload cancel to PRE-EXISTING remote file does NOT delete pre-existing file.
	bigPayload := bytes.Repeat([]byte("A"), 8*1024*1024)
	bigLocal := filepath.Join(localDir, "big.bin")
	if err := os.WriteFile(bigLocal, bigPayload, 0o644); err != nil {
		t.Fatal(err)
	}
	preExistingRemote := filepath.Join(rootDir, "preexisting.bin")
	if err := os.WriteFile(preExistingRemote, []byte("original-content"), 0o644); err != nil {
		t.Fatal(err)
	}
	cancelUpNew := filepath.Join(rootDir, "cancel-new.bin")
	upCancelID, err := SftpUpload(connID, bigLocal, cancelUpNew, "xfer-cancel-up-new")
	if err != nil {
		t.Fatalf("SftpUpload big: %v", err)
	}
	if err := SftpCancelTransfer(upCancelID); err != nil {
		t.Fatalf("SftpCancelTransfer up: %v", err)
	}
	p2CB.waitTransferState(t, upCancelID, SftpTransferStateCancelled, 5*time.Second)
	if _, err := os.Stat(cancelUpNew); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected newly created partial remote file removed on cancel, err=%v", err)
	}

	upCancelExistingID, err := SftpUpload(connID, bigLocal, preExistingRemote, "xfer-cancel-up-exist")
	if err != nil {
		t.Fatalf("SftpUpload preexisting: %v", err)
	}
	if err := SftpCancelTransfer(upCancelExistingID); err != nil {
		t.Fatalf("SftpCancelTransfer preexisting: %v", err)
	}
	p2CB.waitTransferState(t, upCancelExistingID, SftpTransferStateCancelled, 5*time.Second)
	if _, err := os.Stat(preExistingRemote); err != nil {
		t.Fatalf("non-destructive upload cancel deleted pre-existing file: %v", err)
	}

	// Download cancel.
	bigRemote := filepath.Join(rootDir, "big-remote.bin")
	if err := os.WriteFile(bigRemote, bigPayload, 0o644); err != nil {
		t.Fatal(err)
	}
	cancelDlPath := filepath.Join(localDir, "cancel-dl.bin")
	dlCancelID, err := SftpDownload(connID, bigRemote, cancelDlPath, "xfer-cancel-dl")
	if err != nil {
		t.Fatalf("SftpDownload big: %v", err)
	}
	if err := SftpCancelTransfer(dlCancelID); err != nil {
		t.Fatalf("SftpCancelTransfer dl: %v", err)
	}
	p2CB.waitTransferState(t, dlCancelID, SftpTransferStateCancelled, 5*time.Second)
	if _, err := os.Stat(cancelDlPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected cancelled download target absent, err=%v", err)
	}
	if _, err := os.Stat(cancelDlPath + "." + dlCancelID + ".part"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected cancelled .part file removed, err=%v", err)
	}

	if err := SftpCancelTransfer("non-existent-xfer"); err == nil || !strings.Contains(err.Error(), ErrSftpTransferNotFound) {
		t.Fatalf("expected %s, got %v", ErrSftpTransferNotFound, err)
	}
}

func TestSftpKeepaliveReconnectNetworkChangeAndShutdown(t *testing.T) {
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

	rootDir := t.TempDir()
	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{AllowNoAuth: true})

	connID, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":5,"autoReconnect":true}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect: %v", err)
	}
	p2CB.waitSftpState(t, connID, StateConnected, 3*time.Second)

	// Wait for keepalives to be observed.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if srv.KeepalivesSeen() >= 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if srv.KeepalivesSeen() < 2 {
		t.Fatalf("expected >=2 keepalive probes, got %d", srv.KeepalivesSeen())
	}

	// Drop active connections & trigger network change -> reconnecting -> connected.
	srv.DropActiveConnections()
	NotifyNetworkChanged("wlan0")
	p2CB.waitSftpState(t, connID, StateReconnecting, 3*time.Second)

	p2CB.waitFor(t, 5*time.Second, "sftp reconnected", func() bool {
		cnt := 0
		for _, st := range p2CB.sftpStates {
			if st.ConnID == connID && st.State == StateConnected {
				cnt++
			}
		}
		return cnt >= 2
	})

	// Verify SFTP directory listing still works after auto-reconnect.
	if _, err := SftpListDir(connID, "~"); err != nil {
		t.Fatalf("SftpListDir after reconnect: %v", err)
	}

	DisconnectAllSftp()
	p2CB.waitSftpState(t, connID, StateDisconnected, 3*time.Second)
}
