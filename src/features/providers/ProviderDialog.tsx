import { useEffect, useRef, useState, type FormEvent } from "react";
import { connectWebdav, extractErrorMessage, type CloudPortalKind } from "../../services/ipc";
import type { ProviderType } from "../../types/filesystem";
import type { ProviderRecord } from "../../types/providers";

type ProviderDialogProps = {
  open: boolean;
  initialProvider?: ProviderType | null;
  upgradeNotice?: string | null;
  onClose: () => void;
  onConnected: (provider: ProviderRecord) => void;
  onPortalOpened?: (provider: ProviderRecord) => void;
  onRequestPortalLogin?: (portal: CloudPortalKind) => void;
};

type CloudPresetId = "koofr" | "nextcloud";

type CloudPreset = {
  id: CloudPresetId;
  label: string;
  tagline: string;
  defaultUrl: string;
  urlPlaceholder: string;
  usernamePlaceholder: string;
  helpText: string;
};

const CLOUD_PRESETS: CloudPreset[] = [
  {
    id: "koofr",
    label: "Koofr",
    tagline: "10 GB Free · No API Key",
    defaultUrl: "https://app.koofr.net/dav/Koofr/",
    urlPlaceholder: "https://app.koofr.net/dav/Koofr/",
    usernamePlaceholder: "Your Koofr account email",
    helpText:
      "In Koofr (app.koofr.net), go to Account → Preferences → Password → Generate App Password, and use your Koofr email as Username.",
  },
  {
    id: "nextcloud",
    label: "Nextcloud",
    tagline: "Self-Hosted / Cloud · No API Key",
    defaultUrl: "",
    urlPlaceholder: "https://your-nextcloud-host/remote.php/dav/files/USERNAME/",
    usernamePlaceholder: "Your Nextcloud username",
    helpText:
      "In Nextcloud Files, click Files settings (bottom-left) to copy your WebDAV URL, and create an App Password under Settings → Security → Devices & sessions.",
  },
];

export function ProviderDialog({
  open,
  onClose,
  onConnected,
}: ProviderDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selectedPreset, setSelectedPreset] = useState<CloudPresetId>("koofr");
  const [serverUrl, setServerUrl] = useState(CLOUD_PRESETS[0].defaultUrl);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("Koofr");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePreset = CLOUD_PRESETS.find((p) => p.id === selectedPreset) ?? CLOUD_PRESETS[0];

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function selectPreset(id: CloudPresetId) {
    const preset = CLOUD_PRESETS.find((p) => p.id === id) ?? CLOUD_PRESETS[0];
    setSelectedPreset(id);
    setServerUrl(preset.defaultUrl);
    if (!displayName || displayName === "Koofr" || displayName === "Nextcloud") {
      setDisplayName(preset.label);
    }
    setError(null);
  }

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
      const record = await connectWebdav({
        serverUrl: serverUrl.trim(),
        username: username.trim(),
        password,
        displayName: displayName.trim() || activePreset.label,
      });
      setPassword("");
      onConnected(record);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, `Failed to connect ${activePreset.label}.`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="connect-provider-title"
      className="m-auto w-full max-w-lg rounded-2xl border border-line bg-panel p-6 text-ink"
      onClose={handleDialogClose}
    >
      <div className="flex items-center justify-between border-b border-line pb-3">
        <div>
          <h1 className="text-base font-medium" id="connect-provider-title">
            Connect Cloud Drive
          </h1>
          <p className="mt-0.5 text-[11px] text-muted">
            Zero developer API keys required — mounts directly into ZeroDisk Explorer.
          </p>
        </div>
        <button
          className="px-2 py-1 text-xs text-muted hover:text-ink"
          onClick={onClose}
          type="button"
        >
          Close
        </button>
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        {CLOUD_PRESETS.map((preset) => (
          <button
            key={preset.id}
            className={`rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
              selectedPreset === preset.id
                ? "border-accent bg-panel-2"
                : "border-line bg-canvas hover:border-muted"
            }`}
            onClick={() => selectPreset(preset.id)}
            type="button"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">{preset.label}</span>
              <span className="text-[10px] font-medium text-success">No API Key</span>
            </div>
            <div className="mt-0.5 text-[11px] text-muted">{preset.tagline}</div>
          </button>
        ))}
      </div>

      <div className="mt-3 rounded-xl border border-line bg-panel-2 px-3 py-2.5 text-[11px] leading-4 text-muted">
        {activePreset.helpText}
      </div>

      <form className="mt-4 space-y-3" onSubmit={handleSubmit}>
        <label className="block text-xs text-muted">
          Drive label
          <input
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={activePreset.label}
            value={displayName}
          />
        </label>

        <label className="block text-xs text-muted">
          WebDAV Server URL (HTTPS)
          <input
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder={activePreset.urlPlaceholder}
            required
            type="url"
            value={serverUrl}
          />
        </label>

        <label className="block text-xs text-muted">
          Username
          <input
            autoFocus
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            onChange={(e) => setUsername(e.target.value)}
            placeholder={activePreset.usernamePlaceholder}
            required
            value={username}
          />
        </label>

        <label className="block text-xs text-muted">
          App Password
          <input
            className="mt-1 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Paste generated app password"
            required
            type="password"
            value={password}
          />
        </label>

        {error ? <p className="text-xs text-danger">{error}</p> : null}

        <div className="flex justify-end gap-2 pt-2">
          <button
            className="rounded-lg border border-line bg-canvas px-4 py-2 text-sm hover:border-muted"
            onClick={onClose}
            type="button"
          >
            Cancel
          </button>
          <button
            className="rounded-lg border border-accent bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            disabled={busy}
            type="submit"
          >
            {busy ? "Verifying…" : `Connect ${activePreset.label}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
