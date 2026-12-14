package libtailscale

import (
	"net/netip"
	"reflect"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

func TestPopulatePeerStatusEndpoints_FillsMissingAddrs(t *testing.T) {
	ps := &ipnstate.PeerStatus{}
	node := (&tailcfg.Node{
		Endpoints: []netip.AddrPort{
			netip.MustParseAddrPort("8.135.37.124:41641"),
			netip.MustParseAddrPort("172.26.182.190:41641"),
		},
	}).View()

	populatePeerStatusEndpoints(ps, node, nil)

	want := []string{"8.135.37.124:41641", "172.26.182.190:41641"}
	if !reflect.DeepEqual(ps.Addrs, want) {
		t.Fatalf("got Addrs=%v, want %v", ps.Addrs, want)
	}
}

func TestPopulatePeerStatusEndpoints_PreservesExistingAddrs(t *testing.T) {
	existing := []string{"10.0.0.130:41641"}
	ps := &ipnstate.PeerStatus{Addrs: existing}
	node := (&tailcfg.Node{
		Endpoints: []netip.AddrPort{
			netip.MustParseAddrPort("8.135.37.124:41641"),
		},
	}).View()

	populatePeerStatusEndpoints(ps, node, nil)

	if !reflect.DeepEqual(ps.Addrs, existing) {
		t.Fatalf("expected existing Addrs %v to be preserved, got %v", existing, ps.Addrs)
	}
}
