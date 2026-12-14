package tsmaxcore

// Phase 2 explicit error codes surfaced to Kotlin / React Native and tests.
const (
	ErrSftpConnNotFound     = "ERR_SFTP_CONN_NOT_FOUND"
	ErrSftpNotConnected     = "ERR_SFTP_NOT_CONNECTED"
	ErrSftpInvalidPath      = "ERR_SFTP_INVALID_PATH"
	ErrSftpNotFound         = "ERR_SFTP_NOT_FOUND"
	ErrSftpAlreadyExists    = "ERR_SFTP_ALREADY_EXISTS"
	ErrSftpIsDir            = "ERR_SFTP_IS_DIR"
	ErrSftpNotDir           = "ERR_SFTP_NOT_DIR"
	ErrSftpFileTooLarge     = "ERR_SFTP_FILE_TOO_LARGE"
	ErrSftpBinaryFile       = "ERR_SFTP_BINARY_FILE"
	ErrSftpPermission       = "ERR_SFTP_PERMISSION"
	ErrSftpTransferNotFound = "ERR_SFTP_TRANSFER_NOT_FOUND"
	ErrSftpTransferCanceled = "ERR_SFTP_TRANSFER_CANCELLED"
	ErrPortForwardNotFound  = "ERR_PORT_FORWARD_NOT_FOUND"
	ErrPortForwardExists    = "ERR_PORT_FORWARD_EXISTS"
	ErrPortInUse            = "ERR_PORT_IN_USE"
)

// SFTP transfer direction and state constants.
const (
	SftpTransferDirectionUpload   = "upload"
	SftpTransferDirectionDownload = "download"

	SftpTransferStateRunning   = "running"
	SftpTransferStateCompleted = "completed"
	SftpTransferStateCancelled = "cancelled"
	SftpTransferStateError     = "error"
)

// Port forwarding direction and runtime state constants.
const (
	PortForwardDirLocal  = "local"
	PortForwardDirRemote = "remote"

	PfStateStarting      = "starting"
	PfStateActive        = "active"
	PfStateAwaitingCheck = "awaiting_check"
	PfStateReconnecting  = "reconnecting"
	PfStateStopped       = "stopped"
	PfStateError         = "error"

	pfRuleSecretPrefix = "pf-rule-secret-"
)

// Phase2EventCallback is implemented in Kotlin (TsmaxPhase2Bridge) and registered
// via SetPhase2EventCallback. Keeps Stage 1 SSHEventCallback unchanged.
type Phase2EventCallback interface {
	OnSftpStateChanged(connID string, state string, detail string)
	OnSftpAuthPrompt(connID string, banner string, authURL string)
	OnSftpHostKeyEvent(connID string, hostPort string, keyType string, fingerprint string, status string)
	OnSftpTransferProgress(
		transferID string,
		connID string,
		direction string,
		remotePath string,
		localPath string,
		bytesTransferred int64,
		totalBytes int64,
		state string,
		detail string,
	)
	OnPortForwardStatusChanged(statusJSON string)
	OnPortForwardAuthPrompt(ruleID string, banner string, authURL string)
	OnPortForwardHostKeyEvent(ruleID string, hostPort string, keyType string, fingerprint string, status string)
}

// SftpConnectConfig represents the parsed configuration for SftpConnect.
// All exported fields are gobind-compatible primitives.
type SftpConnectConfig struct {
	ConnID               string `json:"connId,omitempty"`
	ProfileID            string `json:"profileId,omitempty"`
	Host                 string `json:"host"`
	Port                 int32  `json:"port"`
	Username             string `json:"username"`
	AuthMode             string `json:"authMode"`
	Password             string `json:"password,omitempty"`
	KeyID                string `json:"keyId,omitempty"`
	KeyPassphrase        string `json:"keyPassphrase,omitempty"`
	AcceptUnknownHost    bool   `json:"acceptUnknownHost"`
	KeepaliveIntervalSec int32  `json:"keepaliveIntervalSec"`
	AutoReconnect        bool   `json:"autoReconnect"`
}

// sftpConnectConfigRaw is unexported so pointer fields accurately distinguish
// omitted JSON fields from explicit false / 0 values without breaking gobind.
type sftpConnectConfigRaw struct {
	ConnID               string `json:"connId,omitempty"`
	ProfileID            string `json:"profileId,omitempty"`
	Host                 string `json:"host"`
	Port                 int32  `json:"port"`
	Username             string `json:"username"`
	AuthMode             string `json:"authMode"`
	Password             string `json:"password,omitempty"`
	KeyID                string `json:"keyId,omitempty"`
	KeyPassphrase        string `json:"keyPassphrase,omitempty"`
	AcceptUnknownHost    *bool  `json:"acceptUnknownHost,omitempty"`
	KeepaliveIntervalSec *int32 `json:"keepaliveIntervalSec,omitempty"`
	AutoReconnect        *bool  `json:"autoReconnect,omitempty"`
}

// SftpConnectionInfo describes the current snapshot of an SFTP connection.
type SftpConnectionInfo struct {
	ConnID                 string `json:"connId"`
	Host                   string `json:"host"`
	Port                   int32  `json:"port"`
	Username               string `json:"username"`
	AuthMode               string `json:"authMode"`
	State                  string `json:"state"`
	Detail                 string `json:"detail"`
	HomeDir                string `json:"homeDir"`
	CheckAuthURL           string `json:"checkAuthUrl"`
	LastHostKeyFingerprint string `json:"lastHostKeyFingerprint"`
}

// SftpFileEntry represents a single directory entry returned by SftpListDir.
type SftpFileEntry struct {
	Name       string `json:"name"`
	Path       string `json:"path"`
	Size       int64  `json:"size"`
	Mode       string `json:"mode"`
	ModeOctal  string `json:"modeOctal"`
	ModTime    string `json:"modTime"`
	IsDir      bool   `json:"isDir"`
	IsSymlink  bool   `json:"isSymlink"`
	LinkTarget string `json:"linkTarget"`
}

// sftpListResponse is unexported because it contains a non-byte slice ([]SftpFileEntry),
// which gobind forbids on exported types.
type sftpListResponse struct {
	Path    string          `json:"path"`
	Entries []SftpFileEntry `json:"entries"`
}

// SftpTextFileContent represents the JSON payload returned by SftpReadTextFile.
type SftpTextFileContent struct {
	Path      string `json:"path"`
	Content   string `json:"content"`
	Size      int64  `json:"size"`
	ModeOctal string `json:"modeOctal"`
	ModTime   string `json:"modTime"`
}

// PortForwardRuleConfig represents the parsed configuration for StartPortForward.
// All exported fields are gobind-compatible primitives.
type PortForwardRuleConfig struct {
	ID                   string `json:"id,omitempty"`
	Name                 string `json:"name,omitempty"`
	Direction            string `json:"direction"`
	SSHHost              string `json:"sshHost"`
	SSHPort              int32  `json:"sshPort"`
	SSHUsername          string `json:"sshUsername"`
	AuthMode             string `json:"authMode"`
	ProfileID            string `json:"profileId,omitempty"`
	Password             string `json:"password,omitempty"`
	KeyID                string `json:"keyId,omitempty"`
	KeyPassphrase        string `json:"keyPassphrase,omitempty"`
	AcceptUnknownHost    bool   `json:"acceptUnknownHost"`
	KeepaliveIntervalSec int32  `json:"keepaliveIntervalSec"`
	AutoReconnect        bool   `json:"autoReconnect"`
	LocalHost            string `json:"localHost"`
	LocalPort            int32  `json:"localPort"`
	RemoteHost           string `json:"remoteHost"`
	RemotePort           int32  `json:"remotePort"`
}

// portForwardConfigRaw is unexported so pointer fields accurately distinguish
// omitted JSON fields from explicit false / 0 values without breaking gobind.
type portForwardConfigRaw struct {
	ID                   string `json:"id,omitempty"`
	Name                 string `json:"name,omitempty"`
	Direction            string `json:"direction"`
	SSHHost              string `json:"sshHost"`
	SSHPort              int32  `json:"sshPort"`
	SSHUsername          string `json:"sshUsername"`
	AuthMode             string `json:"authMode"`
	ProfileID            string `json:"profileId,omitempty"`
	Password             string `json:"password,omitempty"`
	KeyID                string `json:"keyId,omitempty"`
	KeyPassphrase        string `json:"keyPassphrase,omitempty"`
	AcceptUnknownHost    *bool  `json:"acceptUnknownHost,omitempty"`
	KeepaliveIntervalSec *int32 `json:"keepaliveIntervalSec,omitempty"`
	AutoReconnect        *bool  `json:"autoReconnect,omitempty"`
	LocalHost            string `json:"localHost,omitempty"`
	LocalPort            *int32 `json:"localPort,omitempty"`
	RemoteHost           string `json:"remoteHost,omitempty"`
	RemotePort           *int32 `json:"remotePort,omitempty"`
}

// PortForwardStatus represents the runtime status snapshot of a forwarding rule.
type PortForwardStatus struct {
	RuleID                 string `json:"ruleId"`
	Direction              string `json:"direction"`
	State                  string `json:"state"`
	Detail                 string `json:"detail"`
	BoundLocalPort         int32  `json:"boundLocalPort"`
	BoundRemotePort        int32  `json:"boundRemotePort"`
	ActiveConnections      int32  `json:"activeConnections"`
	TotalConnections       int64  `json:"totalConnections"`
	BytesTx                int64  `json:"bytesTx"`
	BytesRx                int64  `json:"bytesRx"`
	CheckAuthURL           string `json:"checkAuthUrl"`
	LastHostKeyFingerprint string `json:"lastHostKeyFingerprint"`
}

// SetPhase2EventCallback registers cb on the active sshManager and preserves it
// across InitSSHManager re-initializations.
func SetPhase2EventCallback(cb Phase2EventCallback) {
	managerMu.Lock()
	phase2Callback = cb
	mgr := defaultManager
	managerMu.Unlock()

	if mgr != nil {
		mgr.setPhase2Callback(cb)
	}
}

// CancelAllSftpTransfers cancels all in-flight SFTP uploads and downloads.
func CancelAllSftpTransfers() {
	mgr, err := getManager()
	if err != nil {
		return
	}
	mgr.cancelAllSftpTransfers()
}

// DisconnectAllSftp cancels all active transfers and closes all SFTP connections.
func DisconnectAllSftp() {
	mgr, err := getManager()
	if err != nil {
		return
	}
	mgr.disconnectAllSftp()
}

// StopAllPortForwards stops all active -L and -R forwarding rules.
func StopAllPortForwards() error {
	mgr, err := getManager()
	if err != nil {
		return err
	}
	return mgr.stopAllPortForwards()
}
