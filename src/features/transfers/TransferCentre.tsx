import { useMemo, useState } from "react";
import type { TransferJobRecord } from "../../types/transfers";
import { formatBytes, formatSpeed } from "../../utils/format";

type FilterKind = "all" | "active" | "queued" | "paused" | "completed" | "failed";

type TransferCentreProps = {
  jobs: TransferJobRecord[];
  speeds: Record<string, number>;
  providerLabels: Record<string, string>;
  onCancel: (jobId: string) => void;
  onPause: (jobId: string) => void;
  onResume: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  onClearCompleted: () => void;
};

export function TransferCentre({
  jobs,
  speeds,
  providerLabels,
  onCancel,
  onPause,
  onResume,
  onRetry,
  onClearCompleted,
}: TransferCentreProps) {
  const [filter, setFilter] = useState<FilterKind>("all");

  const filtered = useMemo(() => {
    return jobs.filter((job) => {
      switch (filter) {
        case "active":
          return ["Preparing", "Transferring", "Retrying", "Verifying"].includes(job.status);
        case "queued":
          return job.status === "Queued";
        case "paused":
          return job.status === "Paused";
        case "completed":
          return job.status === "Completed";
        case "failed":
          return job.status === "Failed" || job.status === "Cancelled";
        default:
          return true;
      }
    });
  }, [jobs, filter]);

  const counts = useMemo(() => {
    const active = jobs.filter((j) =>
      ["Preparing", "Transferring", "Retrying", "Verifying"].includes(j.status),
    ).length;
    const queued = jobs.filter((j) => j.status === "Queued").length;
    const paused = jobs.filter((j) => j.status === "Paused").length;
    const completed = jobs.filter((j) => j.status === "Completed").length;
    const failed = jobs.filter((j) => j.status === "Failed" || j.status === "Cancelled").length;
    return { all: jobs.length, active, queued, paused, completed, failed };
  }, [jobs]);

  const routeLabel = (job: TransferJobRecord) => {
    const src = job.sourceProviderId
      ? providerLabels[job.sourceProviderId] ?? job.sourceProviderId
      : "Local Upload";
    const dst = job.destinationProviderId
      ? providerLabels[job.destinationProviderId] ?? job.destinationProviderId
      : "Local Download";
    return `${src} → ${dst}`;
  };

  const statusBadgeClass = (status: string) => {
    switch (status) {
      case "Completed":
        return "border-success text-success";
      case "Failed":
      case "Cancelled":
        return "border-danger text-danger";
      case "Paused":
      case "Retrying":
        return "border-warning text-warning";
      default:
        return "border-accent text-accent";
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-medium text-ink">Transfer Centre</h1>
          <p className="text-xs text-muted">
            Bounded RAM streaming jobs across cloud providers, uploads, and downloads.
          </p>
        </div>
        <button
          className="border border-line bg-panel px-3 py-1.5 text-xs hover:border-accent disabled:opacity-40"
          disabled={counts.completed + counts.failed === 0}
          onClick={onClearCompleted}
          type="button"
        >
          Clear Completed History
        </button>
      </div>

      <div className="mt-4 flex flex-wrap gap-1 border-b border-line pb-3 text-xs">
        {(
          [
            ["all", `All (${counts.all})`],
            ["active", `Active (${counts.active})`],
            ["queued", `Queued (${counts.queued})`],
            ["paused", `Paused (${counts.paused})`],
            ["completed", `Completed (${counts.completed})`],
            ["failed", `Failed / Cancelled (${counts.failed})`],
          ] as [FilterKind, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            className={`border px-3 py-1 ${
              filter === key
                ? "border-accent bg-panel text-ink"
                : "border-line bg-canvas text-muted hover:text-ink"
            }`}
            onClick={() => setFilter(key)}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-4 min-h-0 flex-1 overflow-auto">
        {filtered.length === 0 ? (
          <div className="border border-line bg-panel p-8 text-center text-xs text-muted">
            No transfers in this view.
          </div>
        ) : (
          <div className="divide-y divide-line border border-line bg-panel">
            {filtered.map((job) => {
              const total = job.totalBytes ?? 0;
              const pct =
                total > 0
                  ? Math.min(100, Math.round((job.transferredBytes / total) * 100))
                  : job.status === "Completed"
                    ? 100
                    : 0;
              const speed = speeds[job.id];
              const isActive = ["Queued", "Preparing", "Transferring", "Retrying", "Verifying"].includes(
                job.status,
              );
              const supportsPause = Boolean(job.resumeSessionUri);

              return (
                <div key={job.id} className="space-y-2 p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-ink">{job.sourceName}</div>
                      <div className="text-[11px] text-muted">{routeLabel(job)}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`border px-2 py-0.5 text-[10px] ${statusBadgeClass(job.status)}`}>
                        {job.status}
                      </span>
                      {job.status === "Transferring" ? (
                        <button
                          className="border border-line px-2 py-1 text-[11px] hover:border-accent disabled:opacity-40"
                          disabled={!supportsPause}
                          onClick={() => onPause(job.id)}
                          title={
                            supportsPause
                              ? "Pause transfer"
                              : "Provider does not support pausing this stream"
                          }
                          type="button"
                        >
                          Pause
                        </button>
                      ) : null}
                      {job.status === "Paused" ? (
                        <button
                          className="border border-line px-2 py-1 text-[11px] hover:border-accent"
                          onClick={() => onResume(job.id)}
                          type="button"
                        >
                          Resume
                        </button>
                      ) : null}
                      {isActive || job.status === "Paused" ? (
                        <button
                          className="border border-line px-2 py-1 text-[11px] text-danger hover:border-danger"
                          onClick={() => onCancel(job.id)}
                          type="button"
                        >
                          Cancel
                        </button>
                      ) : null}
                      {(job.status === "Failed" || job.status === "Cancelled") ? (
                        <button
                          className="border border-line px-2 py-1 text-[11px] hover:border-accent"
                          onClick={() => onRetry(job.id)}
                          type="button"
                        >
                          Retry
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="h-1.5 w-full bg-line">
                    <div className="h-1.5 bg-accent" style={{ width: `${pct}%` }} />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
                    <span>
                      {formatBytes(job.transferredBytes)} /{" "}
                      {job.totalBytes !== null ? formatBytes(job.totalBytes) : "—"} ({pct}%)
                    </span>
                    <span>{speed ? formatSpeed(speed) : "—"}</span>
                  </div>

                  {job.verificationNote ? (
                    <p className="text-[11px] text-success">{job.verificationNote}</p>
                  ) : null}
                  {job.errorDetails ? (
                    <p className="text-[11px] text-danger">{job.errorDetails}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
