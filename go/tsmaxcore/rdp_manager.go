package tsmaxcore

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"net"
	"regexp"
	"strings"
	"sync"
	"time"

	gordp "github.com/casvisor/gordp"
)

const (
	rdpConnectTimeout     = 20 * time.Second
	rdpDialTimeout        = 15 * time.Second
	rdpPumpWait           = 40 * time.Millisecond
	rdpLegacyMinFrameGap  = 33 * time.Millisecond // ~30 fps cap for legacy framebuffer fallback
	rdpScancodeEnter byte = 0x1C
	rdpScancodeTab   byte = 0x0F
)

var rdpCertMismatchRe = regexp.MustCompile(`(?i)fingerprint\s+([0-9a-f:]+)\s+does\s+not\s+match\s+pinned`)

// Exported RDP API functions (gobind-compatible signatures).

func SetRdpEventCallback(cb RdpEventCallback) {
	managerMu.Lock()
	rdpCallback = cb
	mgr := defaultManager
	managerMu.Unlock()
	if mgr != nil {
		mgr.setRdpCallback(cb)
	}
}

func RdpConnect(configJSON string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.rdpConnect(configJSON)
}

func RdpDisconnect(sessionID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpDisconnect(sessionID)
}

func RdpDisconnectAll() error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpDisconnectAll()
}

func RdpGetSnapshot(sessionID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.rdpGetSnapshot(sessionID)
}

func RdpSendMouseMove(sessionID string, x int32, y int32) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSendMouseMove(sessionID, x, y)
}

func RdpSendMouseButton(sessionID string, button int32, down bool, x int32, y int32) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSendMouseButton(sessionID, button, down, x, y)
}

func RdpSendMouseWheel(sessionID string, x int32, y int32, delta int32) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSendMouseWheel(sessionID, x, y, delta)
}

func RdpSendKeyScancode(sessionID string, code int32, down bool, extended bool) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSendKeyScancode(sessionID, code, down, extended)
}

func RdpSendUnicodeText(sessionID string, text string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSendUnicodeText(sessionID, text)
}

func RdpResize(sessionID string, width int32, height int32) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpResize(sessionID, width, height)
}

func RdpSetClipboard(sessionID string, text string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpSetClipboard(sessionID, text)
}

func RdpTrustCert(hostPort string, fingerprint string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.rdpTrustCert(hostPort, fingerprint)
}

// Manager helpers.

func (m *sshManager) setRdpCallback(cb RdpEventCallback) {
	m.rdpMu.Lock()
	m.rdpCB = cb
	m.rdpMu.Unlock()
}

func (m *sshManager) getRdpCallback() RdpEventCallback {
	m.rdpMu.RLock()
	cb := m.rdpCB
	m.rdpMu.RUnlock()
	return cb
}

func clampRdpDim(v int32, fallback int32) int32 {
	if v <= 0 {
		v = fallback
	}
	if v < minRdpDimension {
		v = minRdpDimension
	}
	if v > maxRdpDimension {
		v = maxRdpDimension
	}
	return v
}

func clampRdpScale(v int32) int32 {
	if v <= 0 {
		return defaultRdpScaleFactor
	}
	if v < 100 {
		return 100
	}
	if v > 500 {
		return 500
	}
	return v
}

func normalizeCertFingerprint(fp string) string {
	return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(fp), ":", ""))
}

func parseRdpConnectConfig(configJSON string) (RdpConnectConfig, error) {
	var raw rdpConnectConfigRaw
	if err := json.Unmarshal([]byte(configJSON), &raw); err != nil {
		return RdpConnectConfig{}, fmt.Errorf("%s: invalid RDP config JSON: %w", ErrRdpInvalidConfig, err)
	}
	host := normalizeHost(raw.Host)
	if host == "" {
		return RdpConnectConfig{}, fmt.Errorf("%s: host is required", ErrRdpInvalidConfig)
	}
	username := strings.TrimSpace(raw.Username)
	if username == "" {
		return RdpConnectConfig{}, fmt.Errorf("%s: username is required", ErrRdpInvalidConfig)
	}
	port := raw.Port
	if port == 0 {
		port = defaultRdpPort
	}
	if port < 1 || port > 65535 {
		return RdpConnectConfig{}, fmt.Errorf("%s: port %d out of range [1..65535]", ErrRdpInvalidConfig, port)
	}

	width := clampRdpDim(raw.Width, defaultRdpWidth)
	width &^= 1 // MS-RDPEDISP / RDP requires even desktop width
	height := clampRdpDim(raw.Height, defaultRdpHeight)
	scale := clampRdpScale(raw.ScaleFactor)

	acceptUnknown := true
	if raw.AcceptUnknownCert != nil {
		acceptUnknown = *raw.AcceptUnknownCert
	}
	stdFallback := true
	if raw.StandardSecurityFallback != nil {
		stdFallback = *raw.StandardSecurityFallback
	}
	legacyTLS := false
	if raw.LegacyTlsFallback != nil {
		legacyTLS = *raw.LegacyTlsFallback
	}

	sessionID := strings.TrimSpace(raw.SessionID)
	if sessionID == "" {
		var err error
		sessionID, err = generateRandomID("rdp-", 8)
		if err != nil {
			return RdpConnectConfig{}, err
		}
	}

	return RdpConnectConfig{
		SessionID:                sessionID,
		ProfileID:                strings.TrimSpace(raw.ProfileID),
		Host:                     host,
		Port:                     port,
		Username:                 username,
		Password:                 raw.Password,
		Domain:                   strings.TrimSpace(raw.Domain),
		Width:                    width,
		Height:                   height,
		ScaleFactor:              scale,
		CertFingerprint:          normalizeCertFingerprint(raw.CertFingerprint),
		AcceptUnknownCert:        acceptUnknown,
		StandardSecurityFallback: stdFallback,
		LegacyTlsFallback:        legacyTLS,
	}, nil
}

type rdpSession struct {
	mgr      *sshManager
	id       string
	hostPort string
	cfg      RdpConnectConfig
	ctx      context.Context
	cancel   context.CancelFunc

	emitMu sync.Mutex

	mu              sync.Mutex
	state           string
	detail          string
	width           int32
	height          int32
	certFingerprint string
	gfxActive       bool
	closed          bool
	client          *gordp.Client
}

func (s *rdpSession) snapshot() RdpSessionInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	return RdpSessionInfo{
		SessionID:       s.id,
		Host:            s.cfg.Host,
		Port:            s.cfg.Port,
		Username:        s.cfg.Username,
		Domain:          s.cfg.Domain,
		Width:           s.width,
		Height:          s.height,
		State:           s.state,
		Detail:          s.detail,
		CertFingerprint: s.certFingerprint,
		GfxActive:       s.gfxActive,
	}
}

func (s *rdpSession) setState(state string, detail string) {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()

	s.mu.Lock()
	if s.closed && state != RdpStateDisconnected {
		s.mu.Unlock()
		return
	}
	s.state = state
	s.detail = detail
	s.mu.Unlock()

	if cb := s.mgr.getRdpCallback(); cb != nil {
		cb.OnRdpStateChanged(s.id, state, detail)
	}
}

func (s *rdpSession) emitFrame(width, height int, rect image.Rectangle, packed []byte) {
	if width <= 0 || height <= 0 || rect.Empty() || len(packed) == 0 {
		return
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.width = int32(width)
	s.height = int32(height)
	s.mu.Unlock()

	if cb := s.mgr.getRdpCallback(); cb != nil {
		cb.OnRdpFrame(
			s.id,
			int32(width),
			int32(height),
			int32(rect.Min.X),
			int32(rect.Min.Y),
			int32(rect.Dx()),
			int32(rect.Dy()),
			packed,
		)
	}
}

func (s *rdpSession) activeClient() (*gordp.Client, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || s.state != RdpStateConnected || s.client == nil {
		return nil, fmt.Errorf("%s: RDP session %q is not connected (state=%s)", ErrRdpNotConnected, s.id, s.state)
	}
	return s.client, nil
}

func (m *sshManager) rdpConnect(configJSON string) (string, error) {
	cfg, err := parseRdpConnectConfig(configJSON)
	if err != nil {
		return "", err
	}
	if cfg.Password == "" && cfg.ProfileID != "" && m.keys != nil {
		if sec, loadErr := m.keys.LoadSecret(rdpProfileSecretPrefix + cfg.ProfileID); loadErr == nil && sec != "" {
			cfg.Password = sec
		}
	}

	hostPort := net.JoinHostPort(cfg.Host, fmt.Sprintf("%d", cfg.Port))
	ctx, cancel := context.WithCancel(context.Background())
	sess := &rdpSession{
		mgr:      m,
		id:       cfg.SessionID,
		hostPort: hostPort,
		cfg:      cfg,
		ctx:      ctx,
		cancel:   cancel,
		state:    RdpStateConnecting,
		width:    cfg.Width,
		height:   cfg.Height,
	}

	m.rdpMu.Lock()
	if existing, exists := m.rdpSessions[cfg.SessionID]; exists {
		existing.mu.Lock()
		active := !existing.closed && (existing.state == RdpStateConnecting || existing.state == RdpStateConnected)
		existing.mu.Unlock()
		if active {
			m.rdpMu.Unlock()
			cancel()
			return "", fmt.Errorf("%s: RDP session %q already exists", ErrRdpSessionExists, cfg.SessionID)
		}
	}
	m.rdpSessions[cfg.SessionID] = sess
	m.rdpMu.Unlock()

	go sess.run()
	return cfg.SessionID, nil
}

func (s *rdpSession) run() {
	s.setState(RdpStateConnecting, s.hostPort)

	pinned := s.cfg.CertFingerprint
	if pinned == "" && s.mgr.keys != nil {
		if stored, err := s.mgr.keys.LoadSecret(rdpCertSecretPrefix + s.hostPort); err == nil {
			pinned = normalizeCertFingerprint(stored)
		}
	}

	compositor := newRdpGFXCompositor(func(width, height int, rect image.Rectangle, packed []byte) {
		s.emitFrame(width, height, rect, packed)
	})

	opts := []gordp.Option{
		gordp.WithTimeout(rdpConnectTimeout),
		gordp.WithDesktopSize(uint16(s.cfg.Width), uint16(s.cfg.Height)),
		gordp.WithScaleFactor(int(s.cfg.ScaleFactor)),
		gordp.WithGFX(compositor, gordp.GFXOptions{}),
		gordp.WithDialer(func(network, addr string) (net.Conn, error) {
			dialCtx, cancel := context.WithTimeout(s.ctx, rdpDialTimeout)
			defer cancel()
			return s.mgr.getDialFunc()(dialCtx, network, addr)
		}),
	}
	if pinned != "" {
		opts = append(opts, gordp.WithServerCertFingerprint(pinned))
	}
	if s.cfg.StandardSecurityFallback {
		opts = append(opts, gordp.WithStandardRDPSecurity())
	}
	if s.cfg.LegacyTlsFallback {
		opts = append(opts, gordp.WithLegacyTLS())
	}

	client := gordp.NewClient(s.hostPort, s.cfg.Domain, s.cfg.Username, s.cfg.Password, opts...)
	client.OnClipboard = func(text string) {
		if s.ctx.Err() != nil {
			return
		}
		if cb := s.mgr.getRdpCallback(); cb != nil {
			cb.OnRdpClipboard(s.id, text)
		}
	}

	if err := client.Connect(); err != nil {
		s.mu.Lock()
		closed := s.closed
		s.mu.Unlock()
		if closed || s.ctx.Err() != nil {
			s.setState(RdpStateDisconnected, "closed")
			return
		}
		msg := err.Error()
		if matches := rdpCertMismatchRe.FindStringSubmatch(msg); len(matches) >= 2 {
			gotFP := normalizeCertFingerprint(matches[1])
			s.mu.Lock()
			s.certFingerprint = gotFP
			s.mu.Unlock()
			if cb := s.mgr.getRdpCallback(); cb != nil {
				cb.OnRdpCertEvent(s.id, s.hostPort, gotFP, "mismatch")
			}
			s.setState(RdpStateError, fmt.Sprintf("%s: certificate changed for %s (got %s)", ErrRdpCertMismatch, s.hostPort, gotFP))
			return
		}
		s.setState(RdpStateError, msg)
		return
	}

	fp := normalizeCertFingerprint(client.ServerCertFingerprint())
	certStatus := "matched"
	if pinned == "" && fp != "" {
		certStatus = "trusted_new"
		if s.cfg.AcceptUnknownCert && s.mgr.keys != nil {
			_ = s.mgr.keys.SaveSecret(rdpCertSecretPrefix+s.hostPort, fp)
		}
	}

	w, h := client.DesktopSize()
	if w <= 0 {
		w = int(s.cfg.Width)
	}
	if h <= 0 {
		h = int(s.cfg.Height)
	}

	s.mu.Lock()
	if s.closed || s.ctx.Err() != nil {
		s.mu.Unlock()
		_ = client.Close()
		s.setState(RdpStateDisconnected, "closed")
		return
	}
	s.client = client
	s.certFingerprint = fp
	s.width = int32(w)
	s.height = int32(h)
	s.gfxActive = client.GFXActive()
	s.mu.Unlock()

	if fp != "" {
		if cb := s.mgr.getRdpCallback(); cb != nil {
			cb.OnRdpCertEvent(s.id, s.hostPort, fp, certStatus)
		}
	}
	s.setState(RdpStateConnected, "")

	var lastLegacyEmit time.Time
	pendingLegacy := false

	for s.ctx.Err() == nil {
		n, err := client.PumpFrame(rdpPumpWait)
		gfxActive := client.GFXActive()

		s.mu.Lock()
		s.gfxActive = gfxActive
		s.mu.Unlock()

		if !gfxActive {
			if n > 0 {
				pendingLegacy = true
			}
			if pendingLegacy && time.Since(lastLegacyEmit) >= rdpLegacyMinFrameGap {
				if fb := client.Framebuffer(); fb != nil {
					bounds := fb.Bounds()
					if packed := packRGBA(fb, bounds); len(packed) > 0 {
						s.emitFrame(bounds.Dx(), bounds.Dy(), bounds, packed)
						lastLegacyEmit = time.Now()
					}
				}
				pendingLegacy = false
			}
		}

		if err != nil {
			s.mu.Lock()
			closed := s.closed
			s.mu.Unlock()
			_ = client.Close()
			if closed || s.ctx.Err() != nil {
				s.setState(RdpStateDisconnected, "closed")
			} else {
				s.setState(RdpStateError, err.Error())
			}
			return
		}
	}

	_ = client.Close()
	s.setState(RdpStateDisconnected, "closed")
}

func (m *sshManager) getRdpSession(sessionID string) (*rdpSession, error) {
	m.rdpMu.RLock()
	s := m.rdpSessions[sessionID]
	m.rdpMu.RUnlock()
	if s == nil {
		return nil, fmt.Errorf("%s: RDP session %q not found", ErrRdpNotFound, sessionID)
	}
	return s, nil
}

func (m *sshManager) rdpDisconnect(sessionID string) error {
	m.rdpMu.Lock()
	s := m.rdpSessions[sessionID]
	if s != nil {
		delete(m.rdpSessions, sessionID)
	}
	m.rdpMu.Unlock()
	if s == nil {
		return fmt.Errorf("%s: RDP session %q not found", ErrRdpNotFound, sessionID)
	}
	s.close()
	return nil
}

func (m *sshManager) rdpDisconnectAll() error {
	m.rdpMu.Lock()
	list := make([]*rdpSession, 0, len(m.rdpSessions))
	for id, s := range m.rdpSessions {
		list = append(list, s)
		delete(m.rdpSessions, id)
	}
	m.rdpMu.Unlock()
	for _, s := range list {
		s.close()
	}
	return nil
}

func (s *rdpSession) close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	client := s.client
	s.client = nil
	s.mu.Unlock()

	s.cancel()
	if client != nil {
		_ = client.Close()
	}
	s.setState(RdpStateDisconnected, "closed")
}

func (m *sshManager) rdpGetSnapshot(sessionID string) (string, error) {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(s.snapshot())
	if err != nil {
		return "", fmt.Errorf("marshal RDP snapshot: %w", err)
	}
	return string(b), nil
}

func clampCoordU16(v int32) uint16 {
	if v < 0 {
		return 0
	}
	if v > 65535 {
		return 65535
	}
	return uint16(v)
}

func (m *sshManager) rdpSendMouseMove(sessionID string, x int32, y int32) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	return client.MouseMove(clampCoordU16(x), clampCoordU16(y))
}

func (m *sshManager) rdpSendMouseButton(sessionID string, button int32, down bool, x int32, y int32) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	var btn gordp.MouseButton
	switch button {
	case 1:
		btn = gordp.ButtonRight
	case 2:
		btn = gordp.ButtonMiddle
	default:
		btn = gordp.ButtonLeft
	}
	return client.MouseButton(btn, down, clampCoordU16(x), clampCoordU16(y))
}

func (m *sshManager) rdpSendMouseWheel(sessionID string, x int32, y int32, delta int32) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	if delta > 255 {
		delta = 255
	} else if delta < -255 {
		delta = -255
	}
	return client.MouseWheel(clampCoordU16(x), clampCoordU16(y), int16(delta))
}

func (m *sshManager) rdpSendKeyScancode(sessionID string, code int32, down bool, extended bool) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	if code < 0 || code > 255 {
		return fmt.Errorf("%s: scancode %d out of byte range", ErrRdpInvalidConfig, code)
	}
	return client.KeyScancode(byte(code), down, extended)
}

func (m *sshManager) rdpSendUnicodeText(sessionID string, text string) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	for _, r := range text {
		switch r {
		case '\n', '\r':
			if err := client.PressKey(rdpScancodeEnter, false); err != nil {
				return err
			}
		case '\t':
			if err := client.PressKey(rdpScancodeTab, false); err != nil {
				return err
			}
		default:
			if err := client.KeyUnicode(r); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *sshManager) rdpResize(sessionID string, width int32, height int32) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	w := clampRdpDim(width, defaultRdpWidth)
	w &^= 1
	h := clampRdpDim(height, defaultRdpHeight)
	return client.Resize(uint16(w), uint16(h))
}

func (m *sshManager) rdpSetClipboard(sessionID string, text string) error {
	s, err := m.getRdpSession(sessionID)
	if err != nil {
		return err
	}
	client, err := s.activeClient()
	if err != nil {
		return err
	}
	return client.SetClipboard(text)
}

func (m *sshManager) rdpTrustCert(hostPort string, fingerprint string) error {
	hostPort = normalizeHostPort(hostPort)
	if hostPort == "" {
		return fmt.Errorf("%s: hostPort is required", ErrRdpInvalidConfig)
	}
	if m.keys == nil {
		return fmt.Errorf("%s: KeyStoreBridge is unavailable", ErrNotInitialized)
	}
	normalized := normalizeCertFingerprint(fingerprint)
	if normalized == "" {
		return m.keys.DeleteSecret(rdpCertSecretPrefix + hostPort)
	}
	return m.keys.SaveSecret(rdpCertSecretPrefix+hostPort, normalized)
}
