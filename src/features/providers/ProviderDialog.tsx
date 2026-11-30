import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  connectCloudPortal,
  connectDropboxToken,
  connectWebdav,
  extractErrorMessage,
  listProviderCatalog,
  startOAuthProvider,
  type CloudPortalKind,
} from "../../services/ipc";
import type { ProviderType } from "../../types/filesystem";
import type { ProviderCatalogEntry, ProviderRecord } from "../../types/providers";

type ProviderDialogProps = {
  open: boolean;
  onClose: () => void;
  onConnected: (provider: ProviderRecord) => void;
  onPortalOpened?: (provider: ProviderRecord) => void;
  onRequestPortalLogin?: (portal: CloudPortalKind) => void;
};

type WebDavPreset = {
  id: string;
  label: string;
  urlHint: string;
};

const WEBDAV_PRESETS: WebDavPreset[] = [
  {
    id: "nextcloud",
    label: "Nextcloud",
    urlHint: "https://your-nextcloud-host/remote.php/dav/files/USERNAME/",
  },
  {
    id: "owncloud",
    label: "ownCloud",
    urlHint: "https://your-owncloud-host/remote.php/dav/files/USERNAME/",
  },
  {
    id: "koofr",
    label: "Koofr",
    urlHint: "https://app.koofr.net/dav/Koofr/",
  },
  {
    id: "infinicloud",
    label: "InfiniCLOUD",
    urlHint: "https://your-node.teracloud.jp/dav/",
  },
  {
    id: "pcloud",
    label: "pCloud",
    urlHint: "https://webdav.pcloud.com/",
  },
  {
    id: "custom",
    label: "Custom HTTPS",
    urlHint: "https://",
  },
];

export function ProviderDialog({
  open,
  onClose,
  onConnected,
  onPortalOpened,
  onRequestPortalLogin,
}: ProviderDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [selected, setSelected] = useState<ProviderType>("webdav");
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [dropboxToken, setDropboxToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      void listProviderCatalog()
        .then(setCatalog)
        .catch(() => {});
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleDialogClose() {
    if (dialogRef.current) {
      dialogRef.current.returnValue = "";
    }
    setError(null);
    onClose();
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const record =
        selected === "webdav"
          ? await connectWebdav({
              serverUrl,
              username,
              password,
              displayName: displayName || null,
            })
          : selected === "dropbox" && dropboxToken.trim().length > 0
            ? await connectDropboxToken({
                accessToken: dropboxToken.trim(),
                displayName: displayName || null,
              })
            : await startOAuthProvider({
                providerType: selected,
                clientId: clientId || null,
                clientSecret: clientSecret || null,
                displayName: displayName || null,
              });
      setPassword("");
      setClientSecret("");
      setDropboxToken("");
      onConnected(record);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to connect provider."));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenPortal(portal: CloudPortalKind) {
    setError(null);
    if (onRequestPortalLogin) {
      onRequestPortalLogin(portal);
      onClose();
      return;
    }
    setBusy(true);
    try {
      const record = await connectCloudPortal(portal);
      if (onPortalOpened) {
        onPortalOpened(record);
      } else {
        onConnected(record);
      }
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Could not open cloud portal."));
    } finally {
      setBusy(false);
    }
  }

  const activeEntry = catalog.find((c) => c.providerType === selected);
  const portalKind: CloudPortalKind | null =
    selected === "google_drive"
      ? "google_drive"
      : selected === "onedrive"
        ? "onedrive"
        : selected === "dropbox"
          ? "dropbox"
          : selected === "terabox"
            ? "terabox"
            : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="connect-provider-title"
      className="m-auto w-full max-w-lg border border-line bg-panel p-6 text-ink"
      onClose={handleDialogClose}
    >
      <div className="flex items-center justify-between border-b border-line pb-3">
        <h1 className="text-base font-medium" id="connect-provider-title">
          Connect Cloud Storage
        </h1>
        <button
          className="px-2 py-1 text-xs text-muted hover:text-ink"
          onClick={onClose}
          type="button"
        >
          Close
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        {(catalog.length > 0
          ? catalog
          : ([
              {
                providerType: "webdav",
                displayName: "WebDAV",
                authKind: "basic_https",
                available: true,
                statusNote: "Connect Nextcloud, ownCloud, Koofr, pCloud, or any HTTPS WebDAV server with no developer API key.",
              },
              {
                providerType: "dropbox",
                displayName: "Dropbox",
                authKind: "oauth2_pkce",
                available: true,
                statusNote: "Sync real Dropbox folders & files via Access Token or OAuth App Key, or open Dropbox Web View.",
              },
              {
                providerType: "google_drive",
                displayName: "Google Drive",
                authKind: "oauth2_pkce",
                available: true,
                statusNote: "Open Google Drive in a native desktop window (no API needed) or link via OAuth.",
              },
              {
                providerType: "onedrive",
                displayName: "Microsoft OneDrive",
                authKind: "oauth2_pkce",
                available: true,
                statusNote: "Open OneDrive in a native desktop window (no API needed) or link via OAuth.",
              },
              {
                providerType: "terabox",
                displayName: "TeraBox",
                authKind: "unavailable",
                available: false,
                statusNote: "Open TeraBox directly inside a desktop portal window with zero API keys.",
              },
            ] as ProviderCatalogEntry[])
        ).map((entry) => (
          <button
            key={entry.providerType}
            className={`border px-3 py-2 text-left text-sm ${
              selected === entry.providerType
                ? "border-accent bg-panel-2"
                : "border-line bg-canvas hover:border-muted"
            }`}
            onClick={() => {
              setSelected(entry.providerType);
              setError(null);
            }}
            type="button"
          >
            <div className="flex items-center justify-between">
              <span className="font-medium">{entry.displayName}</span>
              {entry.providerType === "webdav" ? (
                <span className="text-[11px] text-success">No API Needed</span>
              ) : !entry.available ? (
                <span className="text-[11px] text-muted">Desktop Portal</span>
              ) : null}
            </div>
          </button>
        ))}
      </div>

      {activeEntry ? (
        <p className="mt-3 text-xs leading-5 text-muted">{activeEntry.statusNote}</p>
      ) : null}

      {selected === "terabox" ? (
        <div className="mt-4 space-y-3">
          {portalKind ? (
            <div className="rounded-xl border border-line bg-panel-2 p-3">
              <div className="text-xs font-medium text-ink">
                TeraBox Web View (Browser-only — No Public Explorer API)
              </div>
              <p className="mt-1 text-[11px] leading-4 text-muted">
                TeraBox does not provide an open third-party OAuth REST API or WebDAV endpoint, so
                native ZeroDisk Explorer sync is unavailable for consumer TeraBox accounts. You can
                still browse TeraBox via its web view below.
              </p>
              <button
                className="mt-2.5 w-full rounded-lg border border-line bg-panel px-3 py-2 text-xs font-medium text-ink hover:border-accent"
                onClick={() => void handleOpenPortal(portalKind)}
                type="button"
              >
                Open TeraBox Web View
              </button>
            </div>
          ) : null}
          <div className="flex justify-end">
            <button
              autoFocus
              className="border border-line bg-panel-2 px-4 py-2 text-sm hover:border-accent"
              onClick={onClose}
              type="button"
            >
              Done
            </button>
          </div>
        </div>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={handleSubmit}>
          {selected === "webdav" ? (
            <div>
              <span className="block text-xs text-muted">Quick Provider Preset (No API Key)</span>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {WEBDAV_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className="border border-line bg-panel-2 px-2 py-1 text-[11px] text-ink hover:border-accent"
                    onClick={() => {
                      setServerUrl(preset.urlHint);
                      if (!displayName && preset.id !== "custom") {
                        setDisplayName(preset.label);
                      }
                    }}
                    type="button"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <label className="block text-xs text-muted">
            Account label (optional)
            <input
              autoFocus
              className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. Work Storage"
              value={displayName}
            />
          </label>

          {selected === "webdav" ? (
            <>
              <label className="block text-xs text-muted">
                WebDAV Server URL (HTTPS)
                <input
                  className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://cloud.example.com/remote.php/dav/files/user"
                  required
                  type="url"
                  value={serverUrl}
                />
              </label>
              <label className="block text-xs text-muted">
                Username
                <input
                  className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  value={username}
                />
              </label>
              <label className="block text-xs text-muted">
                Password / App Password
                <input
                  className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  type="password"
                  value={password}
                />
              </label>
            </>
          ) : (
            <div className="space-y-2.5 rounded-xl border border-accent/40 bg-panel-2 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-ink">
                  Native Windows-Style Explorer + Real-Time Commit Agent
                </span>
                <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-accent">
                  Recommended
                </span>
              </div>
              <p className="text-[11px] leading-4 text-muted">
                Mounts inside ZeroDisk&apos;s custom Explorer with live folder creation, cut/copy/paste,
                Office/PDF editing, and Virtual-RAM staged commits directly to your real cloud.
              </p>
              {selected === "dropbox" ? (
                <label className="block text-xs text-muted">
                  Dropbox Access Token (instant test — zero setup)
                  <input
                    className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
                    onChange={(e) => setDropboxToken(e.target.value)}
                    placeholder="Paste Dropbox access token (sl. / APP token)"
                    type="password"
                    value={dropboxToken}
                  />
                </label>
              ) : null}
              <label className="block text-xs text-muted">
                OAuth App Key / Client ID {selected === "dropbox" ? "(saved once for 1-click browser sign-in)" : "(saved once in Settings)"}
                <input
                  className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder={
                    selected === "dropbox"
                      ? "Leave blank if already saved in Settings"
                      : "Optional custom OAuth 2.0 Client ID"
                  }
                  value={clientId}
                />
                {selected === "dropbox" ? (
                  <span className="mt-1 block text-[10px] text-muted">
                    Dropbox PKCE redirect URI:{" "}
                    <code className="text-ink">http://127.0.0.1:53682/oauth/callback</code>
                  </span>
                ) : null}
              </label>
              {selected === "google_drive" ? (
                <label className="block text-xs text-muted">
                  OAuth Client Secret
                  <input
                    className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs text-ink outline-none focus:border-accent"
                    onChange={(e) => setClientSecret(e.target.value)}
                    placeholder="Optional Desktop OAuth Secret"
                    type="password"
                    value={clientSecret}
                  />
                </label>
              ) : null}
            </div>
          )}

          {error ? <p className="text-xs text-danger">{error}</p> : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            {portalKind ? (
              <button
                className="rounded-lg border border-line bg-panel-2 px-3 py-2 text-xs text-muted hover:border-accent hover:text-ink"
                onClick={() => void handleOpenPortal(portalKind)}
                title="Opens website view only; does not sync ZeroDisk Explorer files"
                type="button"
              >
                Open Web View Only
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button
                className="border border-line bg-canvas px-4 py-2 text-sm hover:border-muted"
                onClick={onClose}
                type="button"
              >
                Cancel
              </button>
              <button
                className="border border-accent bg-accent px-4 py-2 text-sm text-white disabled:opacity-50"
                disabled={busy}
                type="submit"
              >
                {busy
                  ? selected === "webdav"
                    ? "Verifying…"
                    : "Waiting for browser…"
                  : selected === "webdav"
                    ? "Connect WebDAV"
                    : "Connect Explorer Drive"}
              </button>
            </div>
          </div>
        </form>
      )}
    </dialog>
  );
}
