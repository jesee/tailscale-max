package tsmaxcore

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

const (
	defaultSftpTextMaxBytes int64 = 512 * 1024  // 512 KiB
	hardSftpTextMaxBytes    int64 = 1024 * 1024 // 1 MiB
	sftpTransferBufSize           = 32 * 1024
	sftpProgressMinInterval       = 100 * time.Millisecond
	sftpProgressMinBytes    int64 = 64 * 1024
)

// Exported SFTP API functions (gobind-compatible signatures).

func SftpConnect(configJSON string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpConnect(configJSON)
}

func SftpDisconnect(connID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpDisconnect(connID)
}

func SftpGetSnapshot(connID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpGetSnapshot(connID)
}

func SftpListDir(connID string, remotePath string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpListDir(connID, remotePath)
}

func SftpMkdir(connID string, remotePath string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpMkdir(connID, remotePath)
}

func SftpRename(connID string, oldPath string, newPath string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpRename(connID, oldPath, newPath)
}

func SftpDelete(connID string, remotePath string, recursive bool) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpDelete(connID, remotePath, recursive)
}

func SftpReadTextFile(connID string, remotePath string, maxBytes int64) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpReadTextFile(connID, remotePath, maxBytes)
}

func SftpWriteTextFile(connID string, remotePath string, content string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpWriteTextFile(connID, remotePath, content)
}

func SftpUpload(connID string, localPath string, remotePath string, transferID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpUpload(connID, localPath, remotePath, transferID)
}

func SftpDownload(connID string, remotePath string, localPath string, transferID string) (string, error) {
	mgr, err := getManager()
	if err != nil {
		return "", err
	}
	return mgr.sftpDownload(connID, remotePath, localPath, transferID)
}

func SftpCancelTransfer(transferID string) error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.sftpCancelTransfer(transferID)
}

// Config & path helpers.

func parseSftpConnectConfig(configJSON string) (SftpConnectConfig, error) {
	var raw sftpConnectConfigRaw
	if err := json.Unmarshal([]byte(configJSON), &raw); err != nil {
		return SftpConnectConfig{}, fmt.Errorf("%s: invalid SFTP config JSON: %w", ErrInvalidConfig, err)
	}

	host := normalizeHost(raw.Host)
	username := strings.TrimSpace(raw.Username)
	authMode := strings.TrimSpace(raw.AuthMode)
	if host == "" {
		return SftpConnectConfig{}, fmt.Errorf("%s: host is required", ErrInvalidConfig)
	}
	if username == "" {
		return SftpConnectConfig{}, fmt.Errorf("%s: username is required", ErrInvalidConfig)
	}
	switch authMode {
	case AuthModeTailscale, AuthModePassword, AuthModeKey, AuthModeAuto:
	default:
		return SftpConnectConfig{}, fmt.Errorf("%s: invalid authMode %q", ErrInvalidConfig, raw.AuthMode)
	}

	port := raw.Port
	if port <= 0 {
		port = 22
	}
	acceptUnknown := true
	if raw.AcceptUnknownHost != nil {
		acceptUnknown = *raw.AcceptUnknownHost
	}
	autoReconnect := true
	if raw.AutoReconnect != nil {
		autoReconnect = *raw.AutoReconnect
	}
	keepaliveSec := int32(defaultKeepaliveIntervalSec)
	if raw.KeepaliveIntervalSec != nil {
		keepaliveSec = *raw.KeepaliveIntervalSec
		if keepaliveSec <= 0 {
			keepaliveSec = 0
		} else if keepaliveSec < minKeepaliveIntervalSec {
			keepaliveSec = minKeepaliveIntervalSec
		}
	}

	connID := strings.TrimSpace(raw.ConnID)
	if connID == "" {
		var err error
		connID, err = generateRandomID("sftp-", 8)
		if err != nil {
			return SftpConnectConfig{}, err
		}
	}

	return SftpConnectConfig{
		ConnID:               connID,
		ProfileID:            strings.TrimSpace(raw.ProfileID),
		Host:                 host,
		Port:                 port,
		Username:             username,
		AuthMode:             authMode,
		Password:             raw.Password,
		KeyID:                strings.TrimSpace(raw.KeyID),
		KeyPassphrase:        raw.KeyPassphrase,
		AcceptUnknownHost:    acceptUnknown,
		KeepaliveIntervalSec: keepaliveSec,
		AutoReconnect:        autoReconnect,
	}, nil
}

func cleanSftpPath(rawPath, homeDir string, allowRoot bool) (string, error) {
	if strings.ContainsRune(rawPath, 0) {
		return "", fmt.Errorf("%s: path contains null byte", ErrSftpInvalidPath)
	}
	home := path.Clean(strings.TrimSpace(homeDir))
	if home == "" || home == "." || !strings.HasPrefix(home, "/") {
		home = "/"
	}

	p := strings.TrimSpace(rawPath)
	var joined string
	switch {
	case p == "" || p == "~":
		joined = home
	case strings.HasPrefix(p, "~/"):
		joined = path.Join(home, strings.TrimPrefix(p, "~/"))
	case strings.HasPrefix(p, "/"):
		joined = p
	default:
		joined = path.Join(home, p)
	}

	cleaned := path.Clean(joined)
	if !strings.HasPrefix(cleaned, "/") {
		cleaned = "/" + cleaned
	}
	if !allowRoot && cleaned == "/" {
		return "", fmt.Errorf("%s: root path %q is not allowed for this operation", ErrSftpInvalidPath, rawPath)
	}
	return cleaned, nil
}

func mapSftpError(err error) error {
	if err == nil {
		return nil
	}
	var statusErr *sftp.StatusError
	if errors.As(err, &statusErr) {
		switch statusErr.Code {
		case 2, 10: // SSH_FX_NO_SUCH_FILE, SSH_FX_NO_SUCH_PATH
			return fmt.Errorf("%s: %w", ErrSftpNotFound, err)
		case 3: // SSH_FX_PERMISSION_DENIED
			return fmt.Errorf("%s: %w", ErrSftpPermission, err)
		case 11: // SSH_FX_FILE_ALREADY_EXISTS
			return fmt.Errorf("%s: %w", ErrSftpAlreadyExists, err)
		case 19: // SSH_FX_NOT_A_DIRECTORY
			return fmt.Errorf("%s: %w", ErrSftpNotDir, err)
		case 24: // SSH_FX_FILE_IS_A_DIRECTORY
			return fmt.Errorf("%s: %w", ErrSftpIsDir, err)
		}
	}
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("%s: %w", ErrSftpNotFound, err)
	}
	if errors.Is(err, os.ErrPermission) {
		return fmt.Errorf("%s: %w", ErrSftpPermission, err)
	}
	if errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%s: %w", ErrSftpAlreadyExists, err)
	}
	return err
}

// Manager methods for SFTP.

func (m *sshManager) sftpConnect(configJSON string) (string, error) {
	cfg, err := parseSftpConnectConfig(configJSON)
	if err != nil {
		return "", err
	}

	ctx, cancel := context.WithCancel(context.Background())
	conn := &sftpConn{
		mgr:    m,
		id:     cfg.ConnID,
		cfg:    cfg,
		ctx:    ctx,
		cancel: cancel,
		state:  StateConnecting,
	}

	m.sftpMu.Lock()
	if existing, exists := m.sftpConns[cfg.ConnID]; exists {
		existing.mu.Lock()
		stillOpen := !existing.closed && existing.state != StateDisconnected && existing.state != StateError
		existing.mu.Unlock()
		if stillOpen {
			m.sftpMu.Unlock()
			cancel()
			return "", fmt.Errorf("%s: SFTP connection %q already active", ErrSessionExists, cfg.ConnID)
		}
	}
	m.sftpConns[cfg.ConnID] = conn
	m.sftpMu.Unlock()

	go conn.connectInitial()
	return cfg.ConnID, nil
}

func (m *sshManager) getSftpConn(connID string) (*sftpConn, error) {
	m.sftpMu.RLock()
	c := m.sftpConns[connID]
	m.sftpMu.RUnlock()
	if c == nil {
		return nil, fmt.Errorf("%s: SFTP connection %q not found", ErrSftpConnNotFound, connID)
	}
	return c, nil
}

func (m *sshManager) getConnectedSftpClient(connID string) (*sftpConn, *sftp.Client, string, error) {
	c, err := m.getSftpConn(connID)
	if err != nil {
		return nil, nil, "", err
	}
	c.mu.Lock()
	closed := c.closed
	state := c.state
	client := c.sftpClient
	homeDir := c.homeDir
	c.mu.Unlock()

	if closed || state != StateConnected || client == nil {
		return nil, nil, "", fmt.Errorf("%s: SFTP connection %q is not connected (state=%s)", ErrSftpNotConnected, connID, state)
	}
	return c, client, homeDir, nil
}

func (m *sshManager) sftpDisconnect(connID string) error {
	c, err := m.getSftpConn(connID)
	if err != nil {
		return err
	}
	return c.close()
}

func (m *sshManager) sftpGetSnapshot(connID string) (string, error) {
	c, err := m.getSftpConn(connID)
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(c.snapshot())
	if err != nil {
		return "", fmt.Errorf("marshal SFTP snapshot: %w", err)
	}
	return string(b), nil
}

func (m *sshManager) sftpListDir(connID string, remotePath string) (string, error) {
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return "", err
	}
	cleanPath, err := cleanSftpPath(remotePath, homeDir, true)
	if err != nil {
		return "", err
	}

	fi, err := client.Stat(cleanPath)
	if err != nil {
		return "", mapSftpError(err)
	}
	if !fi.IsDir() {
		return "", fmt.Errorf("%s: %s is not a directory", ErrSftpNotDir, cleanPath)
	}

	infos, err := client.ReadDir(cleanPath)
	if err != nil {
		return "", mapSftpError(err)
	}

	entries := make([]SftpFileEntry, 0, len(infos))
	for _, info := range infos {
		name := info.Name()
		if name == "." || name == ".." {
			continue
		}
		entryPath := path.Join(cleanPath, name)
		isSymlink := info.Mode()&os.ModeSymlink != 0
		isDir := info.IsDir()
		linkTarget := ""
		if isSymlink {
			if target, rErr := client.ReadLink(entryPath); rErr == nil {
				linkTarget = target
			}
			if targetInfo, sErr := client.Stat(entryPath); sErr == nil && targetInfo.IsDir() {
				isDir = true
			}
		}
		entries = append(entries, SftpFileEntry{
			Name:       name,
			Path:       entryPath,
			Size:       info.Size(),
			Mode:       info.Mode().String(),
			ModeOctal:  fmt.Sprintf("%04o", info.Mode().Perm()),
			ModTime:    info.ModTime().UTC().Format(time.RFC3339),
			IsDir:      isDir,
			IsSymlink:  isSymlink,
			LinkTarget: linkTarget,
		})
	}

	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		li := strings.ToLower(entries[i].Name)
		lj := strings.ToLower(entries[j].Name)
		if li != lj {
			return li < lj
		}
		return entries[i].Name < entries[j].Name
	})

	resp := sftpListResponse{
		Path:    cleanPath,
		Entries: entries,
	}
	b, err := json.Marshal(resp)
	if err != nil {
		return "", fmt.Errorf("marshal SFTP list response: %w", err)
	}
	return string(b), nil
}

func (m *sshManager) sftpMkdir(connID string, remotePath string) error {
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(remotePath) == "" {
		return fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	cleanPath, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return err
	}
	if _, statErr := client.Stat(cleanPath); statErr == nil {
		return fmt.Errorf("%s: %s already exists", ErrSftpAlreadyExists, cleanPath)
	}
	return mapSftpError(client.Mkdir(cleanPath))
}

func (m *sshManager) sftpRename(connID string, oldPath string, newPath string) error {
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(oldPath) == "" || strings.TrimSpace(newPath) == "" {
		return fmt.Errorf("%s: oldPath and newPath are required", ErrSftpInvalidPath)
	}
	oldClean, err := cleanSftpPath(oldPath, homeDir, false)
	if err != nil {
		return err
	}
	newClean, err := cleanSftpPath(newPath, homeDir, false)
	if err != nil {
		return err
	}
	return mapSftpError(client.Rename(oldClean, newClean))
}

func (m *sshManager) sftpDelete(connID string, remotePath string, recursive bool) error {
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(remotePath) == "" {
		return fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	cleanPath, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return err
	}

	fi, err := client.Lstat(cleanPath)
	if err != nil {
		return mapSftpError(err)
	}

	if fi.Mode()&os.ModeSymlink != 0 || !fi.IsDir() {
		return mapSftpError(client.Remove(cleanPath))
	}
	if !recursive {
		return mapSftpError(client.RemoveDirectory(cleanPath))
	}
	return sftpDeleteDirRecursive(client, cleanPath)
}

func sftpDeleteDirRecursive(client *sftp.Client, dirPath string) error {
	entries, err := client.ReadDir(dirPath)
	if err != nil {
		return mapSftpError(err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == "." || name == ".." {
			continue
		}
		childPath := path.Join(dirPath, name)
		lfi, err := client.Lstat(childPath)
		if err != nil {
			return mapSftpError(err)
		}
		if lfi.Mode()&os.ModeSymlink != 0 || !lfi.IsDir() {
			if err := client.Remove(childPath); err != nil {
				return mapSftpError(err)
			}
		} else {
			if err := sftpDeleteDirRecursive(client, childPath); err != nil {
				return err
			}
		}
	}
	return mapSftpError(client.RemoveDirectory(dirPath))
}

func (m *sshManager) sftpReadTextFile(connID string, remotePath string, maxBytes int64) (string, error) {
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(remotePath) == "" {
		return "", fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	cleanPath, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return "", err
	}

	limit := maxBytes
	if limit <= 0 {
		limit = defaultSftpTextMaxBytes
	}
	if limit > hardSftpTextMaxBytes {
		limit = hardSftpTextMaxBytes
	}

	fi, err := client.Stat(cleanPath)
	if err != nil {
		return "", mapSftpError(err)
	}
	if fi.IsDir() {
		return "", fmt.Errorf("%s: %s is a directory", ErrSftpIsDir, cleanPath)
	}
	if fi.Size() > limit {
		return "", fmt.Errorf("%s: file size %d exceeds limit %d bytes", ErrSftpFileTooLarge, fi.Size(), limit)
	}

	f, err := client.Open(cleanPath)
	if err != nil {
		return "", mapSftpError(err)
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return "", mapSftpError(err)
	}
	if int64(len(data)) > limit {
		return "", fmt.Errorf("%s: file exceeds limit %d bytes", ErrSftpFileTooLarge, limit)
	}
	if bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		return "", fmt.Errorf("%s: %s is not a valid UTF-8 text file", ErrSftpBinaryFile, cleanPath)
	}

	payload := SftpTextFileContent{
		Path:      cleanPath,
		Content:   string(data),
		Size:      int64(len(data)),
		ModeOctal: fmt.Sprintf("%04o", fi.Mode().Perm()),
		ModTime:   fi.ModTime().UTC().Format(time.RFC3339),
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("marshal text file content: %w", err)
	}
	return string(b), nil
}

func (m *sshManager) sftpWriteTextFile(connID string, remotePath string, content string) error {
	if int64(len(content)) > hardSftpTextMaxBytes {
		return fmt.Errorf("%s: content size %d exceeds limit %d bytes", ErrSftpFileTooLarge, len(content), hardSftpTextMaxBytes)
	}
	_, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return err
	}
	if strings.TrimSpace(remotePath) == "" {
		return fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	cleanPath, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return err
	}

	if fi, statErr := client.Stat(cleanPath); statErr == nil && fi.IsDir() {
		return fmt.Errorf("%s: %s is a directory", ErrSftpIsDir, cleanPath)
	}

	f, err := client.OpenFile(cleanPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return mapSftpError(err)
	}
	if _, writeErr := io.WriteString(f, content); writeErr != nil {
		_ = f.Close()
		return mapSftpError(writeErr)
	}
	return mapSftpError(f.Close())
}

func (m *sshManager) sftpUpload(connID string, localPath string, remotePath string, transferID string) (string, error) {
	conn, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(localPath) == "" {
		return "", fmt.Errorf("%s: localPath is required", ErrInvalidConfig)
	}
	if strings.TrimSpace(remotePath) == "" {
		return "", fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	cleanRemote, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return "", err
	}

	localInfo, err := os.Stat(localPath)
	if err != nil {
		return "", mapSftpError(err)
	}
	if localInfo.IsDir() {
		return "", fmt.Errorf("%s: local path %s is a directory", ErrSftpIsDir, localPath)
	}
	totalBytes := localInfo.Size()

	remoteInfo, statErr := client.Stat(cleanRemote)
	if statErr == nil && remoteInfo.IsDir() {
		return "", fmt.Errorf("%s: remote path %s is a directory", ErrSftpIsDir, cleanRemote)
	}
	existedBefore := (statErr == nil)

	xferID := strings.TrimSpace(transferID)
	if xferID == "" {
		xferID, err = generateRandomID("xfer-", 8)
		if err != nil {
			return "", err
		}
	}

	xferCtx, cancel := context.WithCancel(conn.ctx)
	xfer := &sftpTransfer{
		mgr:        m,
		id:         xferID,
		connID:     connID,
		direction:  SftpTransferDirectionUpload,
		remotePath: cleanRemote,
		localPath:  localPath,
		totalBytes: totalBytes,
		ctx:        xferCtx,
		cancel:     cancel,
	}

	m.sftpMu.Lock()
	if _, exists := m.sftpTransfers[xferID]; exists {
		m.sftpMu.Unlock()
		cancel()
		return "", fmt.Errorf("%s: transfer %q already active", ErrSftpAlreadyExists, xferID)
	}
	m.sftpTransfers[xferID] = xfer
	m.sftpMu.Unlock()

	go m.runUploadTransfer(xfer, conn, client, existedBefore)
	return xferID, nil
}

func (m *sshManager) sftpDownload(connID string, remotePath string, localPath string, transferID string) (string, error) {
	conn, client, homeDir, err := m.getConnectedSftpClient(connID)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(remotePath) == "" {
		return "", fmt.Errorf("%s: remotePath is required", ErrSftpInvalidPath)
	}
	if strings.TrimSpace(localPath) == "" {
		return "", fmt.Errorf("%s: localPath is required", ErrInvalidConfig)
	}
	cleanRemote, err := cleanSftpPath(remotePath, homeDir, false)
	if err != nil {
		return "", err
	}

	remoteInfo, err := client.Stat(cleanRemote)
	if err != nil {
		return "", mapSftpError(err)
	}
	if remoteInfo.IsDir() {
		return "", fmt.Errorf("%s: remote path %s is a directory", ErrSftpIsDir, cleanRemote)
	}
	totalBytes := remoteInfo.Size()

	xferID := strings.TrimSpace(transferID)
	if xferID == "" {
		xferID, err = generateRandomID("xfer-", 8)
		if err != nil {
			return "", err
		}
	}

	if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
		return "", fmt.Errorf("create download parent dir: %w", err)
	}

	xferCtx, cancel := context.WithCancel(conn.ctx)
	xfer := &sftpTransfer{
		mgr:        m,
		id:         xferID,
		connID:     connID,
		direction:  SftpTransferDirectionDownload,
		remotePath: cleanRemote,
		localPath:  localPath,
		totalBytes: totalBytes,
		ctx:        xferCtx,
		cancel:     cancel,
	}

	m.sftpMu.Lock()
	if _, exists := m.sftpTransfers[xferID]; exists {
		m.sftpMu.Unlock()
		cancel()
		return "", fmt.Errorf("%s: transfer %q already active", ErrSftpAlreadyExists, xferID)
	}
	m.sftpTransfers[xferID] = xfer
	m.sftpMu.Unlock()

	go m.runDownloadTransfer(xfer, conn, client)
	return xferID, nil
}

func (m *sshManager) sftpCancelTransfer(transferID string) error {
	m.sftpMu.RLock()
	xfer := m.sftpTransfers[transferID]
	m.sftpMu.RUnlock()
	if xfer == nil {
		return fmt.Errorf("%s: transfer %q not found", ErrSftpTransferNotFound, transferID)
	}
	xfer.abort(true, ErrSftpTransferCanceled)
	return nil
}

func (m *sshManager) cancelAllSftpTransfers() {
	m.sftpMu.RLock()
	list := make([]*sftpTransfer, 0, len(m.sftpTransfers))
	for _, x := range m.sftpTransfers {
		list = append(list, x)
	}
	m.sftpMu.RUnlock()

	for _, x := range list {
		x.abort(true, ErrSftpTransferCanceled)
	}
}

func (m *sshManager) abortTransfersForConn(connID string, asCancel bool, detail string) {
	m.sftpMu.RLock()
	list := make([]*sftpTransfer, 0)
	for _, x := range m.sftpTransfers {
		if x.connID == connID {
			list = append(list, x)
		}
	}
	m.sftpMu.RUnlock()

	for _, x := range list {
		x.abort(asCancel, detail)
	}
}

func (m *sshManager) disconnectAllSftp() {
	m.cancelAllSftpTransfers()

	m.sftpMu.RLock()
	list := make([]*sftpConn, 0, len(m.sftpConns))
	for _, c := range m.sftpConns {
		list = append(list, c)
	}
	m.sftpMu.RUnlock()

	for _, c := range list {
		_ = c.close()
	}
}

func (m *sshManager) unregisterTransfer(transferID string) {
	m.sftpMu.Lock()
	delete(m.sftpTransfers, transferID)
	m.sftpMu.Unlock()
}

type sftpTransfer struct {
	mgr        *sshManager
	id         string
	connID     string
	direction  string
	remotePath string
	localPath  string
	totalBytes int64
	ctx        context.Context
	cancel     context.CancelFunc

	mu         sync.Mutex
	aborted    bool
	asCancel   bool
	abortMsg   string
	closeOnce  sync.Once
	closers    []io.Closer

	emitMu   sync.Mutex
	terminal bool
}

func (x *sftpTransfer) registerClosers(c ...io.Closer) {
	x.mu.Lock()
	aborted := x.aborted
	if !aborted {
		x.closers = append(x.closers, c...)
	}
	x.mu.Unlock()
	if aborted {
		for _, cl := range c {
			if cl != nil {
				_ = cl.Close()
			}
		}
	}
}

func (x *sftpTransfer) closeRegistered() {
	x.closeOnce.Do(func() {
		x.mu.Lock()
		closers := append([]io.Closer(nil), x.closers...)
		x.mu.Unlock()
		for _, cl := range closers {
			if cl != nil {
				_ = cl.Close()
			}
		}
	})
}

func (x *sftpTransfer) abort(asCancel bool, detail string) {
	x.mu.Lock()
	if !x.aborted {
		x.aborted = true
		x.asCancel = asCancel
		x.abortMsg = detail
	} else if asCancel {
		// Explicit cancellation takes precedence if racing with connection loss.
		x.asCancel = true
		x.abortMsg = detail
	}
	x.mu.Unlock()

	x.cancel()
	x.closeRegistered()
}

func (x *sftpTransfer) abortReason() (aborted bool, asCancel bool, msg string) {
	x.mu.Lock()
	defer x.mu.Unlock()
	return x.aborted, x.asCancel, x.abortMsg
}

func (x *sftpTransfer) emit(bytesTransferred int64, state string, detail string) {
	isTerminal := state == SftpTransferStateCompleted || state == SftpTransferStateCancelled || state == SftpTransferStateError

	x.emitMu.Lock()
	defer x.emitMu.Unlock()
	if x.terminal {
		return
	}
	if isTerminal {
		x.terminal = true
	}
	cb := x.mgr.getPhase2Callback()
	if cb != nil {
		cb.OnSftpTransferProgress(
			x.id,
			x.connID,
			x.direction,
			x.remotePath,
			x.localPath,
			bytesTransferred,
			x.totalBytes,
			state,
			detail,
		)
	}
}

func (m *sshManager) runUploadTransfer(xfer *sftpTransfer, conn *sftpConn, client *sftp.Client, existedBefore bool) {
	defer m.unregisterTransfer(xfer.id)

	xfer.emit(0, SftpTransferStateRunning, "")

	if xfer.ctx.Err() != nil {
		_, asCancel, msg := xfer.abortReason()
		if asCancel || msg == "" {
			xfer.emit(0, SftpTransferStateCancelled, ErrSftpTransferCanceled)
		} else {
			xfer.emit(0, SftpTransferStateError, msg)
		}
		return
	}

	localFile, err := os.Open(xfer.localPath)
	if err != nil {
		xfer.emit(0, SftpTransferStateError, mapSftpError(err).Error())
		return
	}
	remoteFile, err := client.OpenFile(xfer.remotePath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		_ = localFile.Close()
		xfer.emit(0, SftpTransferStateError, mapSftpError(err).Error())
		return
	}
	xfer.registerClosers(localFile, remoteFile)

	watchDone := make(chan struct{})
	go func() {
		select {
		case <-xfer.ctx.Done():
			xfer.closeRegistered()
		case <-watchDone:
		}
	}()

	var transferred int64
	lastEmitTime := time.Now()
	var lastEmitBytes int64
	buf := make([]byte, sftpTransferBufSize)

	var copyErr error
	for {
		if xfer.ctx.Err() != nil {
			copyErr = xfer.ctx.Err()
			break
		}
		n, rErr := localFile.Read(buf)
		if n > 0 {
			written := 0
			for written < n {
				w, wErr := remoteFile.Write(buf[written:n])
				if w > 0 {
					written += w
					transferred += int64(w)
				}
				if wErr != nil {
					copyErr = wErr
					break
				}
			}
			if copyErr != nil {
				break
			}
			now := time.Now()
			if now.Sub(lastEmitTime) >= sftpProgressMinInterval || transferred-lastEmitBytes >= sftpProgressMinBytes {
				xfer.emit(transferred, SftpTransferStateRunning, "")
				lastEmitTime = now
				lastEmitBytes = transferred
			}
		}
		if rErr != nil {
			if rErr != io.EOF {
				copyErr = rErr
			}
			break
		}
	}

	close(watchDone)
	_ = localFile.Close()

	if copyErr == nil && xfer.ctx.Err() == nil {
		if closeErr := remoteFile.Close(); closeErr != nil {
			copyErr = closeErr
		}
	} else {
		_ = remoteFile.Close()
	}

	if xfer.ctx.Err() != nil {
		if !existedBefore {
			_ = client.Remove(xfer.remotePath)
		}
		_, asCancel, msg := xfer.abortReason()
		if asCancel || msg == "" {
			xfer.emit(transferred, SftpTransferStateCancelled, ErrSftpTransferCanceled)
		} else {
			xfer.emit(transferred, SftpTransferStateError, msg)
		}
		return
	}

	if copyErr != nil {
		if !existedBefore {
			_ = client.Remove(xfer.remotePath)
		}
		xfer.emit(transferred, SftpTransferStateError, mapSftpError(copyErr).Error())
		return
	}

	xfer.emit(transferred, SftpTransferStateCompleted, "")
}

func (m *sshManager) runDownloadTransfer(xfer *sftpTransfer, conn *sftpConn, client *sftp.Client) {
	defer m.unregisterTransfer(xfer.id)

	partPath := xfer.localPath + "." + xfer.id + ".part"
	xfer.emit(0, SftpTransferStateRunning, "")

	if xfer.ctx.Err() != nil {
		_, asCancel, msg := xfer.abortReason()
		if asCancel || msg == "" {
			xfer.emit(0, SftpTransferStateCancelled, ErrSftpTransferCanceled)
		} else {
			xfer.emit(0, SftpTransferStateError, msg)
		}
		return
	}

	remoteFile, err := client.Open(xfer.remotePath)
	if err != nil {
		xfer.emit(0, SftpTransferStateError, mapSftpError(err).Error())
		return
	}
	localPart, err := os.OpenFile(partPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		_ = remoteFile.Close()
		xfer.emit(0, SftpTransferStateError, err.Error())
		return
	}
	xfer.registerClosers(remoteFile, localPart)

	watchDone := make(chan struct{})
	go func() {
		select {
		case <-xfer.ctx.Done():
			xfer.closeRegistered()
		case <-watchDone:
		}
	}()

	var transferred int64
	lastEmitTime := time.Now()
	var lastEmitBytes int64
	buf := make([]byte, sftpTransferBufSize)

	var copyErr error
	for {
		if xfer.ctx.Err() != nil {
			copyErr = xfer.ctx.Err()
			break
		}
		n, rErr := remoteFile.Read(buf)
		if n > 0 {
			written := 0
			for written < n {
				w, wErr := localPart.Write(buf[written:n])
				if w > 0 {
					written += w
					transferred += int64(w)
				}
				if wErr != nil {
					copyErr = wErr
					break
				}
			}
			if copyErr != nil {
				break
			}
			now := time.Now()
			if now.Sub(lastEmitTime) >= sftpProgressMinInterval || transferred-lastEmitBytes >= sftpProgressMinBytes {
				xfer.emit(transferred, SftpTransferStateRunning, "")
				lastEmitTime = now
				lastEmitBytes = transferred
			}
		}
		if rErr != nil {
			if rErr != io.EOF {
				copyErr = rErr
			}
			break
		}
	}

	close(watchDone)
	_ = remoteFile.Close()

	if copyErr == nil && xfer.ctx.Err() == nil {
		if closeErr := localPart.Close(); closeErr != nil {
			copyErr = closeErr
		}
	} else {
		_ = localPart.Close()
	}

	if xfer.ctx.Err() != nil {
		_ = os.Remove(partPath)
		_, asCancel, msg := xfer.abortReason()
		if asCancel || msg == "" {
			xfer.emit(transferred, SftpTransferStateCancelled, ErrSftpTransferCanceled)
		} else {
			xfer.emit(transferred, SftpTransferStateError, msg)
		}
		return
	}

	if copyErr != nil {
		_ = os.Remove(partPath)
		xfer.emit(transferred, SftpTransferStateError, mapSftpError(copyErr).Error())
		return
	}

	if renameErr := os.Rename(partPath, xfer.localPath); renameErr != nil {
		_ = os.Remove(partPath)
		xfer.emit(transferred, SftpTransferStateError, renameErr.Error())
		return
	}

	xfer.emit(transferred, SftpTransferStateCompleted, "")
}

// sftpConn manages a single persistent SFTP connection with keepalive & auto-reconnect.

type sftpConn struct {
	mgr    *sshManager
	id     string
	cfg    SftpConnectConfig
	ctx    context.Context
	cancel context.CancelFunc

	emitMu      sync.Mutex
	reconnectMu sync.Mutex

	mu                     sync.Mutex
	state                  string
	detail                 string
	homeDir                string
	checkAuthURL           string
	lastHostKeyFingerprint string
	missedKeepalives       int32
	closed                 bool
	reconnecting           bool
	probing                bool
	hadCheckPrompt         bool

	connGen     uint64
	connHandled bool
	connCancel  context.CancelFunc
	rawConn     net.Conn
	sshClient   *ssh.Client
	sftpClient  *sftp.Client
}

func (c *sftpConn) hostPort() string {
	return net.JoinHostPort(normalizeHost(c.cfg.Host), fmt.Sprintf("%d", c.cfg.Port))
}

func (c *sftpConn) snapshot() SftpConnectionInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	return SftpConnectionInfo{
		ConnID:                 c.id,
		Host:                   c.cfg.Host,
		Port:                   c.cfg.Port,
		Username:               c.cfg.Username,
		AuthMode:               c.cfg.AuthMode,
		State:                  c.state,
		Detail:                 c.detail,
		HomeDir:                c.homeDir,
		CheckAuthURL:           c.checkAuthURL,
		LastHostKeyFingerprint: c.lastHostKeyFingerprint,
	}
}

func (c *sftpConn) setState(state string, detail string, checkURL string) {
	c.emitMu.Lock()
	defer c.emitMu.Unlock()

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.state = state
	c.detail = detail
	if state == StateAwaitingCheck {
		c.checkAuthURL = checkURL
	} else if state == StateConnected {
		c.checkAuthURL = ""
	}
	c.mu.Unlock()

	if cb := c.mgr.getPhase2Callback(); cb != nil {
		cb.OnSftpStateChanged(c.id, state, detail)
	}
}

func (c *sftpConn) emitAuthPrompt(banner string, checkURL string) {
	c.emitMu.Lock()
	defer c.emitMu.Unlock()

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.hadCheckPrompt = true
	c.state = StateAwaitingCheck
	c.detail = checkURL
	c.checkAuthURL = checkURL
	c.mu.Unlock()

	if cb := c.mgr.getPhase2Callback(); cb != nil {
		cb.OnSftpAuthPrompt(c.id, banner, checkURL)
		cb.OnSftpStateChanged(c.id, StateAwaitingCheck, checkURL)
	}
}

func (c *sftpConn) connectInitial() {
	c.setState(StateConnecting, c.hostPort(), "")
	err := c.establishSFTP()
	if err == nil {
		return
	}

	c.mu.Lock()
	closed := c.closed
	hadCheck := c.hadCheckPrompt
	c.mu.Unlock()
	if closed {
		return
	}
	if hadCheck {
		c.setState(StateDisconnected, err.Error(), "")
		return
	}
	c.setState(StateError, err.Error(), "")
}

func (c *sftpConn) establishSFTP() error {
	if c.ctx.Err() != nil {
		return c.ctx.Err()
	}

	c.mu.Lock()
	c.hadCheckPrompt = false
	c.mu.Unlock()

	hostPort := c.hostPort()
	sshCfg := SSHConnectConfig{
		SessionID:            c.id,
		ProfileID:            c.cfg.ProfileID,
		Host:                 c.cfg.Host,
		Port:                 c.cfg.Port,
		Username:             c.cfg.Username,
		AuthMode:             c.cfg.AuthMode,
		Password:             c.cfg.Password,
		KeyID:                c.cfg.KeyID,
		KeyPassphrase:        c.cfg.KeyPassphrase,
		AcceptUnknownHost:    c.cfg.AcceptUnknownHost,
		KeepaliveIntervalSec: c.cfg.KeepaliveIntervalSec,
		AutoReconnect:        c.cfg.AutoReconnect,
	}

	rawConn, client, err := c.mgr.dialAndHandshake(
		c.ctx,
		sshCfg,
		hostPort,
		func(fp string) {
			c.mu.Lock()
			c.lastHostKeyFingerprint = fp
			c.mu.Unlock()
		},
		func(banner, checkURL string) {
			c.emitAuthPrompt(banner, checkURL)
		},
		func(connID, hp, keyType, fingerprint, status string) {
			if cb := c.mgr.getPhase2Callback(); cb != nil {
				cb.OnSftpHostKeyEvent(connID, hp, keyType, fingerprint, status)
			}
		},
	)
	if err != nil {
		return err
	}

	c.mu.Lock()
	if c.closed || c.ctx.Err() != nil {
		c.mu.Unlock()
		_ = client.Close()
		_ = rawConn.Close()
		return context.Canceled
	}
	if c.connCancel != nil {
		c.connCancel()
	}
	connCtx, connCancel := context.WithCancel(c.ctx)
	c.connGen++
	gen := c.connGen
	c.connHandled = false
	c.connCancel = connCancel
	c.rawConn = rawConn
	c.sshClient = client
	c.mu.Unlock()

	if err := rawConn.SetDeadline(time.Now().Add(defaultChannelOpenTimeout)); err != nil {
		c.closeTransport(gen)
		return fmt.Errorf("set channel-open deadline: %w", err)
	}

	sftpClient, err := sftp.NewClient(client)
	if err != nil {
		c.closeTransport(gen)
		return fmt.Errorf("open sftp client: %w", err)
	}

	homeDir, wdErr := sftpClient.Getwd()
	if wdErr != nil || strings.TrimSpace(homeDir) == "" {
		homeDir = "/"
	} else {
		homeDir = path.Clean(homeDir)
		if !strings.HasPrefix(homeDir, "/") {
			homeDir = "/"
		}
	}

	if err := rawConn.SetDeadline(time.Time{}); err != nil {
		_ = sftpClient.Close()
		c.closeTransport(gen)
		return fmt.Errorf("clear channel-open deadline: %w", err)
	}

	c.emitMu.Lock()
	c.mu.Lock()
	if c.closed || c.ctx.Err() != nil {
		c.mu.Unlock()
		c.emitMu.Unlock()
		_ = sftpClient.Close()
		c.closeTransport(gen)
		return context.Canceled
	}
	c.sftpClient = sftpClient
	c.homeDir = homeDir
	c.missedKeepalives = 0
	c.hadCheckPrompt = false
	c.checkAuthURL = ""
	c.state = StateConnected
	c.detail = homeDir
	c.mu.Unlock()

	if cb := c.mgr.getPhase2Callback(); cb != nil {
		cb.OnSftpStateChanged(c.id, StateConnected, homeDir)
	}
	c.emitMu.Unlock()

	kaInterval := c.mgr.getKeepaliveInterval(c.cfg.KeepaliveIntervalSec)
	if kaInterval > 0 {
		go c.runKeepAliveLoop(connCtx, client, gen, kaInterval)
	}
	go c.waitForConnectionEnd(gen, sftpClient, client)

	return nil
}

func (c *sftpConn) runKeepAliveLoop(connCtx context.Context, client *ssh.Client, gen uint64, interval time.Duration) {
	if interval <= 0 {
		return
	}
	reqTimeout := c.mgr.getKeepaliveReqTimeout()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	var inflight <-chan error
	for {
		select {
		case <-connCtx.Done():
			return
		case <-ticker.C:
			if connCtx.Err() != nil {
				return
			}
			err := sendKeepAliveProbe(connCtx, client, reqTimeout, &inflight)
			if connCtx.Err() != nil {
				return
			}
			if err == nil {
				c.mu.Lock()
				if c.connGen == gen {
					c.missedKeepalives = 0
				}
				c.mu.Unlock()
				continue
			}

			c.mu.Lock()
			if c.connGen != gen {
				c.mu.Unlock()
				return
			}
			c.missedKeepalives++
			misses := c.missedKeepalives
			c.mu.Unlock()

			if misses >= maxKeepaliveMisses {
				c.handleTransportDrop(gen, false, "keepalive_timeout")
				return
			}
		}
	}
}

func (c *sftpConn) waitForConnectionEnd(gen uint64, sftpClient *sftp.Client, sshClient *ssh.Client) {
	waitErr := sftpClient.Wait()
	if waitErr == nil && sshClient != nil {
		waitErr = sshClient.Wait()
	}
	reason := "connection closed"
	if waitErr != nil {
		reason = waitErr.Error()
	}
	c.handleTransportDrop(gen, false, reason)
}

func (c *sftpConn) handleTransportDrop(gen uint64, forceOffline bool, reason string) {
	c.mu.Lock()
	if c.closed || c.connGen != gen || c.connHandled {
		c.mu.Unlock()
		return
	}
	c.connHandled = true
	autoReconnect := c.cfg.AutoReconnect
	c.mu.Unlock()

	// Abort any in-flight transfers before closing underlying SSH transport.
	c.mgr.abortTransfersForConn(c.id, false, reason)
	c.closeTransport(gen)

	if !autoReconnect {
		c.setState(StateDisconnected, reason, "")
		return
	}
	c.startReconnect(forceOffline || c.mgr.isOffline(), reason)
}

func (c *sftpConn) closeTransport(gen uint64) {
	c.mu.Lock()
	if gen != 0 && c.connGen != gen {
		c.mu.Unlock()
		return
	}
	cancel := c.connCancel
	c.connCancel = nil
	sftpClient := c.sftpClient
	c.sftpClient = nil
	sshClient := c.sshClient
	c.sshClient = nil
	rawConn := c.rawConn
	c.rawConn = nil
	c.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if sshClient != nil {
		_ = sshClient.Close()
	}
	if rawConn != nil {
		_ = rawConn.Close()
	}
	if sftpClient != nil {
		_ = sftpClient.Close()
	}
}

func (c *sftpConn) onNetworkChanged(ifname string) {
	c.mu.Lock()
	if c.closed || c.state != StateConnected || c.reconnecting || c.probing {
		c.mu.Unlock()
		return
	}
	c.probing = true
	gen := c.connGen
	client := c.sshClient
	c.mu.Unlock()

	go func() {
		defer func() {
			c.mu.Lock()
			c.probing = false
			c.mu.Unlock()
		}()

		var inflight <-chan error
		probeErr := sendKeepAliveProbe(c.ctx, client, c.mgr.getFastProbeTimeout(), &inflight)
		if probeErr == nil {
			return
		}
		c.handleTransportDrop(gen, ifname == "", "network_changed")
	}()
}

func (c *sftpConn) startReconnect(waitForNetwork bool, reason string) {
	c.mu.Lock()
	if c.closed || c.reconnecting || c.state == StateAwaitingCheck {
		c.mu.Unlock()
		return
	}
	c.reconnecting = true
	c.mu.Unlock()

	go c.reconnectLoop(waitForNetwork, reason)
}

func (c *sftpConn) reconnectLoop(initialOffline bool, reason string) {
	c.reconnectMu.Lock()
	defer c.reconnectMu.Unlock()
	defer func() {
		c.mu.Lock()
		c.reconnecting = false
		c.mu.Unlock()
	}()

	detail := reason
	if initialOffline || c.mgr.isOffline() {
		detail = "waiting_for_network"
	}
	c.setState(StateReconnecting, detail, "")

	backoffs := c.mgr.getReconnectBackoffs()
	budget := c.mgr.getHandoffBudget()
	var deadline time.Time
	attempt := 0

	for {
		if c.ctx.Err() != nil {
			return
		}

		_, offline, netCh := c.mgr.netChangeSignal()
		if offline {
			c.setState(StateReconnecting, "waiting_for_network", "")
			select {
			case <-c.ctx.Done():
				return
			case <-netCh:
				deadline = time.Time{}
				attempt = 0
				continue
			}
		}

		if deadline.IsZero() {
			deadline = time.Now().Add(budget)
		}

		c.setState(StateReconnecting, "reconnecting", "")
		err := c.establishSFTP()
		if err == nil {
			return
		}

		c.mu.Lock()
		closed := c.closed
		hadCheck := c.hadCheckPrompt
		c.mu.Unlock()
		if closed || errors.Is(err, context.Canceled) {
			return
		}
		if hadCheck {
			c.setState(StateDisconnected, err.Error(), "")
			return
		}
		if isPermanentAuthOrHostError(err) {
			c.setState(StateError, err.Error(), "")
			return
		}

		_, offlineNow, netCh := c.mgr.netChangeSignal()
		if offlineNow {
			continue
		}

		remaining := time.Until(deadline)
		if remaining <= 0 {
			c.setState(StateDisconnected, "reconnect_timeout", "")
			return
		}

		idx := attempt
		if idx >= len(backoffs) {
			idx = len(backoffs) - 1
		}
		waitDur := backoffs[idx]
		if waitDur > remaining {
			waitDur = remaining
		}
		attempt++

		timer := time.NewTimer(waitDur)
		select {
		case <-c.ctx.Done():
			timer.Stop()
			return
		case <-netCh:
			timer.Stop()
		case <-timer.C:
		}
	}
}

func (c *sftpConn) close() error {
	c.emitMu.Lock()
	defer c.emitMu.Unlock()

	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	c.closed = true
	c.connHandled = true
	c.state = StateDisconnected
	c.detail = "closed"
	gen := c.connGen
	c.mu.Unlock()

	c.mgr.abortTransfersForConn(c.id, true, ErrSftpTransferCanceled)
	c.cancel()
	c.closeTransport(gen)

	if cb := c.mgr.getPhase2Callback(); cb != nil {
		cb.OnSftpStateChanged(c.id, StateDisconnected, "closed")
	}
	return nil
}
