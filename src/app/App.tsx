import { useEffect, useState, type FormEvent } from "react";
import { StatusBar } from "../components/layout/StatusBar";
import { Sidebar } from "../components/sidebar/Sidebar";
import { Toolbar } from "../components/toolbar/Toolbar";
import { extractErrorMessage, getIdentity, pingBackend, setDisplayName } from "../services/ipc";
import type { TerminalIdentity } from "../types/identity";

export default function App() {
  const [identity, setIdentity] = useState<TerminalIdentity | null>(null);
  const [draftName, setDraftName] = useState("");
  const [backendStatus, setBackendStatus] = useState("Checking backend…");
  const [backendConnected, setBackendConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [ping, loaded] = await Promise.all([pingBackend(), getIdentity()]);
        if (cancelled) return;
        setBackendConnected(ping.ok);
        setBackendStatus(ping.ok ? "Backend connected" : "Backend unavailable");
        setIdentity(loaded);
        setDraftName(loaded.displayName);
        setNotice(null);
      } catch (error) {
        if (cancelled) return;
        setBackendConnected(false);
        setBackendStatus("Backend unavailable");
        setNotice(extractErrorMessage(error, "Could not reach the backend."));
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onRename(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setSavedNotice(null);
    try {
      const updated = await setDisplayName(draftName);
      setIdentity(updated);
      setDraftName(updated.displayName);
      setSavedNotice("Display name updated.");
    } catch (error) {
      setNotice(extractErrorMessage(error, "Could not save the display name."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 bg-canvas text-ink">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Toolbar backendConnected={backendConnected} backendStatus={backendStatus} />
        <main className="min-h-0 flex-1 overflow-auto px-8 py-7">
          <p className="text-xs uppercase tracking-wider text-muted">Installation</p>
          <h1 className="mt-1 text-2xl font-medium tracking-tight">
            {identity?.displayName ?? "Loading…"}
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
            ZeroDisk is a cloud-only desktop file explorer. This terminal identifier belongs to
            this installation, persists across restarts, and is never derived from hardware serial
            numbers.
          </p>
          <dl className="mt-6 max-w-xl border border-line bg-panel">
            <div className="grid grid-cols-[140px_1fr] border-b border-line px-4 py-3 text-sm">
              <dt className="text-muted">Terminal ID</dt>
              <dd className="font-mono text-[13px]">{identity?.terminalId ?? "—"}</dd>
            </div>
            <div className="grid grid-cols-[140px_1fr] px-4 py-3 text-sm">
              <dt className="text-muted">Backend</dt>
              <dd className="flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`inline-block h-2 w-2 rounded-full ${
                    backendConnected ? "bg-success" : "bg-warning"
                  }`}
                />
                <span>{backendStatus}</span>
              </dd>
            </div>
          </dl>
          <form className="mt-6 flex max-w-xl items-end gap-3" onSubmit={onRename}>
            <label className="block flex-1 text-sm">
              <span className="text-muted">Display name</span>
              <input
                className="mt-1 w-full border border-line bg-panel px-3 py-2 text-sm outline-none focus:border-accent"
                maxLength={64}
                onChange={(event) => setDraftName(event.target.value)}
                value={draftName}
              />
            </label>
            <button
              className="border border-line bg-panel px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
              disabled={busy || !identity}
              type="submit"
            >
              {busy ? "Saving…" : "Save"}
            </button>
          </form>
          {savedNotice ? <p className="mt-3 text-sm text-success">{savedNotice}</p> : null}
          {notice ? <p className="mt-3 text-sm text-danger">{notice}</p> : null}
        </main>
        <StatusBar
          itemSummary="Home"
          storageSummary="Cloud storage is not connected"
        />
      </div>
    </div>
  );
}
