package tsmaxcore

import (
	"tsmaxcore/libtailscale"
)

// Phase 3 explicit error codes surfaced to Kotlin / React Native and tests.
const (
	ErrTaildropUnavailable      = "ERR_TAILDROP_UNAVAILABLE"
	ErrTaildropTargetNotFound   = "ERR_TAILDROP_TARGET_NOT_FOUND"
	ErrTaildropTransferNotFound = "ERR_TAILDROP_TRANSFER_NOT_FOUND"
	ErrTaildropCancelled        = "ERR_TAILDROP_CANCELLED"
	ErrInvalidControlUrl        = "ERR_INVALID_CONTROL_URL"
	ErrBackupInvalidFormat      = "ERR_BACKUP_INVALID_FORMAT"
	ErrBackupWrongPassphrase    = "ERR_BACKUP_WRONG_PASSPHRASE"
)

// Taildrop transfer state constants matching TypeScript TaildropTransferState.
const (
	TaildropStateRunning   = "running"
	TaildropStateReceiving = "receiving"
	TaildropStateCompleted = "completed"
	TaildropStateCancelled = "cancelled"
	TaildropStateError     = "error"
)

// Phase3EventCallback is implemented in Kotlin (TsmaxPhase3Bridge) and registered
// via SetPhase3EventCallback.
type Phase3EventCallback interface {
	OnTaildropSendProgress(
		transferID string,
		peerID string,
		peerName string,
		fileName string,
		localPath string,
		bytesTransferred int64,
		totalBytes int64,
		state string,
		detail string,
	)
	OnTaildropReceiveProgress(
		transferID string,
		fileName string,
		senderName string,
		senderID string,
		localPath string,
		bytesTransferred int64,
		totalBytes int64,
		state string,
		detail string,
	)
}

// TaildropReceivedFileInfo describes a finalized file in the Taildrop directory.
type TaildropReceivedFileInfo struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	ModTime string `json:"modTime"`
}

type phase3ReceiveBridge struct{}

func (phase3ReceiveBridge) OnTaildropReceiveEvent(
	transferID string,
	fileName string,
	senderName string,
	senderID string,
	localPath string,
	bytesReceived int64,
	totalBytes int64,
	state string,
	detail string,
) {
	cb := getGlobalPhase3Callback()
	if cb == nil {
		return
	}
	cb.OnTaildropReceiveProgress(
		transferID,
		fileName,
		senderName,
		senderID,
		localPath,
		bytesReceived,
		totalBytes,
		state,
		detail,
	)
}

type phase3SendBridge struct{}

func (phase3SendBridge) OnTaildropSendProgress(
	transferID string,
	peerID string,
	peerName string,
	fileName string,
	localPath string,
	bytesSent int64,
	totalBytes int64,
	state string,
	detail string,
) {
	cb := getGlobalPhase3Callback()
	if cb == nil {
		return
	}
	cb.OnTaildropSendProgress(
		transferID,
		peerID,
		peerName,
		fileName,
		localPath,
		bytesSent,
		totalBytes,
		state,
		detail,
	)
}

func getGlobalPhase3Callback() Phase3EventCallback {
	managerMu.RLock()
	mgr := defaultManager
	cb := phase3Callback
	managerMu.RUnlock()

	if mgr != nil {
		if mcb := mgr.getPhase3Callback(); mcb != nil {
			return mcb
		}
	}
	return cb
}

// SetPhase3EventCallback registers cb on the active sshManager (and preserves it
// across InitSSHManager re-initializations) while bridging libtailscale Taildrop receive events.
func SetPhase3EventCallback(cb Phase3EventCallback) {
	managerMu.Lock()
	phase3Callback = cb
	mgr := defaultManager
	managerMu.Unlock()

	if mgr != nil {
		mgr.setPhase3Callback(cb)
	}
	if cb != nil {
		libtailscale.SetTaildropCallback(phase3ReceiveBridge{})
	} else {
		libtailscale.SetTaildropCallback(nil)
	}
}
