package tsmaxcore

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"tsmaxcore/libtailscale"
)

func resolveActiveTaildropDir() string {
	managerMu.RLock()
	mgr := defaultManager
	managerMu.RUnlock()

	if mgr != nil {
		mgr.hooksMu.RLock()
		ov := strings.TrimSpace(mgr.taildropDirOverride)
		mgr.hooksMu.RUnlock()
		if ov != "" {
			return ov
		}
	}
	return libtailscale.GetTaildropDir()
}

// TaildropListTargets returns a JSON array of TaildropTargetInfo objects.
func TaildropListTargets() (string, error) {
	managerMu.RLock()
	mgr := defaultManager
	managerMu.RUnlock()

	if mgr != nil {
		mgr.hooksMu.RLock()
		fn := mgr.taildropListTargetsFn
		mgr.hooksMu.RUnlock()
		if fn != nil {
			return fn()
		}
	}
	return libtailscale.TaildropListTargetsJSON()
}

// TaildropSendFile initiates an asynchronous Taildrop file send to peerID.
// Progress and terminal events are emitted to Phase3EventCallback.OnTaildropSendProgress.
func TaildropSendFile(peerID string, localPath string, fileName string, transferID string) (string, error) {
	managerMu.RLock()
	mgr := defaultManager
	managerMu.RUnlock()

	if mgr != nil {
		mgr.hooksMu.RLock()
		fn := mgr.taildropSendFn
		mgr.hooksMu.RUnlock()
		if fn != nil {
			return fn(peerID, localPath, fileName, transferID, phase3SendBridge{})
		}
	}
	return libtailscale.TaildropSendFile(peerID, localPath, fileName, transferID, phase3SendBridge{})
}

// TaildropCancelSend cancels an in-flight outgoing Taildrop transfer.
func TaildropCancelSend(transferID string) error {
	managerMu.RLock()
	mgr := defaultManager
	managerMu.RUnlock()

	if mgr != nil {
		mgr.hooksMu.RLock()
		fn := mgr.taildropCancelFn
		mgr.hooksMu.RUnlock()
		if fn != nil {
			return fn(transferID)
		}
	}
	return libtailscale.TaildropCancelSend(transferID)
}

// TaildropCancelAllSends cancels all active outgoing Taildrop transfers.
func TaildropCancelAllSends() {
	libtailscale.TaildropCancelAllSends()
}

// TaildropListReceivedFiles returns a JSON array of finalized files in the Taildrop receive directory.
func TaildropListReceivedFiles() (string, error) {
	dir := resolveActiveTaildropDir()
	if dir == "" {
		return "", fmt.Errorf("%s: taildrop directory is not initialized", ErrTaildropUnavailable)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return "[]", nil
		}
		return "", fmt.Errorf("%s: read taildrop dir: %w", ErrTaildropUnavailable, err)
	}

	type fileWithModTime struct {
		info    TaildropReceivedFileInfo
		modTime time.Time
	}
	items := make([]fileWithModTime, 0, len(entries))
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || strings.HasSuffix(name, ".partial") || strings.HasSuffix(name, ".deleted") {
			continue
		}
		fi, err := entry.Info()
		if err != nil || !fi.Mode().IsRegular() {
			continue
		}
		mt := fi.ModTime().UTC()
		items = append(items, fileWithModTime{
			info: TaildropReceivedFileInfo{
				Name:    name,
				Path:    filepath.Join(dir, name),
				Size:    fi.Size(),
				ModTime: mt.Format(time.RFC3339),
			},
			modTime: mt,
		})
	}

	sort.Slice(items, func(i, j int) bool {
		if !items[i].modTime.Equal(items[j].modTime) {
			return items[i].modTime.After(items[j].modTime)
		}
		return items[i].info.Name < items[j].info.Name
	})

	out := make([]TaildropReceivedFileInfo, len(items))
	for i, it := range items {
		out[i] = it.info
	}
	b, err := json.Marshal(out)
	if err != nil {
		return "", fmt.Errorf("marshal received files: %w", err)
	}
	return string(b), nil
}

// TaildropDeleteReceivedFile safely deletes a single finalized file inside the Taildrop directory.
func TaildropDeleteReceivedFile(fileName string) error {
	dir := resolveActiveTaildropDir()
	if dir == "" {
		return fmt.Errorf("%s: taildrop directory is not initialized", ErrTaildropUnavailable)
	}

	if fileName == "" ||
		strings.TrimSpace(fileName) != fileName ||
		fileName == "." ||
		fileName == ".." ||
		strings.ContainsAny(fileName, "/\\\x00") ||
		filepath.Clean(fileName) != fileName ||
		!filepath.IsLocal(fileName) {
		return fmt.Errorf("%s: invalid received file name %q", ErrInvalidConfig, fileName)
	}

	absDir, err := filepath.Abs(dir)
	if err != nil {
		return fmt.Errorf("%s: resolve taildrop dir: %w", ErrTaildropUnavailable, err)
	}
	targetPath := filepath.Join(absDir, fileName)
	rel, err := filepath.Rel(absDir, targetPath)
	if err != nil || rel != fileName || strings.HasPrefix(rel, "..") {
		return fmt.Errorf("%s: path traversal rejected for %q", ErrInvalidConfig, fileName)
	}

	if err := os.Remove(targetPath); err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("%s: received file %q not found", ErrSftpNotFound, fileName)
		}
		return err
	}
	return nil
}

// ValidateControlURL validates and normalizes a custom Control URL (or "" for default Tailscale).
func ValidateControlURL(rawURL string) (string, error) {
	return libtailscale.ValidateControlURL(rawURL)
}
