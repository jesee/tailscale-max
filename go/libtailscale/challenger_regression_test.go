// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"tsmaxcore/libtailscale/ifaceparse"

	"tailscale.com/ipn/ipnlocal"
	"tailscale.com/net/tsdial"
	"tailscale.com/tailcfg"
	"tailscale.com/tsd"
	"tailscale.com/types/netmap"
	"tailscale.com/util/dnsname"
)

func TestChallengerSetNetworkingModeEdgeCases(t *testing.T) {
	t.Cleanup(func() { SetNetworkingMode(NetworkingModeUserspace) })

	cases := []struct {
		input string
		want  string
	}{
		{"", NetworkingModeUserspace},
		{"   ", NetworkingModeUserspace},
		{"invalid", NetworkingModeUserspace},
		{"system-vpn", NetworkingModeUserspace},
		{"userspace", NetworkingModeUserspace},
		{"USERSPACE", NetworkingModeUserspace},
		{"vpn", NetworkingModeVPN},
		{"VPN", NetworkingModeVPN},
		{"  vPn \t", NetworkingModeVPN},
	}

	for _, tc := range cases {
		SetNetworkingMode(tc.input)
		if got := GetNetworkingMode(); got != tc.want {
			t.Fatalf("SetNetworkingMode(%q) -> GetNetworkingMode() = %q, want %q", tc.input, got, tc.want)
		}
	}
}

func TestChallengerDialTailscaleIPv6ULAAndTrailingDotMagicDNS(t *testing.T) {
	prev := activeApp.Swap(nil)
	t.Cleanup(func() { activeApp.Store(prev) })

	readyCh := make(chan struct{})
	close(readyCh)
	activeApp.Store(&App{readyCh: readyCh})

	// Tailscale IPv6 ULA fd7a:115c:a1e0::/48 (with and without port, upper/lower hex)
	// and MagicDNS names with trailing dots must all be recognized as Tailscale targets
	// and fail with ERR_TAILNET_NOT_CONNECTED when disconnected.
	tailnetTargets := []string{
		"[fd7a:115c:a1e0::1]:22",
		"[FD7A:115C:A1E0:1::42]:2222",
		"fd7a:115c:a1e0::1",
		"[::ffff:100.64.0.5]:22",
		"host.tailnet.ts.net.:22",
		"HOST.TAILNET.TS.NET.:22",
		"host.tailnet.ts.net.",
	}
	for _, target := range tailnetTargets {
		_, err := DialTailscale(context.Background(), "tcp", target)
		if err == nil || !strings.Contains(err.Error(), ErrTailnetNotConnected) {
			t.Fatalf("target %q: expected %s, got %v", target, ErrTailnetNotConnected, err)
		}
	}

	// Non-Tailscale IPv6 loopback / documentation targets must NOT be misclassified as tailnet.
	if isTailscaleTarget("::1") {
		t.Fatalf("isTailscaleTarget(::1) = true, want false")
	}
	if isTailscaleTarget("fd7a:115c:a1e1::1") {
		t.Fatalf("isTailscaleTarget(fd7a:115c:a1e1::1) outside /48 = true, want false")
	}
	if isTailscaleTarget("example.com.") {
		t.Fatalf("isTailscaleTarget(example.com.) = true, want false")
	}
}

func TestChallengerResolveUserDialTrailingDotAndIPv6ULA(t *testing.T) {
	// IPv6 Tailscale ULA literal (with and without trailing dot) bypasses DNS.
	addrs, err := resolveUserDial(context.Background(), nil, nil, nil, "tcp", "fd7a:115c:a1e0::42", 22)
	if err != nil || len(addrs) != 1 || addrs[0] != netip.MustParseAddrPort("[fd7a:115c:a1e0::42]:22") {
		t.Fatalf("IPv6 ULA resolution failed: addrs=%v err=%v", addrs, err)
	}

	// Trailing dot on non-Tailscale domain preserves fallback resolution.
	res := &fakeHostResolver{ips: []netip.Addr{netip.MustParseAddr("2001:db8::10")}}
	addrs, err = resolveUserDial(context.Background(), nil, nil, res, "tcp", "host.example.com.", 22)
	if err != nil || len(addrs) != 1 || addrs[0] != netip.MustParseAddrPort("[2001:db8::10]:22") {
		t.Fatalf("trailing dot host fallback failed: addrs=%v err=%v", addrs, err)
	}

	// Search candidate ordering for trailing-dot MagicDNS FQDN vs relative name.
	cands := buildSearchCandidates("node1.tailnet.ts.net.", []dnsname.FQDN{"tailnet.ts.net."})
	if len(cands) != 1 || cands[0] != "node1.tailnet.ts.net." {
		t.Fatalf("unexpected candidates for FQDN with trailing dot: %v", cands)
	}

	// UseNetstackForIP matches fd7a:115c:a1e0::/48 Tailscale IPv6 ULA.
	sys := tsd.NewSystem()
	dialer := new(tsdial.Dialer)
	configureUserspaceDialer(dialer, (*ipnlocal.LocalBackend)(nil), nil, sys, &VPNFacade{})
	if !dialer.UseNetstackForIP(netip.MustParseAddr("fd7a:115c:a1e0::1")) {
		t.Fatalf("expected UseNetstackForIP to match Tailscale IPv6 ULA")
	}
	if dialer.UseNetstackForIP(netip.MustParseAddr("2001:db8::1")) {
		t.Fatalf("expected UseNetstackForIP to return false for unrouted 2001:db8::1")
	}

	// localTailscaleIP handles nil lb gracefully.
	if got := localTailscaleIP(nil, true); got.IsValid() {
		t.Fatalf("expected invalid Addr for nil LocalBackend, got %v", got)
	}

	// searchDomainsFromNetmap deduplicates MagicDNSSuffix and DNS.Domains case-insensitively.
	nm := &netmap.NetworkMap{
		DNS: tailcfg.DNSConfig{
			Domains: []string{"Tail123.ts.net", "tail123.ts.net."},
			Proxied: true,
		},
	}
	doms := searchDomainsFromNetmap(nm)
	if len(doms) != 1 || doms[0] != "tail123.ts.net." {
		t.Fatalf("expected deduplicated search domains, got %v", doms)
	}
}

func TestChallengerConcurrentDetachVPNAndSetNetworkingMode(t *testing.T) {
	t.Cleanup(func() {
		SetNetworkingMode(NetworkingModeUserspace)
		vpnService.service = nil
		vpnService.fd = -1
		vpnService.fdDetached = false
		setAndroidProtectFunc(nil)
		setAndroidBindToNetworkFunc(nil)
	})

	mt := newTUNDevices()
	defer mt.Close()
	b := &backend{devices: mt}

	const iterations = 40
	stopLoop := make(chan struct{})
	loopDone := make(chan struct{})
	go func() {
		defer close(loopDone)
		for {
			select {
			case <-stopLoop:
				return
			case req := <-onVPNDetached:
				b.detachVPN(req.service)
				close(req.done)
			}
		}
	}()

	var wg sync.WaitGroup
	// Concurrent mode flippers.
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < iterations; i++ {
				if (i+id)%2 == 0 {
					SetNetworkingMode(NetworkingModeVPN)
				} else {
					SetNetworkingMode(NetworkingModeUserspace)
				}
				_ = GetNetworkingMode()
			}
		}(g)
	}

	// Concurrent DetachVPN callers with matching, mismatched, and nil services.
	for i := 0; i < iterations; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx%3 == 0 {
				DetachVPN(nil)
			} else {
				DetachVPN(&fakeIPNService{id: "vpn-concurrent"})
			}
		}(i)
	}

	// Concurrent multiTUN writers.
	for g := 0; g < 2; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < iterations; i++ {
				_, _ = mt.Write([][]byte{{1, 2, 3, 4}}, 0)
			}
		}()
	}

	wg.Wait()
	close(stopLoop)
	<-loopDone

	// Verify loopback host fallback still works concurrently after mode churn.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err == nil {
			_ = c.Close()
		}
	}()
	prev := activeApp.Swap(nil)
	t.Cleanup(func() { activeApp.Store(prev) })
	readyCh := make(chan struct{})
	close(readyCh)
	activeApp.Store(&App{readyCh: readyCh})

	c, err := DialTailscale(context.Background(), "tcp", ln.Addr().String())
	if err != nil {
		t.Fatalf("DialTailscale host fallback after mode churn: %v", err)
	}
	_ = c.Close()
}

func TestChallengerProbeOnAndroidNetworkChangedStormAndDetachMismatch(t *testing.T) {
	t.Cleanup(func() {
		vpnService.service = nil
		vpnService.fd = -1
		vpnService.fdDetached = false
		setAndroidProtectFunc(nil)
		setAndroidBindToNetworkFunc(nil)
	})

	// 1. OnAndroidNetworkChanged storm with alternating empty/non-empty interfaces + consumer.
	var prodWG sync.WaitGroup
	var consWG sync.WaitGroup
	stop := make(chan struct{})
	consWG.Add(1)
	go func() {
		defer consWG.Done()
		for {
			select {
			case <-stop:
				return
			case <-networkStates.pending:
				_ = networkStates.peek()
			}
		}
	}()

	for g := 0; g < 4; g++ {
		prodWG.Add(1)
		go func(id int) {
			defer prodWG.Done()
			for i := 0; i < 100; i++ {
				if (i+id)%3 == 0 {
					OnAndroidNetworkChanged("", 0, "", "")
				} else if (i+id)%3 == 1 {
					OnAndroidNetworkChanged("wlan0", int64(100+i), "192.168.1.1", "192.168.1.1\n")
				} else {
					OnAndroidNetworkChanged("rmnet_data0", int64(200+i), "10.0.0.1", "8.8.8.8\n")
				}
			}
		}(g)
	}
	prodWG.Wait()
	close(stop)
	consWG.Wait()

	// 2. DetachVPN with mismatched service ID must NOT tear down the active VPN service.
	mt := newTUNDevices()
	defer mt.Close()
	tunDev := newFakeTunDev()
	mt.add(tunDev)

	activeSvc := &fakeIPNService{id: "vpn-active"}
	staleSvc := &fakeIPNService{id: "vpn-stale"}
	vpnService.service = activeSvc
	vpnService.fd = 42
	vpnService.fdDetached = true

	b := &backend{devices: mt}
	stopLoop := make(chan struct{})
	loopDone := make(chan struct{})
	go func() {
		defer close(loopDone)
		for {
			select {
			case <-stopLoop:
				return
			case req := <-onVPNDetached:
				b.detachVPN(req.service)
				close(req.done)
			}
		}
	}()

	DetachVPN(staleSvc)
	if vpnService.service == nil || vpnService.service.ID() != "vpn-active" || tunDev.closed.Load() {
		t.Fatalf("DetachVPN(staleSvc) unexpectedly tore down active VPN service: service=%v closed=%v", vpnService.service, tunDev.closed.Load())
	}

	DetachVPN(activeSvc)
	if vpnService.service != nil || !tunDev.closed.Load() {
		t.Fatalf("DetachVPN(activeSvc) failed to clear active VPN service: service=%v closed=%v", vpnService.service, tunDev.closed.Load())
	}

	close(stopLoop)
	<-loopDone
}

func TestChallengerProbeDialTailscaleInitTeardownRaces(t *testing.T) {
	prev := activeApp.Swap(nil)
	t.Cleanup(func() { activeApp.Store(prev) })

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	var wg sync.WaitGroup
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
				c, err := DialTailscale(ctx, "tcp", ln.Addr().String())
				if err == nil {
					_ = c.Close()
				}
				cancel()
			}
		}(g)
	}

	// Flip activeApp across nil -> unready -> ready -> nil concurrently.
	for i := 0; i < 10; i++ {
		activeApp.Store(nil)
		unready := &App{readyCh: make(chan struct{})}
		unready.ready.Add(1)
		activeApp.Store(unready)
		time.Sleep(2 * time.Millisecond)
		close(unready.readyCh)
		unready.ready.Done()
		time.Sleep(2 * time.Millisecond)
	}
	activeApp.Store(nil)
	wg.Wait()
}

func TestChallengerProbeIfaceParseMalformedInputs(t *testing.T) {
	// Empty returns nil; null / object / non-array payloads fail cleanly.
	if ifaces, _, err := ifaceparse.ParseInterfacesJSONAsNetmon([]byte("   ")); err != nil || len(ifaces) != 0 {
		t.Fatalf("empty payload: got (%v, %v)", ifaces, err)
	}
	if _, _, err := ifaceparse.ParseInterfacesJSONAsNetmon([]byte("null")); err == nil {
		t.Fatalf("expected error for JSON null instead of array")
	}
	if _, _, err := ifaceparse.ParseInterfacesJSONAsNetmon([]byte("{}")); err == nil {
		t.Fatalf("expected error for JSON object instead of array")
	}
	if _, _, err := ifaceparse.ParseInterfacesJSONAsNetmon([]byte("not-json")); err == nil {
		t.Fatalf("expected error for non-JSON")
	}
	// Skips empty name, bad IP, out-of-range prefixLen falls back to IPAddr, zoned IPv6 succeeds.
	payload := `[
		{"name":"","index":1,"mtu":1500,"up":true,"addrs":[{"ip":"10.0.0.1","prefixLen":24}]},
		{"name":"wlan0","index":2,"mtu":1500,"up":true,"addrs":[
			{"ip":"invalid-ip","prefixLen":24},
			{"ip":"192.168.1.2","prefixLen":33},
			{"ip":"fe80::1%wlan0","prefixLen":64}
		]}
	]`
	ifaces, st, err := ifaceparse.ParseInterfacesJSONAsNetmon([]byte(payload))
	if err != nil {
		t.Fatalf("ParseInterfacesJSONAsNetmon: %v", err)
	}
	if len(ifaces) != 1 || st.IfacesSkipped != 1 || st.AddrsSkipped != 1 || st.AddrsParsed != 2 {
		t.Fatalf("unexpected parse result: len=%d stats=%+v", len(ifaces), st)
	}
}
