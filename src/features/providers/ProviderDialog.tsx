import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  connectWebdav,
  extractErrorMessage,
  listProviderCatalog,
  startOAuthProvider,
} from "../../services/ipc";
import type { ProviderType } from "../../types/filesystem";
import type { ProviderCatalogEntry, ProviderRecord } from "../../types/providers";

type ProviderDialogProps = {
  open: boolean;
  onClose: () => void;
  onConnected: (provider: ProviderRecord) => void;
};

export function ProviderDialog({ open, onClose, onConnected }: ProviderDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<ProviderCatalogEntry[]>([]);
  const [selected, setSelected] = useState<ProviderType>("google_drive");
  const [serverUrl, setServerUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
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
          : await startOAuthProvider({
              providerType: selected,
              clientId: clientId || null,
              clientSecret: clientSecret || null,
              displayName: displayName || null,
            });
      setPassword("");
      setClientSecret("");
      onConnected(record);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to connect provider."));
    } finally {
      setBusy(false);
    }
  }

  const activeEntry = catalog.find((c) => c.providerType === selected);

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
                providerType: "google_drive",
                displayName: "Google Drive",
                authKind: "oauth2_pkce",
                available: true,
                statusNote: "Official Google Drive API v3",
              },
              {
                providerType: "onedrive",
                displayName: "Microsoft OneDrive",
                authKind: "oauth2_pkce",
                available: true,
                statusNote: "Official Microsoft Graph v1.0",
              },
              {
                providerType: "webdav",
                displayName: "WebDAV",
                authKind: "basic_https",
                available: true,
                statusNote: "RFC 4918 WebDAV over HTTPS",
              },
              {
                providerType: "terabox",
                displayName: "TeraBox",
                authKind: "unavailable",
                available: false,
                statusNote: "No public official REST API available.",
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
              {!entry.available ? (
                <span className="text-[11px] text-warning">Unavailable</span>
              ) : null}
            </div>
          </button>
        ))}
      </div>

      {activeEntry ? (
        <p className="mt-3 text-xs leading-5 text-muted">{activeEntry.statusNote}</p>
      ) : null}

      {selected === "terabox" ? (
        <div className="mt-5 flex justify-end">
          <button
            autoFocus
            className="border border-line bg-panel-2 px-4 py-2 text-sm hover:border-accent"
            onClick={onClose}
            type="button"
          >
            Cancel
          </button>
        </div>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={handleSubmit}>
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
            <>
              <label className="block text-xs text-muted">
                OAuth Client ID (or leave blank if configured in Settings / env)
                <input
                  className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="OAuth 2.0 Client ID"
                  value={clientId}
                />
              </label>
              {selected === "google_drive" ? (
                <label className="block text-xs text-muted">
                  OAuth Client Secret (optional for Desktop OAuth clients)
                  <input
                    className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
                    onChange={(e) => setClientSecret(e.target.value)}
                    type="password"
                    value={clientSecret}
                  />
                </label>
              ) : null}
            </>
          )}

          {error ? <p className="text-xs text-danger">{error}</p> : null}

          <div className="flex justify-end gap-2 pt-2">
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
                  : "Authorize in Browser"}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
