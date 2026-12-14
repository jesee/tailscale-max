// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/feature/taildrop"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnlocal"
)

const (
	errCodeTaildropUnavailable      = "ERR_TAILDROP_UNAVAILABLE"
	errCodeTaildropTargetNotFound   = "ERR_TAILDROP_TARGET_NOT_FOUND"
	errCodeTaildropTransferNotFound = "ERR_TAILDROP_TRANSFER_NOT_FOUND"
	errCodeInvalidConfig            = "ERR_INVALID_CONFIG"
)

// TaildropSendCallback receives outgoing Taildrop file transfer progress and terminal events.
type TaildropSendCallback interface {
	OnTaildropSendProgress(
		transferID string,
		peerID string,
		peerName string,
		fileName string,
		localPath string,
		bytesSent int64,
		totalBytes int64,
		state string,
		detail string,
	)
}

type taildropTargetJSON struct {
	StableID     string   `json:"stableId"`
	NodeID       string   `json:"nodeId"`
	Name         string   `json:"name"`
	HostName     string   `json:"hostName"`
	DNSName      string   `json:"dnsName"`
	TailscaleIPs []string `json:"tailscaleIPs"`
	OS           string   `json:"os"`
	Online       bool     `json:"online"`
}

func (a *App) updateIncomingFiles(files []ipn.PartialFile) {
	cp := append([]ipn.PartialFile(nil), files...)
	a.incomingMu.Lock()
	a.incomingFiles = cp
	a.incomingMu.Unlock()
}

func (a *App) getIncomingFiles() []ipn.PartialFile {
	a.incomingMu.RLock()
	cp := append([]ipn.PartialFile(nil), a.incomingFiles...)
	a.incomingMu.RUnlock()
	return cp
}

func (a *App) resolvePeerName(senderID string) string {
	senderID = strings.TrimSpace(senderID)
	if senderID == "" || a == nil || a.backend == nil {
		return senderID
	}
	if nm := a.backend.NetMap(); nm != nil {
		for _, p := range nm.Peers {
			if !p.Valid() {
				continue
			}
			if string(p.StableID()) == senderID {
				if name := strings.TrimSpace(p.ComputedName()); name != "" {
					return name
				}
				if p.Hostinfo().Valid() {
					if hn := strings.TrimSpace(p.Hostinfo().Hostname()); hn != "" {
						return hn
					}
				}
				if dns := strings.TrimSuffix(strings.TrimSpace(p.Name()), "."); dns != "" {
					return dns
				}
			}
		}
	}
	if st := a.backend.StatusWithoutPeers(); st != nil && st.Self != nil && string(st.Self.ID) == senderID {
		if hn := strings.TrimSpace(st.Self.HostName); hn != "" {
			return hn
		}
	}
	return senderID
}

func (a *App) registerSendCancel(transferID string, cancel context.CancelFunc) {
	a.sendMu.Lock()
	if a.activeSends == nil {
		a.activeSends = make(map[string]context.CancelFunc)
	}
	a.activeSends[transferID] = cancel
	a.sendMu.Unlock()
}

func (a *App) unregisterSendCancel(transferID string) {
	a.sendMu.Lock()
	delete(a.activeSends, transferID)
	a.sendMu.Unlock()
}

func (a *App) cancelSend(transferID string) bool {
	a.sendMu.Lock()
	cancel, ok := a.activeSends[transferID]
	if ok {
		delete(a.activeSends, transferID)
	}
	a.sendMu.Unlock()
	if ok && cancel != nil {
		cancel()
	}
	return ok
}

func (a *App) cancelAllSends() {
	a.sendMu.Lock()
	cancels := make([]context.CancelFunc, 0, len(a.activeSends))
	for id, c := range a.activeSends {
		cancels = append(cancels, c)
		delete(a.activeSends, id)
	}
	a.sendMu.Unlock()
	for _, c := range cancels {
		if c != nil {
			c()
		}
	}
}

func (a *App) getTaildropFileTargets() ([]*apitype.FileTarget, error) {
	if a == nil || a.backend == nil {
		return nil, fmt.Errorf("%s: tailscale backend is not initialized", errCodeTaildropUnavailable)
	}
	ext, ok := ipnlocal.GetExt[*taildrop.Extension](a.backend)
	if !ok {
		return nil, fmt.Errorf("%s: taildrop extension is unavailable", errCodeTaildropUnavailable)
	}
	targets, err := ext.FileTargets()
	if err != nil {
		return nil, fmt.Errorf("%s: %w", errCodeTaildropUnavailable, err)
	}
	return targets, nil
}

// TaildropListTargetsJSON returns a JSON array of peers eligible to receive Taildrop files.
func TaildropListTargetsJSON() (string, error) {
	a := activeApp.Load()
	if a == nil {
		return "", fmt.Errorf("%s: libtailscale has not been started", errCodeTaildropUnavailable)
	}
	targets, err := a.getTaildropFileTargets()
	if err != nil {
		return "", err
	}
	return marshalTaildropTargets(targets)
}

func marshalTaildropTargets(targets []*apitype.FileTarget) (string, error) {
	out := make([]taildropTargetJSON, 0, len(targets))
	for _, ft := range targets {
		if ft == nil || ft.Node == nil {
			continue
		}
		n := ft.Node
		hostName := ""
		osName := ""
		if n.Hostinfo.Valid() {
			hostName = n.Hostinfo.Hostname()
			osName = n.Hostinfo.OS()
		}
		dnsName := strings.TrimSuffix(n.Name, ".")
		name := strings.TrimSpace(n.ComputedName)
		if name == "" {
			name = hostName
		}
		if name == "" {
			name = dnsName
		}
		if hostName == "" {
			hostName = name
		}
		ips := make([]string, 0, len(n.Addresses))
		for _, pfx := range n.Addresses {
			if pfx.Addr().IsValid() {
				ips = append(ips, pfx.Addr().String())
			}
		}
		online := n.Online != nil && *n.Online
		out = append(out, taildropTargetJSON{
			StableID:     string(n.StableID),
			NodeID:       strconv.FormatInt(int64(n.ID), 10),
			Name:         name,
			HostName:     hostName,
			DNSName:      dnsName,
			TailscaleIPs: ips,
			OS:           osName,
			Online:       online,
		})
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", fmt.Errorf("marshal taildrop targets: %w", err)
	}
	return string(b), nil
}

func validateSendFileName(name string) error {
	if name == "" ||
		!utf8.ValidString(name) ||
		strings.TrimSpace(name) != name ||
		len(name) > 255 {
		return fmt.Errorf("%s: invalid fileName %q", errCodeInvalidConfig, name)
	}
	if strings.ContainsAny(name, "/\\") {
		return fmt.Errorf("%s: fileName must not contain path separators: %q", errCodeInvalidConfig, name)
	}
	clean := path.Clean(name)
	if clean != name || clean == "." || clean == ".." {
		return fmt.Errorf("%s: invalid fileName %q", errCodeInvalidConfig, name)
	}
	if strings.HasSuffix(name, ".partial") || strings.HasSuffix(name, ".deleted") {
		return fmt.Errorf("%s: invalid fileName suffix %q", errCodeInvalidConfig, name)
	}
	for _, r := range name {
		if !validTaildropFilenameRune(r) {
			return fmt.Errorf("%s: invalid character in fileName %q", errCodeInvalidConfig, name)
		}
	}
	if !filepath.IsLocal(name) {
		return fmt.Errorf("%s: fileName is not local %q", errCodeInvalidConfig, name)
	}
	return nil
}

type taildropSendDeps struct {
	listTargets      func() ([]*apitype.FileTarget, error)
	peerAPITransport func() http.RoundTripper
	registerCancel   func(transferID string, cancel context.CancelFunc)
	unregisterCancel func(transferID string)
}

// TaildropSendFile sends localPath as fileName to peerID via Taildrop PeerAPI.
// Returns the transferID immediately; progress & terminal states arrive via cb.
func TaildropSendFile(peerID, localPath, fileName, transferID string, cb TaildropSendCallback) (string, error) {
	a := activeApp.Load()
	if a == nil || a.backend == nil || a.dialer == nil {
		return "", fmt.Errorf("%s: tailscale backend is not initialized", errCodeTaildropUnavailable)
	}
	deps := taildropSendDeps{
		listTargets: a.getTaildropFileTargets,
		peerAPITransport: func() http.RoundTripper {
			return a.dialer.PeerAPITransport()
		},
		registerCancel:   a.registerSendCancel,
		unregisterCancel: a.unregisterSendCancel,
	}
	return taildropSendFileWithDeps(deps, peerID, localPath, fileName, transferID, cb)
}

func taildropSendFileWithDeps(
	deps taildropSendDeps,
	peerID, localPath, fileName, transferID string,
	cb TaildropSendCallback,
) (string, error) {
	peerID = strings.TrimSpace(peerID)
	if peerID == "" {
		return "", fmt.Errorf("%s: peerID is required", errCodeInvalidConfig)
	}
	localPath = strings.TrimSpace(localPath)
	if localPath == "" {
		return "", fmt.Errorf("%s: localPath is required", errCodeInvalidConfig)
	}
	if err := validateSendFileName(fileName); err != nil {
		return "", err
	}

	fi, err := os.Stat(localPath)
	if err != nil {
		return "", fmt.Errorf("%s: stat %q: %w", errCodeInvalidConfig, localPath, err)
	}
	if fi.IsDir() {
		return "", fmt.Errorf("%s: localPath %q is a directory", errCodeInvalidConfig, localPath)
	}
	fileSize := fi.Size()

	targets, err := deps.listTargets()
	if err != nil {
		return "", err
	}

	var matched *apitype.FileTarget
	for _, ft := range targets {
		if ft == nil || ft.Node == nil {
			continue
		}
		if string(ft.Node.StableID) == peerID || strconv.FormatInt(int64(ft.Node.ID), 10) == peerID {
			matched = ft
			break
		}
	}
	if matched == nil || strings.TrimSpace(matched.PeerAPIURL) == "" {
		return "", fmt.Errorf("%s: taildrop target %q not found", errCodeTaildropTargetNotFound, peerID)
	}

	peerName := strings.TrimSpace(matched.Node.ComputedName)
	if peerName == "" && matched.Node.Hostinfo.Valid() {
		peerName = strings.TrimSpace(matched.Node.Hostinfo.Hostname())
	}
	if peerName == "" {
		peerName = strings.TrimSuffix(strings.TrimSpace(matched.Node.Name), ".")
	}
	if peerName == "" {
		peerName = string(matched.Node.StableID)
	}
	resolvedPeerID := string(matched.Node.StableID)
	if resolvedPeerID == "" {
		resolvedPeerID = peerID
	}

	rt := deps.peerAPITransport()
	if rt == nil {
		return "", fmt.Errorf("%s: PeerAPITransport unavailable", errCodeTaildropUnavailable)
	}

	fileHandle, err := os.Open(localPath)
	if err != nil {
		return "", fmt.Errorf("%s: open %q: %w", errCodeInvalidConfig, localPath, err)
	}

	id := strings.TrimSpace(transferID)
	if id == "" {
		id = generateTransferID("td-tx-")
	}

	putURL := strings.TrimRight(matched.PeerAPIURL, "/") + "/v0/put/" + url.PathEscape(fileName)
	xferCtx, cancel := context.WithCancel(context.Background())
	if deps.registerCancel != nil {
		deps.registerCancel(id, cancel)
	}

	go func() {
		defer func() {
			_ = fileHandle.Close()
			if deps.unregisterCancel != nil {
				deps.unregisterCancel(id)
			}
			cancel()
		}()

		emit := func(bytesSent int64, state, detail string) {
			if cb != nil {
				cb.OnTaildropSendProgress(id, resolvedPeerID, peerName, fileName, localPath, bytesSent, fileSize, state, detail)
			}
		}

		emit(0, "running", "")

		bodyReader := &taildropProgressReader{
			ctx:        xferCtx,
			r:          fileHandle,
			totalBytes: fileSize,
			onProgress: func(sent int64) {
				emit(sent, "running", "")
			},
		}

		req, err := http.NewRequestWithContext(xferCtx, http.MethodPut, putURL, bodyReader)
		if err != nil {
			emit(bodyReader.BytesRead(), "error", err.Error())
			return
		}
		req.ContentLength = fileSize

		// No fixed short http.Client.Timeout: rely on xferCtx cancellation and
		// transport dial/response-header timeouts for large file transfers.
		client := &http.Client{Transport: rt}
		resp, err := client.Do(req)
		if resp != nil {
			defer resp.Body.Close()
		}

		sent := bodyReader.BytesRead()
		if xferCtx.Err() != nil && (errors.Is(xferCtx.Err(), context.Canceled) || errors.Is(err, context.Canceled)) {
			emit(sent, "cancelled", "cancelled")
			return
		}
		if err != nil {
			emit(sent, "error", err.Error())
			return
		}
		if resp.StatusCode >= 400 {
			errSnippet, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
			msg := strings.TrimSpace(string(errSnippet))
			if msg == "" {
				msg = http.StatusText(resp.StatusCode)
			}
			emit(sent, "error", fmt.Sprintf("HTTP %d: %s", resp.StatusCode, msg))
			return
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		emit(fileSize, "completed", "")
	}()

	return id, nil
}

// TaildropCancelSend cancels an in-flight Taildrop send transfer by transferID.
func TaildropCancelSend(transferID string) error {
	transferID = strings.TrimSpace(transferID)
	if transferID == "" {
		return fmt.Errorf("%s: transferID is required", errCodeTaildropTransferNotFound)
	}
	a := activeApp.Load()
	if a == nil {
		return fmt.Errorf("%s: transfer %q not found", errCodeTaildropTransferNotFound, transferID)
	}
	if !a.cancelSend(transferID) {
		return fmt.Errorf("%s: transfer %q not found", errCodeTaildropTransferNotFound, transferID)
	}
	return nil
}

// TaildropCancelAllSends cancels all active outgoing Taildrop transfers.
func TaildropCancelAllSends() {
	a := activeApp.Load()
	if a == nil {
		return
	}
	a.cancelAllSends()
}

type taildropProgressReader struct {
	ctx        context.Context
	r          io.Reader
	totalBytes int64
	onProgress func(bytesSent int64)

	mu            sync.Mutex
	bytesRead     int64
	lastEmitTime  time.Time
	lastEmitBytes int64
}

func (p *taildropProgressReader) BytesRead() int64 {
	p.mu.Lock()
	n := p.bytesRead
	p.mu.Unlock()
	return n
}

func (p *taildropProgressReader) Read(buf []byte) (int, error) {
	if err := p.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := p.r.Read(buf)
	if n > 0 {
		var shouldEmit bool
		var sent int64
		p.mu.Lock()
		p.bytesRead += int64(n)
		sent = p.bytesRead
		now := time.Now()
		if now.Sub(p.lastEmitTime) >= taildropProgressInterval ||
			(sent-p.lastEmitBytes) >= taildropProgressMinBytes {
			p.lastEmitTime = now
			p.lastEmitBytes = sent
			shouldEmit = true
		}
		p.mu.Unlock()
		if shouldEmit && p.onProgress != nil {
			p.onProgress(sent)
		}
	}
	return n, err
}
