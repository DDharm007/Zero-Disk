import { useMemo, useState } from "react";
import {
  clearCommittedOps,
  commitPendingOps,
  discardCommitOp,
  extractErrorMessage,
  retryCommitOp,
} from "../../services/ipc";
import type { CommitOpRecord, CommitStats } from "../../types/commits";
import type { ProviderRecord } from "../../types/providers";
import { formatBytes, formatDate, providerIconClass } from "../../utils/format";

type CommitCenterViewProps = {
  providers: ProviderRecord[];
  operations: CommitOpRecord[];
  stats: CommitStats | null;
  autoCommit: boolean;
  onToggleAutoCommit: (nextAutoCommit: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
};

const OP_LABELS: Record<string, string> = {
  create_folder: "Create Folder",
  write_file: "Create / Edit File",
  rename: "Rename",
  move: "Move",
  copy: "Copy",
  delete: "Delete",
};

const STATUS_BADGES: Record<string, string> = {
  staged: "border-amber-500/40 bg-amber-500/12 text-amber-300",
  committing: "border-accent/50 bg-accent/15 text-accent",
  retrying: "border-amber-500/40 bg-amber-500/12 text-amber-300",
  committed: "border-emerald-500/40 bg-emerald-500/12 text-emerald-300",
  failed: "border-danger/50 bg-danger/15 text-danger",
};

export function CommitCenterView({
  providers,
  operations,
  stats,
  autoCommit,
  onToggleAutoCommit,
  onRefresh,
}: CommitCenterViewProps) {
  const [selectedProviderId, setSelectedProviderId] = useState<string>("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const apiProviders = useMemo(
    () => providers.filter((p) => !p.providerType.startsWith("portal_")),
    [providers],
  );
  const providerMap = useMemo(
    () => new Map(providers.map((p) => [p.id, p])),
    [providers],
  );

  const filteredOps = useMemo(() => {
    if (selectedProviderId === "all") return operations;
    return operations.filter((op) => op.providerId === selectedProviderId);
  }, [operations, selectedProviderId]);

  const pendingCount = useMemo(
    () =>
      filteredOps.filter(
        (op) => op.status === "staged" || op.status === "retrying" || op.status === "failed",
      ).length,
    [filteredOps],
  );

  async function handleCommitAll() {
    setBusy(true);
    setNotice(null);
    try {
      const target = selectedProviderId === "all" ? null : selectedProviderId;
      const report = await commitPendingOps(target);
      setNotice(
        report.attempted === 0
          ? "No pending operations to commit."
          : `Committed ${report.succeeded}/${report.attempted} change(s) to cloud${
              report.retrying > 0 ? ` (${report.retrying} queued for retry)` : ""
            }${report.failed > 0 ? ` (${report.failed} failed)` : ""}.`,
      );
      await onRefresh();
    } catch (err) {
      setNotice(extractErrorMessage(err, "Commit batch failed."));
    } finally {
      setBusy(false);
    }
  }

  async function handleRetry(opId: string) {
    setBusy(true);
    setNotice(null);
    try {
      await retryCommitOp(opId);
      await onRefresh();
    } catch (err) {
      setNotice(extractErrorMessage(err, "Retry failed."));
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleDiscard(opId: string) {
    setBusy(true);
    setNotice(null);
    try {
      await discardCommitOp(opId);
      await onRefresh();
    } catch (err) {
      setNotice(extractErrorMessage(err, "Could not discard staged operation."));
    } finally {
      setBusy(false);
    }
  }

  async function handleClearCommitted() {
    setBusy(true);
    setNotice(null);
    try {
      const target = selectedProviderId === "all" ? null : selectedProviderId;
      const removed = await clearCommittedOps(target);
      setNotice(`Cleared ${removed} committed record(s).`);
      await onRefresh();
    } catch (err) {
      setNotice(extractErrorMessage(err, "Could not clear committed records."));
    } finally {
      setBusy(false);
    }
  }

  const ramUsed = stats?.virtualRamUsedBytes ?? 0;
  const ramLimit = stats?.virtualRamLimitBytes ?? 64 * 1024 * 1024;
  const ramPct = ramLimit > 0 ? Math.min(100, Math.round((ramUsed / ramLimit) * 100)) : 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto bg-canvas p-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <h1 className="text-lg font-semibold text-ink">Agentic Cloud Commit Engine</h1>
            <p className="mt-1 text-xs text-muted">
              Tracks every folder create, file write, edit, rename, move, copy, and delete across
              Dropbox, Google Drive, OneDrive, and WebDAV using Virtual-RAM buffering and durable
              automatic retry.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                autoCommit
                  ? "border-emerald-500/50 bg-emerald-500/12 text-emerald-300"
                  : "border-amber-500/50 bg-amber-500/12 text-amber-300"
              }`}
              disabled={busy}
              onClick={() => void onToggleAutoCommit(!autoCommit)}
              type="button"
            >
              {autoCommit ? "Mode: Live Auto-Commit" : "Mode: Virtual-RAM Stage"}
            </button>
            <button
              className="rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              disabled={busy || pendingCount === 0}
              onClick={() => void handleCommitAll()}
              type="button"
            >
              Commit Pending ({pendingCount})
            </button>
            <button
              className="rounded-lg border border-line bg-panel px-3 py-1.5 text-xs text-muted hover:border-accent hover:text-ink disabled:opacity-50"
              disabled={busy}
              onClick={() => void handleClearCommitted()}
              type="button"
            >
              Clear Committed
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-panel p-3.5">
            <div className="text-[11px] text-muted">Virtual RAM Staging Pool</div>
            <div className="mt-1 text-sm font-semibold text-ink">
              {formatBytes(ramUsed)} / {formatBytes(ramLimit)}
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
              <div className="h-full bg-accent transition-all" style={{ width: `${ramPct}%` }} />
            </div>
          </div>
          <div className="rounded-xl border border-line bg-panel p-3.5">
            <div className="text-[11px] text-muted">Staged in Queue</div>
            <div className="mt-1 text-xl font-semibold text-ink">{stats?.stagedCount ?? 0}</div>
          </div>
          <div className="rounded-xl border border-line bg-panel p-3.5">
            <div className="text-[11px] text-muted">Retrying / Failed</div>
            <div className="mt-1 text-xl font-semibold text-ink">
              {(stats?.retryingCount ?? 0) + (stats?.failedCount ?? 0)}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-panel p-3.5">
            <div className="text-[11px] text-muted">Committed to Cloud</div>
            <div className="mt-1 text-xl font-semibold text-ink">{stats?.committedCount ?? 0}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={`rounded-lg border px-2.5 py-1 text-xs ${
                selectedProviderId === "all"
                  ? "border-accent bg-accent/15 text-ink"
                  : "border-line bg-panel text-muted hover:text-ink"
              }`}
              onClick={() => setSelectedProviderId("all")}
              type="button"
            >
              All Clouds ({apiProviders.length})
            </button>
            {apiProviders.map((p) => (
              <button
                key={p.id}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                  selectedProviderId === p.id
                    ? "border-accent bg-accent/15 text-ink"
                    : "border-line bg-panel text-muted hover:text-ink"
                }`}
                onClick={() => setSelectedProviderId(p.id)}
                type="button"
              >
                <i aria-hidden="true" className={`${providerIconClass(p.providerType)} text-accent`} />
                <span>{p.displayName}</span>
              </button>
            ))}
          </div>
          {notice ? <div className="text-xs text-accent">{notice}</div> : null}
        </div>

        {filteredOps.length === 0 ? (
          <div className="rounded-2xl border border-line/80 bg-panel p-8 text-center">
            <p className="text-sm font-medium text-ink">No commit operations recorded yet</p>
            <p className="mt-1 text-xs text-muted">
              Create folders, write or edit PDF/Office/text files, rename, move, or delete inside any
              connected Explorer drive to watch the Commit Agent execute and verify every change.
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl border border-line/80 bg-panel">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-panel-2 text-[11px] uppercase tracking-wider text-muted">
                <tr>
                  <th className="px-4 py-2.5">Operation</th>
                  <th className="px-4 py-2.5">Item</th>
                  <th className="px-4 py-2.5">Target Cloud</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Updated</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {filteredOps.map((op) => {
                  const prov = providerMap.get(op.providerId);
                  const badgeCls =
                    STATUS_BADGES[op.status] ?? "border-line bg-panel-2 text-muted";
                  return (
                    <tr key={op.id} className="hover:bg-panel-2/40">
                      <td className="px-4 py-2.5 font-medium text-ink">
                        {OP_LABELS[op.opKind] ?? op.opKind}
                      </td>
                      <td className="px-4 py-2.5 text-ink">
                        <div className="max-w-[220px] truncate">{op.itemName}</div>
                        {op.lastError ? (
                          <div className="mt-0.5 max-w-[260px] truncate text-[11px] text-danger">
                            {op.lastError}
                          </div>
                        ) : null}
                      </td>
                      <td className="px-4 py-2.5 text-muted">
                        {prov ? prov.displayName : op.providerId}
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${badgeCls}`}
                        >
                          {op.status}
                          {op.attempts > 1 ? ` (${op.attempts})` : ""}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-muted">
                        {formatDate(op.committedAt ?? op.updatedAt)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {op.status !== "committed" ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              className="rounded border border-line bg-canvas px-2 py-0.5 text-[11px] text-ink hover:border-accent"
                              disabled={busy}
                              onClick={() => void handleRetry(op.id)}
                              type="button"
                            >
                              Commit
                            </button>
                            <button
                              className="rounded border border-line bg-canvas px-2 py-0.5 text-[11px] text-muted hover:border-danger hover:text-danger"
                              disabled={busy}
                              onClick={() => void handleDiscard(op.id)}
                              type="button"
                            >
                              Discard
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-muted">Verified</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
