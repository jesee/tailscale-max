# Tailscale Max (`tsmax`)

[中文](./README.md) | [English](./README.en.md)

> **Version**: `1.1.0`  
> Android 客户端，集成双模式 Tailscale 组网（Userspace 共存 / System VPN）、原生 SSH 终端、SFTP 文件管理、端口转发与 Taildrop 文件传输。

---

## 核心特性

- **双模式 Tailscale 组网**
  - **Userspace (Coexist)**（默认）：通过用户态 `netstack` 接入 Tailnet，不占用系统 Android `VpnService`，可与 Clash / v2ray 等代理软件同时运行。
  - **System VPN**：标准 Android `VpnService` 模式，支持 Exit Node。
  - 支持多 Tailnet 账号切换、Auth Key 登录以及自定义 Coordination Server（Headscale 等自定义 Control URL）。
- **SSH 终端与快捷直连**
  - 基于 Termux 终端引擎的原生 Android 终端视图，支持输入法联动的多行 Termux 风格快捷键栏、字体大小与快捷键栏自定义配置。
  - 支持 **Tailscale SSH**（`TS SSH` 一键免密）、**SSH Key**（应用内生成 Ed25519 / ECDSA / RSA 密钥或直接从文件导入私钥并自动解析名字与类型）、**Password** 与 **Auto** 认证。
  - **节点物理 Endpoint 探测、优选与持久化缓存**：
    - 在 Go 层读取控制面 `Node.Endpoints`，过滤 Docker 网桥（`172.17/18-31.x.1`）、Clash `198.18.0.0/15`、CGNAT `100.64.0.0/10`、回环与链路本地地址，按 `Direct > Public > LAN > IPv6` 排序。
    - `SSH` / `Files` 入口在非 Tailscale 认证下自动优选物理 IP（并在卡片栏及 `Host` 下方提供一键切换芯片）。
    - 已采集到的物理 Endpoint 会持久化缓存在本地；对端节点 `tailscale logout` 或离线后仍会显示 `Cached` 物理 IP 以便直连。
  - 按节点自动记忆常用用户名、常用用户名快捷标签、Keepalive 与自动重连。
- **内置远程桌面（RDP）**
  - 基于纯 Go RDP 引擎（`casvisor/gordp`，无 CGo）直连 Tailnet 节点 `3389` 端口，支持 **Userspace 共存** 与 **System VPN** 双模式。
  - 兼容 **Linux GNOME 46+ 原生远程桌面**（`gnome-remote-desktop`，CredSSP/NLA + `MS-RDPEGFX` 图形管线）、`xrdp` 与 Windows RDP。
  - 支持触控板 / 直触双操作模式、双指缩放与滚动、横竖屏一键切换、动态分辨率（`MS-RDPEDISP`）、双向文本剪贴板、证书 SHA-256 指纹固定（TOFU）与加密凭据配置文件。
- **SFTP 文件管理、端口转发与 Taildrop**
  - 内置 SFTP 远程目录浏览、文本编辑、上传/下载管理。
  - 本地到远程端口转发（Port Forward）规则保存与状态监控。
  - Taildrop 文件收发，以及加密配置/密钥备份恢复。

---

## 目录结构

```text
tsmax/
├── app/                     # Expo Router 页面与导航（Nodes / Terminal / Files / Settings）
├── src/
│   ├── components/          # UI 组件（NodeCard, ConnectModal, ShortcutBar 等）
│   ├── hooks/               # 终端快捷键栏与键盘自适应 Hooks
│   ├── services/            # 原生桥接封装 (tsmaxCore)
│   ├── state/               # Store（tailscaleStore, terminalStore, sftpStore, settingsStore 等）
│   └── utils/               # 节点用户名解析、Endpoint 过滤/排序/缓存、SSH 密钥解析
├── go/
│   ├── libtailscale/        # Tailscale 引擎桥接、多配置管理、Endpoint Status Hook、Taildrop
│   └── tsmaxcore/           # SSH / Keepalive / SFTP / 端口转发 / 密钥与备份核心
├── modules/
│   └── tsmax-core/          # Expo 原生模块（TypeScript 接口 + Android Kotlin/Java 实现与单测）
├── plugins/                 # Expo Android Prebuild 配置插件 (16KB / mirrors / manifest)
├── scripts/                 # Go AAR 构建、libtermux 16KB 构建与 arm64 Release 打包脚本
└── __tests__/               # Jest / React Native Testing Library 单元测试
```

---

## 开发与构建

### 环境要求

- **Node.js** + **pnpm**
- **Go 1.27.x** + `gomobile` / `gobind`（用于构建 `tsmaxcore.aar`）
- **Android SDK & NDK 27.2.12479018**（支持 16KB ELF 页面对齐）

### 常用命令

```bash
# 安装 JS 依赖
pnpm install

# 类型检查与前端单元测试
pnpm typecheck
pnpm test

# Go 单元测试
cd go && go test -race -count=1 ./...

# Android 原生模块单元测试
cd android && ./gradlew :tsmax-core:testDebugUnitTest

# 重新编译 Go 核心 AAR（modules/tsmax-core/android/libs/tsmaxcore.aar）
pnpm build:go

# 生成/同步 Expo Android 工程（首次或修改 plugins/app.config.ts 后）
pnpm prebuild:android

# 构建 arm64-v8a Release APK（含 16KB 对齐，输出带版本号文件名）
pnpm build:release:arm64
```

构建产物位于：
- `android/app/build/outputs/apk/release/app-release.apk`
- `android/app/build/outputs/apk/release/tsmax-v<version>-arm64-release.apk`
