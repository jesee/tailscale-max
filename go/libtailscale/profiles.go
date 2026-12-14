// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"context"
	"fmt"
	"net/url"
	"strings"

	"tailscale.com/ipn"
)

const errCodeInvalidControlURL = "ERR_INVALID_CONTROL_URL"

// ValidateControlURL validates and normalizes a custom Tailnet / Headscale control URL.
// Empty or whitespace-only input returns "" (indicating the default Tailscale control plane).
// Otherwise requires http:// or https:// with a non-empty host and no internal whitespace,
// strips trailing slashes from the path, or returns ERR_INVALID_CONTROL_URL.
func ValidateControlURL(rawURL string) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", fmt.Errorf("%s: control URL must not contain whitespace", errCodeInvalidControlURL)
	}

	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("%s: invalid control URL: %w", errCodeInvalidControlURL, err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("%s: control URL scheme must be http or https", errCodeInvalidControlURL)
	}
	if strings.TrimSpace(u.Host) == "" || strings.TrimSpace(u.Hostname()) == "" {
		return "", fmt.Errorf("%s: control URL host is required", errCodeInvalidControlURL)
	}

	u.Scheme = scheme
	u.Path = strings.TrimRight(u.Path, "/")
	u.RawPath = strings.TrimRight(u.RawPath, "/")
	return u.String(), nil
}

type authKeyBackend interface {
	CurrentProfile() ipn.LoginProfileView
	NewProfile() error
	DeleteProfile(p ipn.ProfileID) error
	SwitchProfile(profile ipn.ProfileID) error
	Prefs() ipn.PrefsView
	Start(opts ipn.Options) error
}

// StartProfileWithAuthKey logs in to the current or a newly created Tailnet profile
// using an AuthKey and optional custom Control URL (empty for default Tailscale).
func StartProfileWithAuthKey(controlURL, authKey string, createNewProfile bool) error {
	trimmedKey := strings.TrimSpace(authKey)
	if trimmedKey == "" {
		return fmt.Errorf("%s: authKey is required", errCodeInvalidConfig)
	}
	normalizedURL, err := ValidateControlURL(controlURL)
	if err != nil {
		return err
	}

	a := activeApp.Load()
	if a == nil {
		return fmt.Errorf("%s: libtailscale has not been started", ErrNotInitialized)
	}
	a.ready.Wait()
	if a.backend == nil {
		return fmt.Errorf("%s: tailscale backend is not initialized", ErrNotInitialized)
	}
	return startProfileWithAuthKeyBackend(a.backend, normalizedURL, trimmedKey, createNewProfile)
}

func startProfileWithAuthKeyBackend(b authKeyBackend, controlURL, authKey string, createNewProfile bool) error {
	trimmedKey := strings.TrimSpace(authKey)
	if trimmedKey == "" {
		return fmt.Errorf("%s: authKey is required", errCodeInvalidConfig)
	}
	normalizedURL, err := ValidateControlURL(controlURL)
	if err != nil {
		return err
	}

	prevProfileID := b.CurrentProfile().ID()
	if createNewProfile {
		if err := b.NewProfile(); err != nil {
			return fmt.Errorf("create new profile: %w", err)
		}
	}

	var prefs *ipn.Prefs
	if pv := b.Prefs(); pv.Valid() {
		prefs = pv.AsStruct()
	}
	if prefs == nil {
		prefs = ipn.NewPrefs()
	}
	prefs.ControlURL = normalizedURL
	prefs.WantRunning = true
	prefs.LoggedOut = false

	if err := b.Start(ipn.Options{
		UpdatePrefs: prefs,
		AuthKey:     trimmedKey,
	}); err != nil {
		if createNewProfile {
			newID := b.CurrentProfile().ID()
			if newID != "" && newID != prevProfileID {
				_ = b.DeleteProfile(newID)
			}
			if prevProfileID != "" {
				_ = b.SwitchProfile(prevProfileID)
			}
		}
		return err
	}
	return nil
}

type interactiveLoginBackend interface {
	Prefs() ipn.PrefsView
	Start(opts ipn.Options) error
	StartLoginInteractive(ctx context.Context) error
}

// BeginInteractiveLogin ensures the Tailscale backend is started with WantRunning=true
// (and optional ControlURL) before initiating interactive OAuth login, so login works
// directly from Stopped/NoState without requiring the user to toggle Tailscale on first.
func BeginInteractiveLogin(controlURL string, applyControlURL bool) error {
	var normalizedURL string
	if applyControlURL || strings.TrimSpace(controlURL) != "" {
		var err error
		normalizedURL, err = ValidateControlURL(controlURL)
		if err != nil {
			return err
		}
	}

	a := activeApp.Load()
	if a == nil {
		return fmt.Errorf("%s: libtailscale has not been started", ErrNotInitialized)
	}
	a.ready.Wait()
	if a.backend == nil {
		return fmt.Errorf("%s: tailscale backend is not initialized", ErrNotInitialized)
	}
	return beginInteractiveLoginBackend(context.Background(), a.backend, normalizedURL, applyControlURL)
}

func beginInteractiveLoginBackend(
	ctx context.Context,
	b interactiveLoginBackend,
	controlURL string,
	applyControlURL bool,
) error {
	var prefs *ipn.Prefs
	if pv := b.Prefs(); pv.Valid() {
		prefs = pv.AsStruct()
	}
	if prefs == nil {
		prefs = ipn.NewPrefs()
	}
	if applyControlURL {
		prefs.ControlURL = controlURL
	}
	prefs.WantRunning = true
	prefs.LoggedOut = false

	if err := b.Start(ipn.Options{UpdatePrefs: prefs}); err != nil {
		return fmt.Errorf("start backend for login: %w", err)
	}
	if err := b.StartLoginInteractive(ctx); err != nil {
		return fmt.Errorf("start interactive login: %w", err)
	}
	return nil
}
