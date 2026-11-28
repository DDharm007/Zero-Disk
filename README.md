# ZeroDisk

ZeroDisk is a Windows desktop file explorer for cloud storage. This repository is under milestone development.

## Current status

Milestone 1 establishes the Tauri v2 shell:

- React and TypeScript interface
- Rust backend with structured logging and typed errors
- A persistent installation identifier (`ZD-TERM-XXXXXXXX`)
- A user-defined display name stored with that identifier

Cloud providers, file operations, and the Windows installer are not implemented yet.

## Development

```bash
npm install
npm run tauri dev
```

Backend tests:

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```
