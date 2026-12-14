// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/ipn"
	"tailscale.com/tailcfg"
)

type recordedRxEvent struct {
	TransferID    string
	FileName      string
	SenderName    string
	SenderID      string
	LocalPath     string
	BytesReceived int64
	TotalBytes    int64
	State         string
	Detail        string
}

type recordingTaildropRxCB struct {
	mu       sync.Mutex
	events   []recordedRxEvent
	notifyCh chan struct{}
}

func newRecordingRxCB() *recordingTaildropRxCB {
	return &recordingTaildropRxCB{notifyCh: make(chan struct{})}
}

func (r *recordingTaildropRxCB) OnTaildropReceiveEvent(
	transferID, fileName, senderName, senderID, localPath string,
	bytesReceived, totalBytes int64,
	state, detail string,
) {
	r.mu.Lock()
	r.events = append(r.events, recordedRxEvent{
		TransferID:    transferID,
		FileName:      fileName,
		SenderName:    senderName,
		SenderID:      senderID,
		LocalPath:     localPath,
		BytesReceived: bytesReceived,
		TotalBytes:    totalBytes,
		State:         state,
		Detail:        detail,
	})
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
	r.mu.Unlock()
}

func (r *recordingTaildropRxCB) waitForState(t *testing.T, state string, timeout time.Duration) recordedRxEvent {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		r.mu.Lock()
		for _, ev := range r.events {
			if ev.State == state {
				r.mu.Unlock()
				return ev
			}
		}
		ch := r.notifyCh
		r.mu.Unlock()

		rem := time.Until(deadline)
		if rem <= 0 {
			r.mu.Lock()
			evs := append([]recordedRxEvent(nil), r.events...)
			r.mu.Unlock()
			t.Fatalf("timed out waiting for receive state %q (events=%+v)", state, evs)
		}
		timer := time.NewTimer(rem)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
		}
	}
}

type recordedSendEvent struct {
	TransferID string
	PeerID     string
	PeerName   string
	FileName   string
	LocalPath  string
	BytesSent  int64
	TotalBytes int64
	State      string
	Detail     string
}

type recordingTaildropSendCB struct {
	mu       sync.Mutex
	events   []recordedSendEvent
	notifyCh chan struct{}
}

func newRecordingSendCB() *recordingTaildropSendCB {
	return &recordingTaildropSendCB{notifyCh: make(chan struct{})}
}

func (r *recordingTaildropSendCB) OnTaildropSendProgress(
	transferID, peerID, peerName, fileName, localPath string,
	bytesSent, totalBytes int64,
	state, detail string,
) {
	r.mu.Lock()
	r.events = append(r.events, recordedSendEvent{
		TransferID: transferID,
		PeerID:     peerID,
		PeerName:   peerName,
		FileName:   fileName,
		LocalPath:  localPath,
		BytesSent:  bytesSent,
		TotalBytes: totalBytes,
		State:      state,
		Detail:     detail,
	})
	close(r.notifyCh)
	r.notifyCh = make(chan struct{})
	r.mu.Unlock()
}

func (r *recordingTaildropSendCB) waitTerminal(t *testing.T, timeout time.Duration) recordedSendEvent {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		r.mu.Lock()
		for _, ev := range r.events {
			if ev.State == "completed" || ev.State == "cancelled" || ev.State == "error" {
				r.mu.Unlock()
				return ev
			}
		}
		ch := r.notifyCh
		r.mu.Unlock()

		rem := time.Until(deadline)
		if rem <= 0 {
			r.mu.Lock()
			evs := append([]recordedSendEvent(nil), r.events...)
			r.mu.Unlock()
			t.Fatalf("timed out waiting for terminal send event (events=%+v)", evs)
		}
		timer := time.NewTimer(rem)
		select {
		case <-ch:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func TestResolveAndGetTaildropDir(t *testing.T) {
	if got := resolveTaildropDir("/storage/emulated/0/tsmax", "/data/user/0/tsmax"); got != filepath.Join("/storage/emulated/0/tsmax", "taildrop") {
		t.Fatalf("resolveTaildropDir primary = %q", got)
	}
	if got := resolveTaildropDir("   ", "/data/user/0/tsmax"); got != filepath.Join("/data/user/0/tsmax", "taildrop") {
		t.Fatalf("resolveTaildropDir fallback = %q", got)
	}
	if got := resolveTaildropDir("", ""); got != "" {
		t.Fatalf("resolveTaildropDir empty = %q, want empty", got)
	}

	prev := activeApp.Swap(&App{directFileRoot: "/tmp/df", dataDir: "/tmp/dd"})
	t.Cleanup(func() { activeApp.Store(prev) })
	if got := GetTaildropDir(); got != filepath.Join("/tmp/df", "taildrop") {
		t.Fatalf("GetTaildropDir = %q", got)
	}
}

func TestLocalDirFileOpsCollisionsDedupAndSafety(t *testing.T) {
	dir := t.TempDir()
	ops, err := newLocalDirFileOps(dir)
	if err != nil {
		t.Fatalf("newLocalDirFileOps: %v", err)
	}

	// Path traversal rejection.
	for _, bad := range []string{"", ".", "..", "../evil", "sub/file", `a\b`, "a:b", "nul\x00name"} {
		if _, _, err := ops.OpenWriter(bad, 0, 0o600); err == nil {
			t.Fatalf("OpenWriter(%q) should fail", bad)
		}
		if _, err := ops.Rename(filepath.Join(dir, "x"), bad); err == nil {
			t.Fatalf("Rename to %q should fail", bad)
		}
	}

	// Stale partial truncation when offset == 0.
	wc, p1, err := ops.OpenWriter("note.txt.n1.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = wc.Write([]byte("stale-longer-content"))
	_ = wc.Close()
	wc, p1, err = ops.OpenWriter("note.txt.n1.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = wc.Write([]byte("fresh"))
	_ = wc.Close()

	final1, err := ops.Rename(p1, "note.txt")
	if err != nil {
		t.Fatalf("Rename 1: %v", err)
	}
	if filepath.Base(final1) != "note.txt" {
		t.Fatalf("expected note.txt, got %q", final1)
	}

	// Duplicate content -> deduped cleanly.
	wcDup, pDup, err := ops.OpenWriter("note.txt.n2.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = wcDup.Write([]byte("fresh"))
	_ = wcDup.Close()
	finalDup, err := ops.Rename(pDup, "note.txt")
	if err != nil {
		t.Fatalf("Rename dup: %v", err)
	}
	if finalDup != final1 {
		t.Fatalf("expected dedup path %q, got %q", final1, finalDup)
	}
	if _, err := os.Stat(pDup); !os.IsNotExist(err) {
		t.Fatalf("expected partial file %q to be removed on dedup", pDup)
	}

	// Different content -> auto-rename to note (1).txt, note (2).txt concurrently.
	const workers = 6
	var wg sync.WaitGroup
	results := make([]string, workers)
	for i := 0; i < workers; i++ {
		i := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			w, pp, wErr := ops.OpenWriter(
				"note.txt.worker"+string(rune('A'+i))+".partial", 0, 0o600,
			)
			if wErr != nil {
				t.Errorf("OpenWriter worker %d: %v", i, wErr)
				return
			}
			_, _ = w.Write([]byte{byte('0' + i), 'x', 'y'})
			_ = w.Close()
			np, rErr := ops.Rename(pp, "note.txt")
			if rErr != nil {
				t.Errorf("Rename worker %d: %v", i, rErr)
				return
			}
			results[i] = filepath.Base(np)
		}()
	}
	wg.Wait()

	seen := make(map[string]bool)
	for i, name := range results {
		if name == "" || name == "note.txt" || seen[name] {
			t.Fatalf("unexpected collision rename result[%d]=%q (all=%v)", i, name, results)
		}
		seen[name] = true
	}

	// UTF-8 multi-byte 255-byte collision truncation preserves valid UTF-8 and <= 255 bytes.
	utf8Max := strings.Repeat("中", 83) + "ab.txt" // 83*3 + 2 + 4 = 255 bytes
	c1 := nextCollisionFilename(utf8Max)
	if len(c1) > 255 || !strings.HasSuffix(c1, " (1).txt") {
		t.Fatalf("unexpected utf8 collision name: len=%d name=%q", len(c1), c1)
	}
	if _, err := joinTaildropDir(dir, c1); err != nil {
		t.Fatalf("joinTaildropDir(%q) failed: %v", c1, err)
	}
	c2 := nextCollisionFilename(c1)
	if len(c2) > 255 || !strings.HasSuffix(c2, " (2).txt") {
		t.Fatalf("unexpected utf8 second collision name: len=%d name=%q", len(c2), c2)
	}
}

func TestNotifyingFileOpsSuccessAndAbortWithoutRename(t *testing.T) {
	dir := t.TempDir()
	inner, err := newLocalDirFileOps(dir)
	if err != nil {
		t.Fatal(err)
	}

	rxCB := newRecordingRxCB()
	SetTaildropCallback(rxCB)
	t.Cleanup(func() { SetTaildropCallback(nil) })

	incoming := []ipn.PartialFile{
		{
			Name:         "archive.tar.gz",
			PartialPath:  filepath.Join(dir, "archive.tar.gz.nPeerABC.partial"),
			DeclaredSize: 12,
		},
	}
	fops := newNotifyingFileOps(
		inner,
		func(id string) string {
			if id == "nPeerABC" {
				return "pixel-8"
			}
			return ""
		},
		func() []ipn.PartialFile { return incoming },
	)
	fops.abortGrace = 20 * time.Millisecond

	// 1. Success path: OpenWriter -> Write -> Close -> Rename (no spurious error).
	wc, partialPath, err := fops.OpenWriter("archive.tar.gz.nPeerABC.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := wc.Write([]byte("hello-")); err != nil {
		t.Fatal(err)
	}
	if _, err := wc.Write([]byte("world!")); err != nil {
		t.Fatal(err)
	}
	if err := wc.Close(); err != nil {
		t.Fatal(err)
	}
	// Idempotent double close (matches taildrop/send.go defer wc.Close()).
	if err := wc.Close(); err != nil {
		t.Fatal(err)
	}
	finalPath, err := fops.Rename(partialPath, "archive.tar.gz")
	if err != nil {
		t.Fatal(err)
	}
	doneEv := rxCB.waitForState(t, "completed", time.Second)
	if doneEv.SenderID != "nPeerABC" || doneEv.SenderName != "pixel-8" || doneEv.TotalBytes != 12 || doneEv.LocalPath != finalPath {
		t.Fatalf("unexpected completed event: %+v", doneEv)
	}
	time.Sleep(40 * time.Millisecond)
	rxCB.mu.Lock()
	for _, ev := range rxCB.events {
		if ev.State == "error" {
			rxCB.mu.Unlock()
			t.Fatalf("unexpected error event on successful receive: %+v", ev)
		}
	}
	rxCB.events = nil
	rxCB.mu.Unlock()

	// 2. Abort path: OpenWriter -> Write -> Close WITHOUT Rename emits state="error".
	wc2, _, err := fops.OpenWriter("aborted.bin.nPeerXYZ.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = wc2.Write([]byte("partial-bytes"))
	if err := wc2.Close(); err != nil {
		t.Fatal(err)
	}
	errEv := rxCB.waitForState(t, "error", time.Second)
	if errEv.FileName != "aborted.bin" || errEv.SenderID != "nPeerXYZ" || errEv.Detail != "transfer aborted before completion" {
		t.Fatalf("unexpected abort event: %+v", errEv)
	}
	if errEv.TotalBytes != -1 {
		t.Fatalf("expected unknown totalBytes=-1, got %d", errEv.TotalBytes)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestTaildropSendFileValidationSuccessErrorsAndCancel(t *testing.T) {
	tmpDir := t.TempDir()
	payload := bytes.Repeat([]byte("taildrop-data-"), 8192)
	srcPath := filepath.Join(tmpDir, "my photo.jpg")
	if err := os.WriteFile(srcPath, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	online := true
	targets := []*apitype.FileTarget{
		{
			Node: &tailcfg.Node{
				ID:           42,
				StableID:     "nTargetStable",
				ComputedName: "macbook",
				Addresses:    []netip.Prefix{netip.MustParsePrefix("100.64.0.9/32")},
				Online:       &online,
			},
			PeerAPIURL: "http://100.64.0.9:49152",
		},
	}

	var mu sync.Mutex
	cancels := make(map[string]context.CancelFunc)
	reg := func(id string, c context.CancelFunc) {
		mu.Lock()
		cancels[id] = c
		mu.Unlock()
	}
	unreg := func(id string) {
		mu.Lock()
		delete(cancels, id)
		mu.Unlock()
	}

	// Validation errors.
	badDeps := taildropSendDeps{
		listTargets:      func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper { return roundTripFunc(func(r *http.Request) (*http.Response, error) { return nil, nil }) },
		registerCancel:   reg,
		unregisterCancel: unreg,
	}
	for _, badName := range []string{"", ".", "..", "a/b.txt", `a\b.txt`, "foo.partial"} {
		if _, err := taildropSendFileWithDeps(badDeps, "nTargetStable", srcPath, badName, "", nil); err == nil {
			t.Fatalf("expected error for bad fileName %q", badName)
		}
	}
	if _, err := taildropSendFileWithDeps(badDeps, "unknown-peer", srcPath, "my photo.jpg", "", nil); err == nil || !strings.Contains(err.Error(), errCodeTaildropTargetNotFound) {
		t.Fatalf("expected %s, got %v", errCodeTaildropTargetNotFound, err)
	}

	// 1. Successful PUT matched by numeric NodeID, verifies escaped path, ContentLength, and SHA-256.
	var gotURL string
	var gotLen int64
	var gotSum [sha256.Size]byte
	okDeps := taildropSendDeps{
		listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				gotURL = r.URL.String()
				gotLen = r.ContentLength
				b, err := io.ReadAll(r.Body)
				if err != nil {
					return nil, err
				}
				gotSum = sha256.Sum256(b)
				return &http.Response{
					StatusCode: http.StatusOK,
					Body:       io.NopCloser(strings.NewReader("{}\n")),
				}, nil
			})
		},
		registerCancel:   reg,
		unregisterCancel: unreg,
	}
	cb1 := newRecordingSendCB()
	tid1, err := taildropSendFileWithDeps(okDeps, "42", srcPath, "my photo.jpg", "tx-ok-1", cb1)
	if err != nil || tid1 != "tx-ok-1" {
		t.Fatalf("send ok failed: tid=%q err=%v", tid1, err)
	}
	term1 := cb1.waitTerminal(t, 3*time.Second)
	if term1.State != "completed" || term1.BytesSent != int64(len(payload)) || term1.PeerID != "nTargetStable" || term1.PeerName != "macbook" {
		t.Fatalf("unexpected completed send event: %+v", term1)
	}
	if gotURL != "http://100.64.0.9:49152/v0/put/my%20photo.jpg" || gotLen != int64(len(payload)) || gotSum != sha256.Sum256(payload) {
		t.Fatalf("PUT mismatch: url=%q len=%d", gotURL, gotLen)
	}

	// 2. HTTP >= 400 error handling.
	errDeps := taildropSendDeps{
		listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				_, _ = io.Copy(io.Discard, r.Body)
				return &http.Response{
					StatusCode: http.StatusForbidden,
					Body:       io.NopCloser(strings.NewReader("taildrop disabled")),
				}, nil
			})
		},
		registerCancel:   reg,
		unregisterCancel: unreg,
	}
	cb2 := newRecordingSendCB()
	if _, err := taildropSendFileWithDeps(errDeps, "nTargetStable", srcPath, "my photo.jpg", "tx-err-1", cb2); err != nil {
		t.Fatal(err)
	}
	term2 := cb2.waitTerminal(t, 3*time.Second)
	if term2.State != "error" || !strings.Contains(term2.Detail, "403") || !strings.Contains(term2.Detail, "taildrop disabled") {
		t.Fatalf("unexpected HTTP error terminal event: %+v", term2)
	}

	// 3. Cancellation in flight.
	startedCh := make(chan struct{})
	cancelDeps := taildropSendDeps{
		listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				close(startedCh)
				<-r.Context().Done()
				return nil, r.Context().Err()
			})
		},
		registerCancel:   reg,
		unregisterCancel: unreg,
	}
	cb3 := newRecordingSendCB()
	if _, err := taildropSendFileWithDeps(cancelDeps, "nTargetStable", srcPath, "my photo.jpg", "tx-cancel-1", cb3); err != nil {
		t.Fatal(err)
	}
	<-startedCh
	mu.Lock()
	cFn := cancels["tx-cancel-1"]
	mu.Unlock()
	if cFn == nil {
		t.Fatal("expected cancel func registered")
	}
	cFn()
	term3 := cb3.waitTerminal(t, 3*time.Second)
	if term3.State != "cancelled" {
		t.Fatalf("expected cancelled state, got %+v", term3)
	}

	// Verify marshalTaildropTargets JSON schema.
	targetsJSON, err := marshalTaildropTargets(targets)
	if err != nil {
		t.Fatal(err)
	}
	var parsed []taildropTargetJSON
	if err := json.Unmarshal([]byte(targetsJSON), &parsed); err != nil || len(parsed) != 1 {
		t.Fatalf("unmarshal targetsJSON: %v (%s)", err, targetsJSON)
	}
	if parsed[0].StableID != "nTargetStable" || parsed[0].NodeID != "42" || !parsed[0].Online || parsed[0].TailscaleIPs[0] != "100.64.0.9" {
		t.Fatalf("unexpected target JSON: %+v", parsed[0])
	}
}

func TestValidateControlURL(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"", ""},
		{"   \t  ", ""},
		{"https://headscale.example.com", "https://headscale.example.com"},
		{"https://headscale.example.com///", "https://headscale.example.com"},
		{"HTTPS://hs.example.com/custom/", "https://hs.example.com/custom"},
		{"http://10.0.0.5:8080/", "http://10.0.0.5:8080"},
		{"https://[2001:db8::1]:8443/", "https://[2001:db8::1]:8443"},
	}
	for _, tc := range valid {
		got, err := ValidateControlURL(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ValidateControlURL(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{
		"headscale.example.com",
		"ftp://headscale.example.com",
		"https://",
		"https://:8080",
		"https://foo bar.example.com",
		"http://hs.example.com/a\tb",
	}
	for _, raw := range invalid {
		if _, err := ValidateControlURL(raw); err == nil || !strings.Contains(err.Error(), errCodeInvalidControlURL) {
			t.Fatalf("ValidateControlURL(%q) expected %s, got %v", raw, errCodeInvalidControlURL, err)
		}
	}
}

type fakeAuthKeyBackend struct {
	currentID   ipn.ProfileID
	newID       ipn.ProfileID
	prefs       *ipn.Prefs
	newCalls    int
	delCalls    []ipn.ProfileID
	switchCalls []ipn.ProfileID
	startOpts   []ipn.Options
	startErr    error
}

func (f *fakeAuthKeyBackend) CurrentProfile() ipn.LoginProfileView {
	return (&ipn.LoginProfile{ID: f.currentID}).View()
}

func (f *fakeAuthKeyBackend) NewProfile() error {
	f.newCalls++
	if f.newID != "" {
		f.currentID = f.newID
	} else {
		f.currentID = "prof-new"
	}
	return nil
}

func (f *fakeAuthKeyBackend) DeleteProfile(p ipn.ProfileID) error {
	f.delCalls = append(f.delCalls, p)
	return nil
}

func (f *fakeAuthKeyBackend) SwitchProfile(p ipn.ProfileID) error {
	f.switchCalls = append(f.switchCalls, p)
	f.currentID = p
	return nil
}

func (f *fakeAuthKeyBackend) Prefs() ipn.PrefsView {
	if f.prefs == nil {
		return ipn.PrefsView{}
	}
	return f.prefs.View()
}

func (f *fakeAuthKeyBackend) Start(opts ipn.Options) error {
	f.startOpts = append(f.startOpts, opts)
	if f.startErr == nil && opts.UpdatePrefs != nil {
		f.prefs = opts.UpdatePrefs.Clone()
	}
	return f.startErr
}

type fakeInteractiveLoginBackend struct {
	fakeAuthKeyBackend
	loginCalls int
	loginErr   error
}

func (f *fakeInteractiveLoginBackend) StartLoginInteractive(_ context.Context) error {
	f.loginCalls++
	return f.loginErr
}

func TestBeginInteractiveLoginStartsStoppedBackendAndAppliesControlURL(t *testing.T) {
	p := ipn.NewPrefs()
	p.WantRunning = false
	p.LoggedOut = true
	p.ControlURL = "https://old-hs.example.com"

	fb := &fakeInteractiveLoginBackend{
		fakeAuthKeyBackend: fakeAuthKeyBackend{prefs: p},
	}

	// Custom ControlURL with applyControlURL=true updates prefs, sets WantRunning=true,
	// clears LoggedOut, calls Start, and calls StartLoginInteractive.
	if err := beginInteractiveLoginBackend(context.Background(), fb, "https://hs.example.com", true); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(fb.startOpts) != 1 || fb.loginCalls != 1 {
		t.Fatalf("expected 1 Start and 1 StartLoginInteractive, got start=%d login=%d", len(fb.startOpts), fb.loginCalls)
	}
	up := fb.startOpts[0].UpdatePrefs
	if up == nil || !up.WantRunning || up.LoggedOut || up.ControlURL != "https://hs.example.com" {
		t.Fatalf("unexpected prefs passed to Start: %+v", up)
	}

	// Subsequent call with applyControlURL=false preserves existing ControlURL.
	if err := beginInteractiveLoginBackend(context.Background(), fb, "", false); err != nil {
		t.Fatalf("unexpected error on second login: %v", err)
	}
	if len(fb.startOpts) != 2 || fb.loginCalls != 2 {
		t.Fatalf("expected 2 Start and 2 StartLoginInteractive, got start=%d login=%d", len(fb.startOpts), fb.loginCalls)
	}
	if fb.startOpts[1].UpdatePrefs.ControlURL != "https://hs.example.com" {
		t.Fatalf("expected ControlURL preserved when applyControlURL=false, got %q", fb.startOpts[1].UpdatePrefs.ControlURL)
	}
}

func TestStartProfileWithAuthKeyValidationAndRollback(t *testing.T) {
	// 1. Invalid inputs must fail BEFORE calling NewProfile().
	fb := &fakeAuthKeyBackend{currentID: "prof-orig", prefs: ipn.NewPrefs()}
	if err := startProfileWithAuthKeyBackend(fb, "https://hs.example.com", "   ", true); err == nil {
		t.Fatal("expected error for blank authKey")
	}
	if err := startProfileWithAuthKeyBackend(fb, "not-a-url", "tskey-auth-123", true); err == nil {
		t.Fatal("expected error for invalid controlURL")
	}
	if fb.newCalls != 0 || len(fb.startOpts) != 0 {
		t.Fatalf("NewProfile/Start must not be called on validation error: newCalls=%d startOpts=%d", fb.newCalls, len(fb.startOpts))
	}

	// 2. Success with createNewProfile=false passes UpdatePrefs + AuthKey directly to Start.
	if err := startProfileWithAuthKeyBackend(fb, "https://hs.example.com/", " tskey-auth-xyz ", false); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if fb.newCalls != 0 || len(fb.startOpts) != 1 {
		t.Fatalf("expected 0 NewProfile and 1 Start call, got newCalls=%d start=%d", fb.newCalls, len(fb.startOpts))
	}
	opts := fb.startOpts[0]
	if opts.AuthKey != "tskey-auth-xyz" || opts.UpdatePrefs == nil || opts.UpdatePrefs.ControlURL != "https://hs.example.com" || !opts.UpdatePrefs.WantRunning || opts.UpdatePrefs.LoggedOut {
		t.Fatalf("unexpected ipn.Options passed to Start: %+v", opts)
	}

	// 3. Synchronous Start failure with createNewProfile=true rolls back new profile and switches back.
	fbFail := &fakeAuthKeyBackend{
		currentID: "prof-orig",
		newID:     "prof-temp",
		prefs:     ipn.NewPrefs(),
		startErr:  errors.New("dial control failed"),
	}
	err := startProfileWithAuthKeyBackend(fbFail, "", "tskey-auth-fail", true)
	if err == nil || !strings.Contains(err.Error(), "dial control failed") {
		t.Fatalf("expected Start error, got %v", err)
	}
	if len(fbFail.delCalls) != 1 || fbFail.delCalls[0] != "prof-temp" {
		t.Fatalf("expected DeleteProfile(prof-temp), got %v", fbFail.delCalls)
	}
	if len(fbFail.switchCalls) != 1 || fbFail.switchCalls[0] != "prof-orig" || fbFail.currentID != "prof-orig" {
		t.Fatalf("expected rollback SwitchProfile(prof-orig), got switchCalls=%v current=%q", fbFail.switchCalls, fbFail.currentID)
	}
}
