package tsmaxcore

// RDP session state constants matching TypeScript RdpSessionState.
const (
	RdpStateConnecting   = "connecting"
	RdpStateConnected    = "connected"
	RdpStateDisconnected = "disconnected"
	RdpStateError        = "error"
)

// Explicit RDP error codes surfaced to Kotlin / React Native and tests.
const (
	ErrRdpInvalidConfig = "ERR_RDP_INVALID_CONFIG"
	ErrRdpSessionExists = "ERR_RDP_SESSION_EXISTS"
	ErrRdpNotFound      = "ERR_RDP_NOT_FOUND"
	ErrRdpNotConnected  = "ERR_RDP_NOT_CONNECTED"
	ErrRdpCertMismatch  = "ERR_RDP_CERT_MISMATCH"
)

const (
	rdpCertSecretPrefix    = "rdp_cert:"
	rdpProfileSecretPrefix = "rdp_profile_secret:"
	defaultRdpPort         = 3389
	defaultRdpWidth        = 1280
	defaultRdpHeight       = 720
	defaultRdpScaleFactor  = 100
	minRdpDimension        = 200
	maxRdpDimension        = 4096
)

// RdpEventCallback is implemented in Kotlin (TsmaxRdpBridge) and registered
// via SetRdpEventCallback. All parameters are gobind-compatible primitives.
type RdpEventCallback interface {
	OnRdpStateChanged(sessionID string, state string, detail string)
	OnRdpFrame(sessionID string, width int32, height int32, x int32, y int32, w int32, h int32, rgba []byte)
	OnRdpClipboard(sessionID string, text string)
	OnRdpCertEvent(sessionID string, hostPort string, fingerprint string, status string)
}

// RdpConnectConfig represents the JSON payload passed to RdpConnect.
// All exported fields are gobind-compatible primitives.
type RdpConnectConfig struct {
	SessionID                string `json:"sessionId,omitempty"`
	ProfileID                string `json:"profileId,omitempty"`
	Host                     string `json:"host"`
	Port                     int32  `json:"port"`
	Username                 string `json:"username"`
	Password                 string `json:"password,omitempty"`
	Domain                   string `json:"domain,omitempty"`
	Width                    int32  `json:"width"`
	Height                   int32  `json:"height"`
	ScaleFactor              int32  `json:"scaleFactor"`
	CertFingerprint          string `json:"certFingerprint,omitempty"`
	AcceptUnknownCert        bool   `json:"acceptUnknownCert"`
	StandardSecurityFallback bool   `json:"standardSecurityFallback"`
	LegacyTlsFallback        bool   `json:"legacyTlsFallback"`
}

// rdpConnectConfigRaw is unexported so pointer fields accurately distinguish
// omitted JSON fields from explicit false / 0 values without breaking gobind.
type rdpConnectConfigRaw struct {
	SessionID                string `json:"sessionId,omitempty"`
	ProfileID                string `json:"profileId,omitempty"`
	Host                     string `json:"host"`
	Port                     int32  `json:"port"`
	Username                 string `json:"username"`
	Password                 string `json:"password,omitempty"`
	Domain                   string `json:"domain,omitempty"`
	Width                    int32  `json:"width"`
	Height                   int32  `json:"height"`
	ScaleFactor              int32  `json:"scaleFactor"`
	CertFingerprint          string `json:"certFingerprint,omitempty"`
	AcceptUnknownCert        *bool  `json:"acceptUnknownCert,omitempty"`
	StandardSecurityFallback *bool  `json:"standardSecurityFallback,omitempty"`
	LegacyTlsFallback        *bool  `json:"legacyTlsFallback,omitempty"`
}

// RdpSessionInfo describes the current snapshot of an RDP session.
type RdpSessionInfo struct {
	SessionID       string `json:"sessionId"`
	Host            string `json:"host"`
	Port            int32  `json:"port"`
	Username        string `json:"username"`
	Domain          string `json:"domain,omitempty"`
	Width           int32  `json:"width"`
	Height          int32  `json:"height"`
	State           string `json:"state"`
	Detail          string `json:"detail"`
	CertFingerprint string `json:"certFingerprint"`
	GfxActive       bool   `json:"gfxActive"`
}
