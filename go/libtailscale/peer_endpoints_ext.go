// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"tailscale.com/feature"
	"tailscale.com/ipn/ipnext"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/logger"
)

const peerEndpointsExtName = "tsmax-peer-endpoints"

func init() {
	if !feature.Register(peerEndpointsExtName) {
		return
	}
	ipnext.RegisterExtension(peerEndpointsExtName, newPeerEndpointsExtension)
}

type peerEndpointsExtension struct{}

func newPeerEndpointsExtension(logger.Logf, ipnext.SafeBackend) (ipnext.Extension, error) {
	return &peerEndpointsExtension{}, nil
}

func (*peerEndpointsExtension) Name() string {
	return peerEndpointsExtName
}

func (*peerEndpointsExtension) Init(h ipnext.Host) error {
	h.Hooks().SetPeerStatus.Add(populatePeerStatusEndpoints)
	return nil
}

func (*peerEndpointsExtension) Shutdown() error {
	return nil
}

// populatePeerStatusEndpoints copies control-plane Endpoints onto PeerStatus.Addrs
// when magicsock has not already populated Addrs so UI callers can offer physical IPs
// before an active WireGuard session exists.
func populatePeerStatusEndpoints(ps *ipnstate.PeerStatus, p tailcfg.NodeView, _ ipnext.NodeBackend) {
	if ps == nil || !p.Valid() || len(ps.Addrs) > 0 {
		return
	}
	eps := p.Endpoints()
	if eps.Len() == 0 {
		return
	}
	addrs := make([]string, 0, eps.Len())
	for i := range eps.Len() {
		addrs = append(addrs, eps.At(i).String())
	}
	ps.Addrs = addrs
}
