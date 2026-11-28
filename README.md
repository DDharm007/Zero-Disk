# ZeroDisk

**Cloud-Native Unified Desktop File Explorer for Windows**

ZeroDisk is a cloud-only desktop file manager built with **Tauri v2**, **Rust**, **React**, **TypeScript**, and **Tailwind CSS**. It connects your remote cloud storage accounts into one familiar explorer interface—without syncing entire drives to local disk or storing credentials in plaintext.

> **Installer:** [`download/ZeroDisk-Setup.exe`](download/ZeroDisk-Setup.exe) (verify integrity with [`download/SHA256SUMS.txt`](download/SHA256SUMS.txt))

---

## 1. Overview

ZeroDisk presents Google Drive, Microsoft OneDrive, and HTTPS WebDAV accounts inside a single multi-tab explorer window. Users can browse directories, preview media and text files, manage Trash, bookmark shortcuts, organize Virtual Partitions with custom quotas, and stream files directly from one cloud provider to another in bounded RAM.

## 2. Core Principles

- **Cloud-Only Execution:** ZeroDisk never exposes local computer drives or local folders as storage providers. Disk access is strictly limited to explicit user-selected upload sources and download destinations via OS file pickers (`rfd`).
- **Real Provider Backends Only:** No simulated storage quotas, mock directories, or fabricated provider entries appear in production builds.
- **Zero-Staging Streaming:** Cross-provider copies/moves, uploads, and downloads stream chunk-by-chunk through a bounded in-memory semaphore (`RamBudget`).
- **OS Credential Isolation:** OAuth tokens and WebDAV passwords are stored exclusively inside Windows Credential Manager (`keyring` crate) and never reach frontend JS, SQLite, or logs.

## 3. Architecture

```text
+-------------------------------------------------------------------+
|                         ZERODISK FRONTEND                         |
|  Sidebar  Tabs  Toolbar  Breadcrumbs  Explorer  Transfer Centre   |
+---------------------------------+---------------------------------+
                                  | Tauri v2 IPC + Events
+---------------------------------v---------------------------------+
|                           RUST BACKEND                            |
|  Commands Layer -> FilesystemService -> TransferManager / Auth    |
|  MetadataCache     PartitionManager     Database (SQLite WAL)     |
|                    Security / Validation / OS Keyring Vault       |
+---------------------------------+---------------------------------+
                                  | StorageBackend Trait
+---------------------------------v---------------------------------+
|                     CLOUD PROVIDER ADAPTERS                       |
|  Google Drive API v3   |   Microsoft Graph v1.0   |  RFC 4918 DAV |
+-------------------------------------------------------------------+
```

## 4. Supported Cloud Providers

| Provider | Authentication | Implemented Capabilities | Status |
| :--- | :--- | :--- | :--- |
| **Google Drive** | OAuth 2.0 + PKCE (S256, loopback `127.0.0.1:0`) | My Drive, Shared Drives, Trash/Restore, Search, Google Workspace exports, resumable upload sessions | Active |
| **Microsoft OneDrive** | OAuth 2.0 + PKCE (Microsoft Graph v1.0) | My Files, Shared items, Search, `429 Retry-After` backoff, chunked upload sessions | Active |
| **WebDAV** | HTTPS Basic Auth (`https://` required for remote hosts) | `PROPFIND`, `MKCOL`, `MOVE`, `COPY`, `DELETE`, `PUT` streaming, XXE-safe XML parsing | Active |
| **TeraBox** | — | Disabled in catalog (`available: false`); no official public REST API supported | Unavailable |

## 5. Virtual Partitions

Virtual Partitions let you carve logical workspaces (e.g., *Work*, *Projects*, *Archive*) over any connected cloud folder:

- Assign explicit byte quotas validated against provider capacity.
- Optional **Read-Only** lock enforced in the backend `FilesystemService`.
- Atomic quota reservations (`reserved_bytes`) during transfers, committed on success and released cleanly on failure or cancellation.
- Deleting a partition removes only its local metadata record—remote cloud files remain untouched.

## 6. Bounded-RAM Transfer Engine

The streaming pipeline (`src-tauri/src/transfers/`) executes uploads, downloads, and cross-provider transfers using:

- Global `RamBudget` backpressure semaphore capping in-flight chunk memory (verified up to 50 MiB transfers inside a 4 MiB RAM cap).
- Concurrent worker semaphore (`concurrentTransfers`, default `2`, configurable `1–6`).
- Progressive **SHA-256** verification on downloaded/uploaded byte streams.
- Exponential retry with jitter and explicit `Paused` / `Cancelled` / `Completed` / `Failed` state events emitted to the frontend Transfer Centre.

## 7. Security Model

- **Credential Vault:** Stored via `keyring` (`windows-native`); `StoredCredentials` implements redacted `Debug`.
- **Content Security Policy:** Strict Tauri CSP (`default-src 'self'; object-src 'none'`; `blob:` permitted only for verified local preview blobs).
- **SSRF & Input Validation:** Blocks link-local/private metadata IPs (`169.254.169.254`, RFC1918) and insecure non-HTTPS remote WebDAV URLs (`src-tauri/src/security/validation.rs`).
- **IPC Permissions:** Scoped Tauri ACLs in `src-tauri/permissions/commands.toml` and `src-tauri/capabilities/default.json`.
- **XML Safety:** Uses pure-Rust `quick-xml` with explicit `<!DOCTYPE` / `<!ENTITY` rejection against XXE attacks.

## 8. Persistence & Caching

- **SQLite (`zerodisk.db`) in WAL mode:** Stores terminal identity (`ZD-TERM-XXXXXXXX`), provider metadata (zero secrets), partitions, favorites, recent items, transfer jobs, and application settings.
- **Crash Recovery:** On startup, any transfer left in `Queued`, `Preparing`, `Transferring`, `Retrying`, or `Verifying` from an unexpected shutdown is recovered cleanly to `Failed`.
- **Metadata Cache (`MetadataCache`):** Bounded per-provider directory cache with configurable TTL (`cacheTtlSeconds`), bypassed on explicit Refresh and invalidated on mutations.

## 9. Explorer Features

- Multi-tab browsing, back/forward history, clickable breadcrumbs with drag-and-drop targets.
- List (virtualized via `@tanstack/react-virtual`), Grid, and Column view modes.
- Multi-selection (`Ctrl`+Click, keyboard shortcuts `Ctrl+C`, `Ctrl+X`, `Ctrl+V`, `Ctrl+F`, `F2`, `F5`, `Delete`, `Backspace`, `Alt+Left`/`Alt+Right`).
- Context menus via top-layer HTML `popover="auto"`, native `<dialog>` prompts, Conflict Resolution modal (`Replace`, `Keep both`, `Skip`, `Cancel`, `Apply to all`), Properties inspector, and File Preview modal.
- Favorites, Recent Items, and directory/provider/partition/global Search (`skippedProviders` surfaced honestly when a provider lacks native search).

## 10. Design & Accessibility

- Crisp dark-first and adaptive System/Light/Dark surface palette (`#09090B` canvas, `#0C0C0E`/`#111114` panels, `#27272A` borders, `#7C3AED` accent) with **Poppins** typography.
- Adaptive `color-scheme: light dark` controlled synchronously via `<meta name="color-scheme">` and Settings theme toggle.
- Native semantic controls: `<dialog>` modals, `aria-sort` table sorting headers, and roving `focusgroup="toolbar wrap"` keyboard navigation.

## 11. Windows Installer (`download/`)

- Prebuilt NSIS installer: [`download/ZeroDisk-Setup.exe`](download/ZeroDisk-Setup.exe)
- Checksums: [`download/SHA256SUMS.txt`](download/SHA256SUMS.txt)
- Release & install guide: [`download/README.md`](download/README.md)

Verify checksum in PowerShell:

```powershell
Get-FileHash .\download\ZeroDisk-Setup.exe -Algorithm SHA256
```

## 12. Repository Layout

```text
ZeroDisk/
├── download/               # Windows NSIS installer, SHA256SUMS.txt, install notes
├── public/                 # Static theme bootstrap script and SVG assets
├── src/                    # React + TypeScript UI (app, components, features, stores, services)
├── src-tauri/              # Rust backend (auth, cache, commands, database, filesystem, partitions, providers, security, transfers)
└── tests/frontend/         # Vitest + Testing Library unit & regression suites
```

## 13. Tech Stack

- **Desktop Shell:** Tauri v2, Rust (edition 2024), Tokio
- **Frontend:** React 19, TypeScript 6, Vite 8, Tailwind CSS v4, Zustand v5, TanStack Query & Virtual, Font Awesome 7, Poppins
- **Persistence & Security:** `rusqlite` (bundled SQLite), `keyring` (Windows Credential Manager), `reqwest` (`native-tls`), `sha2`, `quick-xml`, `rfd`

## 14. Prerequisites for Building from Source

- **Node.js** 20+ and **npm** (do not use `pnpm`)
- **Rust** stable toolchain (`x86_64-pc-windows-gnu` or `msvc`) with Cargo
- **Microsoft Edge WebView2 Runtime** (preinstalled on Windows 10/11)
- **NSIS** (for building Windows `.exe` installer via Tauri CLI)

## 15. Build & Development Commands

Install dependencies:

```bash
npm install
```

Run desktop app in development mode:

```bash
npm run tauri dev
```

Build production frontend & NSIS Windows installer:

```bash
npm run build
npx tauri build --bundles nsis
```

## 16. Testing & Verification

Run the Rust unit and integration test suite (27 tests including live local HTTP servers for Google Drive, OneDrive, WebDAV, and multi-size SHA-256 streaming benchmarks up to 50 MiB):

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

Run the frontend Vitest + Testing Library regression suite (10 tests across 5 test files):

```bash
npx vitest run
```

## 17. Roadmap

- macOS (`.dmg` / Keychain) and Linux (`.AppImage` / `.deb` / Secret Service) packaging targets.
- Parallel range downloads with multi-connection resume across desktop sessions.
- End-to-end encrypted virtual partitions using user-managed keys.
- Additional official cloud API adapters (Dropbox, Box, S3-compatible object storage).
