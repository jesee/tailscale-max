# Tailscale Max (`tsmax`)

[中文](./README.md) | [English](./README.en.md)

> **Version**: `1.1.0`  
> Android client combining dual-mode Tailscale networking (Userspace Coexist / System VPN), native SSH terminal, SFTP file manager, local port forwarding, and Taildrop file transfer.

---

## Key Features

- **Dual-Mode Tailscale Networking**
  - **Userspace (Coexist)** (default): Joins your Tailnet via userspace `netstack` without claiming Android `VpnService`, allowing side-by-side coexistence with Clash / v2ray or other VPN apps.
  - **System VPN**: Standard Android `VpnService` mode with Exit Node support.
  - Supports multi-Tailnet account switching, Auth Key sign-in, and custom coordination servers (e.g., Headscale via custom Control URL).
- **SSH Terminal & Quick Connect**
  - Native Android terminal view powered by the Termux terminal engine, featuring an IME-aware multi-row Termux-style shortcut bar, configurable font size, and customizable shortcut layout.
  - Supports **Tailscale SSH** (one-tap `TS SSH`), **SSH Key** (in-app Ed25519 / ECDSA / RSA generation or direct private key file import with automatic name & key parsing), **Password**, and **Auto** authentication.
  - **Physical Endpoint Discovery, Ranking & Persistent Cache**:
    - Reads control-plane `Node.Endpoints` in Go, filters out Docker bridge (`172.17/18-31.x.1`), Clash (`198.18.0.0/15`), CGNAT (`100.64.0.0/10`), loopback, and link-local addresses, and ranks endpoints by `Direct > Public > LAN > IPv6`.
    - `SSH` and `Files` quick actions prefer the top physical IP for non-Tailscale auth modes (with 1-tap host quick-chips on node cards and inside connect modals).
    - Discovered physical endpoints are persisted locally per peer, so `Cached` physical IPs remain visible and selectable even after a remote machine runs `tailscale logout` or goes offline.
  - Per-node remembered usernames, recent username quick-chips, keepalive, and auto-reconnect.
- **Built-In Remote Desktop (RDP)**
  - Pure-Go RDP engine (`casvisor/gordp`, zero CGo) connecting directly to Tailnet nodes on port `3389` across both **Userspace (Coexist)** and **System VPN** modes.
  - Compatible with **Linux GNOME 46+ Remote Desktop** (`gnome-remote-desktop`, CredSSP/NLA + `MS-RDPEGFX` graphics pipeline), `xrdp`, and Windows RDP.
  - Features Trackpad/Touch input modes, pinch-to-zoom & two-finger scroll, landscape rotation toggle, dynamic resolution (`MS-RDPEDISP`), bidirectional text clipboard, TOFU SHA-256 certificate pinning, and encrypted saved desktop profiles.
- **SFTP File Manager, Port Forwarding & Taildrop**
  - Built-in SFTP directory browser, text file editor, and upload/download transfer queue.
  - Local-to-remote SSH port forwarding rules and live tunnel status tracking.
  - Taildrop incoming/outgoing file transfer, plus encrypted backup/restore for profiles, keys, and settings.

---

## Project Structure

```text
tsmax/
├── app/                     # Expo Router screens & tabs (Nodes / Terminal / Desktop / Files / Settings)
├── src/
│   ├── components/          # UI components (NodeCard, ConnectModal, ShortcutBar, etc.)
│   ├── hooks/               # Shortcut bar & keyboard overlap hooks
│   ├── services/            # Native module wrapper (tsmaxCore)
│   ├── state/               # Stores (tailscaleStore, terminalStore, sftpStore, settingsStore, etc.)
│   └── utils/               # Per-node username resolution, endpoint filtering/cache, SSH key import
├── go/
│   ├── libtailscale/        # Tailscale backend bridge, profiles, endpoint status hook, Taildrop
│   └── tsmaxcore/           # SSH / keepalive / SFTP / port-forwarding / key & backup core
├── modules/
│   └── tsmax-core/          # Expo native module (TypeScript bindings + Android Kotlin/Java & tests)
├── plugins/                 # Expo Android prebuild config plugin (16KB / mirrors / manifest)
├── scripts/                 # Go AAR build, 16KB libtermux build, and versioned arm64 release script
└── __tests__/               # Jest / React Native Testing Library unit & integration tests
```

---

## Development & Build

### Prerequisites

- **Node.js** + **pnpm**
- **Go 1.27.x** + `gomobile` / `gobind` (to build `tsmaxcore.aar`)
- **Android SDK & NDK 27.2.12479018** (with 16KB ELF page-size alignment support)

### Common Commands

```bash
# Install JS dependencies
pnpm install

# Type-check & run JS/TS unit tests
pnpm typecheck
pnpm test

# Run Go unit & integration tests
cd go && go test -race -count=1 ./...

# Run Android native module unit tests
cd android && ./gradlew :tsmax-core:testDebugUnitTest

# Rebuild unified Go AAR (modules/tsmax-core/android/libs/tsmaxcore.aar)
pnpm build:go

# Generate/sync Expo Android project (after modifying plugins/ or app.config.ts)
pnpm prebuild:android

# Build 16KB-aligned arm64-v8a Release APK (with versioned filename)
pnpm build:release:arm64
```

Release APK outputs:
- `android/app/build/outputs/apk/release/app-release.apk`
- `android/app/build/outputs/apk/release/tsmax-v<version>-arm64-release.apk`
