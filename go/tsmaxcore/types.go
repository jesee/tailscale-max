package tsmaxcore

// Auth mode constants matching TypeScript SshAuthMode.
const (
	AuthModeTailscale = "tailscale"
	AuthModePassword  = "password"
	AuthModeKey       = "key"
	AuthModeAuto      = "auto"
)

// Session state constants matching TypeScript SshSessionState.
const (
	StateConnecting    = "connecting"
	StateAwaitingCheck = "awaiting_check"
	StateConnected     = "connected"
	StateReconnecting  = "reconnecting"
	StateDisconnected  = "disconnected"
	StateError         = "error"
)

// Explicit error codes surfaced to Kotlin / React Native and tests.
const (
	ErrNotInitialized         = "ERR_NOT_INITIALIZED"
	ErrInvalidConfig          = "ERR_INVALID_CONFIG"
	ErrSessionExists          = "ERR_SESSION_EXISTS"
	ErrSessionNotFound        = "ERR_SESSION_NOT_FOUND"
	ErrSessionNotConnected    = "ERR_SESSION_NOT_CONNECTED"
	ErrPasswordRequired       = "ERR_PASSWORD_REQUIRED"
	ErrHostKeyMismatch        = "ERR_HOST_KEY_MISMATCH"
	ErrHostKeyUnknown         = "ERR_HOST_KEY_UNKNOWN"
	ErrHostKeyFingerprintDiff = "ERR_HOST_KEY_FINGERPRINT_MISMATCH"
	ErrKeyInvalid             = "ERR_KEY_INVALID"
	ErrKeyPassphraseRequired  = "ERR_KEY_PASSPHRASE_REQUIRED"
	ErrKeyWrongPassphrase     = "ERR_KEY_WRONG_PASSPHRASE"
	ErrKeyUnsupportedAlgo     = "ERR_KEY_UNSUPPORTED_ALGORITHM"
	ErrKeyNotFound            = "ERR_KEY_NOT_FOUND"
	ErrTailscaleSSHUnavailable = "ERR_TAILSCALE_SSH_UNAVAILABLE"
)

// SSHEventCallback is implemented in Kotlin and passed to InitSSHManager.
type SSHEventCallback interface {
	OnSessionOutput(sessionID string, data []byte)
	OnSessionStateChanged(sessionID string, state string, detail string)
	OnAuthPrompt(sessionID string, banner string, authURL string)
	OnHostKeyEvent(sessionID string, hostPort string, keyType string, fingerprint string, status string)
}

// KeyStoreBridge is implemented in Kotlin (Android Keystore AES-GCM backed).
type KeyStoreBridge interface {
	SaveSecret(key string, value string) error
	LoadSecret(key string) (string, error)
	DeleteSecret(key string) error
	ListSecretKeys(prefix string) (string, error) // JSON array of strings
}

// SSHConnectConfig represents the JSON payload passed to ConnectSession.
// All exported fields are gobind-compatible primitives.
type SSHConnectConfig struct {
	SessionID            string `json:"sessionId,omitempty"`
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
	Cols                 int32  `json:"cols"`
	Rows                 int32  `json:"rows"`
}

// sshConnectConfigRaw is unexported so pointer fields accurately distinguish
// omitted JSON fields from explicit false / 0 values without breaking gobind.
type sshConnectConfigRaw struct {
	SessionID            string `json:"sessionId,omitempty"`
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
	Cols                 int32  `json:"cols"`
	Rows                 int32  `json:"rows"`
}

// SSHKeyMeta describes stored SSH key metadata (never includes private key material).
type SSHKeyMeta struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Algorithm     string `json:"algorithm"`
	PublicKey     string `json:"publicKey"`
	Fingerprint   string `json:"fingerprint"`
	HasPassphrase bool   `json:"hasPassphrase"`
	CreatedAt     string `json:"createdAt"`
}

// SSHSessionInfo describes the current snapshot of an SSH session.
type SSHSessionInfo struct {
	SessionID              string `json:"sessionId"`
	Host                   string `json:"host"`
	Port                   int32  `json:"port"`
	Username               string `json:"username"`
	AuthMode               string `json:"authMode"`
	State                  string `json:"state"`
	Detail                 string `json:"detail"`
	CheckAuthURL           string `json:"checkAuthUrl"`
	LastHostKeyFingerprint string `json:"lastHostKeyFingerprint"`
	MissedKeepalives       int32  `json:"missedKeepalives"`
}

// KnownHostEntry represents a TOFU-persisted SSH host key entry.
type KnownHostEntry struct {
	HostPort          string `json:"hostPort"`
	KeyType           string `json:"keyType"`
	FingerprintSHA256 string `json:"fingerprintSHA256"`
	PublicKeyBase64   string `json:"publicKeyBase64"`
	FirstSeenAt       string `json:"firstSeenAt"`
}
