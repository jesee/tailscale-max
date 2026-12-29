package tsmaxcore

import (
	"strings"
	"testing"
)

func TestParseRdpConnectConfigValidationAndClamping(t *testing.T) {
	if _, err := parseRdpConnectConfig(`{}`); err == nil || !strings.Contains(err.Error(), ErrRdpInvalidConfig) {
		t.Fatalf("expected ErrRdpInvalidConfig for empty config, got %v", err)
	}
	if _, err := parseRdpConnectConfig(`{"host":"100.64.0.10"}`); err == nil || !strings.Contains(err.Error(), ErrRdpInvalidConfig) {
		t.Fatalf("expected ErrRdpInvalidConfig for missing username, got %v", err)
	}
	if _, err := parseRdpConnectConfig(`{"host":"100.64.0.10","username":"alice","port":99999}`); err == nil || !strings.Contains(err.Error(), ErrRdpInvalidConfig) {
		t.Fatalf("expected ErrRdpInvalidConfig for invalid port, got %v", err)
	}

	cfg, err := parseRdpConnectConfig(`{"host":"  HOST.TS.NET. ","username":"alice","width":1281,"height":100,"scaleFactor":999}`)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if cfg.Host != "host.ts.net" {
		t.Fatalf("expected normalized host, got %q", cfg.Host)
	}
	if cfg.Port != 3389 {
		t.Fatalf("expected default port 3389, got %d", cfg.Port)
	}
	if cfg.Width != 1280 {
		t.Fatalf("expected even width 1280, got %d", cfg.Width)
	}
	if cfg.Height != 200 {
		t.Fatalf("expected clamped height 200, got %d", cfg.Height)
	}
	if cfg.ScaleFactor != 500 {
		t.Fatalf("expected clamped scaleFactor 500, got %d", cfg.ScaleFactor)
	}
	if !cfg.AcceptUnknownCert || !cfg.StandardSecurityFallback || cfg.LegacyTlsFallback {
		t.Fatalf("unexpected default flags: accept=%v std=%v legacy=%v", cfg.AcceptUnknownCert, cfg.StandardSecurityFallback, cfg.LegacyTlsFallback)
	}
	if !strings.HasPrefix(cfg.SessionID, "rdp-") {
		t.Fatalf("expected generated rdp- session ID, got %q", cfg.SessionID)
	}
}

func TestRdpManagerTrustCertAndNotFoundErrors(t *testing.T) {
	keys := newMockKeyStore()
	mgr, err := newSSHManager(t.TempDir(), keys, nil)
	if err != nil {
		t.Fatalf("newSSHManager: %v", err)
	}

	if err := mgr.rdpTrustCert("100.64.0.5:3389", "AA:BB:CC:DD"); err != nil {
		t.Fatalf("rdpTrustCert save: %v", err)
	}
	got, err := keys.LoadSecret("rdp_cert:100.64.0.5:3389")
	if err != nil || got != "aabbccdd" {
		t.Fatalf("expected normalized fingerprint aabbccdd, got %q (err=%v)", got, err)
	}
	if err := mgr.rdpTrustCert("100.64.0.5:3389", ""); err != nil {
		t.Fatalf("rdpTrustCert clear: %v", err)
	}
	if got, _ := keys.LoadSecret("rdp_cert:100.64.0.5:3389"); got != "" {
		t.Fatalf("expected cleared fingerprint, got %q", got)
	}

	if err := mgr.rdpSendMouseMove("missing", 1, 2); err == nil || !strings.Contains(err.Error(), ErrRdpNotFound) {
		t.Fatalf("expected ErrRdpNotFound, got %v", err)
	}
	if err := mgr.rdpDisconnect("missing"); err == nil || !strings.Contains(err.Error(), ErrRdpNotFound) {
		t.Fatalf("expected ErrRdpNotFound on disconnect, got %v", err)
	}
	if err := mgr.rdpDisconnectAll(); err != nil {
		t.Fatalf("rdpDisconnectAll on empty manager failed: %v", err)
	}
}
