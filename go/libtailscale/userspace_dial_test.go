// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tailscale/wireguard-go/tun"
	"tailscale.com/net/tsdial"
	"tailscale.com/tsd"
	"tailscale.com/wgengine/router"
)

type fakeIPNService struct {
	id string
}

func (f *fakeIPNService) ID() string            { return f.id }
func (f *fakeIPNService) Protect(int32) bool    { return true }
func (f *fakeIPNService) NewBuilder() VPNServiceBuilder { return nil }
func (f *fakeIPNService) Close()                {}
func (f *fakeIPNService) DisconnectVPN()        {}
func (f *fakeIPNService) UpdateVpnStatus(bool)  {}

type fakeTunDev struct {
	events chan tun.Event
	closed atomic.Bool
}

func newFakeTunDev() *fakeTunDev {
	return &fakeTunDev{events: make(chan tun.Event)}
}

func (f *fakeTunDev) File() *os.File { return nil }
func (f *fakeTunDev) Read([]byte, []tun.ReadPacket) (int, error) {
	return 0, os.ErrClosed
}
func (f *fakeTunDev) Write([][]byte, int) (int, error) { return 0, nil }
func (f *fakeTunDev) MTU() (int, error)                { return defaultMTU, nil }
func (f *fakeTunDev) Name() (string, error)            { return "tun-test", nil }
func (f *fakeTunDev) Events() <-chan tun.Event         { return f.events }
func (f *fakeTunDev) BatchSize() int                   { return 1 }
func (f *fakeTunDev) Close() error {
	if f.closed.CompareAndSwap(false, true) {
		close(f.events)
	}
	return nil
}

type fakeHostResolver struct {
	ips []netip.Addr
	err error
}

func (f *fakeHostResolver) LookupNetIP(_ context.Context, _, _ string) ([]netip.Addr, error) {
	return f.ips, f.err
}

func TestNetworkingModeDefaultsAndSwitching(t *testing.T) {
	t.Cleanup(func() { SetNetworkingMode(NetworkingModeUserspace) })

	if got := GetNetworkingMode(); got != NetworkingModeUserspace {
		t.Fatalf("default mode = %q, want %q", got, NetworkingModeUserspace)
	}
	SetNetworkingMode(NetworkingModeVPN)
	if got := GetNetworkingMode(); got != NetworkingModeVPN {
		t.Fatalf("after SetNetworkingMode(vpn) = %q, want %q", got, NetworkingModeVPN)
	}
	SetNetworkingMode("invalid-mode")
	if got := GetNetworkingMode(); got != NetworkingModeUserspace {
		t.Fatalf("invalid mode should fall back to %q, got %q", NetworkingModeUserspace, got)
	}
}

func TestDialTailscaleNotInitializedAndReadyTimeout(t *testing.T) {
	prev := activeApp.Swap(nil)
	t.Cleanup(func() { activeApp.Store(prev) })

	_, err := DialTailscale(context.Background(), "tcp", "127.0.0.1:22")
	if err == nil || !strings.Contains(err.Error(), ErrNotInitialized) {
		t.Fatalf("expected %s, got %v", ErrNotInitialized, err)
	}

	unready := &App{readyCh: make(chan struct{})}
	unready.ready.Add(1)
	activeApp.Store(unready)

	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	_, err = DialTailscale(ctx, "tcp", "127.0.0.1:22")
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected DeadlineExceeded while waiting for readyCh, got %v", err)
	}
}

func TestDialTailscaleDisconnectedRoutingAndHostFallback(t *testing.T) {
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

	readyCh := make(chan struct{})
	close(readyCh)
	app := &App{readyCh: readyCh}
	activeApp.Store(app)

	// Non-Tailscale loopback address falls back to host net.Dialer when disconnected.
	conn, err := DialTailscale(context.Background(), "tcp", ln.Addr().String())
	if err != nil {
		t.Fatalf("expected non-tailnet host fallback dial to succeed, got %v", err)
	}
	_ = conn.Close()

	// Tailscale IPs and .ts.net domains fail explicitly with ERR_TAILNET_NOT_CONNECTED.
	for _, target := range []string{
		"100.64.0.10:22",
		"[fd7a:115c:a1e0::1]:22",
		"my-box.tail1234.ts.net:22",
	} {
		_, err := DialTailscale(context.Background(), "tcp", target)
		if err == nil || !strings.Contains(err.Error(), ErrTailnetNotConnected) {
			t.Fatalf("target %s: expected %s, got %v", target, ErrTailnetNotConnected, err)
		}
	}
}

func TestResolveUserDialAndRouteCheck(t *testing.T) {
	// IP literal bypasses DNS.
	addrs, err := resolveUserDial(context.Background(), nil, nil, nil, "tcp", "100.64.1.2", 22)
	if err != nil || len(addrs) != 1 || addrs[0] != netip.MustParseAddrPort("100.64.1.2:22") {
		t.Fatalf("unexpected IP literal resolution: addrs=%v err=%v", addrs, err)
	}

	// NetMap == nil falls back to host resolver.
	res := &fakeHostResolver{ips: []netip.Addr{netip.MustParseAddr("192.0.2.50")}}
	addrs, err = resolveUserDial(context.Background(), nil, nil, res, "tcp", "git.example.com", 2222)
	if err != nil || len(addrs) != 1 || addrs[0] != netip.MustParseAddrPort("192.0.2.50:2222") {
		t.Fatalf("unexpected host fallback resolution: addrs=%v err=%v", addrs, err)
	}

	// VPNFacade route matching honors Routes minus LocalRoutes.
	vf := &VPNFacade{
		rcfg: &router.Config{
			Routes: []netip.Prefix{
				netip.MustParsePrefix("100.64.0.0/10"),
				netip.MustParsePrefix("0.0.0.0/0"),
			},
			LocalRoutes: []netip.Prefix{
				netip.MustParsePrefix("192.168.1.0/24"),
			},
		},
	}
	if !vf.isTailscaleRoute(netip.MustParseAddr("100.64.0.5")) {
		t.Fatalf("expected 100.64.0.5 to be Tailscale route")
	}
	if vf.isTailscaleRoute(netip.MustParseAddr("192.168.1.10")) {
		t.Fatalf("expected LocalRoute 192.168.1.10 not to be Tailscale route")
	}
	if !vf.isTailscaleRoute(netip.MustParseAddr("8.8.8.8")) {
		t.Fatalf("expected 8.8.8.8 under 0.0.0.0/0 exit route to be Tailscale route")
	}
}

func TestConfigureUserspaceDialerAndDetachVPN(t *testing.T) {
	sys := tsd.NewSystem()
	dialer := new(tsdial.Dialer)
	vf := &VPNFacade{
		rcfg: &router.Config{
			Routes: []netip.Prefix{netip.MustParsePrefix("100.64.0.0/10")},
		},
	}
	configureUserspaceDialer(dialer, nil, nil, sys, vf)
	if dialer.UseNetstackForIP == nil || !dialer.UseNetstackForIP(netip.MustParseAddr("100.64.0.7")) {
		t.Fatalf("expected UseNetstackForIP to match Tailscale CGNAT IP")
	}
	if dialer.UseNetstackForIP(netip.MustParseAddr("192.0.2.1")) {
		t.Fatalf("expected UseNetstackForIP to return false for unrouted public IP")
	}

	// MultiTUN + DetachVPN channel flow.
	mt := newTUNDevices()
	defer mt.Close()
	tunDev := newFakeTunDev()
	mt.add(tunDev)

	svc := &fakeIPNService{id: "vpn-1"}
	vpnService.service = svc
	vpnService.fd = 99
	vpnService.fdDetached = true
	setAndroidProtectFunc(func(int) error { return nil })
	setAndroidBindToNetworkFunc(func(int) error { return nil })
	t.Cleanup(func() {
		vpnService.service = nil
		vpnService.fd = -1
		vpnService.fdDetached = false
		setAndroidProtectFunc(nil)
		setAndroidBindToNetworkFunc(nil)
	})

	b := &backend{devices: mt}
	done := make(chan struct{})
	go func() {
		req := <-onVPNDetached
		b.detachVPN(req.service)
		close(req.done)
		close(done)
	}()

	DetachVPN(svc)
	<-done

	if !tunDev.closed.Load() {
		t.Fatalf("expected DetachVPN to close active TUN device")
	}
	if vpnService.service != nil || vpnService.fd != -1 || vpnService.fdDetached {
		t.Fatalf("expected vpnService reset after DetachVPN, got service=%v fd=%d detached=%v",
			vpnService.service, vpnService.fd, vpnService.fdDetached)
	}
	// Dropping packets on multiTUN after DetachVPN must succeed silently.
	if _, err := mt.Write([][]byte{{1, 2, 3}}, 0); err != nil {
		t.Fatalf("expected multiTUN.Write after DetachVPN to drop cleanly, got %v", err)
	}
}
