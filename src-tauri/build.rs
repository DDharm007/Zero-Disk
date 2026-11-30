use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[cfg(target_os = "windows")]
const APP_MANIFEST: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0" xmlns:asmv3="urn:schemas-microsoft-com:asm.v3">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <asmv3:application>
    <asmv3:windowsSettings xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">
      <longPathAware>true</longPathAware>
    </asmv3:windowsSettings>
  </asmv3:application>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v2">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
</assembly>
"#;

#[cfg(target_os = "windows")]
const DEFAULT_MANIFEST_RC: &str = r#"#pragma code_page(65001)
LANGUAGE 0, 0
1 24
{
  "<?xml version=""1.0"" encoding=""UTF-8"" standalone=""yes""?>\n"
  "<assembly xmlns=""urn:schemas-microsoft-com:asm.v1"" manifestVersion=""1.0"" xmlns:asmv3=""urn:schemas-microsoft-com:asm.v3"">\n"
  "  <dependency>\n"
  "    <dependentAssembly>\n"
  "      <assemblyIdentity type=""win32"" name=""Microsoft.Windows.Common-Controls"" version=""6.0.0.0"" processorArchitecture=""*"" publicKeyToken=""6595b64144ccf1df"" language=""*""/>\n"
  "    </dependentAssembly>\n"
  "  </dependency>\n"
  "  <asmv3:application>\n"
  "    <asmv3:windowsSettings xmlns=""http://schemas.microsoft.com/SMI/2016/WindowsSettings"">\n"
  "      <longPathAware>true</longPathAware>\n"
  "    </asmv3:windowsSettings>\n"
  "  </asmv3:application>\n"
  "  <trustInfo xmlns=""urn:schemas-microsoft-com:asm.v2"">\n"
  "    <security>\n"
  "      <requestedPrivileges>\n"
  "        <requestedExecutionLevel level=""asInvoker"" uiAccess=""false""/>\n"
  "      </requestedPrivileges>\n"
  "    </security>\n"
  "  </trustInfo>\n"
  "</assembly>\n"
}
"#;

#[cfg(target_os = "windows")]
const WINDRES_SHIM_C: &str = r#"
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <wchar.h>
#include <stdlib.h>

static void append_quoted(wchar_t **buf, size_t *len, size_t *cap, const wchar_t *arg) {
    int needs_quotes = (*arg == L'\0');
    for (const wchar_t *p = arg; *p; p++) {
        if (*p == L' ' || *p == L'\t' || *p == L'\n' || *p == L'\v' || *p == L'"') {
            needs_quotes = 1;
            break;
        }
    }
    if (*len > 0) {
        if (*len + 1 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
        (*buf)[(*len)++] = L' ';
    }
    if (!needs_quotes) {
        size_t alen = wcslen(arg);
        while (*len + alen + 1 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
        memcpy(*buf + *len, arg, alen * sizeof(wchar_t));
        *len += alen;
        (*buf)[*len] = L'\0';
        return;
    }
    if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
    (*buf)[(*len)++] = L'"';
    for (const wchar_t *p = arg; *p; p++) {
        size_t bs = 0;
        while (*p == L'\\') { bs++; p++; }
        if (*p == L'\0') {
            for (size_t i = 0; i < bs * 2; i++) {
                if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
                (*buf)[(*len)++] = L'\\';
            }
            break;
        } else if (*p == L'"') {
            for (size_t i = 0; i < bs * 2 + 1; i++) {
                if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
                (*buf)[(*len)++] = L'\\';
            }
            (*buf)[(*len)++] = L'"';
        } else {
            for (size_t i = 0; i < bs; i++) {
                if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
                (*buf)[(*len)++] = L'\\';
            }
            if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
            (*buf)[(*len)++] = *p;
        }
    }
    if (*len + 2 >= *cap) { *cap *= 2; *buf = realloc(*buf, (*cap) * sizeof(wchar_t)); }
    (*buf)[(*len)++] = L'"';
    (*buf)[*len] = L'\0';
}

int wmain(int argc, wchar_t **argv) {
    wchar_t real_path[32768];
    wchar_t shim_dir[32768];
    DWORD n = GetEnvironmentVariableW(L"ZERODISK_REAL_WINDRES", real_path, 32768);
    DWORD m = GetEnvironmentVariableW(L"ZERODISK_SHIM_DIR", shim_dir, 32768);
    if (n == 0 || n >= 32768 || m == 0 || m >= 32768) {
        return 127;
    }

    const wchar_t *orig_input = NULL;
    const wchar_t *orig_output = NULL;
    wchar_t temp_in[32768];
    wchar_t temp_out[32768];
    DWORD pid = GetCurrentProcessId();
    _snwprintf(temp_in, 32768, L"%ls\\work_%lu.rc", shim_dir, (unsigned long)pid);
    _snwprintf(temp_out, 32768, L"%ls\\work_%lu.a", shim_dir, (unsigned long)pid);

    size_t cap = 8192, len = 0;
    wchar_t *cmd = malloc(cap * sizeof(wchar_t));
    cmd[0] = L'\0';
    append_quoted(&cmd, &len, &cap, real_path);

    for (int i = 1; i < argc; i++) {
        if (wcscmp(argv[i], L"--input") == 0 && i + 1 < argc) {
            orig_input = argv[++i];
            if (!CopyFileW(orig_input, temp_in, FALSE)) {
                free(cmd);
                return 125;
            }
            append_quoted(&cmd, &len, &cap, L"--input");
            append_quoted(&cmd, &len, &cap, temp_in);
        } else if (wcscmp(argv[i], L"--output") == 0 && i + 1 < argc) {
            orig_output = argv[++i];
            append_quoted(&cmd, &len, &cap, L"--output");
            append_quoted(&cmd, &len, &cap, temp_out);
        } else if (wcscmp(argv[i], L"--include-dir") == 0 && i + 1 < argc) {
            i++;
            append_quoted(&cmd, &len, &cap, L"--include-dir");
            append_quoted(&cmd, &len, &cap, shim_dir);
        } else {
            append_quoted(&cmd, &len, &cap, argv[i]);
        }
    }

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));
    if (!CreateProcessW(real_path, cmd, NULL, NULL, TRUE, 0, NULL, NULL, &si, &pi)) {
        DeleteFileW(temp_in);
        free(cmd);
        return 126;
    }
    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD exit_code = 1;
    GetExitCodeProcess(pi.hProcess, &exit_code);
    CloseHandle(pi.hProcess);
    CloseHandle(pi.hThread);
    free(cmd);

    if (exit_code == 0 && orig_output != NULL) {
        if (!CopyFileW(temp_out, orig_output, FALSE)) {
            exit_code = 124;
        }
    }
    DeleteFileW(temp_in);
    DeleteFileW(temp_out);
    return (int)exit_code;
}
"#;

#[cfg(target_os = "windows")]
fn find_real_windres(shim_dir: &Path) -> Option<PathBuf> {
    let legacy_dir = env::temp_dir().join("zerodisk-windres-shim");
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        if dir == shim_dir || dir == legacy_dir {
            continue;
        }
        let candidate = dir.join("windres.exe");
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn configure_gnu_windows() {
    let is_gnu = env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu");
    if !is_gnu {
        return;
    }

    let shim_dir = env::temp_dir().join("zerodisk-gnu-shim");
    let Some(real_windres) = find_real_windres(&shim_dir) else {
        return;
    };

    if fs::create_dir_all(&shim_dir).is_err() {
        return;
    }

    let manifest_rc = shim_dir.join("default-manifest.rc");
    let manifest_obj = shim_dir.join("default-manifest.o");
    if !manifest_obj.is_file() {
        if fs::write(&manifest_rc, DEFAULT_MANIFEST_RC).is_ok() {
            let _ = Command::new(&real_windres)
                .args(["--input"])
                .arg(&manifest_rc)
                .args(["--output"])
                .arg(&manifest_obj)
                .args(["--output-format=coff", "-c", "65001"])
                .status();
        }
    }
    if manifest_obj.is_file() {
        println!("cargo:rustc-link-arg=-B{}", shim_dir.display());
    }

    let out_dir = env::var("OUT_DIR").unwrap_or_default();
    if !out_dir.chars().any(char::is_whitespace) {
        return;
    }

    let shim_exe = shim_dir.join("windres.exe");
    if !shim_exe.is_file() {
        let shim_src = shim_dir.join("windres_shim.c");
        if fs::write(&shim_src, WINDRES_SHIM_C).is_err() {
            return;
        }
        let compiled = Command::new("gcc")
            .arg("-municode")
            .arg("-O2")
            .arg(&shim_src)
            .arg("-o")
            .arg(&shim_exe)
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !compiled {
            return;
        }
    }

    // SAFETY: build scripts run single-threaded before invoking tauri_build.
    unsafe {
        env::set_var("ZERODISK_REAL_WINDRES", &real_windres);
        env::set_var("ZERODISK_SHIM_DIR", &shim_dir);
        let existing_path = env::var_os("PATH").unwrap_or_default();
        let mut paths = vec![shim_dir];
        paths.extend(env::split_paths(&existing_path));
        if let Ok(joined) = env::join_paths(paths) {
            env::set_var("PATH", joined);
        }
    }
}

fn main() {
    #[cfg(target_os = "windows")]
    configure_gnu_windows();

    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-changed=icons/icon.ico");
        println!("cargo:rerun-if-changed=icons/icon.png");
        println!("cargo:rerun-if-changed=icons/32x32.png");
        println!("cargo:rerun-if-changed=icons/128x128.png");
        let attrs = tauri_build::Attributes::new().windows_attributes(
            tauri_build::WindowsAttributes::new()
                .window_icon_path("icons/icon.ico")
                .app_manifest(APP_MANIFEST),
        );
        tauri_build::try_build(attrs).expect("failed to run tauri-build");
    }

    #[cfg(not(target_os = "windows"))]
    {
        tauri_build::build();
    }
}
