package tsmaxcore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"tsmaxcore/libtailscale"
)

const (
	defaultDebounceWindow   = 350 * time.Millisecond
	defaultHandoffBudget    = 20 * time.Second
	defaultFastProbeTimeout = 2 * time.Second
)

var defaultReconnectBackoffs = []time.Duration{
	1 * time.Second,
	2 * time.Second,
	4 * time.Second,
	5 * time.Second,
	5 * time.Second,
}

var (
	managerMu      sync.RWMutex
	defaultManager *sshManager
	phase2Callback Phase2EventCallback
	phase3Callback Phase3EventCallback
	rdpCallback    RdpEventCallback
)

// InitSSHManager initializes the global SSH manager with dataDir (for known_hosts.json),
// KeyStoreBridge (for SSH keys & profile secrets), and SSHEventCallback.
func InitSSHManager(dataDir string, keys KeyStoreBridge, cb SSHEventCallback) error {
	mgr, err := newSSHManager(dataDir, keys, cb)
	if err != nil {
		return err
	}
	managerMu.Lock()
	prev := defaultManager
	mgr.setPhase2Callback(phase2Callback)
	mgr.setPhase3Callback(phase3Callback)
	mgr.setRdpCallback(rdpCallback)
	hasPhase3CB := phase3Callback != nil
	defaultManager = mgr
	managerMu.Unlock()

	if hasPhase3CB {
		libtailscale.SetTaildropCallback(phase3ReceiveBridge{})
	}
	if prev != nil {
		prev.shutdown()
	}
	return nil
}

// ConnectSession starts an SSH session asynchronously. configJSON matches SSHConnectConfig.
// Returns sessionID immediately; connection progress arrives via OnSessionStateChanged.
func ConnectSession(configJSON string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.connectSession(configJSON)
}

func WriteSession(sessionID string, data []byte) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.writeSession(sessionID, data)
}

func ResizeSession(sessionID string, cols int32, rows int32) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.resizeSession(sessionID, cols, rows)
}

func CloseSession(sessionID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.closeSession(sessionID)
}

func GetSessionSnapshot(sessionID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.getSessionSnapshot(sessionID)
}

func NotifyNetworkChanged(ifname string) {
	mgr, err := getManager()
	if err != nil {
		return
	}
	mgr.notifyNetworkChanged(ifname)
}

func TrustHostKey(hostPort string, fingerprint string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.trustHostKey(hostPort, fingerprint)
}

func GenerateSSHKey(algorithm string, name string, passphrase string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.generateSSHKey(algorithm, name, passphrase)
}

func ImportSSHKey(privateKeyPEM string, passphrase string, name string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.importSSHKey(privateKeyPEM, passphrase, name)
}

func DeleteSSHKey(keyID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.deleteSSHKey(keyID)
}

func ListSSHKeys() (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.listSSHKeys()
}

// ExportSSHPrivateKey returns the stored private key PEM for keyID from KeyStoreBridge.
func ExportSSHPrivateKey(keyID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.exportSSHPrivateKey(keyID)
}

// CloseAllSSHSessions cleanly closes all active SSH terminal sessions.
func CloseAllSSHSessions() {
	mgr, err := getManager()
	if err != nil {
		return
	}
	mgr.closeAllSSHSessions()
}

func getManager() (*sshManager, error) {
	managerMu.RLock()
	mgr := defaultManager
	managerMu.RUnlock()
	if mgr == nil {
		return nil, fmt.Errorf("%s: SSHManager is not initialized", ErrNotInitialized)
	}
	return mgr, nil
}

type sshManager struct {
	knownHosts *knownHostStore
	keys       KeyStoreBridge
	cb         SSHEventCallback

	sessionsMu sync.RWMutex
	sessions   map[string]*sshSession

	phase2Mu sync.RWMutex
	phase2CB Phase2EventCallback

	phase3Mu sync.RWMutex
	phase3CB Phase3EventCallback

	sftpMu        sync.RWMutex
	sftpConns     map[string]*sftpConn
	sftpTransfers map[string]*sftpTransfer

	pfMu    sync.RWMutex
	pfRules map[string]*portForwardRule

	rdpMu       sync.RWMutex
	rdpCB       RdpEventCallback
	rdpSessions map[string]*rdpSession

	netMu       sync.Mutex
	netTimer    *time.Timer
	pendingIf   string
	lastIfname  string
	offline     bool
	netSeq      uint64
	netSignalCh chan struct{}
	shuttingDn  bool

	hooksMu                  sync.RWMutex
	dialFunc                 dialContextFunc
	tcpDialTimeout           time.Duration
	authHandshakeTimeout     time.Duration // 0 means mode-based default (120s/20s)
	keepaliveIntervalOverride time.Duration // 0 means use config
	keepaliveReqTimeout      time.Duration
	debounceWindow           time.Duration
	handoffBudget            time.Duration
	fastProbeTimeout         time.Duration
	reconnectBackoffs        []time.Duration
	taildropDirOverride      string
	taildropListTargetsFn    func() (string, error)
	taildropSendFn           func(peerID, localPath, fileName, transferID string, cb libtailscale.TaildropSendCallback) (string, error)
	taildropCancelFn         func(transferID string) error
}

func newSSHManager(dataDir string, keys KeyStoreBridge, cb SSHEventCallback) (*sshManager, error) {
	kh, err := newKnownHostStore(dataDir)
	if err != nil {
		return nil, err
	}
	return &sshManager{
		knownHosts:           kh,
		keys:                 keys,
		cb:                   cb,
		sessions:             make(map[string]*sshSession),
		sftpConns:            make(map[string]*sftpConn),
		sftpTransfers:        make(map[string]*sftpTransfer),
		pfRules:              make(map[string]*portForwardRule),
		rdpSessions:          make(map[string]*rdpSession),
		netSignalCh:          make(chan struct{}),
		dialFunc:             defaultDialContext,
		tcpDialTimeout:       defaultTCPDialTimeout,
		keepaliveReqTimeout:  defaultKeepaliveReqTimeout,
		debounceWindow:       defaultDebounceWindow,
		handoffBudget:        defaultHandoffBudget,
		fastProbeTimeout:     defaultFastProbeTimeout,
		reconnectBackoffs:    append([]time.Duration(nil), defaultReconnectBackoffs...),
	}, nil
}

func (m *sshManager) setPhase2Callback(cb Phase2EventCallback) {
	m.phase2Mu.Lock()
	m.phase2CB = cb
	m.phase2Mu.Unlock()
}

func (m *sshManager) getPhase2Callback() Phase2EventCallback {
	m.phase2Mu.RLock()
	cb := m.phase2CB
	m.phase2Mu.RUnlock()
	return cb
}

func (m *sshManager) setPhase3Callback(cb Phase3EventCallback) {
	m.phase3Mu.Lock()
	m.phase3CB = cb
	m.phase3Mu.Unlock()
}

func (m *sshManager) getPhase3Callback() Phase3EventCallback {
	m.phase3Mu.RLock()
	cb := m.phase3CB
	m.phase3Mu.RUnlock()
	return cb
}

func (m *sshManager) getDialFunc() dialContextFunc {
	m.hooksMu.RLock()
	fn := m.dialFunc
	m.hooksMu.RUnlock()
	if fn == nil {
		return defaultDialContext
	}
	return fn
}

func (m *sshManager) getTCPDialTimeout() time.Duration {
	m.hooksMu.RLock()
	d := m.tcpDialTimeout
	m.hooksMu.RUnlock()
	if d <= 0 {
		return defaultTCPDialTimeout
	}
	return d
}

func (m *sshManager) getAuthHandshakeTimeout(authMode string) time.Duration {
	m.hooksMu.RLock()
	d := m.authHandshakeTimeout
	m.hooksMu.RUnlock()
	if d > 0 {
		return d
	}
	return authHandshakeTimeoutForMode(authMode)
}

func (m *sshManager) getKeepaliveInterval(cfgSec int32) time.Duration {
	m.hooksMu.RLock()
	ov := m.keepaliveIntervalOverride
	m.hooksMu.RUnlock()
	if ov > 0 && cfgSec > 0 {
		return ov
	}
	return normalizeKeepaliveInterval(cfgSec)
}

func (m *sshManager) getKeepaliveReqTimeout() time.Duration {
	m.hooksMu.RLock()
	d := m.keepaliveReqTimeout
	m.hooksMu.RUnlock()
	if d <= 0 {
		return defaultKeepaliveReqTimeout
	}
	return d
}

func (m *sshManager) getDebounceWindow() time.Duration {
	m.hooksMu.RLock()
	d := m.debounceWindow
	m.hooksMu.RUnlock()
	if d <= 0 {
		return defaultDebounceWindow
	}
	return d
}

func (m *sshManager) getHandoffBudget() time.Duration {
	m.hooksMu.RLock()
	d := m.handoffBudget
	m.hooksMu.RUnlock()
	if d <= 0 {
		return defaultHandoffBudget
	}
	return d
}

func (m *sshManager) getFastProbeTimeout() time.Duration {
	m.hooksMu.RLock()
	d := m.fastProbeTimeout
	m.hooksMu.RUnlock()
	if d <= 0 {
		return defaultFastProbeTimeout
	}
	return d
}

func (m *sshManager) getReconnectBackoffs() []time.Duration {
	m.hooksMu.RLock()
	b := append([]time.Duration(nil), m.reconnectBackoffs...)
	m.hooksMu.RUnlock()
	if len(b) == 0 {
		return append([]time.Duration(nil), defaultReconnectBackoffs...)
	}
	return b
}

func (m *sshManager) closeAllSSHSessions() {
	m.sessionsMu.RLock()
	list := make([]*sshSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		list = append(list, s)
	}
	m.sessionsMu.RUnlock()

	for _, s := range list {
		_ = s.close()
	}
}

func (m *sshManager) shutdown() {
	m.netMu.Lock()
	m.shuttingDn = true
	if m.netTimer != nil {
		m.netTimer.Stop()
		m.netTimer = nil
	}
	m.netMu.Unlock()

	m.closeAllSSHSessions()

	m.disconnectAllSftp()
	_ = m.stopAllPortForwards()
	_ = m.rdpDisconnectAll()
}

func parseConnectConfig(configJSON string) (SSHConnectConfig, error) {
	var raw sshConnectConfigRaw
	if err := json.Unmarshal([]byte(configJSON), &raw); err != nil {
		return SSHConnectConfig{}, fmt.Errorf("%s: invalid config JSON: %w", ErrInvalidConfig, err)
	}

	host := normalizeHost(raw.Host)
	username := strings.TrimSpace(raw.Username)
	authMode := strings.TrimSpace(raw.AuthMode)
	if host == "" {
		return SSHConnectConfig{}, fmt.Errorf("%s: host is required", ErrInvalidConfig)
	}
	if username == "" {
		return SSHConnectConfig{}, fmt.Errorf("%s: username is required", ErrInvalidConfig)
	}
	switch authMode {
	case AuthModeTailscale, AuthModePassword, AuthModeKey, AuthModeAuto:
	default:
		return SSHConnectConfig{}, fmt.Errorf("%s: invalid authMode %q", ErrInvalidConfig, raw.AuthMode)
	}

	port := raw.Port
	if port <= 0 {
		port = 22
	}
	cols := raw.Cols
	if cols <= 0 {
		cols = 80
	}
	rows := raw.Rows
	if rows <= 0 {
		rows = 24
	}
	acceptUnknown := true
	if raw.AcceptUnknownHost != nil {
		acceptUnknown = *raw.AcceptUnknownHost
	}
	autoReconnect := true
	if raw.AutoReconnect != nil {
		autoReconnect = *raw.AutoReconnect
	}
	keepaliveSec := int32(defaultKeepaliveIntervalSec)
	if raw.KeepaliveIntervalSec != nil {
		keepaliveSec = *raw.KeepaliveIntervalSec
		if keepaliveSec <= 0 {
			keepaliveSec = 0
		} else if keepaliveSec < minKeepaliveIntervalSec {
			keepaliveSec = minKeepaliveIntervalSec
		}
	}

	sessionID := strings.TrimSpace(raw.SessionID)
	if sessionID == "" {
		var err error
		sessionID, err = generateRandomID("ssh-", 8)
		if err != nil {
			return SSHConnectConfig{}, err
		}
	}

	return SSHConnectConfig{
		SessionID:            sessionID,
		ProfileID:            strings.TrimSpace(raw.ProfileID),
		Host:                 host,
		Port:                 port,
		Username:             username,
		AuthMode:             authMode,
		Password:             raw.Password,
		KeyID:                strings.TrimSpace(raw.KeyID),
		KeyPassphrase:        raw.KeyPassphrase,
		AcceptUnknownHost:    acceptUnknown,
		KeepaliveIntervalSec: keepaliveSec,
		AutoReconnect:        autoReconnect,
		Cols:                 cols,
		Rows:                 rows,
	}, nil
}

func (m *sshManager) connectSession(configJSON string) (string, error) {
	cfg, err := parseConnectConfig(configJSON)
	if err != nil {
		return "", err
	}

	ctx, cancel := context.WithCancel(context.Background())
	sess := &sshSession{
		mgr:  m,
		id:   cfg.SessionID,
		cfg:  cfg,
		cols: cfg.Cols,
		rows: cfg.Rows,
		ctx:  ctx,
		cancel: cancel,
		state: StateConnecting,
	}

	m.sessionsMu.Lock()
	if existing, exists := m.sessions[cfg.SessionID]; exists {
		existing.mu.Lock()
		stillOpen := !existing.closed && existing.state != StateDisconnected && existing.state != StateError
		existing.mu.Unlock()
		if stillOpen {
			m.sessionsMu.Unlock()
			cancel()
			return "", fmt.Errorf("%s: session %q already active", ErrSessionExists, cfg.SessionID)
		}
	}
	m.sessions[cfg.SessionID] = sess
	m.sessionsMu.Unlock()

	go sess.connectInitial()
	return cfg.SessionID, nil
}

func (m *sshManager) getSession(sessionID string) (*sshSession, error) {
	m.sessionsMu.RLock()
	s := m.sessions[sessionID]
	m.sessionsMu.RUnlock()
	if s == nil {
		return nil, fmt.Errorf("%s: session %q not found", ErrSessionNotFound, sessionID)
	}
	return s, nil
}

func (m *sshManager) writeSession(sessionID string, data []byte) error {
	s, err := m.getSession(sessionID)
	if err != nil {
		return err
	}
	return s.write(data)
}

func (m *sshManager) resizeSession(sessionID string, cols int32, rows int32) error {
	if cols <= 0 || rows <= 0 {
		return fmt.Errorf("%s: invalid terminal dimensions %dx%d", ErrInvalidConfig, cols, rows)
	}
	s, err := m.getSession(sessionID)
	if err != nil {
		return err
	}
	return s.resize(cols, rows)
}

func (m *sshManager) closeSession(sessionID string) error {
	s, err := m.getSession(sessionID)
	if err != nil {
		return err
	}
	return s.close()
}

func (m *sshManager) getSessionSnapshot(sessionID string) (string, error) {
	s, err := m.getSession(sessionID)
	if err != nil {
		return "", err
	}
	info := s.snapshot()
	b, err := json.Marshal(info)
	if err != nil {
		return "", fmt.Errorf("marshal session snapshot: %w", err)
	}
	return string(b), nil
}

func (m *sshManager) trustHostKey(hostPort string, fingerprint string) error {
	return m.knownHosts.trustHostKey(hostPort, fingerprint)
}

func (m *sshManager) notifyNetworkChanged(ifname string) {
	m.netMu.Lock()
	if m.shuttingDn {
		m.netMu.Unlock()
		return
	}
	m.pendingIf = ifname
	if m.netTimer != nil {
		m.netTimer.Stop()
	}
	delay := m.getDebounceWindow()
	m.netTimer = time.AfterFunc(delay, m.onNetworkChangedDebounced)
	m.netMu.Unlock()
}

func (m *sshManager) onNetworkChangedDebounced() {
	m.netMu.Lock()
	if m.shuttingDn {
		m.netMu.Unlock()
		return
	}
	ifname := m.pendingIf
	m.lastIfname = ifname
	m.offline = (ifname == "")
	m.netSeq++
	close(m.netSignalCh)
	m.netSignalCh = make(chan struct{})
	m.netMu.Unlock()

	m.sessionsMu.RLock()
	sessions := make([]*sshSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		sessions = append(sessions, s)
	}
	m.sessionsMu.RUnlock()

	for _, s := range sessions {
		s.onNetworkChanged(ifname)
	}

	m.sftpMu.RLock()
	sftpList := make([]*sftpConn, 0, len(m.sftpConns))
	for _, c := range m.sftpConns {
		sftpList = append(sftpList, c)
	}
	m.sftpMu.RUnlock()
	for _, c := range sftpList {
		c.onNetworkChanged(ifname)
	}

	m.pfMu.RLock()
	pfList := make([]*portForwardRule, 0, len(m.pfRules))
	for _, r := range m.pfRules {
		pfList = append(pfList, r)
	}
	m.pfMu.RUnlock()
	for _, r := range pfList {
		r.onNetworkChanged(ifname)
	}
}

func (m *sshManager) isOffline() bool {
	m.netMu.Lock()
	off := m.offline
	m.netMu.Unlock()
	return off
}

func (m *sshManager) netChangeSignal() (uint64, bool, <-chan struct{}) {
	m.netMu.Lock()
	seq := m.netSeq
	off := m.offline
	ch := m.netSignalCh
	m.netMu.Unlock()
	return seq, off, ch
}

type sshSession struct {
	mgr    *sshManager
	id     string
	cfg    SSHConnectConfig
	ctx    context.Context
	cancel context.CancelFunc

	writeMu     sync.Mutex
	resizeMu    sync.Mutex
	emitMu      sync.Mutex
	reconnectMu sync.Mutex

	mu                     sync.Mutex
	cols                   int32
	rows                   int32
	state                  string
	detail                 string
	checkAuthURL           string
	lastHostKeyFingerprint string
	missedKeepalives       int32
	closed                 bool
	reconnecting           bool
	probing                bool
	hadCheckPrompt         bool

	connGen     uint64
	connHandled bool
	connCancel  context.CancelFunc
	rawConn     net.Conn
	client      *ssh.Client
	sshSess     *ssh.Session
	stdin       io.WriteCloser
}

func (s *sshSession) hostPort() string {
	return net.JoinHostPort(normalizeHost(s.cfg.Host), fmt.Sprintf("%d", s.cfg.Port))
}

func (s *sshSession) snapshot() SSHSessionInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	return SSHSessionInfo{
		SessionID:              s.id,
		Host:                   s.cfg.Host,
		Port:                   s.cfg.Port,
		Username:               s.cfg.Username,
		AuthMode:               s.cfg.AuthMode,
		State:                  s.state,
		Detail:                 s.detail,
		CheckAuthURL:           s.checkAuthURL,
		LastHostKeyFingerprint: s.lastHostKeyFingerprint,
		MissedKeepalives:       s.missedKeepalives,
	}
}

func (s *sshSession) setState(state string, detail string, checkURL string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.state = state
	s.detail = detail
	if state == StateAwaitingCheck {
		s.checkAuthURL = checkURL
	} else if state == StateConnected {
		s.checkAuthURL = ""
	}
	cb := s.mgr.cb
	s.mu.Unlock()

	if cb != nil {
		cb.OnSessionStateChanged(s.id, state, detail)
	}
}

func (s *sshSession) emitAuthPrompt(banner string, checkURL string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.hadCheckPrompt = true
	s.state = StateAwaitingCheck
	s.detail = checkURL
	s.checkAuthURL = checkURL
	cb := s.mgr.cb
	s.mu.Unlock()

	if cb != nil {
		cb.OnAuthPrompt(s.id, banner, checkURL)
		cb.OnSessionStateChanged(s.id, StateAwaitingCheck, checkURL)
	}
}

func (s *sshSession) connectInitial() {
	s.setState(StateConnecting, s.hostPort(), "")
	err := s.establishSSH()
	if err == nil {
		return
	}

	s.mu.Lock()
	closed := s.closed
	hadCheck := s.hadCheckPrompt
	s.mu.Unlock()
	if closed {
		return
	}
	if hadCheck {
		s.setState(StateDisconnected, err.Error(), "")
		return
	}
	s.setState(StateError, err.Error(), "")
}

func (s *sshSession) establishSSH() error {
	if s.ctx.Err() != nil {
		return s.ctx.Err()
	}

	s.mu.Lock()
	s.hadCheckPrompt = false
	s.mu.Unlock()

	hostPort := s.hostPort()
	rawConn, client, err := s.mgr.dialAndHandshake(
		s.ctx,
		s.cfg,
		hostPort,
		func(fp string) {
			s.mu.Lock()
			s.lastHostKeyFingerprint = fp
			s.mu.Unlock()
		},
		func(banner, checkURL string) {
			s.emitAuthPrompt(banner, checkURL)
		},
		nil,
	)
	if err != nil {
		return err
	}

	// Register rawConn/client immediately so CloseSession can abort even if
	// NewSession/RequestPty/Shell stalls on a peer after authentication.
	s.mu.Lock()
	if s.closed || s.ctx.Err() != nil {
		s.mu.Unlock()
		_ = client.Close()
		_ = rawConn.Close()
		return context.Canceled
	}
	if s.connCancel != nil {
		s.connCancel()
	}
	connCtx, connCancel := context.WithCancel(s.ctx)
	s.connGen++
	gen := s.connGen
	s.connHandled = false
	s.connCancel = connCancel
	s.rawConn = rawConn
	s.client = client
	s.mu.Unlock()

	if err := rawConn.SetDeadline(time.Now().Add(defaultChannelOpenTimeout)); err != nil {
		s.closeTransport(gen)
		return fmt.Errorf("set channel-open deadline: %w", err)
	}

	sshSess, err := client.NewSession()
	if err != nil {
		s.closeTransport(gen)
		return fmt.Errorf("open ssh session: %w", err)
	}

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	s.mu.Lock()
	cols := s.cols
	rows := s.rows
	s.mu.Unlock()
	if err := sshSess.RequestPty("xterm-256color", int(rows), int(cols), modes); err != nil {
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("request pty: %w", err)
	}

	stdin, err := sshSess.StdinPipe()
	if err != nil {
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("stdin pipe: %w", err)
	}
	stdout, err := sshSess.StdoutPipe()
	if err != nil {
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("stdout pipe: %w", err)
	}
	stderr, err := sshSess.StderrPipe()
	if err != nil {
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("stderr pipe: %w", err)
	}

	if err := sshSess.Shell(); err != nil {
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("start shell: %w", err)
	}

	if err := rawConn.SetDeadline(time.Time{}); err != nil {
		_ = stdin.Close()
		_ = sshSess.Close()
		s.closeTransport(gen)
		return fmt.Errorf("clear channel-open deadline: %w", err)
	}

	s.resizeMu.Lock()
	s.emitMu.Lock()
	s.mu.Lock()
	if s.closed || s.ctx.Err() != nil {
		s.mu.Unlock()
		s.emitMu.Unlock()
		s.resizeMu.Unlock()
		_ = stdin.Close()
		_ = sshSess.Close()
		s.closeTransport(gen)
		return context.Canceled
	}
	s.sshSess = sshSess
	s.stdin = stdin
	s.missedKeepalives = 0
	s.hadCheckPrompt = false
	s.checkAuthURL = ""
	s.state = StateConnected
	s.detail = ""
	latestCols := s.cols
	latestRows := s.rows
	cb := s.mgr.cb
	s.mu.Unlock()

	if latestCols != cols || latestRows != rows {
		_ = sshSess.WindowChange(int(latestRows), int(latestCols))
	}
	if cb != nil {
		cb.OnSessionStateChanged(s.id, StateConnected, "")
	}
	s.emitMu.Unlock()
	s.resizeMu.Unlock()

	var ioWG sync.WaitGroup
	ioWG.Add(2)
	go s.streamOutput(&ioWG, stdout)
	go s.streamOutput(&ioWG, stderr)

	kaInterval := s.mgr.getKeepaliveInterval(s.cfg.KeepaliveIntervalSec)
	if kaInterval > 0 {
		go s.mgr.runKeepAliveLoop(connCtx, s, client, gen, kaInterval)
	}

	go s.waitForSessionEnd(gen, sshSess, &ioWG)
	return nil
}

func (s *sshSession) streamOutput(wg *sync.WaitGroup, r io.Reader) {
	defer wg.Done()
	buf := make([]byte, 8192)
	for {
		n, err := r.Read(buf)
		if n > 0 && s.mgr.cb != nil {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			s.mgr.cb.OnSessionOutput(s.id, chunk)
		}
		if err != nil {
			return
		}
	}
}

func (s *sshSession) waitForSessionEnd(gen uint64, sshSess *ssh.Session, ioWG *sync.WaitGroup) {
	waitErr := sshSess.Wait()
	ioWG.Wait()

	s.mu.Lock()
	if s.closed || s.connGen != gen || s.connHandled {
		s.mu.Unlock()
		return
	}
	s.connHandled = true
	autoReconnect := s.cfg.AutoReconnect
	s.mu.Unlock()

	s.closeTransport(gen)

	if waitErr == nil {
		s.setState(StateDisconnected, "shell_exit", "")
		return
	}
	if !autoReconnect {
		s.setState(StateDisconnected, waitErr.Error(), "")
		return
	}

	offline := s.mgr.isOffline()
	s.startReconnect(offline, waitErr.Error())
}

func (s *sshSession) closeTransport(gen uint64) {
	s.mu.Lock()
	if gen != 0 && s.connGen != gen {
		s.mu.Unlock()
		return
	}
	cancel := s.connCancel
	s.connCancel = nil
	stdin := s.stdin
	s.stdin = nil
	sshSess := s.sshSess
	s.sshSess = nil
	client := s.client
	s.client = nil
	rawConn := s.rawConn
	s.rawConn = nil
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if sshSess != nil {
		_ = sshSess.Close()
	}
	if client != nil {
		_ = client.Close()
	}
	if rawConn != nil {
		_ = rawConn.Close()
	}
	if stdin != nil {
		s.writeMu.Lock()
		_ = stdin.Close()
		s.writeMu.Unlock()
	}
}

func (s *sshSession) resetMissedKeepalives(gen uint64) {
	s.mu.Lock()
	if s.connGen == gen {
		s.missedKeepalives = 0
	}
	s.mu.Unlock()
}

func (s *sshSession) incMissedKeepalives(gen uint64) int32 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.connGen != gen {
		return 0
	}
	s.missedKeepalives++
	return s.missedKeepalives
}

func (s *sshSession) handleKeepaliveTimeout(gen uint64) {
	s.mu.Lock()
	if s.closed || s.connGen != gen || s.connHandled {
		s.mu.Unlock()
		return
	}
	s.connHandled = true
	autoReconnect := s.cfg.AutoReconnect
	s.mu.Unlock()

	s.closeTransport(gen)

	if !autoReconnect {
		s.setState(StateDisconnected, "keepalive_timeout", "")
		return
	}
	s.startReconnect(s.mgr.isOffline(), "keepalive_timeout")
}

func (s *sshSession) onNetworkChanged(ifname string) {
	s.mu.Lock()
	if s.closed || s.state != StateConnected || s.reconnecting || s.probing {
		s.mu.Unlock()
		return
	}
	s.probing = true
	gen := s.connGen
	client := s.client
	s.mu.Unlock()

	go func() {
		defer func() {
			s.mu.Lock()
			s.probing = false
			s.mu.Unlock()
		}()

		var inflight <-chan error
		probeErr := sendKeepAliveProbe(s.ctx, client, s.mgr.getFastProbeTimeout(), &inflight)
		if probeErr == nil {
			return
		}

		s.mu.Lock()
		if s.closed || s.connGen != gen || s.connHandled {
			s.mu.Unlock()
			return
		}
		s.connHandled = true
		autoReconnect := s.cfg.AutoReconnect
		s.mu.Unlock()

		s.closeTransport(gen)

		if !autoReconnect {
			s.setState(StateDisconnected, "network_changed", "")
			return
		}
		s.startReconnect(ifname == "", "network_changed")
	}()
}

func (s *sshSession) startReconnect(waitForNetwork bool, reason string) {
	s.mu.Lock()
	if s.closed || s.reconnecting || s.state == StateAwaitingCheck {
		s.mu.Unlock()
		return
	}
	s.reconnecting = true
	s.mu.Unlock()

	go s.reconnectLoop(waitForNetwork, reason)
}

func isPermanentAuthOrHostError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, ErrHostKeyMismatch) ||
		strings.Contains(msg, ErrHostKeyUnknown) ||
		strings.Contains(msg, ErrKeyNotFound) ||
		strings.Contains(msg, ErrKeyWrongPassphrase) ||
		strings.Contains(msg, ErrKeyPassphraseRequired) ||
		strings.Contains(msg, ErrPasswordRequired) ||
		strings.Contains(msg, ErrInvalidConfig)
}

func (s *sshSession) reconnectLoop(initialOffline bool, reason string) {
	s.reconnectMu.Lock()
	defer s.reconnectMu.Unlock()
	defer func() {
		s.mu.Lock()
		s.reconnecting = false
		s.mu.Unlock()
	}()

	detail := reason
	if initialOffline || s.mgr.isOffline() {
		detail = "waiting_for_network"
	}
	s.setState(StateReconnecting, detail, "")

	backoffs := s.mgr.getReconnectBackoffs()
	budget := s.mgr.getHandoffBudget()
	var deadline time.Time
	attempt := 0

	for {
		if s.ctx.Err() != nil {
			return
		}

		_, offline, netCh := s.mgr.netChangeSignal()
		if offline {
			s.setState(StateReconnecting, "waiting_for_network", "")
			select {
			case <-s.ctx.Done():
				return
			case <-netCh:
				// Reset handoff budget once validated network returns.
				deadline = time.Time{}
				attempt = 0
				continue
			}
		}

		if deadline.IsZero() {
			deadline = time.Now().Add(budget)
		}

		s.setState(StateReconnecting, "reconnecting", "")
		err := s.establishSSH()
		if err == nil {
			return
		}

		s.mu.Lock()
		closed := s.closed
		hadCheck := s.hadCheckPrompt
		s.mu.Unlock()
		if closed || errors.Is(err, context.Canceled) {
			return
		}
		if hadCheck {
			// Pause auto-retry when check-mode auth prompt is triggered.
			s.setState(StateDisconnected, err.Error(), "")
			return
		}
		if isPermanentAuthOrHostError(err) {
			s.setState(StateError, err.Error(), "")
			return
		}

		_, offlineNow, netCh := s.mgr.netChangeSignal()
		if offlineNow {
			continue
		}

		remaining := time.Until(deadline)
		if remaining <= 0 {
			s.setState(StateDisconnected, "reconnect_timeout", "")
			return
		}

		idx := attempt
		if idx >= len(backoffs) {
			idx = len(backoffs) - 1
		}
		waitDur := backoffs[idx]
		if waitDur > remaining {
			waitDur = remaining
		}
		attempt++

		timer := time.NewTimer(waitDur)
		select {
		case <-s.ctx.Done():
			timer.Stop()
			return
		case <-netCh:
			// Network changed/re-validated: wake immediately and retry.
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (s *sshSession) write(data []byte) error {
	s.mu.Lock()
	closed := s.closed
	state := s.state
	stdin := s.stdin
	s.mu.Unlock()

	if closed || state != StateConnected || stdin == nil {
		return fmt.Errorf("%s: session %q is not connected (state=%s)", ErrSessionNotConnected, s.id, state)
	}

	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if len(data) == 0 {
		return nil
	}
	_, err := stdin.Write(data)
	return err
}

func (s *sshSession) resize(cols int32, rows int32) error {
	s.resizeMu.Lock()
	defer s.resizeMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return fmt.Errorf("%s: session %q is closed", ErrSessionNotConnected, s.id)
	}
	s.cols = cols
	s.rows = rows
	sshSess := s.sshSess
	s.mu.Unlock()

	if sshSess == nil {
		return nil
	}
	return sshSess.WindowChange(int(rows), int(cols))
}

func (s *sshSession) close() error {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	s.connHandled = true
	s.state = StateDisconnected
	s.detail = "closed"
	cb := s.mgr.cb
	gen := s.connGen
	s.mu.Unlock()

	s.cancel()
	s.closeTransport(gen)

	if cb != nil {
		cb.OnSessionStateChanged(s.id, StateDisconnected, "closed")
	}
	return nil
}
