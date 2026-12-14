// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

//go:build android

package libtailscale

import (
	"tailscale.com/net/netmon"
	"tailscale.com/net/netns"
)

func setAndroidProtectFunc(fn func(int) error) {
	netns.SetAndroidProtectFunc(fn)
}

func setAndroidBindToNetworkFunc(fn func(int) error) {
	netns.SetAndroidBindToNetworkFunc(fn)
}

func updateLastKnownDefaultGateway(gw string) {
	netmon.UpdateLastKnownDefaultGateway(gw)
}

func updateLastKnownDefaultRouteInterface(ifname string) {
	netmon.UpdateLastKnownDefaultRouteInterface(ifname)
}
