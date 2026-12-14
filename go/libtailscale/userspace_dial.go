// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	dnsmessage "golang.org/x/net/dns/dnsmessage"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnlocal"
	"tailscale.com/net/tsaddr"
	"tailscale.com/net/tsdial"
	"tailscale.com/tsd"
	"tailscale.com/types/netmap"
	"tailscale.com/util/dnsname"
	"tailscale.com/wgengine/netstack"
)

const (
	NetworkingModeUserspace = "userspace"
	NetworkingModeVPN       = "vpn"

	ErrNotInitialized     = "ERR_NOT_INITIALIZED"
	ErrTailnetNotConnected = "ERR_TAILNET_NOT_CONNECTED"
)

var (
	activeApp      atomic.Pointer[App]
	networkingMode atomic.Pointer[string]
)

func init() {
	def := NetworkingModeUserspace
	networkingMode.Store(&def)
}

// SetNetworkingMode sets the active Tailscale networking mode ("userspace" or "vpn").
// Any unrecognized value defaults safely to "userspace".
func SetNetworkingMode(mode string) {
	normalized := NetworkingModeUserspace
	if strings.EqualFold(strings.TrimSpace(mode), NetworkingModeVPN) {
		normalized = NetworkingModeVPN
	}
	networkingMode.Store(&normalized)
}

// GetNetworkingMode returns the current Tailscale networking mode ("userspace" default or "vpn").
func GetNetworkingMode() string {
	p := networkingMode.Load()
	if p == nil || *p == "" {
		return NetworkingModeUserspace
	}
	return *p
}

func (b *backend) detachVPN(service IPNService) {
	if b == nil {
		return
	}
	if service == nil || (vpnService.service != nil && vpnService.service.ID() == service.ID()) {
		b.CloseTUNs()
		vpnService.fd = -1
		vpnService.fdDetached = false
		vpnService.service = nil
		setAndroidProtectFunc(nil)
		setAndroidBindToNetworkFunc(nil)
		if b.backend != nil {
			b.backend.DebugRebind()
		}
	}
}

func configureUserspaceDialer(
	dialer *tsdial.Dialer,
	lb *ipnlocal.LocalBackend,
	ns *netstack.Impl,
	sys *tsd.System,
	vf *VPNFacade,
) {
	if dialer == nil {
		return
	}
	if sys != nil {
		dialer.SetBus(sys.Bus.Get())
	}

	dialer.UseNetstackForIP = func(ip netip.Addr) bool {
		if lb != nil {
			if _, ok := lb.PeerForIP(ip); ok {
				return true
			}
		}
		if tsaddr.IsTailscaleIP(ip) {
			return true
		}
		return vf.isTailscaleRoute(ip)
	}

	dialer.NetstackDialTCP = func(ctx context.Context, dst netip.AddrPort) (net.Conn, error) {
		if ns == nil {
			return nil, errors.New("netstack is not initialized")
		}
		src := localTailscaleIP(lb, dst.Addr().Is6())
		if src.IsValid() {
			c, err := ns.DialContextTCPWithBind(ctx, src, dst)
			if err != nil {
				return nil, err
			}
			return c, nil
		}
		c, err := ns.DialContextTCP(ctx, dst)
		if err != nil {
			return nil, err
		}
		return c, nil
	}

	dialer.NetstackDialUDP = func(ctx context.Context, dst netip.AddrPort) (net.Conn, error) {
		if ns == nil {
			return nil, errors.New("netstack is not initialized")
		}
		src := localTailscaleIP(lb, dst.Addr().Is6())
		if src.IsValid() {
			c, err := ns.DialContextUDPWithBind(ctx, src, dst)
			if err != nil {
				return nil, err
			}
			return c, nil
		}
		c, err := ns.DialContextUDP(ctx, dst)
		if err != nil {
			return nil, err
		}
		return c, nil
	}

	dialer.SetUserDialResolver(func(ctx context.Context, network, host string, port uint16) ([]netip.AddrPort, error) {
		return resolveUserDial(ctx, lb, sys, net.DefaultResolver, network, host, port)
	})
}

func localTailscaleIP(lb *ipnlocal.LocalBackend, wantV6 bool) netip.Addr {
	if lb == nil {
		return netip.Addr{}
	}
	nm := lb.NetMap()
	if nm == nil {
		return netip.Addr{}
	}
	addrs := nm.GetAddresses()
	for i := range addrs.Len() {
		ip := addrs.At(i).Addr().Unmap()
		if ip.IsValid() && ip.Is6() == wantV6 {
			return ip
		}
	}
	return netip.Addr{}
}

type netIPLookup interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
}

func resolveUserDial(
	ctx context.Context,
	lb *ipnlocal.LocalBackend,
	sys *tsd.System,
	hostResolver netIPLookup,
	network, host string,
	port uint16,
) ([]netip.AddrPort, error) {
	host = strings.TrimSpace(host)
	if host == "" {
		return nil, &net.DNSError{Err: "empty host name", Name: host, IsNotFound: true}
	}
	if hostResolver == nil {
		hostResolver = net.DefaultResolver
	}

	ipNet := "ip"
	switch {
	case strings.HasSuffix(network, "4"):
		ipNet = "ip4"
	case strings.HasSuffix(network, "6"):
		ipNet = "ip6"
	}

	if ip, err := netip.ParseAddr(strings.TrimSuffix(host, ".")); err == nil {
		ip = ip.Unmap()
		if (ipNet == "ip4" && ip.Is6()) || (ipNet == "ip6" && ip.Is4()) {
			return nil, &net.DNSError{Err: "address family mismatch", Name: host, IsNotFound: true}
		}
		return []netip.AddrPort{netip.AddrPortFrom(ip, port)}, nil
	}

	if lb == nil || lb.NetMap() == nil {
		return hostFallbackAddrs(ctx, hostResolver, ipNet, host, port)
	}

	nm := lb.NetMap()
	candidates := buildSearchCandidates(host, searchDomainsFromNetmap(nm))
	if len(candidates) == 0 {
		return hostFallbackAddrs(ctx, hostResolver, ipNet, host, port)
	}

	var lastErr error
	for _, cand := range candidates {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		routed := hasConfiguredDNSRoute(sys, cand)
		ips, notFound, err := queryLocalBackendDNS(ctx, lb, ipNet, cand)
		if len(ips) > 0 {
			out := make([]netip.AddrPort, 0, len(ips))
			for _, ip := range ips {
				out = append(out, netip.AddrPortFrom(ip, port))
			}
			return out, nil
		}
		if !routed {
			fbName := hostFallbackCandidateName(cand, host)
			if out, fbErr := hostFallbackAddrs(ctx, hostResolver, ipNet, fbName, port); fbErr == nil {
				return out, nil
			} else {
				lastErr = fbErr
			}
			continue
		}
		if err != nil {
			lastErr = err
		} else if notFound {
			lastErr = &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
	}
	if lastErr != nil {
		return nil, lastErr
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

func hostFallbackAddrs(ctx context.Context, r netIPLookup, ipNet, host string, port uint16) ([]netip.AddrPort, error) {
	ips, err := r.LookupNetIP(ctx, ipNet, host)
	if err != nil {
		return nil, err
	}
	out := make([]netip.AddrPort, 0, len(ips))
	for _, ip := range ips {
		ip = ip.Unmap()
		if ip.IsValid() {
			out = append(out, netip.AddrPortFrom(ip, port))
		}
	}
	if len(out) == 0 {
		return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
	}
	return out, nil
}

func hasConfiguredDNSRoute(sys *tsd.System, name dnsname.FQDN) bool {
	if sys == nil {
		return false
	}
	dm, ok := sys.DNSManager.GetOK()
	if !ok || dm == nil {
		return false
	}
	return dm.Resolver().HasConfiguredRouteFor(name)
}

func searchDomainsFromNetmap(nm *netmap.NetworkMap) []dnsname.FQDN {
	if nm == nil {
		return nil
	}
	var out []dnsname.FQDN
	appendUnique := func(dom string) {
		fqdn, err := dnsname.ToFQDN(dom)
		if err != nil || fqdn == "." {
			return
		}
		fqdn = dnsname.FQDN(strings.ToLower(string(fqdn)))
		if !slices.Contains(out, fqdn) {
			out = append(out, fqdn)
		}
	}
	for _, dom := range nm.DNS.Domains {
		appendUnique(dom)
	}
	if nm.DNS.Proxied {
		if sfx := nm.MagicDNSSuffix(); sfx != "" {
			appendUnique(sfx)
		}
	}
	return out
}

func buildSearchCandidates(host string, searchDomains []dnsname.FQDN) []dnsname.FQDN {
	absolute := strings.HasSuffix(host, ".")
	trimmed := strings.TrimSuffix(host, ".")
	if trimmed == "" {
		return nil
	}
	self, err := dnsname.ToFQDN(trimmed)
	if err != nil {
		return nil
	}
	if absolute {
		return []dnsname.FQDN{self}
	}
	var qualified []dnsname.FQDN
	for _, sd := range searchDomains {
		if fqdn, err := dnsname.ToFQDN(trimmed + "." + sd.WithTrailingDot()); err == nil {
			qualified = append(qualified, fqdn)
		}
	}
	if strings.Count(trimmed, ".") >= 1 {
		return append([]dnsname.FQDN{self}, qualified...)
	}
	return append(qualified, self)
}

func hostFallbackCandidateName(cand dnsname.FQDN, rawHost string) string {
	trimmed := strings.TrimSuffix(rawHost, ".")
	if !strings.Contains(trimmed, ".") && !strings.HasSuffix(rawHost, ".") {
		if fqdn, err := dnsname.ToFQDN(rawHost); err == nil && fqdn == cand {
			return rawHost
		}
	}
	return cand.WithTrailingDot()
}

func queryLocalBackendDNS(ctx context.Context, lb *ipnlocal.LocalBackend, ipNet string, name dnsname.FQDN) (ips []netip.Addr, notFound bool, err error) {
	var (
		wg         sync.WaitGroup
		ips4, ips6 []netip.Addr
		nf4, nf6   bool
		err4, err6 error
	)
	run := func(qtype dnsmessage.Type) ([]netip.Addr, bool, error) {
		raw, _, qErr := lb.QueryDNS(ctx, name.WithoutTrailingDot(), qtype)
		if qErr != nil {
			return nil, false, qErr
		}
		return parseDNSResponseIPs(raw, name, qtype)
	}
	switch ipNet {
	case "ip4":
		ips4, nf4, err4 = run(dnsmessage.TypeA)
	case "ip6":
		ips6, nf6, err6 = run(dnsmessage.TypeAAAA)
	default:
		wg.Add(2)
		go func() { defer wg.Done(); ips4, nf4, err4 = run(dnsmessage.TypeA) }()
		go func() { defer wg.Done(); ips6, nf6, err6 = run(dnsmessage.TypeAAAA) }()
		wg.Wait()
	}
	ips = append(ips, ips4...)
	ips = append(ips, ips6...)
	if len(ips) > 0 {
		return ips, false, nil
	}
	if err4 != nil {
		return nil, false, err4
	}
	if err6 != nil {
		return nil, false, err6
	}
	return nil, nf4 || nf6, nil
}

func parseDNSResponseIPs(payload []byte, name dnsname.FQDN, qtype dnsmessage.Type) ([]netip.Addr, bool, error) {
	var p dnsmessage.Parser
	hdr, err := p.Start(payload)
	if err != nil {
		return nil, false, err
	}
	q, err := p.Question()
	if err != nil {
		return nil, false, err
	}
	if !strings.EqualFold(q.Name.String(), name.WithTrailingDot()) || q.Type != qtype {
		return nil, false, errors.New("dns response question mismatch")
	}
	if err := p.SkipAllQuestions(); err != nil {
		return nil, false, err
	}
	if hdr.RCode == dnsmessage.RCodeNameError {
		return nil, true, nil
	}
	if hdr.RCode != dnsmessage.RCodeSuccess {
		return nil, false, fmt.Errorf("dns rcode %v", hdr.RCode)
	}
	var out []netip.Addr
	for {
		ah, err := p.AnswerHeader()
		if err == dnsmessage.ErrSectionDone {
			break
		}
		if err != nil {
			return nil, false, err
		}
		switch ah.Type {
		case dnsmessage.TypeA:
			rec, err := p.AResource()
			if err != nil {
				return nil, false, err
			}
			if qtype == dnsmessage.TypeA {
				out = append(out, netip.AddrFrom4(rec.A))
			}
		case dnsmessage.TypeAAAA:
			rec, err := p.AAAAResource()
			if err != nil {
				return nil, false, err
			}
			if qtype == dnsmessage.TypeAAAA {
				ip := netip.AddrFrom16(rec.AAAA)
				if !ip.Is4In6() {
					out = append(out, ip)
				}
			}
		default:
			if err := p.SkipAnswer(); err != nil {
				return nil, false, err
			}
		}
	}
	return out, len(out) == 0, nil
}

// DialTailscale dials addr through Tailscale's userspace dialer (netstack + MagicDNS)
// when running, or falls back to the host network for non-Tailscale targets when
// disconnected. Tailscale targets (.ts.net / 100.64.0.0/10) fail with
// ERR_TAILNET_NOT_CONNECTED when Tailscale is not running.
func DialTailscale(ctx context.Context, network, addr string) (net.Conn, error) {
	a := activeApp.Load()
	if a == nil {
		return nil, fmt.Errorf("%s: libtailscale has not been started", ErrNotInitialized)
	}
	if err := a.waitReady(ctx); err != nil {
		return nil, err
	}
	return dialWithApp(ctx, a, network, addr)
}

func (a *App) waitReady(ctx context.Context) error {
	if a.readyCh != nil {
		select {
		case <-a.readyCh:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	done := make(chan struct{})
	go func() {
		a.ready.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func dialWithApp(ctx context.Context, a *App, network, addr string) (net.Conn, error) {
	if a.backend != nil && a.backend.State() == ipn.Running && a.dialer != nil {
		return a.dialer.UserDial(ctx, network, addr)
	}

	host := addr
	if h, _, err := net.SplitHostPort(addr); err == nil {
		host = h
	}
	if isTailscaleTarget(host) {
		stateStr := "Stopped"
		if a.backend != nil {
			stateStr = a.backend.State().String()
		}
		return nil, fmt.Errorf("%s: tailnet is not connected (state=%s)", ErrTailnetNotConnected, stateStr)
	}

	var d net.Dialer
	return d.DialContext(ctx, network, addr)
}

func isTailscaleTarget(host string) bool {
	trimmed := strings.TrimSpace(strings.TrimSuffix(host, "."))
	if trimmed == "" {
		return false
	}
	if ip, err := netip.ParseAddr(trimmed); err == nil {
		return tsaddr.IsTailscaleIP(ip.Unmap())
	}
	lower := strings.ToLower(trimmed)
	return strings.HasSuffix(lower, ".ts.net") || lower == "ts.net"
}
