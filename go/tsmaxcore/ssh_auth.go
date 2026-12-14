package tsmaxcore

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
	"tsmaxcore/libtailscale"
)

const (
	defaultTCPDialTimeout         = 10 * time.Second
	defaultAuthHandshakeTimeout   = 20 * time.Second
	tailscaleAuthHandshakeTimeout = 120 * time.Second
	defaultChannelOpenTimeout     = 20 * time.Second
)

var (
	tailscaleLoginURLRe  = regexp.MustCompile(`https://login\.tailscale\.com/(?:a|c)/[A-Za-z0-9_-]+(?:\?\S*)?`)
	tailscaleCustomURLRe = regexp.MustCompile(`https://[^\s/]+(?:/[^\s/]+)*/a/[A-Za-z0-9_-]+(?:\?\S*)?`)
)

// dialContextFunc is an unexported dialer hook so gobind never sees a func type.
type dialContextFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// hostKeyEventFunc is an unexported callback hook for routing TOFU/mismatch host-key events.
type hostKeyEventFunc func(sessionID, hostPort, keyType, fingerprint, status string)

type hostKeyCallbackAdapter struct {
	fn hostKeyEventFunc
}

func (a hostKeyCallbackAdapter) OnSessionOutput(string, []byte)               {}
func (a hostKeyCallbackAdapter) OnSessionStateChanged(string, string, string) {}
func (a hostKeyCallbackAdapter) OnAuthPrompt(string, string, string)          {}
func (a hostKeyCallbackAdapter) OnHostKeyEvent(sessionID, hostPort, keyType, fingerprint, status string) {
	if a.fn != nil {
		a.fn(sessionID, hostPort, keyType, fingerprint, status)
	}
}

func defaultDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return libtailscale.DialTailscale(ctx, network, addr)
}

func extractTailscaleCheckURL(banner string) (string, bool) {
	if banner == "" {
		return "", false
	}
	if m := tailscaleLoginURLRe.FindString(banner); m != "" {
		clean := strings.TrimRight(m, ".,;)]}>\"'")
		if hasNonEmptyCheckToken(clean) {
			return clean, true
		}
	}
	if m := tailscaleCustomURLRe.FindString(banner); m != "" {
		clean := strings.TrimRight(m, ".,;)]}>\"'")
		if hasNonEmptyCheckToken(clean) {
			return clean, true
		}
	}
	return "", false
}

func hasNonEmptyCheckToken(rawURL string) bool {
	base, _, _ := strings.Cut(rawURL, "?")
	idx := strings.LastIndex(base, "/")
	return idx >= 0 && idx+1 < len(base)
}

func authHandshakeTimeoutForMode(authMode string) time.Duration {
	switch authMode {
	case AuthModeTailscale, AuthModeAuto:
		return tailscaleAuthHandshakeTimeout
	default:
		return defaultAuthHandshakeTimeout
	}
}

func keyboardInteractivePasswordAuth(password string) ssh.AuthMethod {
	return ssh.KeyboardInteractive(func(name, instruction string, questions []string, echos []bool) ([]string, error) {
		answers := make([]string, len(questions))
		for i := range questions {
			if i < len(echos) && !echos[i] {
				answers[i] = password
			} else if len(echos) == 0 {
				answers[i] = password
			}
		}
		return answers, nil
	})
}

func (m *sshManager) resolvePasswordForConfig(cfg SSHConnectConfig, required bool) (string, error) {
	if cfg.Password != "" {
		return cfg.Password, nil
	}
	if cfg.ProfileID != "" && m.keys != nil {
		secret, err := m.keys.LoadSecret(profileSecretPrefix + cfg.ProfileID)
		if err == nil && secret != "" {
			return secret, nil
		}
	}
	if required {
		return "", fmt.Errorf("%s: password is required for password authentication", ErrPasswordRequired)
	}
	return "", nil
}

func (m *sshManager) buildSSHClientConfig(
	cfg SSHConnectConfig,
	hostPort string,
	onHostKeyFP func(fp string),
	onCheckPrompt func(banner, checkURL string),
	onHostKeyEvent hostKeyEventFunc,
) (*ssh.ClientConfig, error) {
	var authMethods []ssh.AuthMethod

	switch cfg.AuthMode {
	case AuthModeTailscale:
		// Leave authMethods empty so x/crypto/ssh sends "none" authentication.
	case AuthModePassword:
		pw, err := m.resolvePasswordForConfig(cfg, true)
		if err != nil {
			return nil, err
		}
		authMethods = append(authMethods, ssh.Password(pw), keyboardInteractivePasswordAuth(pw))
	case AuthModeKey:
		signer, err := m.loadSSHSigner(cfg.KeyID, cfg.KeyPassphrase)
		if err != nil {
			return nil, err
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))
	case AuthModeAuto:
		if strings.TrimSpace(cfg.KeyID) != "" {
			signer, err := m.loadSSHSigner(cfg.KeyID, cfg.KeyPassphrase)
			if err != nil {
				return nil, err
			}
			authMethods = append(authMethods, ssh.PublicKeys(signer))
		}
		pw, _ := m.resolvePasswordForConfig(cfg, false)
		if pw != "" {
			authMethods = append(authMethods, ssh.Password(pw), keyboardInteractivePasswordAuth(pw))
		}
	default:
		return nil, fmt.Errorf("%s: unsupported authMode %q", ErrInvalidConfig, cfg.AuthMode)
	}

	var hkCB SSHEventCallback
	if onHostKeyEvent != nil {
		hkCB = hostKeyCallbackAdapter{fn: onHostKeyEvent}
	} else {
		hkCB = m.cb
	}

	clientCfg := &ssh.ClientConfig{
		User: cfg.Username,
		Auth: authMethods,
		HostKeyCallback: func(hostname string, remote net.Addr, key ssh.PublicKey) error {
			fp, err := m.knownHosts.verifyHostKey(cfg.SessionID, hostPort, key, cfg.AcceptUnknownHost, hkCB)
			if fp != "" && onHostKeyFP != nil {
				onHostKeyFP(fp)
			}
			return err
		},
	}

	if cfg.AuthMode == AuthModeTailscale || cfg.AuthMode == AuthModeAuto {
		clientCfg.BannerCallback = func(message string) error {
			if checkURL, ok := extractTailscaleCheckURL(message); ok && onCheckPrompt != nil {
				onCheckPrompt(message, checkURL)
			}
			return nil
		}
	}

	return clientCfg, nil
}

func formatSSHDialOrHandshakeError(cfg SSHConnectConfig, hostPort string, err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	// Preserve structured errors such as host key mismatch or key/password codes.
	if strings.Contains(msg, "ERR_") {
		return err
	}

	lower := strings.ToLower(msg)
	isTimeout := errors.Is(err, context.DeadlineExceeded) ||
		errors.Is(err, os.ErrDeadlineExceeded) ||
		strings.Contains(lower, "context deadline exceeded") ||
		strings.Contains(lower, "i/o timeout")
	isRefused := strings.Contains(lower, "connection refused")
	isNoneAuthRejected := strings.Contains(lower, "unable to authenticate") &&
		strings.Contains(lower, "attempted methods [none]")

	if cfg.AuthMode == AuthModeTailscale {
		switch {
		case isNoneAuthRejected:
			return fmt.Errorf(
				"%s: %s rejected Tailscale SSH (%w). Run \"sudo tailscale set --ssh\" on the host or switch to Key/Password SSH.",
				ErrTailscaleSSHUnavailable,
				hostPort,
				err,
			)
		case isRefused:
			return fmt.Errorf(
				"%s: connection refused on %s (%w). Enable Tailscale SSH on the host (sudo tailscale set --ssh) or switch to Key/Password SSH.",
				ErrTailscaleSSHUnavailable,
				hostPort,
				err,
			)
		case isTimeout:
			return fmt.Errorf(
				"%s: Tailscale SSH connection to %s timed out (%w). Verify the host is online, run \"sudo tailscale set --ssh\" on it, and check Tailscale ACLs.",
				ErrTailscaleSSHUnavailable,
				hostPort,
				err,
			)
		}
	}

	return err
}

func (m *sshManager) dialAndHandshake(
	ctx context.Context,
	cfg SSHConnectConfig,
	hostPort string,
	onHostKeyFP func(fp string),
	onCheckPrompt func(banner, checkURL string),
	onHostKeyEvent hostKeyEventFunc,
) (net.Conn, *ssh.Client, error) {
	clientCfg, err := m.buildSSHClientConfig(cfg, hostPort, onHostKeyFP, onCheckPrompt, onHostKeyEvent)
	if err != nil {
		return nil, nil, err
	}

	dialFn := m.getDialFunc()
	dialTimeout := m.getTCPDialTimeout()
	dialCtx, cancelDial := context.WithTimeout(ctx, dialTimeout)
	defer cancelDial()

	rawConn, err := dialFn(dialCtx, "tcp", hostPort)
	if err != nil {
		return nil, nil, formatSSHDialOrHandshakeError(cfg, hostPort, err)
	}

	// Ensure handshake aborts promptly if parent context is cancelled (e.g., CloseSession).
	handshakeDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = rawConn.Close()
		case <-handshakeDone:
		}
	}()

	authTimeout := m.getAuthHandshakeTimeout(cfg.AuthMode)
	if err := rawConn.SetDeadline(time.Now().Add(authTimeout)); err != nil {
		close(handshakeDone)
		_ = rawConn.Close()
		return nil, nil, err
	}

	sshConn, chans, reqs, err := ssh.NewClientConn(rawConn, hostPort, clientCfg)
	close(handshakeDone)
	if err != nil {
		_ = rawConn.Close()
		return nil, nil, formatSSHDialOrHandshakeError(cfg, hostPort, err)
	}

	// Clear handshake deadline immediately after ssh.NewClientConn succeeds.
	if err := rawConn.SetDeadline(time.Time{}); err != nil {
		_ = sshConn.Close()
		_ = rawConn.Close()
		return nil, nil, err
	}

	return rawConn, ssh.NewClient(sshConn, chans, reqs), nil
}
