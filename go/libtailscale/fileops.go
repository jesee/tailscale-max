// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package libtailscale

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"tailscale.com/feature/taildrop"
	"tailscale.com/ipn"
)

const (
	taildropProgressInterval       = 150 * time.Millisecond
	taildropProgressMinBytes int64 = 64 * 1024
	defaultAbortGrace              = 250 * time.Millisecond
)

// TaildropCallback receives incoming Taildrop file transfer lifecycle events.
type TaildropCallback interface {
	OnTaildropReceiveEvent(
		transferID string,
		fileName string,
		senderName string,
		senderID string,
		localPath string,
		bytesReceived int64,
		totalBytes int64,
		state string,
		detail string,
	)
}

var (
	taildropRxMu       sync.RWMutex
	taildropRxCallback TaildropCallback
	taildropRenameMu   sync.Mutex
)

// SetTaildropCallback registers the callback for incoming Taildrop receive events.
func SetTaildropCallback(cb TaildropCallback) {
	taildropRxMu.Lock()
	taildropRxCallback = cb
	taildropRxMu.Unlock()
}

func getTaildropCallback() TaildropCallback {
	taildropRxMu.RLock()
	cb := taildropRxCallback
	taildropRxMu.RUnlock()
	return cb
}

func resolveTaildropDir(directFileRoot, dataDir string) string {
	if root := strings.TrimSpace(directFileRoot); root != "" {
		return filepath.Join(root, "taildrop")
	}
	if data := strings.TrimSpace(dataDir); data != "" {
		return filepath.Join(data, "taildrop")
	}
	return ""
}

// GetTaildropDir returns the resolved local Taildrop receive directory.
func GetTaildropDir() string {
	a := activeApp.Load()
	if a == nil {
		return ""
	}
	return resolveTaildropDir(a.directFileRoot, a.dataDir)
}

// localDirFileOps implements [taildrop.FileOps] over a local filesystem directory.
type localDirFileOps struct {
	rootDir string
}

var _ taildrop.FileOps = (*localDirFileOps)(nil)

func newLocalDirFileOps(rootDir string) (*localDirFileOps, error) {
	rootDir = strings.TrimSpace(rootDir)
	if rootDir == "" {
		return nil, errors.New("taildrop rootDir cannot be empty")
	}
	if err := os.MkdirAll(rootDir, 0o700); err != nil {
		return nil, fmt.Errorf("mkdir taildrop dir %q: %w", rootDir, err)
	}
	return &localDirFileOps{rootDir: rootDir}, nil
}

func validTaildropFilenameRune(r rune) bool {
	switch r {
	case '/', '\\', ':', '*', '"', '<', '>', '|':
		return false
	}
	return unicode.IsGraphic(r)
}

func joinTaildropDir(dir, baseName string) (string, error) {
	if baseName == "" ||
		!utf8.ValidString(baseName) ||
		strings.TrimSpace(baseName) != baseName ||
		len(baseName) > 255 {
		return "", taildrop.ErrInvalidFileName
	}
	clean := path.Clean(baseName)
	if clean != baseName || clean == "." || clean == ".." {
		return "", taildrop.ErrInvalidFileName
	}
	for _, r := range baseName {
		if !validTaildropFilenameRune(r) {
			return "", taildrop.ErrInvalidFileName
		}
	}
	if !filepath.IsLocal(baseName) {
		return "", taildrop.ErrInvalidFileName
	}
	return filepath.Join(dir, baseName), nil
}

func (f *localDirFileOps) OpenWriter(name string, offset int64, perm os.FileMode) (io.WriteCloser, string, error) {
	p, err := joinTaildropDir(f.rootDir, name)
	if err != nil {
		return nil, "", err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return nil, "", err
	}
	if perm == 0 {
		perm = 0o600
	}
	fi, err := os.OpenFile(p, os.O_CREATE|os.O_RDWR, perm)
	if err != nil {
		return nil, "", err
	}
	if offset == 0 {
		if err := fi.Truncate(0); err != nil {
			fi.Close()
			return nil, "", err
		}
		if _, err := fi.Seek(0, io.SeekStart); err != nil {
			fi.Close()
			return nil, "", err
		}
	} else {
		curr, err := fi.Seek(0, io.SeekEnd)
		if err != nil {
			fi.Close()
			return nil, "", err
		}
		if offset < 0 || offset > curr {
			fi.Close()
			return nil, "", fmt.Errorf("offset %d out of range [0..%d]", offset, curr)
		}
		if _, err := fi.Seek(offset, io.SeekStart); err != nil {
			fi.Close()
			return nil, "", err
		}
		if err := fi.Truncate(offset); err != nil {
			fi.Close()
			return nil, "", err
		}
	}
	return fi, p, nil
}

func (f *localDirFileOps) Remove(name string) error {
	p, err := joinTaildropDir(f.rootDir, name)
	if err != nil {
		return err
	}
	return os.Remove(p)
}

func (f *localDirFileOps) Rename(oldPath, newName string) (string, error) {
	dst, err := joinTaildropDir(f.rootDir, newName)
	if err != nil {
		return "", err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o700); err != nil {
		return "", err
	}

	st, err := os.Stat(oldPath)
	if err != nil {
		return "", err
	}
	wantSize := st.Size()

	const maxRetries = 1000
	for range maxRetries {
		taildropRenameMu.Lock()
		fi, statErr := os.Stat(dst)
		if os.IsNotExist(statErr) {
			err = os.Rename(oldPath, dst)
			taildropRenameMu.Unlock()
			if err != nil {
				return "", err
			}
			return dst, nil
		}
		if statErr != nil {
			taildropRenameMu.Unlock()
			return "", statErr
		}
		gotSize := fi.Size()
		taildropRenameMu.Unlock()

		if gotSize == wantSize {
			sumOld, errOld := sha256File(oldPath)
			sumDst, errDst := sha256File(dst)
			if errOld == nil && errDst == nil && bytes.Equal(sumOld[:], sumDst[:]) {
				if err := os.Remove(oldPath); err != nil {
					return "", err
				}
				return dst, nil
			}
		}

		dst = filepath.Join(f.rootDir, nextCollisionFilename(filepath.Base(dst)))
	}

	return "", fmt.Errorf("too many filename collisions renaming %q to %q", oldPath, newName)
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 || s == "" {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	cut := 0
	for i, r := range s {
		rLen := utf8.RuneLen(r)
		if i+rLen > maxBytes {
			break
		}
		cut = i + rLen
	}
	return s[:cut]
}

func nextCollisionFilename(name string) string {
	const maxFilenameBytes = 255

	ext := ""
	stem := name
	if dot := strings.LastIndexByte(name, '.'); dot > 0 {
		ext = name[dot:]
		stem = name[:dot]
	}

	var n uint64
	if strings.HasSuffix(stem, ")") {
		if open := strings.LastIndex(stem, " ("); open >= 0 {
			numStr := stem[open+2 : len(stem)-1]
			if parsed, err := strconv.ParseUint(numStr, 10, 64); err == nil && parsed > 0 {
				n = parsed
				stem = stem[:open]
			}
		}
	}

	counter := " (" + strconv.FormatUint(n+1, 10) + ")"
	if len(counter)+len(ext) > maxFilenameBytes {
		ext = ""
	}
	maxStemBytes := maxFilenameBytes - len(counter) - len(ext)
	stem = truncateUTF8Bytes(stem, maxStemBytes)
	if stem == "" {
		candidate := strings.TrimLeft(counter, " ") + ext
		return truncateUTF8Bytes(candidate, maxFilenameBytes)
	}
	return stem + counter + ext
}

func sha256File(filePath string) ([sha256.Size]byte, error) {
	var sum [sha256.Size]byte
	f, err := os.Open(filePath)
	if err != nil {
		return sum, err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return sum, err
	}
	copy(sum[:], h.Sum(nil))
	return sum, nil
}

func (f *localDirFileOps) ListFiles() ([]string, error) {
	entries, err := os.ReadDir(f.rootDir)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		if e.Type().IsRegular() {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

func (f *localDirFileOps) Stat(name string) (os.FileInfo, error) {
	p, err := joinTaildropDir(f.rootDir, name)
	if err != nil {
		return nil, err
	}
	return os.Stat(p)
}

func (f *localDirFileOps) OpenReader(name string) (io.ReadCloser, error) {
	p, err := joinTaildropDir(f.rootDir, name)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

// notifyingFileOps wraps a taildrop.FileOps to emit receive progress, completion,
// and abort-without-rename error events to TaildropCallback.
type notifyingFileOps struct {
	inner           taildrop.FileOps
	resolveSenderFn func(senderID string) string
	incomingFilesFn func() []ipn.PartialFile
	abortGrace      time.Duration

	mu           sync.Mutex
	activeByPath map[string]*incomingReceiveState
	activeByName map[string]*incomingReceiveState
}

var _ taildrop.FileOps = (*notifyingFileOps)(nil)

type incomingReceiveState struct {
	transferID      string
	partialName     string
	partialPath     string
	fileName        string
	senderID        string
	senderName      string
	bytesReceived   int64
	totalBytes      int64
	lastEmitTime    time.Time
	lastEmitBytes   int64
	closed          bool
	renamed         bool
	superseded      bool
	terminalEmitted bool
	abortTimer      *time.Timer
}

func newNotifyingFileOps(
	inner taildrop.FileOps,
	resolveSenderFn func(senderID string) string,
	incomingFilesFn func() []ipn.PartialFile,
) *notifyingFileOps {
	return &notifyingFileOps{
		inner:           inner,
		resolveSenderFn: resolveSenderFn,
		incomingFilesFn: incomingFilesFn,
		abortGrace:      defaultAbortGrace,
		activeByPath:    make(map[string]*incomingReceiveState),
		activeByName:    make(map[string]*incomingReceiveState),
	}
}

func parsePartialFilename(name string) (baseName, senderID string, isPartial bool) {
	if !strings.HasSuffix(name, ".partial") {
		return name, "", false
	}
	trimmed := strings.TrimSuffix(name, ".partial")
	if i := strings.LastIndexByte(trimmed, '.'); i > 0 {
		return trimmed[:i], trimmed[i+1:], true
	}
	return trimmed, "", true
}

func generateTransferID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err == nil {
		return prefix + hex.EncodeToString(b[:])
	}
	return prefix + strconv.FormatInt(time.Now().UnixNano(), 16)
}

func (n *notifyingFileOps) lookupIncomingDeclaredSize(partialPath, fileName string) int64 {
	if n.incomingFilesFn == nil {
		return -1
	}
	for _, pf := range n.incomingFilesFn() {
		if (partialPath != "" && pf.PartialPath == partialPath) || (fileName != "" && pf.Name == fileName) {
			if pf.DeclaredSize >= 0 {
				return pf.DeclaredSize
			}
		}
	}
	return -1
}

func (n *notifyingFileOps) resolveSenderName(senderID string) string {
	if senderID == "" {
		return ""
	}
	if n.resolveSenderFn != nil {
		if name := strings.TrimSpace(n.resolveSenderFn(senderID)); name != "" {
			return name
		}
	}
	return senderID
}

func emitReceiveEvent(st *incomingReceiveState, localPath, state, detail string) {
	cb := getTaildropCallback()
	if cb == nil {
		return
	}
	cb.OnTaildropReceiveEvent(
		st.transferID,
		st.fileName,
		st.senderName,
		st.senderID,
		localPath,
		st.bytesReceived,
		st.totalBytes,
		state,
		detail,
	)
}

func (n *notifyingFileOps) OpenWriter(name string, offset int64, perm os.FileMode) (io.WriteCloser, string, error) {
	wc, fullPath, err := n.inner.OpenWriter(name, offset, perm)
	if err != nil {
		return nil, "", err
	}

	fileName, senderID, isPartial := parsePartialFilename(name)
	if !isPartial {
		return wc, fullPath, nil
	}

	totalBytes := n.lookupIncomingDeclaredSize(fullPath, fileName)
	senderName := n.resolveSenderName(senderID)

	n.mu.Lock()
	if existing, ok := n.activeByPath[fullPath]; ok && existing != nil {
		existing.superseded = true
		if existing.abortTimer != nil {
			existing.abortTimer.Stop()
			existing.abortTimer = nil
		}
	}
	if existingByName, ok := n.activeByName[name]; ok && existingByName != nil && !existingByName.superseded {
		existingByName.superseded = true
		if existingByName.abortTimer != nil {
			existingByName.abortTimer.Stop()
			existingByName.abortTimer = nil
		}
	}
	st := &incomingReceiveState{
		transferID:    generateTransferID("td-rx-"),
		partialName:   name,
		partialPath:   fullPath,
		fileName:      fileName,
		senderID:      senderID,
		senderName:    senderName,
		bytesReceived: offset,
		totalBytes:    totalBytes,
		lastEmitTime:  time.Now(),
		lastEmitBytes: offset,
	}
	n.activeByPath[fullPath] = st
	n.activeByName[name] = st
	snapshot := *st
	n.mu.Unlock()

	emitReceiveEvent(&snapshot, fullPath, "receiving", "")
	return &notifyingWriteCloser{ops: n, state: st, inner: wc}, fullPath, nil
}

func (n *notifyingFileOps) Remove(name string) error {
	n.mu.Lock()
	st := n.activeByName[name]
	var emitSnapshot *incomingReceiveState
	if st != nil && !st.superseded && !st.terminalEmitted {
		if st.abortTimer != nil {
			st.abortTimer.Stop()
			st.abortTimer = nil
		}
		st.terminalEmitted = true
		if n.activeByPath[st.partialPath] == st {
			delete(n.activeByPath, st.partialPath)
		}
		if n.activeByName[st.partialName] == st {
			delete(n.activeByName, st.partialName)
		}
		cp := *st
		emitSnapshot = &cp
	}
	n.mu.Unlock()

	if emitSnapshot != nil {
		emitReceiveEvent(emitSnapshot, emitSnapshot.partialPath, "error", "transfer aborted before completion")
	}
	return n.inner.Remove(name)
}

func (n *notifyingFileOps) Rename(oldPath, newName string) (string, error) {
	n.mu.Lock()
	st := n.activeByPath[oldPath]
	if st != nil {
		st.renamed = true
		if st.abortTimer != nil {
			st.abortTimer.Stop()
			st.abortTimer = nil
		}
	}
	n.mu.Unlock()

	newPath, err := n.inner.Rename(oldPath, newName)

	if st != nil {
		n.mu.Lock()
		if st.totalBytes < 0 {
			if sz := n.lookupIncomingDeclaredSize(oldPath, st.fileName); sz >= 0 {
				st.totalBytes = sz
			}
		}
		if st.totalBytes < 0 && err == nil {
			if fi, statErr := os.Stat(newPath); statErr == nil {
				st.totalBytes = fi.Size()
				st.bytesReceived = fi.Size()
			}
		}
		st.terminalEmitted = true
		if n.activeByPath[oldPath] == st {
			delete(n.activeByPath, oldPath)
		}
		if n.activeByName[st.partialName] == st {
			delete(n.activeByName, st.partialName)
		}
		cp := *st
		if newPath != "" {
			cp.fileName = filepath.Base(newPath)
		}
		n.mu.Unlock()

		if err != nil {
			emitReceiveEvent(&cp, oldPath, "error", err.Error())
		} else {
			emitReceiveEvent(&cp, newPath, "completed", "")
		}
	}

	return newPath, err
}

func (n *notifyingFileOps) ListFiles() ([]string, error) {
	return n.inner.ListFiles()
}

func (n *notifyingFileOps) Stat(name string) (os.FileInfo, error) {
	return n.inner.Stat(name)
}

func (n *notifyingFileOps) OpenReader(name string) (io.ReadCloser, error) {
	return n.inner.OpenReader(name)
}

type notifyingWriteCloser struct {
	ops   *notifyingFileOps
	state *incomingReceiveState
	inner io.WriteCloser
}

func (w *notifyingWriteCloser) Write(p []byte) (int, error) {
	written, err := w.inner.Write(p)
	if written > 0 {
		var emitSnapshot *incomingReceiveState
		w.ops.mu.Lock()
		st := w.state
		st.bytesReceived += int64(written)
		if !st.superseded {
			if st.totalBytes < 0 {
				if sz := w.ops.lookupIncomingDeclaredSize(st.partialPath, st.fileName); sz >= 0 {
					st.totalBytes = sz
				}
			}
			now := time.Now()
			if now.Sub(st.lastEmitTime) >= taildropProgressInterval ||
				(st.bytesReceived-st.lastEmitBytes) >= taildropProgressMinBytes {
				st.lastEmitTime = now
				st.lastEmitBytes = st.bytesReceived
				cp := *st
				emitSnapshot = &cp
			}
		}
		w.ops.mu.Unlock()

		if emitSnapshot != nil {
			emitReceiveEvent(emitSnapshot, emitSnapshot.partialPath, "receiving", "")
		}
	}
	return written, err
}

func (w *notifyingWriteCloser) Close() error {
	w.ops.mu.Lock()
	st := w.state
	if st.closed {
		w.ops.mu.Unlock()
		return nil
	}
	st.closed = true
	w.ops.mu.Unlock()

	closeErr := w.inner.Close()

	var immediateAbort *incomingReceiveState
	w.ops.mu.Lock()
	if !st.renamed && !st.superseded && !st.terminalEmitted {
		if w.ops.abortGrace <= 0 {
			st.terminalEmitted = true
			if w.ops.activeByPath[st.partialPath] == st {
				delete(w.ops.activeByPath, st.partialPath)
			}
			if w.ops.activeByName[st.partialName] == st {
				delete(w.ops.activeByName, st.partialName)
			}
			cp := *st
			immediateAbort = &cp
		} else if st.abortTimer == nil {
			st.abortTimer = time.AfterFunc(w.ops.abortGrace, func() {
				w.ops.fireAbortIfUnrenamed(st)
			})
		}
	}
	w.ops.mu.Unlock()

	if immediateAbort != nil {
		emitReceiveEvent(immediateAbort, immediateAbort.partialPath, "error", "transfer aborted before completion")
	}
	return closeErr
}

func (n *notifyingFileOps) fireAbortIfUnrenamed(st *incomingReceiveState) {
	if st == nil {
		return
	}
	n.mu.Lock()
	if st.superseded || st.renamed || st.terminalEmitted || n.activeByPath[st.partialPath] != st {
		st.abortTimer = nil
		n.mu.Unlock()
		return
	}
	st.terminalEmitted = true
	st.abortTimer = nil
	if n.activeByPath[st.partialPath] == st {
		delete(n.activeByPath, st.partialPath)
	}
	if n.activeByName[st.partialName] == st {
		delete(n.activeByName, st.partialName)
	}
	cp := *st
	n.mu.Unlock()

	emitReceiveEvent(&cp, cp.partialPath, "error", "transfer aborted before completion")
}
