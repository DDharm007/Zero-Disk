# ZeroDisk Windows Installer

- **Installer:** [`ZeroDisk-Setup.exe`](ZeroDisk-Setup.exe)
- **Version:** `0.1.0`
- **Architecture:** Windows x64 (`x86_64`)
- **Checksums:** [`SHA256SUMS.txt`](SHA256SUMS.txt)
- **SHA-256:** `f4537c84b264ce287e508b2e5634242fe6316e405f142c72887e0d693dc09873`

## Integrity Verification

Verify the installer hash in PowerShell before running:

```powershell
Get-FileHash .\ZeroDisk-Setup.exe -Algorithm SHA256
```

Compare the output against [`SHA256SUMS.txt`](SHA256SUMS.txt).

## System Requirements

- Windows 10 or Windows 11 (64-bit)
- Microsoft Edge WebView2 Runtime (included on Windows 11 and modern Windows 10 systems; the NSIS installer ensures availability)
- Active internet connection to authenticate and manage remote cloud storage providers

## Installation

1. Double-click `ZeroDisk-Setup.exe` and follow the NSIS setup wizard.
2. Or install silently from PowerShell:

```powershell
Start-Process -Wait -FilePath ".\ZeroDisk-Setup.exe" -ArgumentList "/S"
```

## Uninstallation

Use **Windows Settings -> Installed apps -> ZeroDisk -> Uninstall**, or run `uninstall.exe /S` inside the ZeroDisk installation directory.
