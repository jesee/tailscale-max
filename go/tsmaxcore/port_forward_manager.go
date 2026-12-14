package tsmaxcore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	pfStatusMinInterval       = 200 * time.Millisecond
	pfStatusMinBytes    int64 = 64 * 1024
	pfCopyBufSize             = 32 * 1024
)

// Exported Port Forwarding API functions (gobind-compatible signatures).

func StartPortForward(configJSON string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.startPortForward(configJSON)
}

func StopPortForward(ruleID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.stopPortForward(ruleID)
}

func ListActivePortForwards() (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.listActivePortForwards()
}

func GetPortForwardStatus(ruleID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.getPortForwardStatus(ruleID)
}

// Config parsing & validation.

func parsePortForwardConfig(configJSON string) (PortForwardRuleConfig, error) {
	var raw portForwardConfigRaw
	if err := json.Unmarshal([]byte(configJSON), &raw); err != nil {
		return PortForwardRuleConfig{}, fmt.Errorf("%s: invalid port forward config JSON: %w", ErrInvalidConfig, err)
	}

	direction := strings.TrimSpace(raw.Direction)
	if direction != PortForwardDirLocal && direction != PortForwardDirRemote {
		return PortForwardRuleConfig{}, fmt.Errorf("%s: invalid direction %q (expected local or remote)", ErrInvalidConfig, raw.Direction)
	}

	sshHost := normalizeHost(raw.SSHHost)
	sshUsername := strings.TrimSpace(raw.SSHUsername)
	authMode := strings.TrimSpace(raw.AuthMode)
	if sshHost == "" {
		return PortForwardRuleConfig{}, fmt.Errorf("%s: sshHost is required", ErrInvalidConfig)
	}
	if sshUsername == "" {
		return PortForwardRuleConfig{}, fmt.Errorf("%s: sshUsername is required", ErrInvalidConfig)
	}
	switch authMode {
	case AuthModeTailscale, AuthModePassword, AuthModeKey, AuthModeAuto:
	default:
		return PortForwardRuleConfig{}, fmt.Errorf("%s: invalid authMode %q", ErrInvalidConfig, raw.AuthMode)
	}

	sshPort := raw.SSHPort
	if sshPort <= 0 {
		sshPort = 22
	}

	localHost := strings.TrimSpace(raw.LocalHost)
	if localHost == "" {
		localHost = "127.0.0.1"
	}

	var localPort int32
	if raw.LocalPort != nil {
		localPort = *raw.LocalPort
	}
	var remotePort int32
	if raw.RemotePort != nil {
		remotePort = *raw.RemotePort
	}
	remoteHost := strings.TrimSpace(raw.RemoteHost)

	if direction == PortForwardDirLocal {
		if localPort < 0 || localPort > 65535 {
			return PortForwardRuleConfig{}, fmt.Errorf("%s: localPort %d out of range [0..65535]", ErrInvalidConfig, localPort)
		}
		if remoteHost == "" {
			return PortForwardRuleConfig{}, fmt.Errorf("%s: remoteHost is required for local forward", ErrInvalidConfig)
		}
		if remotePort < 1 || remotePort > 65535 {
			return PortForwardRuleConfig{}, fmt.Errorf("%s: remotePort %d out of range [1..65535]", ErrInvalidConfig, remotePort)
		}
	} else {
		if localPort < 1 || localPort > 65535 {
			return PortForwardRuleConfig{}, fmt.Errorf("%s: localPort %d out of range [1..65535] for remote forward", ErrInvalidConfig, localPort)
		}
		if remoteHost == "" {
			remoteHost = "127.0.0.1"
		}
		if remotePort < 0 || remotePort > 65535 {
			return PortForwardRuleConfig{}, fmt.Errorf("%s: remotePort %d out of range [0..65535]", ErrInvalidConfig, remotePort)
		}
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

	ruleID := strings.TrimSpace(raw.ID)
	if ruleID == "" {
		var err error
		ruleID, err = generateRandomID("pf-", 8)
		if err != nil {
			return PortForwardRuleConfig{}, err
		}
	}

	return PortForwardRuleConfig{
		ID:                   ruleID,
		Name:                 strings.TrimSpace(raw.Name),
		Direction:            direction,
		SSHHost:              sshHost,
		SSHPort:              sshPort,
		SSHUsername:          sshUsername,
		AuthMode:             authMode,
		ProfileID:            strings.TrimSpace(raw.ProfileID),
		Password:             raw.Password,
		KeyID:                strings.TrimSpace(raw.KeyID),
		KeyPassphrase:        raw.KeyPassphrase,
		AcceptUnknownHost:    acceptUnknown,
		KeepaliveIntervalSec: keepaliveSec,
		AutoReconnect:        autoReconnect,
		LocalHost:            localHost,
		LocalPort:            localPort,
		RemoteHost:           remoteHost,
		RemotePort:           remotePort,
	}, nil
}

func isAddrInUseError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, syscall.EADDRINUSE) {
		return true
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "address already in use") || strings.Contains(lower, "only one usage of each socket address")
}

func isPermanentPortForwardError(err error) bool {
	if err == nil {
		return false
	}
	if isPermanentAuthOrHostError(err) {
		return true
	}
	return strings.Contains(err.Error(), ErrPortInUse)
}

// Manager methods.

func (m *sshManager) startPortForward(configJSON string) (string, error) {
	cfg, err := parsePortForwardConfig(configJSON)
	if err != nil {
		return "", err
	}

	ctx, cancel := context.WithCancel(context.Background())
	rule := &portForwardRule{
		mgr:         m,
		id:          cfg.ID,
		cfg:         cfg,
		ctx:         ctx,
		cancel:      cancel,
		state:       PfStateStarting,
		activeConns: make(map[net.Conn]struct{}),
	}

	m.pfMu.Lock()
	if existing, exists := m.pfRules[cfg.ID]; exists {
		existing.mu.Lock()
		nonTerminal := !existing.closed && existing.state != PfStateStopped && existing.state != PfStateError
		existing.mu.Unlock()
		if nonTerminal {
			m.pfMu.Unlock()
			cancel()
			return "", fmt.Errorf("%s: port forward rule %q already active", ErrPortForwardExists, cfg.ID)
		}
	}
	m.pfRules[cfg.ID] = rule
	m.pfMu.Unlock()

	go rule.startInitial()
	return cfg.ID, nil
}

func (m *sshManager) getPortForwardRule(ruleID string) (*portForwardRule, error) {
	m.pfMu.RLock()
	r := m.pfRules[ruleID]
	m.pfMu.RUnlock()
	if r == nil {
		return nil, fmt.Errorf("%s: port forward rule %q not found", ErrPortForwardNotFound, ruleID)
	}
	return r, nil
}

func (m *sshManager) stopPortForward(ruleID string) error {
	r, err := m.getPortForwardRule(ruleID)
	if err != nil {
		return err
	}
	return r.stop()
}

func (m *sshManager) stopAllPortForwards() error {
	m.pfMu.RLock()
	list := make([]*portForwardRule, 0, len(m.pfRules))
	for _, r := range m.pfRules {
		list = append(list, r)
	}
	m.pfMu.RUnlock()

	for _, r := range list {
		_ = r.stop()
	}
	return nil
}

func (m *sshManager) listActivePortForwards() (string, error) {
	m.pfMu.RLock()
	list := make([]*portForwardRule, 0, len(m.pfRules))
	for _, r := range m.pfRules {
		list = append(list, r)
	}
	m.pfMu.RUnlock()

	statuses := make([]PortForwardStatus, 0, len(list))
	for _, r := range list {
		st := r.snapshot()
		if st.State == PfStateStopped || st.State == PfStateError {
			continue
		}
		statuses = append(statuses, st)
	}
	sort.Slice(statuses, func(i, j int) bool {
		return statuses[i].RuleID < statuses[j].RuleID
	})

	b, err := json.Marshal(statuses)
	if err != nil {
		return "", fmt.Errorf("marshal active port forwards: %w", err)
	}
	return string(b), nil
}

func (m *sshManager) getPortForwardStatus(ruleID string) (string, error) {
	r, err := m.getPortForwardRule(ruleID)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(r.snapshot())
	if err != nil {
		return "", fmt.Errorf("marshal port forward status: %w", err)
	}
	return string(b), nil
}

type closeWriter interface {
	CloseWrite() error
}

type portForwardRule struct {
	mgr    *sshManager
	id     string
	cfg    PortForwardRuleConfig
	ctx    context.Context
	cancel context.CancelFunc

	emitMu      sync.Mutex
	reconnectMu sync.Mutex

	mu                     sync.Mutex
	state                  string
	detail                 string
	boundLocalPort         int32
	boundRemotePort        int32
	checkAuthURL           string
	lastHostKeyFingerprint string
	missedKeepalives       int32
	closed                 bool
	reconnecting           bool
	probing                bool
	hadCheckPrompt         bool
	lastStatusEmitTime     time.Time
	lastStatusEmitBytes    int64

	connGen     uint64
	connHandled bool
	connCancel  context.CancelFunc
	rawConn     net.Conn
	sshClient   *ssh.Client
	ln          net.Listener
	activeConns map[net.Conn]struct{}

	activeConnsCount atomic.Int32
	totalConnsCount  atomic.Int64
	bytesTx          atomic.Int64
	bytesRx          atomic.Int64
}

func (r *portForwardRule) sshHostPort() string {
	return net.JoinHostPort(normalizeHost(r.cfg.SSHHost), fmt.Sprintf("%d", r.cfg.SSHPort))
}

func (r *portForwardRule) snapshotLocked() PortForwardStatus {
	activeConns := r.activeConnsCount.Load()
	if r.closed || r.state != PfStateActive || activeConns < 0 {
		activeConns = 0
	}
	return PortForwardStatus{
		RuleID:                 r.id,
		Direction:              r.cfg.Direction,
		State:                  r.state,
		Detail:                 r.detail,
		BoundLocalPort:         r.boundLocalPort,
		BoundRemotePort:        r.boundRemotePort,
		ActiveConnections:      activeConns,
		TotalConnections:       r.totalConnsCount.Load(),
		BytesTx:                r.bytesTx.Load(),
		BytesRx:                r.bytesRx.Load(),
		CheckAuthURL:           r.checkAuthURL,
		LastHostKeyFingerprint: r.lastHostKeyFingerprint,
	}
}

func (r *portForwardRule) snapshot() PortForwardStatus {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.snapshotLocked()
}

func (r *portForwardRule) emitStatusLocked(st PortForwardStatus) {
	cb := r.mgr.getPhase2Callback()
	if cb == nil {
		return
	}
	b, err := json.Marshal(st)
	if err != nil {
		return
	}
	cb.OnPortForwardStatusChanged(string(b))
}

func (r *portForwardRule) setState(state string, detail string, checkURL string) {
	r.emitMu.Lock()
	defer r.emitMu.Unlock()

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.state = state
	r.detail = detail
	if state == PfStateAwaitingCheck {
		r.checkAuthURL = checkURL
	} else if state == PfStateActive {
		r.checkAuthURL = ""
	}
	st := r.snapshotLocked()
	r.mu.Unlock()

	r.emitStatusLocked(st)
}

func (r *portForwardRule) emitTrafficStatus(force bool) {
	r.emitMu.Lock()
	defer r.emitMu.Unlock()

	r.mu.Lock()
	if r.closed || r.state != PfStateActive {
		r.mu.Unlock()
		return
	}
	totalBytes := r.bytesTx.Load() + r.bytesRx.Load()
	now := time.Now()
	if !force {
		if now.Sub(r.lastStatusEmitTime) < pfStatusMinInterval && (totalBytes-r.lastStatusEmitBytes) < pfStatusMinBytes {
			r.mu.Unlock()
			return
		}
	}
	r.lastStatusEmitTime = now
	r.lastStatusEmitBytes = totalBytes
	st := r.snapshotLocked()
	r.mu.Unlock()

	r.emitStatusLocked(st)
}

func (r *portForwardRule) emitAuthPrompt(banner string, checkURL string) {
	r.emitMu.Lock()
	defer r.emitMu.Unlock()

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.hadCheckPrompt = true
	r.state = PfStateAwaitingCheck
	r.detail = checkURL
	r.checkAuthURL = checkURL
	st := r.snapshotLocked()
	r.mu.Unlock()

	if cb := r.mgr.getPhase2Callback(); cb != nil {
		cb.OnPortForwardAuthPrompt(r.id, banner, checkURL)
	}
	r.emitStatusLocked(st)
}

func (r *portForwardRule) resolveRulePassword() string {
	if r.cfg.Password != "" {
		return r.cfg.Password
	}
	if r.cfg.ProfileID != "" && r.mgr.keys != nil {
		if sec, err := r.mgr.keys.LoadSecret(profileSecretPrefix + r.cfg.ProfileID); err == nil && sec != "" {
			return sec
		}
	}
	if r.id != "" && r.mgr.keys != nil {
		if sec, err := r.mgr.keys.LoadSecret(pfRuleSecretPrefix + r.id); err == nil && sec != "" {
			return sec
		}
	}
	return ""
}

func (r *portForwardRule) startInitial() {
	r.setState(PfStateStarting, r.sshHostPort(), "")
	err := r.establishForward()
	if err == nil {
		return
	}

	r.mu.Lock()
	closed := r.closed
	hadCheck := r.hadCheckPrompt
	r.mu.Unlock()
	if closed {
		return
	}
	if hadCheck {
		r.setState(PfStateStopped, err.Error(), "")
		return
	}
	r.setState(PfStateError, err.Error(), "")
}

func (r *portForwardRule) establishForward() error {
	if r.ctx.Err() != nil {
		return r.ctx.Err()
	}

	r.mu.Lock()
	r.hadCheckPrompt = false
	r.mu.Unlock()

	hostPort := r.sshHostPort()
	sshCfg := SSHConnectConfig{
		SessionID:            r.id,
		ProfileID:            r.cfg.ProfileID,
		Host:                 r.cfg.SSHHost,
		Port:                 r.cfg.SSHPort,
		Username:             r.cfg.SSHUsername,
		AuthMode:             r.cfg.AuthMode,
		Password:             r.resolveRulePassword(),
		KeyID:                r.cfg.KeyID,
		KeyPassphrase:        r.cfg.KeyPassphrase,
		AcceptUnknownHost:    r.cfg.AcceptUnknownHost,
		KeepaliveIntervalSec: r.cfg.KeepaliveIntervalSec,
		AutoReconnect:        r.cfg.AutoReconnect,
	}

	rawConn, client, err := r.mgr.dialAndHandshake(
		r.ctx,
		sshCfg,
		hostPort,
		func(fp string) {
			r.mu.Lock()
			r.lastHostKeyFingerprint = fp
			r.mu.Unlock()
		},
		func(banner, checkURL string) {
			r.emitAuthPrompt(banner, checkURL)
		},
		func(ruleID, hp, keyType, fingerprint, status string) {
			if cb := r.mgr.getPhase2Callback(); cb != nil {
				cb.OnPortForwardHostKeyEvent(ruleID, hp, keyType, fingerprint, status)
			}
		},
	)
	if err != nil {
		return err
	}

	r.mu.Lock()
	if r.closed || r.ctx.Err() != nil {
		r.mu.Unlock()
		_ = client.Close()
		_ = rawConn.Close()
		return context.Canceled
	}
	if r.connCancel != nil {
		r.connCancel()
	}
	connCtx, connCancel := context.WithCancel(r.ctx)
	r.connGen++
	gen := r.connGen
	r.connHandled = false
	r.connCancel = connCancel
	r.rawConn = rawConn
	r.sshClient = client
	r.mu.Unlock()

	var ln net.Listener
	var boundLocalPort int32
	var boundRemotePort int32

	if r.cfg.Direction == PortForwardDirLocal {
		bindAddr := net.JoinHostPort(r.cfg.LocalHost, fmt.Sprintf("%d", r.cfg.LocalPort))
		ln, err = net.Listen("tcp", bindAddr)
		if err != nil {
			r.closeTransport(gen)
			if isAddrInUseError(err) {
				return fmt.Errorf("%s: local bind %s failed: %w", ErrPortInUse, bindAddr, err)
			}
			return fmt.Errorf("local listen %s: %w", bindAddr, err)
		}
		if addr, ok := ln.Addr().(*net.TCPAddr); ok {
			boundLocalPort = int32(addr.Port)
		} else {
			boundLocalPort = r.cfg.LocalPort
		}
		boundRemotePort = r.cfg.RemotePort
	} else {
		if err := rawConn.SetDeadline(time.Now().Add(defaultChannelOpenTimeout)); err != nil {
			r.closeTransport(gen)
			return fmt.Errorf("set remote forward deadline: %w", err)
		}
		bindAddr := net.JoinHostPort(r.cfg.RemoteHost, fmt.Sprintf("%d", r.cfg.RemotePort))
		ln, err = client.Listen("tcp", bindAddr)
		if err != nil {
			r.closeTransport(gen)
			return fmt.Errorf("remote listen %s: %w", bindAddr, err)
		}
		if err := rawConn.SetDeadline(time.Time{}); err != nil {
			r.closeTransport(gen)
			_ = ln.Close()
			return fmt.Errorf("clear remote forward deadline: %w", err)
		}
		boundLocalPort = r.cfg.LocalPort
		if addr, ok := ln.Addr().(*net.TCPAddr); ok {
			boundRemotePort = int32(addr.Port)
		} else {
			boundRemotePort = r.cfg.RemotePort
		}
	}

	r.emitMu.Lock()
	r.mu.Lock()
	if r.closed || r.ctx.Err() != nil {
		r.mu.Unlock()
		r.emitMu.Unlock()
		// Close client/rawConn before ln.Close() to avoid -R cancel-tcpip-forward hang.
		r.closeTransport(gen)
		_ = ln.Close()
		return context.Canceled
	}
	r.ln = ln
	r.boundLocalPort = boundLocalPort
	r.boundRemotePort = boundRemotePort
	r.missedKeepalives = 0
	r.hadCheckPrompt = false
	r.checkAuthURL = ""
	r.state = PfStateActive
	r.detail = ""
	r.lastStatusEmitTime = time.Now()
	r.lastStatusEmitBytes = r.bytesTx.Load() + r.bytesRx.Load()
	st := r.snapshotLocked()
	r.mu.Unlock()

	r.emitStatusLocked(st)
	r.emitMu.Unlock()

	kaInterval := r.mgr.getKeepaliveInterval(r.cfg.KeepaliveIntervalSec)
	if kaInterval > 0 {
		go r.runKeepAliveLoop(connCtx, client, gen, kaInterval)
	}

	if r.cfg.Direction == PortForwardDirLocal {
		go r.watchSSHClientEnd(gen, client)
		go r.acceptLocalLoop(connCtx, gen, ln, client)
	} else {
		go r.acceptRemoteLoop(connCtx, gen, ln, client)
	}

	return nil
}

func (r *portForwardRule) watchSSHClientEnd(gen uint64, client *ssh.Client) {
	err := client.Wait()
	reason := "ssh connection closed"
	if err != nil {
		reason = err.Error()
	}
	r.handleTransportDrop(gen, false, reason)
}

func (r *portForwardRule) acceptLocalLoop(connCtx context.Context, gen uint64, ln net.Listener, client *ssh.Client) {
	for {
		localConn, err := ln.Accept()
		if err != nil {
			r.handleTransportDrop(gen, false, err.Error())
			return
		}
		go r.handleLocalConn(connCtx, gen, localConn, client)
	}
}

func (r *portForwardRule) handleLocalConn(connCtx context.Context, gen uint64, localConn net.Conn, client *ssh.Client) {
	if connCtx.Err() != nil {
		_ = localConn.Close()
		return
	}
	remoteAddr := net.JoinHostPort(r.cfg.RemoteHost, fmt.Sprintf("%d", r.cfg.RemotePort))
	remoteConn, err := client.Dial("tcp", remoteAddr)
	if err != nil {
		// Single-channel dial failure closes only this accepted local stream.
		_ = localConn.Close()
		return
	}

	r.proxyPair(connCtx, localConn, remoteConn)
}

func (r *portForwardRule) acceptRemoteLoop(connCtx context.Context, gen uint64, ln net.Listener, client *ssh.Client) {
	// Also watch client.Wait() in case the SSH transport drops without waking ln.Accept promptly.
	go func() {
		err := client.Wait()
		reason := "ssh connection closed"
		if err != nil {
			reason = err.Error()
		}
		r.handleTransportDrop(gen, false, reason)
	}()

	for {
		remoteConn, err := ln.Accept()
		if err != nil {
			r.handleTransportDrop(gen, false, err.Error())
			return
		}
		go r.handleRemoteConn(connCtx, gen, remoteConn)
	}
}

func (r *portForwardRule) handleRemoteConn(connCtx context.Context, gen uint64, remoteConn net.Conn) {
	if connCtx.Err() != nil {
		_ = remoteConn.Close()
		return
	}
	localAddr := net.JoinHostPort(r.cfg.LocalHost, fmt.Sprintf("%d", r.cfg.LocalPort))
	dialer := &net.Dialer{Timeout: r.mgr.getTCPDialTimeout()}
	localConn, err := dialer.DialContext(connCtx, "tcp", localAddr)
	if err != nil {
		// Single-channel dial failure closes only this forwarded channel.
		_ = remoteConn.Close()
		return
	}

	r.proxyPair(connCtx, localConn, remoteConn)
}

func (r *portForwardRule) trackConn(c net.Conn) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return false
	}
	r.activeConns[c] = struct{}{}
	return true
}

func (r *portForwardRule) untrackConn(c net.Conn) {
	r.mu.Lock()
	delete(r.activeConns, c)
	r.mu.Unlock()
}

func (r *portForwardRule) proxyPair(connCtx context.Context, localConn net.Conn, remoteConn net.Conn) {
	if !r.trackConn(localConn) || !r.trackConn(remoteConn) {
		r.untrackConn(localConn)
		r.untrackConn(remoteConn)
		_ = localConn.Close()
		_ = remoteConn.Close()
		return
	}

	r.activeConnsCount.Add(1)
	r.totalConnsCount.Add(1)
	r.emitTrafficStatus(true)

	defer func() {
		r.untrackConn(localConn)
		r.untrackConn(remoteConn)
		_ = localConn.Close()
		_ = remoteConn.Close()
		r.activeConnsCount.Add(-1)
		r.emitTrafficStatus(true)
	}()

	done := make(chan struct{})
	go func() {
		select {
		case <-connCtx.Done():
			_ = localConn.Close()
			_ = remoteConn.Close()
		case <-done:
		}
	}()

	var wg sync.WaitGroup
	wg.Add(2)

	// local -> remote (bytesTx)
	go func() {
		defer wg.Done()
		r.copyCount(remoteConn, localConn, &r.bytesTx)
		if cw, ok := remoteConn.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()

	// remote -> local (bytesRx)
	go func() {
		defer wg.Done()
		r.copyCount(localConn, remoteConn, &r.bytesRx)
		if cw, ok := localConn.(closeWriter); ok {
			_ = cw.CloseWrite()
		}
	}()

	wg.Wait()
	close(done)
}

func (r *portForwardRule) copyCount(dst io.Writer, src io.Reader, counter *atomic.Int64) {
	buf := make([]byte, pfCopyBufSize)
	for {
		n, rErr := src.Read(buf)
		if n > 0 {
			written := 0
			for written < n {
				w, wErr := dst.Write(buf[written:n])
				if w > 0 {
					written += w
					counter.Add(int64(w))
					r.emitTrafficStatus(false)
				}
				if wErr != nil {
					return
				}
			}
		}
		if rErr != nil {
			return
		}
	}
}

func (r *portForwardRule) runKeepAliveLoop(connCtx context.Context, client *ssh.Client, gen uint64, interval time.Duration) {
	if interval <= 0 {
		return
	}
	reqTimeout := r.mgr.getKeepaliveReqTimeout()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	var inflight <-chan error
	for {
		select {
		case <-connCtx.Done():
			return
		case <-ticker.C:
			if connCtx.Err() != nil {
				return
			}
			err := sendKeepAliveProbe(connCtx, client, reqTimeout, &inflight)
			if connCtx.Err() != nil {
				return
			}
			if err == nil {
				r.mu.Lock()
				if r.connGen == gen {
					r.missedKeepalives = 0
				}
				r.mu.Unlock()
				continue
			}

			r.mu.Lock()
			if r.connGen != gen {
				r.mu.Unlock()
				return
			}
			r.missedKeepalives++
			misses := r.missedKeepalives
			r.mu.Unlock()

			if misses >= maxKeepaliveMisses {
				r.handleTransportDrop(gen, false, "keepalive_timeout")
				return
			}
		}
	}
}

func (r *portForwardRule) handleTransportDrop(gen uint64, forceOffline bool, reason string) {
	r.mu.Lock()
	if r.closed || r.connGen != gen || r.connHandled {
		r.mu.Unlock()
		return
	}
	r.connHandled = true
	autoReconnect := r.cfg.AutoReconnect
	r.mu.Unlock()

	r.closeTransport(gen)

	if !autoReconnect {
		r.setState(PfStateStopped, reason, "")
		return
	}
	r.startReconnect(forceOffline || r.mgr.isOffline(), reason)
}

func (r *portForwardRule) closeTransport(gen uint64) {
	r.mu.Lock()
	if gen != 0 && r.connGen != gen {
		r.mu.Unlock()
		return
	}
	cancel := r.connCancel
	r.connCancel = nil
	ln := r.ln
	r.ln = nil
	client := r.sshClient
	r.sshClient = nil
	rawConn := r.rawConn
	r.rawConn = nil
	conns := make([]net.Conn, 0, len(r.activeConns))
	for c := range r.activeConns {
		conns = append(conns, c)
	}
	r.activeConns = make(map[net.Conn]struct{})
	r.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	for _, c := range conns {
		_ = c.Close()
	}
	// Close sshClient and rawConn BEFORE ln.Close() so -R remote listener
	// does not hang waiting for synchronous cancel-tcpip-forward reply.
	if client != nil {
		_ = client.Close()
	}
	if rawConn != nil {
		_ = rawConn.Close()
	}
	if ln != nil {
		_ = ln.Close()
	}
}

func (r *portForwardRule) onNetworkChanged(ifname string) {
	r.mu.Lock()
	if r.closed || r.state != PfStateActive || r.reconnecting || r.probing {
		r.mu.Unlock()
		return
	}
	r.probing = true
	gen := r.connGen
	client := r.sshClient
	r.mu.Unlock()

	go func() {
		defer func() {
			r.mu.Lock()
			r.probing = false
			r.mu.Unlock()
		}()

		var inflight <-chan error
		probeErr := sendKeepAliveProbe(r.ctx, client, r.mgr.getFastProbeTimeout(), &inflight)
		if probeErr == nil {
			return
		}
		r.handleTransportDrop(gen, ifname == "", "network_changed")
	}()
}

func (r *portForwardRule) startReconnect(waitForNetwork bool, reason string) {
	r.mu.Lock()
	if r.closed || r.reconnecting || r.state == PfStateAwaitingCheck {
		r.mu.Unlock()
		return
	}
	r.reconnecting = true
	r.mu.Unlock()

	go r.reconnectLoop(waitForNetwork, reason)
}

func (r *portForwardRule) reconnectLoop(initialOffline bool, reason string) {
	r.reconnectMu.Lock()
	defer r.reconnectMu.Unlock()
	defer func() {
		r.mu.Lock()
		r.reconnecting = false
		r.mu.Unlock()
	}()

	detail := reason
	if initialOffline || r.mgr.isOffline() {
		detail = "waiting_for_network"
	}
	r.setState(PfStateReconnecting, detail, "")

	backoffs := r.mgr.getReconnectBackoffs()
	budget := r.mgr.getHandoffBudget()
	var deadline time.Time
	attempt := 0

	for {
		if r.ctx.Err() != nil {
			return
		}

		_, offline, netCh := r.mgr.netChangeSignal()
		if offline {
			r.setState(PfStateReconnecting, "waiting_for_network", "")
			select {
			case <-r.ctx.Done():
				return
			case <-netCh:
				deadline = time.Time{}
				attempt = 0
				continue
			}
		}

		if deadline.IsZero() {
			deadline = time.Now().Add(budget)
		}

		r.setState(PfStateReconnecting, "reconnecting", "")
		err := r.establishForward()
		if err == nil {
			return
		}

		r.mu.Lock()
		closed := r.closed
		hadCheck := r.hadCheckPrompt
		r.mu.Unlock()
		if closed || errors.Is(err, context.Canceled) {
			return
		}
		if hadCheck {
			r.setState(PfStateStopped, err.Error(), "")
			return
		}
		if isPermanentPortForwardError(err) {
			r.setState(PfStateError, err.Error(), "")
			return
		}

		_, offlineNow, netCh := r.mgr.netChangeSignal()
		if offlineNow {
			continue
		}

		remaining := time.Until(deadline)
		if remaining <= 0 {
			r.setState(PfStateError, "reconnect_timeout", "")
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
		case <-r.ctx.Done():
			timer.Stop()
			return
		case <-netCh:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (r *portForwardRule) stop() error {
	r.emitMu.Lock()
	defer r.emitMu.Unlock()

	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil
	}
	r.closed = true
	r.connHandled = true
	r.state = PfStateStopped
	r.detail = "stopped"
	gen := r.connGen
	r.mu.Unlock()

	r.cancel()
	r.closeTransport(gen)

	r.mu.Lock()
	st := r.snapshotLocked()
	r.mu.Unlock()

	r.emitStatusLocked(st)
	return nil
}
