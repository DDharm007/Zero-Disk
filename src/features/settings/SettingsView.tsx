import { useEffect, useState, type FormEvent } from "react";
import {
  clearMetadataCache,
  extractErrorMessage,
  getSettings,
  setDisplayName,
  updateSettings,
} from "../../services/ipc";
import type { TerminalIdentity } from "../../types/identity";
import type {
  AppSettings,
  SortDirection,
  SortField,
  ThemePreference,
  ViewMode,
} from "../../types/settings";

type SettingsViewProps = {
  initialSettings?: AppSettings | null;
  identity?: TerminalIdentity | null;
  onSettingsSaved?: (settings: AppSettings) => void;
  onIdentityUpdated?: (identity: TerminalIdentity) => void;
};

export function applyThemePreference(theme: ThemePreference) {
  try {
    if (theme === "light" || theme === "dark") {
      localStorage.setItem("zerodisk:color-scheme", theme);
    } else {
      localStorage.removeItem("zerodisk:color-scheme");
    }
  } catch {
    // Ignore storage access errors.
  }
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", theme === "light" || theme === "dark" ? theme : "light dark");
  }
}

export function SettingsView({
  initialSettings = null,
  identity = null,
  onSettingsSaved,
  onIdentityUpdated,
}: SettingsViewProps) {
  const [form, setForm] = useState<AppSettings | null>(initialSettings);
  const [loading, setLoading] = useState(initialSettings === null);
  const [saving, setSaving] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [deviceName, setDeviceName] = useState(identity?.displayName ?? "");
  const [savingName, setSavingName] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (identity?.displayName) setDeviceName(identity.displayName);
  }, [identity?.displayName]);

  useEffect(() => {
    if (initialSettings) {
      setForm(initialSettings);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void getSettings()
      .then((loaded) => {
        if (!cancelled) setForm(loaded);
      })
      .catch((err) => {
        if (!cancelled) setErrorMessage(extractErrorMessage(err, "Could not load settings."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialSettings]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const saved = await updateSettings(form);
      setForm(saved);
      applyThemePreference(saved.theme);
      onSettingsSaved?.(saved);
      setStatusMessage("Settings saved.");
    } catch (err) {
      setErrorMessage(extractErrorMessage(err, "Failed to save settings."));
    } finally {
      setSaving(false);
    }
  }

  async function handleClearCache() {
    setClearingCache(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await clearMetadataCache();
      setStatusMessage("Metadata cache cleared.");
    } catch (err) {
      setErrorMessage(extractErrorMessage(err, "Failed to clear metadata cache."));
    } finally {
      setClearingCache(false);
    }
  }

  if (loading || !form) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted">
        {errorMessage ?? "Loading settings…"}
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-8 py-7">
      <div className="mx-auto max-w-2xl">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <p className="text-xs uppercase tracking-wider text-muted">Configuration</p>
            <h1 className="mt-1 text-xl font-medium tracking-tight text-ink">Settings</h1>
          </div>
          <button
            className="border border-line bg-panel px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-50"
            disabled={clearingCache}
            onClick={() => void handleClearCache()}
            type="button"
          >
            {clearingCache ? "Clearing…" : "Clear Metadata Cache"}
          </button>
        </div>

        <form className="mt-6 space-y-6" onSubmit={(e) => void handleSubmit(e)}>
          {identity ? (
            <section className="space-y-3 rounded-xl border border-line bg-panel p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-ink">Device Identity</h2>
                <span className="select-text font-mono text-[11px] text-muted">
                  {identity.terminalId}
                </span>
              </div>
              <div className="flex items-end gap-2">
                <label className="block flex-1 text-xs">
                  <span className="text-muted">Device display name</span>
                  <input
                    className="mt-1 w-full rounded-md border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                    maxLength={64}
                    onChange={(e) => setDeviceName(e.target.value)}
                    value={deviceName}
                  />
                </label>
                <button
                  className="rounded-md border border-line bg-panel-2 px-3 py-1.5 text-xs text-ink hover:border-accent disabled:opacity-50"
                  disabled={savingName}
                  onClick={() => {
                    setSavingName(true);
                    setErrorMessage(null);
                    setStatusMessage(null);
                    void setDisplayName(deviceName)
                      .then((updated) => {
                        onIdentityUpdated?.(updated);
                        setStatusMessage("Device name updated.");
                      })
                      .catch((err) =>
                        setErrorMessage(extractErrorMessage(err, "Could not update name.")),
                      )
                      .finally(() => setSavingName(false));
                  }}
                  type="button"
                >
                  {savingName ? "Saving…" : "Update Name"}
                </button>
              </div>
            </section>
          ) : null}

          <section className="space-y-3 rounded-xl border border-line bg-panel p-4">
            <h2 className="text-sm font-medium text-ink">Appearance & Explorer Defaults</h2>
            <div>
              <span className="block text-xs text-muted">Theme</span>
              <div className="mt-1.5 inline-flex border border-line bg-panel-2">
                {(["system", "light", "dark"] as ThemePreference[]).map((option) => (
                  <button
                    key={option}
                    aria-pressed={form.theme === option}
                    className={`px-3 py-1.5 text-xs capitalize ${
                      form.theme === option
                        ? "bg-accent text-white"
                        : "text-muted hover:text-ink"
                    }`}
                    onClick={() => {
                      setForm({ ...form, theme: option });
                      applyThemePreference(option);
                    }}
                    type="button"
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <label className="block text-xs">
                <span className="text-muted">Default view</span>
                <select
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, defaultViewMode: e.target.value as ViewMode })}
                  value={form.defaultViewMode}
                >
                  <option value="list">List</option>
                  <option value="grid">Grid</option>
                  <option value="columns">Columns</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="text-muted">Default sort field</span>
                <select
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, sortBy: e.target.value as SortField })}
                  value={form.sortBy}
                >
                  <option value="name">Name</option>
                  <option value="size">Size</option>
                  <option value="modifiedAt">Modified</option>
                  <option value="mimeType">Type</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="text-muted">Sort direction</span>
                <select
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) =>
                    setForm({ ...form, sortDirection: e.target.value as SortDirection })
                  }
                  value={form.sortDirection}
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </label>
            </div>

            <label className="flex items-center gap-2 text-xs text-ink">
              <input
                checked={form.confirmDelete}
                onChange={(e) => setForm({ ...form, confirmDelete: e.target.checked })}
                type="checkbox"
              />
              Confirm before deleting remote files
            </label>
            <label className="flex items-center gap-2 text-xs text-ink">
              <input
                checked={form.autoCommit ?? true}
                onChange={(e) => setForm({ ...form, autoCommit: e.target.checked })}
                type="checkbox"
              />
              Live Auto-Commit (push Explorer edits straight to cloud; uncheck to stage in Virtual RAM first)
            </label>
          </section>

          <section className="space-y-3 border border-line bg-panel p-4">
            <h2 className="text-sm font-medium text-ink">Transfers & Memory Budget</h2>
            <p className="text-xs text-muted">
              ZeroDisk streams cross-provider and local transfers through bounded RAM chunks without
              staging full files to disk.
            </p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block text-xs">
                <span className="text-muted">RAM buffer cap</span>
                <select
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) =>
                    setForm({ ...form, ramBufferBytes: Number(e.target.value) })
                  }
                  value={form.ramBufferBytes}
                >
                  <option value={8 * 1024 * 1024}>8 MB</option>
                  <option value={16 * 1024 * 1024}>16 MB</option>
                  <option value={32 * 1024 * 1024}>32 MB</option>
                  <option value={64 * 1024 * 1024}>64 MB</option>
                  <option value={128 * 1024 * 1024}>128 MB</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="text-muted">Chunk size</span>
                <select
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) =>
                    setForm({ ...form, chunkSizeBytes: Number(e.target.value) })
                  }
                  value={form.chunkSizeBytes}
                >
                  <option value={1024 * 1024}>1 MB</option>
                  <option value={4 * 1024 * 1024}>4 MB</option>
                  <option value={8 * 1024 * 1024}>8 MB</option>
                  <option value={16 * 1024 * 1024}>16 MB</option>
                </select>
              </label>

              <label className="block text-xs">
                <span className="text-muted">Concurrent transfers</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  max={6}
                  min={1}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      concurrentTransfers: Math.max(1, Math.min(6, Number(e.target.value) || 1)),
                    })
                  }
                  type="number"
                  value={form.concurrentTransfers}
                />
              </label>

              <label className="block text-xs">
                <span className="text-muted">Metadata cache TTL (seconds)</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  max={600}
                  min={0}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      cacheTtlSeconds: Math.max(0, Math.min(600, Number(e.target.value) || 0)),
                    })
                  }
                  type="number"
                  value={form.cacheTtlSeconds}
                />
              </label>
            </div>
          </section>

          <section className="space-y-3 border border-line bg-panel p-4">
            <h2 className="text-sm font-medium text-ink">OAuth Client Configuration (Optional)</h2>
            <p className="text-xs text-muted">
              Provide custom desktop OAuth app IDs if not bundled via environment configuration.
              User access and refresh tokens remain exclusively inside the OS credential vault.
            </p>
            <div className="space-y-3">
              <label className="block text-xs">
                <span className="text-muted">Google OAuth Client ID</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, googleClientId: e.target.value || null })}
                  placeholder="Optional Google Desktop Client ID"
                  type="text"
                  value={form.googleClientId ?? ""}
                />
              </label>
              <label className="block text-xs">
                <span className="text-muted">Google OAuth Client Secret</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, googleClientSecret: e.target.value || null })}
                  placeholder="Optional Google Client Secret"
                  type="password"
                  value={form.googleClientSecret ?? ""}
                />
              </label>
              <label className="block text-xs">
                <span className="text-muted">Microsoft OneDrive Client ID</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, onedriveClientId: e.target.value || null })}
                  placeholder="Optional Microsoft Entra Application ID"
                  type="text"
                  value={form.onedriveClientId ?? ""}
                />
              </label>
              <label className="block text-xs">
                <span className="text-muted">Dropbox OAuth App Key (Client ID)</span>
                <input
                  className="mt-1 w-full border border-line bg-panel-2 px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setForm({ ...form, dropboxClientId: e.target.value || null })}
                  placeholder="Saved automatically after connecting Dropbox OAuth once"
                  type="text"
                  value={form.dropboxClientId ?? ""}
                />
                <span className="mt-1 block text-[11px] text-muted">
                  Register redirect URI <code className="text-ink">http://127.0.0.1:53682/oauth/callback</code> and enable PKCE public clients in the Dropbox App Console.
                </span>
              </label>
            </div>
          </section>

          <div className="flex items-center justify-between gap-4">
            <div className="text-xs">
              {statusMessage ? <span className="text-success">{statusMessage}</span> : null}
              {errorMessage ? <span className="text-danger">{errorMessage}</span> : null}
            </div>
            <button
              className="border border-accent bg-accent px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              disabled={saving}
              type="submit"
            >
              {saving ? "Saving…" : "Save Settings"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
