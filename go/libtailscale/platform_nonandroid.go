// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

//go:build !android

package libtailscale

import "sync"

var (
	nonAndroidHooksMu     sync.Mutex
	nonAndroidProtectFn   func(int) error
	nonAndroidBindToNetFn func(int) error
)

func setAndroidProtectFunc(fn func(int) error) {
	nonAndroidHooksMu.Lock()
	nonAndroidProtectFn = fn
	nonAndroidHooksMu.Unlock()
}

func setAndroidBindToNetworkFunc(fn func(int) error) {
	nonAndroidHooksMu.Lock()
	nonAndroidBindToNetFn = fn
	nonAndroidHooksMu.Unlock()
}

func updateLastKnownDefaultGateway(string) {}

func updateLastKnownDefaultRouteInterface(string) {}
