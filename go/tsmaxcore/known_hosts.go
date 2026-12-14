package tsmaxcore

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

const knownHostsFilename = "known_hosts.json"

type knownHostStore struct {
	mu                     sync.Mutex
	filePath               string
	entries                map[string]KnownHostEntry
	pending                map[string]KnownHostEntry
	preTrustedFingerprints map[string]string
}

func newKnownHostStore(dataDir string) (*knownHostStore, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, fmt.Errorf("%s: dataDir is required", ErrInvalidConfig)
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create dataDir %s: %w", dataDir, err)
	}
	store := &knownHostStore{
		filePath:               filepath.Join(dataDir, knownHostsFilename),
		entries:                make(map[string]KnownHostEntry),
		pending:                make(map[string]KnownHostEntry),
		preTrustedFingerprints: make(map[string]string),
	}
	if err := store.loadLocked(); err != nil {
		return nil, err
	}
	return store, nil
}

func (s *knownHostStore) loadLocked() error {
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("read %s: %w", s.filePath, err)
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	var entries map[string]KnownHostEntry
	if err := json.Unmarshal(raw, &entries); err != nil {
		quarantinePath := fmt.Sprintf("%s.corrupt-%d", s.filePath, time.Now().UnixNano())
		log.Printf("tsmaxcore: corrupt %s (%v); quarantining to %s and resetting store", s.filePath, err, quarantinePath)
		_ = os.Rename(s.filePath, quarantinePath)
		s.entries = make(map[string]KnownHostEntry)
		return nil
	}
	if entries != nil {
		s.entries = entries
	}
	return nil
}

func (s *knownHostStore) saveLocked() error {
	data, err := json.MarshalIndent(s.entries, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal known_hosts: %w", err)
	}
	dir := filepath.Dir(s.filePath)
	tmp, err := os.CreateTemp(dir, "known_hosts.*.tmp")
	if err != nil {
		return fmt.Errorf("create temp known_hosts: %w", err)
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = tmp.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		return fmt.Errorf("write temp known_hosts: %w", err)
	}
	if err := tmp.Chmod(0o600); err != nil {
		return fmt.Errorf("chmod temp known_hosts: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp known_hosts: %w", err)
	}
	if err := os.Rename(tmpPath, s.filePath); err != nil {
		return fmt.Errorf("rename known_hosts: %w", err)
	}
	cleanup = false
	return nil
}

func normalizeHost(host string) string {
	h := strings.TrimSpace(host)
	if strings.HasPrefix(h, "[") && strings.HasSuffix(h, "]") && len(h) >= 2 {
		h = h[1 : len(h)-1]
	}
	if ip, err := netip.ParseAddr(h); err == nil {
		return ip.Unmap().String()
	}
	h = strings.TrimSuffix(h, ".")
	return strings.ToLower(h)
}

func normalizeHostPort(hostPort string) string {
	trimmed := strings.TrimSpace(hostPort)
	if h, p, err := net.SplitHostPort(trimmed); err == nil {
		return net.JoinHostPort(normalizeHost(h), p)
	}
	return trimmed
}

func computeFingerprintSHA256(key ssh.PublicKey) string {
	return ssh.FingerprintSHA256(key)
}

func (s *knownHostStore) verifyHostKey(
	sessionID string,
	hostPort string,
	key ssh.PublicKey,
	acceptUnknown bool,
	cb SSHEventCallback,
) (string, error) {
	if key == nil {
		return "", fmt.Errorf("%s: nil host key for %s", ErrHostKeyUnknown, hostPort)
	}
	hostPort = normalizeHostPort(hostPort)
	fp := computeFingerprintSHA256(key)
	pubB64 := base64.StdEncoding.EncodeToString(key.Marshal())
	keyType := key.Type()
	now := time.Now().UTC().Format(time.RFC3339)

	candidate := KnownHostEntry{
		HostPort:          hostPort,
		KeyType:           keyType,
		FingerprintSHA256: fp,
		PublicKeyBase64:   pubB64,
		FirstSeenAt:       now,
	}

	var status string
	var verifyErr error

	s.mu.Lock()
	existing, exists := s.entries[hostPort]
	if exists {
		if existing.PublicKeyBase64 == pubB64 && existing.FingerprintSHA256 == fp {
			status = "verified"
		} else {
			s.pending[hostPort] = candidate
			status = "mismatch"
			verifyErr = fmt.Errorf(
				"%s: host key changed for %s (expected %s, got %s)",
				ErrHostKeyMismatch, hostPort, existing.FingerprintSHA256, fp,
			)
		}
	} else if expectedFP, preTrusted := s.preTrustedFingerprints[hostPort]; preTrusted {
		if expectedFP == fp {
			s.entries[hostPort] = candidate
			delete(s.preTrustedFingerprints, hostPort)
			if err := s.saveLocked(); err != nil {
				s.mu.Unlock()
				return fp, err
			}
			status = "trusted_tofu"
		} else {
			s.pending[hostPort] = candidate
			status = "mismatch"
			verifyErr = fmt.Errorf(
				"%s: host key mismatch for %s (expected %s, got %s)",
				ErrHostKeyMismatch, hostPort, expectedFP, fp,
			)
		}
	} else if acceptUnknown {
		s.entries[hostPort] = candidate
		if err := s.saveLocked(); err != nil {
			s.mu.Unlock()
			return fp, err
		}
		status = "trusted_tofu"
	} else {
		s.pending[hostPort] = candidate
		status = "unknown_rejected"
		verifyErr = fmt.Errorf("%s: unknown host key for %s (%s)", ErrHostKeyUnknown, hostPort, fp)
	}
	s.mu.Unlock()

	if cb != nil {
		cb.OnHostKeyEvent(sessionID, hostPort, keyType, fp, status)
	}
	return fp, verifyErr
}

func (s *knownHostStore) trustHostKey(hostPort string, fingerprint string) error {
	hostPort = normalizeHostPort(hostPort)
	fingerprint = strings.TrimSpace(fingerprint)
	if hostPort == "" {
		return fmt.Errorf("%s: hostPort is required", ErrInvalidConfig)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if pending, ok := s.pending[hostPort]; ok {
		if fingerprint != "" && pending.FingerprintSHA256 != fingerprint {
			return fmt.Errorf(
				"%s: pending fingerprint %s does not match %s",
				ErrHostKeyFingerprintDiff, pending.FingerprintSHA256, fingerprint,
			)
		}
		s.entries[hostPort] = pending
		delete(s.pending, hostPort)
		delete(s.preTrustedFingerprints, hostPort)
		return s.saveLocked()
	}

	if fingerprint == "" {
		delete(s.entries, hostPort)
		delete(s.preTrustedFingerprints, hostPort)
		return s.saveLocked()
	}

	if existing, ok := s.entries[hostPort]; ok {
		if existing.FingerprintSHA256 == fingerprint {
			return nil
		}
		delete(s.entries, hostPort)
		s.preTrustedFingerprints[hostPort] = fingerprint
		return s.saveLocked()
	}

	s.preTrustedFingerprints[hostPort] = fingerprint
	return nil
}

func (s *knownHostStore) getEntry(hostPort string) (KnownHostEntry, bool) {
	hostPort = normalizeHostPort(hostPort)
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.entries[hostPort]
	return e, ok
}
