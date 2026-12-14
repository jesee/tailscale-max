package tsmaxcore

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestChallengerPhase2SftpPathAndMkdirValidation(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	rootDir := t.TempDir()
	subDir := filepath.Join(rootDir, "a", "b")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatal(err)
	}

	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{AllowNoAuth: true})
	connID, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect: %v", err)
	}
	t.Cleanup(func() { _ = SftpDisconnect(connID) })
	p2CB.waitSftpState(t, connID, StateConnected, 3*time.Second)

	// cleanSftpPath must handle leading whitespace consistently with TrimSpace
	got, err := cleanSftpPath(" "+subDir, rootDir, true)
	if err != nil {
		t.Fatalf("cleanSftpPath(%q): %v", " "+subDir, err)
	}
	if got != subDir {
		t.Fatalf("cleanSftpPath(%q) = %q, want %q", " "+subDir, got, subDir)
	}

	// SftpMkdir with empty/whitespace path must return ERR_SFTP_INVALID_PATH (consistent with Delete/Rename/Read/Write)
	for _, empty := range []string{"", "   "} {
		if err := SftpMkdir(connID, empty); err == nil || !strings.Contains(err.Error(), ErrSftpInvalidPath) {
			t.Fatalf("SftpMkdir(%q) expected %s, got %v", empty, ErrSftpInvalidPath, err)
		}
	}

	// Weird POSIX paths & root rejection
	if listJSON, err := SftpListDir(connID, rootDir+"//a/../a//b/"); err != nil {
		t.Fatalf("SftpListDir weird POSIX path: %v", err)
	} else {
		var resp sftpListResponse
		_ = json.Unmarshal([]byte(listJSON), &resp)
		if resp.Path != subDir {
			t.Fatalf("expected cleaned path %q, got %q", subDir, resp.Path)
		}
	}
	for _, bad := range []string{"//", "///", "/a/..", "/a/../"} {
		if err := SftpDelete(connID, bad, true); err == nil || !strings.Contains(err.Error(), ErrSftpInvalidPath) {
			t.Fatalf("SftpDelete(%q) expected %s, got %v", bad, ErrSftpInvalidPath, err)
		}
	}
}

func TestChallengerPhase2SftpTextBoundariesAndConcurrentTransfers(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	rootDir := t.TempDir()
	localDir := t.TempDir()

	if err := os.WriteFile(filepath.Join(rootDir, "empty.txt"), nil, 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "exact512k.txt"), bytes.Repeat([]byte("x"), 512*1024), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "over512k.txt"), bytes.Repeat([]byte("y"), 512*1024+1), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "badutf8.txt"), []byte{0xff, 0xfe, 0x41}, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(rootDir, "nul.txt"), []byte("abc\x00def"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv := startTestSFTPServer(t, rootDir, testSSHServerConfig{AllowNoAuth: true})
	connID, err := SftpConnect(fmt.Sprintf(`{"host":%q,"port":%d,"username":"u","authMode":"tailscale","keepaliveIntervalSec":0}`, srv.host, srv.port))
	if err != nil {
		t.Fatalf("SftpConnect: %v", err)
	}
	t.Cleanup(func() { _ = SftpDisconnect(connID) })
	p2CB.waitSftpState(t, connID, StateConnected, 3*time.Second)

	if _, err := SftpReadTextFile(connID, filepath.Join(rootDir, "exact512k.txt"), 0); err != nil {
		t.Fatalf("exact 512 KiB failed: %v", err)
	}
	if _, err := SftpReadTextFile(connID, filepath.Join(rootDir, "over512k.txt"), 0); err == nil || !strings.Contains(err.Error(), ErrSftpFileTooLarge) {
		t.Fatalf("expected %s, got %v", ErrSftpFileTooLarge, err)
	}
	if _, err := SftpReadTextFile(connID, filepath.Join(rootDir, "badutf8.txt"), 0); err == nil || !strings.Contains(err.Error(), ErrSftpBinaryFile) {
		t.Fatalf("expected %s for invalid UTF-8, got %v", ErrSftpBinaryFile, err)
	}
	if _, err := SftpReadTextFile(connID, filepath.Join(rootDir, "nul.txt"), 0); err == nil || !strings.Contains(err.Error(), ErrSftpBinaryFile) {
		t.Fatalf("expected %s for NUL byte, got %v", ErrSftpBinaryFile, err)
	}

	payload := bytes.Repeat([]byte("0123456789abcdef"), 32*1024)
	wantSum := sha256.Sum256(payload)
	localSrc := filepath.Join(localDir, "src.bin")
	if err := os.WriteFile(localSrc, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	remoteSrc := filepath.Join(rootDir, "shared-dl.bin")
	if err := os.WriteFile(remoteSrc, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	const n = 10
	var wg sync.WaitGroup
	upIDs := make([]string, n)
	dlIDs := make([]string, n)
	for i := 0; i < n; i++ {
		i := i
		wg.Add(2)
		go func() {
			defer wg.Done()
			if id, err := SftpUpload(connID, localSrc, filepath.Join(rootDir, fmt.Sprintf("up-%d.bin", i)), ""); err == nil {
				upIDs[i] = id
				if i%3 == 0 {
					_ = SftpCancelTransfer(id)
				}
			}
		}()
		go func() {
			defer wg.Done()
			if id, err := SftpDownload(connID, remoteSrc, filepath.Join(localDir, fmt.Sprintf("dl-%d.bin", i)), ""); err == nil {
				dlIDs[i] = id
				if i%4 == 0 {
					_ = SftpCancelTransfer(id)
				}
			}
		}()
	}
	wg.Wait()

	p2CB.waitFor(t, 15*time.Second, "all concurrent transfers terminal", func() bool {
		term := make(map[string]string)
		for _, tr := range p2CB.transfers {
			if tr.State == SftpTransferStateCompleted || tr.State == SftpTransferStateCancelled || tr.State == SftpTransferStateError {
				term[tr.TransferID] = tr.State
			}
		}
		for _, id := range upIDs {
			if id != "" && term[id] == "" {
				return false
			}
		}
		for _, id := range dlIDs {
			if id != "" && term[id] == "" {
				return false
			}
		}
		return true
	})

	for i := 0; i < n; i++ {
		if i%4 == 0 {
			continue
		}
		got, err := os.ReadFile(filepath.Join(localDir, fmt.Sprintf("dl-%d.bin", i)))
		if err != nil {
			t.Fatalf("read dl-%d.bin: %v", i, err)
		}
		if sha256.Sum256(got) != wantSum {
			t.Fatalf("checksum mismatch for dl-%d.bin", i)
		}
	}
}

func TestChallengerPhase2PortForwardHalfCloseAndStoppedActiveCount(t *testing.T) {
	ks := newMockKeyStore()
	stage1CB := newRecordingCallback()
	p2CB := newRecordingPhase2Callback()
	SetPhase2EventCallback(p2CB)
	t.Cleanup(func() { SetPhase2EventCallback(nil) })
	initTestSSHManager(t, t.TempDir(), ks, stage1CB)

	holdLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer holdLn.Close()
	accepted := make(chan struct{}, 4)
	go func() {
		for {
			c, err := holdLn.Accept()
			if err != nil {
				return
			}
			accepted <- struct{}{}
			go func(conn net.Conn) {
				defer conn.Close()
				_, _ = io.Copy(io.Discard, conn)
			}(c)
		}
	}()
	holdAddr := holdLn.Addr().(*net.TCPAddr)
	sshSrv := startTestForwardSSHServer(t, testForwardSSHServerConfig{AllowNoAuth: true})

	ruleID, err := StartPortForward(fmt.Sprintf(`{
		"id":"pf-active-stop",
		"direction":"local",
		"sshHost":%q,
		"sshPort":%d,
		"sshUsername":"u",
		"authMode":"tailscale",
		"keepaliveIntervalSec":0,
		"localPort":0,
		"remoteHost":"127.0.0.1",
		"remotePort":%d
	}`, sshSrv.host, sshSrv.port, holdAddr.Port))
	if err != nil {
		t.Fatal(err)
	}
	st := p2CB.waitPfState(t, ruleID, PfStateActive, 3*time.Second)

	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", st.BoundLocalPort), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	<-accepted
	p2CB.waitFor(t, 2*time.Second, "activeConnections == 1", func() bool {
		for _, s := range p2CB.pfStatuses {
			if s.RuleID == ruleID && s.ActiveConnections == 1 {
				return true
			}
		}
		return false
	})

	if err := StopPortForward(ruleID); err != nil {
		t.Fatal(err)
	}
	stoppedSt := p2CB.waitPfState(t, ruleID, PfStateStopped, 3*time.Second)
	if stoppedSt.ActiveConnections != 0 {
		t.Fatalf("StopPortForward emitted stopped status with stale ActiveConnections=%d, want 0", stoppedSt.ActiveConnections)
	}
}
