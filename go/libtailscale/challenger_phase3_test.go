// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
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

func TestChallengerPhase3TaildropFilenameSanitizationAndCollisionStorm(t *testing.T) {
	dir := t.TempDir()
	ops, err := newLocalDirFileOps(dir)
	if err != nil {
		t.Fatalf("newLocalDirFileOps: %v", err)
	}

	// Adversarial path traversal, control chars, whitespace, and >255 length.
	badNames := []string{
		"",
		"   ",
		".",
		"..",
		"../secret.txt",
		"../../etc/passwd",
		"sub/dir/file.txt",
		`sub\file.txt`,
		" leading.txt",
		"trailing.txt ",
		"nul\x00byte.txt",
		"tab\tname.txt",
		"nl\nname.txt",
		"cr\rname.txt",
		"bad:colon.txt",
		"bad*star.txt",
		`bad"quote.txt`,
		"bad<lt>.txt",
		"bad>gt.txt",
		"bad|pipe.txt",
		strings.Repeat("a", 256),
		string([]byte{0xff, 0xfe, 'a'}),
	}
	for _, bad := range badNames {
		if _, _, err := ops.OpenWriter(bad, 0, 0o600); err == nil {
			t.Fatalf("OpenWriter(%q) unexpectedly succeeded", bad)
		}
		if _, err := ops.Rename(filepath.Join(dir, "x"), bad); err == nil {
			t.Fatalf("Rename(%q) unexpectedly succeeded", bad)
		}
		if err := ops.Remove(bad); err == nil {
			t.Fatalf("Remove(%q) unexpectedly succeeded", bad)
		}
	}

	// URL-encoded traversal %2f / %2e%2e must NOT traverse directories; stays flat inside dir.
	for _, encoded := range []string{"%2fetc%2fpasswd", "%2e%2e%2foutside.txt"} {
		wc, p, err := ops.OpenWriter(encoded+".peer1.partial", 0, 0o600)
		if err != nil {
			t.Fatalf("OpenWriter(%q): %v", encoded, err)
		}
		_, _ = wc.Write([]byte("flat"))
		_ = wc.Close()
		finalPath, err := ops.Rename(p, encoded)
		if err != nil {
			t.Fatalf("Rename(%q): %v", encoded, err)
		}
		if filepath.Dir(finalPath) != dir {
			t.Fatalf("escaped dir: got %q, want parent %q", finalPath, dir)
		}
	}

	// Exactly 255-byte filename: initial write succeeds; check collision behavior at 255 bytes.
	maxName := strings.Repeat("x", 251) + ".txt"
	wcMax, pMax, err := ops.OpenWriter("max.peer1.partial", 0, 0o600)
	if err != nil {
		t.Fatalf("OpenWriter max: %v", err)
	}
	_, _ = wcMax.Write([]byte("first"))
	_ = wcMax.Close()
	if _, err := ops.Rename(pMax, maxName); err != nil {
		t.Fatalf("Rename exact 255-byte name: %v", err)
	}
	// Collision with different content on a 255-byte filename must truncate stem rather than exceeding NAME_MAX (255 bytes):
	wcMax2, pMax2, err := ops.OpenWriter("max2.peer1.partial", 0, 0o600)
	if err != nil {
		t.Fatalf("OpenWriter max2: %v", err)
	}
	_, _ = wcMax2.Write([]byte("second"))
	_ = wcMax2.Close()
	finalMax2, err := ops.Rename(pMax2, maxName)
	if err != nil {
		t.Fatalf("255-byte collision Rename failed: %v", err)
	}
	if len(filepath.Base(finalMax2)) > 255 {
		t.Fatalf("255-byte collision Rename exceeded 255 bytes: %d", len(filepath.Base(finalMax2)))
	}

	// High-concurrency collision storm: 20 goroutines with mixed duplicate SHA-256 and unique contents.
	const totalWorkers = 20
	var wg sync.WaitGroup
	paths := make([]string, totalWorkers)
	errs := make([]error, totalWorkers)
	for i := 0; i < totalWorkers; i++ {
		i := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			wc, pp, wErr := ops.OpenWriter(fmt.Sprintf("storm.bin.w%d.partial", i), 0, 0o600)
			if wErr != nil {
				errs[i] = wErr
				return
			}
			// Even indices share identical bytes (dedup); odd indices have unique bytes (auto-rename).
			if i%2 == 0 {
				_, _ = wc.Write([]byte("identical-payload"))
			} else {
				_, _ = wc.Write([]byte(fmt.Sprintf("unique-payload-%d", i)))
			}
			if cErr := wc.Close(); cErr != nil {
				errs[i] = cErr
				return
			}
			np, rErr := ops.Rename(pp, "storm.bin")
			errs[i] = rErr
			paths[i] = np
		}()
	}
	wg.Wait()

	uniquePaths := make(map[string]int)
	for i := 0; i < totalWorkers; i++ {
		if errs[i] != nil {
			t.Fatalf("storm worker %d failed: %v", i, errs[i])
		}
		if filepath.Dir(paths[i]) != dir {
			t.Fatalf("storm worker %d escaped dir: %q", i, paths[i])
		}
		if i%2 == 1 {
			uniquePaths[paths[i]]++
		}
	}
	for p, cnt := range uniquePaths {
		if cnt != 1 {
			t.Fatalf("unique payload path %q overwritten/duplicated count=%d", p, cnt)
		}
	}
}

func TestChallengerPhase3NotifyingFileOpsZeroByteUnknownSizeAndResumeRace(t *testing.T) {
	dir := t.TempDir()
	inner, err := newLocalDirFileOps(dir)
	if err != nil {
		t.Fatal(err)
	}

	rxCB := newRecordingRxCB()
	SetTaildropCallback(rxCB)
	t.Cleanup(func() { SetTaildropCallback(nil) })

	var incomingMu sync.Mutex
	var incoming []ipn.PartialFile

	fops := newNotifyingFileOps(
		inner,
		func(id string) string { return "peer-" + id },
		func() []ipn.PartialFile {
			incomingMu.Lock()
			defer incomingMu.Unlock()
			return append([]ipn.PartialFile(nil), incoming...)
		},
	)
	fops.abortGrace = 25 * time.Millisecond

	// 1. DeclaredSize == 0 (0-byte file): must report totalBytes=0 and completed.
	incomingMu.Lock()
	incoming = []ipn.PartialFile{{
		Name:         "empty.txt",
		PartialPath:  filepath.Join(dir, "empty.txt.nA.partial"),
		DeclaredSize: 0,
	}}
	incomingMu.Unlock()

	wc0, p0, err := fops.OpenWriter("empty.txt.nA.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_ = wc0.Close()
	if _, err := fops.Rename(p0, "empty.txt"); err != nil {
		t.Fatal(err)
	}
	ev0 := rxCB.waitForState(t, "completed", time.Second)
	if ev0.TotalBytes != 0 || ev0.BytesReceived != 0 {
		t.Fatalf("0-byte DeclaredSize expected 0/0, got received=%d total=%d", ev0.BytesReceived, ev0.TotalBytes)
	}

	// 2. DeclaredSize == -1 (unknown): Rename fills totalBytes & bytesReceived from final stat.
	rxCB.mu.Lock()
	rxCB.events = nil
	rxCB.mu.Unlock()
	incomingMu.Lock()
	incoming = []ipn.PartialFile{{
		Name:         "unknown.bin",
		PartialPath:  filepath.Join(dir, "unknown.bin.nB.partial"),
		DeclaredSize: -1,
	}}
	incomingMu.Unlock()

	wcU, pU, err := fops.OpenWriter("unknown.bin.nB.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = wcU.Write([]byte("1234567"))
	_ = wcU.Close()
	if _, err := fops.Rename(pU, "unknown.bin"); err != nil {
		t.Fatal(err)
	}
	evU := rxCB.waitForState(t, "completed", time.Second)
	if evU.TotalBytes != 7 || evU.BytesReceived != 7 {
		t.Fatalf("unknown DeclaredSize expected 7/7 on completion, got received=%d total=%d", evU.BytesReceived, evU.TotalBytes)
	}

	// 3. Deterministic probe: stale abortTimer from first OpenWriter firing after resume OpenWriter
	// must NOT delete the active resumed receive state or suppress its completed event.
	rxCB.mu.Lock()
	rxCB.events = nil
	rxCB.mu.Unlock()
	fops.abortGrace = 5 * time.Second

	wc1, pResume, err := fops.OpenWriter("resume.bin.nC.partial", 0, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	fops.mu.Lock()
	st1 := fops.activeByPath[pResume]
	fops.mu.Unlock()
	_, _ = wc1.Write([]byte("part1"))
	_ = wc1.Close()

	wc2, pResume2, err := fops.OpenWriter("resume.bin.nC.partial", 5, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate stale timer from st1 firing right after st2 was registered.
	fops.fireAbortIfUnrenamed(st1)

	_, _ = wc2.Write([]byte("part2"))
	_ = wc2.Close()
	if _, err := fops.Rename(pResume2, "resume.bin"); err != nil {
		t.Fatal(err)
	}

	rxCB.waitForState(t, "completed", time.Second)
	rxCB.mu.Lock()
	for _, ev := range rxCB.events {
		if ev.FileName == "resume.bin" && ev.State == "error" {
			rxCB.mu.Unlock()
			t.Fatalf("stale abortTimer emitted spurious error for superseded receive: %+v", ev)
		}
	}
	rxCB.mu.Unlock()
}

func TestChallengerPhase3TaildropSendLargeSlowStreamAndHTTPStatusCodes(t *testing.T) {
	tmpDir := t.TempDir()
	// > 256 KiB payload to trigger multiple progress callbacks and verify no short timeout cutoff.
	payload := bytes.Repeat([]byte("chunked-taildrop-payload-0123456789ABCDEF"), 7000)
	srcPath := filepath.Join(tmpDir, "large;name#1?.bin")
	if err := os.WriteFile(srcPath, payload, 0o600); err != nil {
		t.Fatal(err)
	}

	online := true
	targets := []*apitype.FileTarget{
		{
			Node: &tailcfg.Node{
				ID:           7,
				StableID:     "nPeer7",
				ComputedName: "nas",
				Addresses:    []netip.Prefix{netip.MustParsePrefix("100.64.0.7/32")},
				Online:       &online,
			},
			PeerAPIURL: "http://100.64.0.7:49152/",
		},
	}

	// Validate send filename rejection edge cases (empty, traversal, %00, >255, .deleted, separators).
	badSendNames := []string{"", " ", ".", "..", "a/b", `a\b`, "x.partial", "x.deleted", "bad\x00.txt", strings.Repeat("b", 256), "bad:file.txt"}
	depsStub := taildropSendDeps{
		listTargets:      func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper { return roundTripFunc(func(r *http.Request) (*http.Response, error) { return nil, nil }) },
	}
	for _, bad := range badSendNames {
		if _, err := taildropSendFileWithDeps(depsStub, "nPeer7", srcPath, bad, "", nil); err == nil {
			t.Fatalf("taildropSendFileWithDeps(%q) should fail", bad)
		}
	}

	// 1. Slow chunked reader (>250ms total) verifying progress events and exact SHA-256 without timeout.
	var gotHash [sha256.Size]byte
	var gotEscapedPath string
	slowDeps := taildropSendDeps{
		listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				gotEscapedPath = r.URL.EscapedPath()
				h := sha256.New()
				buf := make([]byte, 32*1024)
				for {
					n, err := r.Body.Read(buf)
					if n > 0 {
						_, _ = h.Write(buf[:n])
						time.Sleep(25 * time.Millisecond)
					}
					if err == io.EOF {
						break
					}
					if err != nil {
						return nil, err
					}
				}
				copy(gotHash[:], h.Sum(nil))
				return &http.Response{
					StatusCode: http.StatusOK,
					Body:       io.NopCloser(strings.NewReader("")),
				}, nil
			})
		},
	}
	cbSlow := newRecordingSendCB()
	if _, err := taildropSendFileWithDeps(slowDeps, "nPeer7", srcPath, "large;name#1.bin", "tx-slow", cbSlow); err != nil {
		t.Fatal(err)
	}
	termSlow := cbSlow.waitTerminal(t, 5*time.Second)
	if termSlow.State != "completed" || termSlow.BytesSent != int64(len(payload)) {
		t.Fatalf("slow send failed: %+v", termSlow)
	}
	if gotHash != sha256.Sum256(payload) {
		t.Fatalf("SHA-256 mismatch on slow stream")
	}
	if gotEscapedPath != "/v0/put/large%3Bname%231.bin" {
		t.Fatalf("unexpected escaped path: %q", gotEscapedPath)
	}
	cbSlow.mu.Lock()
	runningCount := 0
	for _, ev := range cbSlow.events {
		if ev.State == "running" {
			runningCount++
		}
	}
	cbSlow.mu.Unlock()
	if runningCount < 2 {
		t.Fatalf("expected >= 2 running progress events for slow large payload, got %d", runningCount)
	}

	// 2. HTTP 413 and HTTP 500 error responses (with empty body fallback to StatusText).
	for _, code := range []int{http.StatusForbidden, http.StatusRequestEntityTooLarge, http.StatusInternalServerError} {
		code := code
		errDeps := taildropSendDeps{
			listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
			peerAPITransport: func() http.RoundTripper {
				return roundTripFunc(func(r *http.Request) (*http.Response, error) {
					_, _ = io.Copy(io.Discard, r.Body)
					return &http.Response{
						StatusCode: code,
						Body:       io.NopCloser(strings.NewReader("")),
					}, nil
				})
			},
		}
		cbErr := newRecordingSendCB()
		if _, err := taildropSendFileWithDeps(errDeps, "nPeer7", srcPath, "large.bin", fmt.Sprintf("tx-%d", code), cbErr); err != nil {
			t.Fatal(err)
		}
		term := cbErr.waitTerminal(t, 3*time.Second)
		if term.State != "error" || !strings.Contains(term.Detail, fmt.Sprintf("HTTP %d", code)) {
			t.Fatalf("HTTP %d expected error detail, got %+v", code, term)
		}
	}

	// 3. Mid-stream context cancellation while Transport is reading req.Body.
	var mu sync.Mutex
	cancels := make(map[string]context.CancelFunc)
	readingStarted := make(chan struct{})
	var once sync.Once
	cancelDeps := taildropSendDeps{
		listTargets: func() ([]*apitype.FileTarget, error) { return targets, nil },
		peerAPITransport: func() http.RoundTripper {
			return roundTripFunc(func(r *http.Request) (*http.Response, error) {
				buf := make([]byte, 16*1024)
				for {
					_, err := r.Body.Read(buf)
					once.Do(func() { close(readingStarted) })
					if err != nil {
						return nil, err
					}
					time.Sleep(15 * time.Millisecond)
				}
			})
		},
		registerCancel: func(id string, c context.CancelFunc) {
			mu.Lock()
			cancels[id] = c
			mu.Unlock()
		},
		unregisterCancel: func(id string) {
			mu.Lock()
			delete(cancels, id)
			mu.Unlock()
		},
	}
	cbCancel := newRecordingSendCB()
	if _, err := taildropSendFileWithDeps(cancelDeps, "nPeer7", srcPath, "large.bin", "tx-mid-cancel", cbCancel); err != nil {
		t.Fatal(err)
	}
	<-readingStarted
	mu.Lock()
	cancelFn := cancels["tx-mid-cancel"]
	mu.Unlock()
	if cancelFn == nil {
		t.Fatal("cancel function missing")
	}
	cancelFn()
	termCancel := cbCancel.waitTerminal(t, 3*time.Second)
	if termCancel.State != "cancelled" {
		t.Fatalf("expected cancelled, got %+v", termCancel)
	}
	if errors.Is(nil, context.Canceled) {
		t.Fatal("unreachable")
	}
}

func TestChallengerPhase3ValidateControlURLEdgeCases(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"http://[::1]:8080/", "http://[::1]:8080"},
		{"https://[::1]:8443/sub/path///", "https://[::1]:8443/sub/path"},
		{"  https://hs.example.com:8443/  ", "https://hs.example.com:8443"},
		{"https://hs.example.com/?foo=bar#baz", "https://hs.example.com?foo=bar#baz"},
	}
	for _, tc := range valid {
		got, err := ValidateControlURL(tc.in)
		if err != nil || got != tc.want {
			t.Fatalf("ValidateControlURL(%q) = (%q, %v), want (%q, nil)", tc.in, got, err, tc.want)
		}
	}

	invalid := []string{
		"ws://headscale.example.com",
		"javascript:alert(1)",
		"file:///etc/passwd",
		"https://user@",
		"https://user:pass@",
		"https://:8080",
		"https://[::1",
		"https://hs.example.com/\nfoo",
		"https://hs .example.com",
	}
	for _, raw := range invalid {
		if got, err := ValidateControlURL(raw); err == nil || !strings.Contains(err.Error(), errCodeInvalidControlURL) {
			t.Fatalf("ValidateControlURL(%q) = (%q, %v), expected %s", raw, got, err, errCodeInvalidControlURL)
		}
	}
}
