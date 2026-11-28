import { useEffect, useRef, useState } from "react";
import {
  deletePartition,
  extractErrorMessage,
  refreshPartitionUsage,
  updatePartition,
} from "../../services/ipc";
import type { PartitionView } from "../../types/partitions";

type PartitionDetailsDialogProps = {
  partition: PartitionView | null;
  onClose: () => void;
  onUpdated: (partition: PartitionView) => void;
  onDeleted: (partitionId: string) => void;
};

const GB = 1024 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < GB) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / GB).toFixed(2)} GB`;
}

export function PartitionDetailsDialog({
  partition,
  onClose,
  onUpdated,
  onDeleted,
}: PartitionDetailsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [quotaGb, setQuotaGb] = useState("1");
  const [readOnly, setReadOnly] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (partition && !dialog.open) {
      setName(partition.name);
      setQuotaGb((partition.quotaBytes / GB).toFixed(2));
      setReadOnly(partition.isReadOnly);
      setConfirmDelete(false);
      setError(null);
      dialog.showModal();
    } else if (!partition && dialog.open) {
      dialog.close();
    }
  }, [partition]);

  function handleClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  }

  if (!partition) {
    return <dialog ref={dialogRef} className="hidden" onClose={handleClose} />;
  }

  async function handleSave() {
    if (!partition) return;
    const parsedGb = Number(quotaGb);
    if (!Number.isFinite(parsedGb) || parsedGb <= 0) {
      setError("Quota must be a positive number.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await updatePartition({
        id: partition.id,
        name: name.trim(),
        quotaBytes: Math.round(parsedGb * GB),
        isReadOnly: readOnly,
      });
      onUpdated(updated);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to update partition."));
    } finally {
      setBusy(false);
    }
  }

  async function handleRefresh() {
    if (!partition) return;
    setBusy(true);
    setError(null);
    try {
      const refreshed = await refreshPartitionUsage(partition.id);
      onUpdated(refreshed);
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to refresh usage."));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!partition) return;
    setBusy(true);
    setError(null);
    try {
      await deletePartition(partition.id);
      onDeleted(partition.id);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to remove partition."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="partition-details-title"
      className="m-auto w-full max-w-md border border-line bg-panel p-6 text-ink"
      onClose={handleClose}
    >
      <div className="flex items-center justify-between border-b border-line pb-3">
        <h1 className="text-base font-medium" id="partition-details-title">
          Partition: {partition.name}
        </h1>
        <button className="px-2 py-1 text-xs text-muted hover:text-ink" onClick={onClose} type="button">
          Close
        </button>
      </div>

      <dl className="mt-4 divide-y divide-line border border-line bg-canvas text-xs">
        <div className="flex justify-between px-3 py-2">
          <dt className="text-muted">Configured quota</dt>
          <dd>{formatBytes(partition.quotaBytes)}</dd>
        </div>
        <div className="flex justify-between px-3 py-2">
          <dt className="text-muted">Verified used</dt>
          <dd>{formatBytes(partition.usedBytes)}</dd>
        </div>
        <div className="flex justify-between px-3 py-2">
          <dt className="text-muted">Reserved (active)</dt>
          <dd>{formatBytes(partition.reservedBytes)}</dd>
        </div>
        <div className="flex justify-between px-3 py-2">
          <dt className="text-muted">Available</dt>
          <dd className="font-medium">{formatBytes(partition.availableBytes)}</dd>
        </div>
      </dl>

      <div className="mt-4 space-y-3">
        <label className="block text-xs text-muted">
          Name
          <input
            className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            onChange={(e) => setName(e.target.value)}
            value={name}
          />
        </label>
        <label className="block text-xs text-muted">
          Quota (GB)
          <input
            className="mt-1 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
            min="0.1"
            onChange={(e) => setQuotaGb(e.target.value)}
            step="0.5"
            type="number"
            value={quotaGb}
          />
        </label>
        <label className="flex items-center gap-2 text-xs text-ink">
          <input
            checked={readOnly}
            onChange={(e) => setReadOnly(e.target.checked)}
            type="checkbox"
          />
          <span>Read-only mode</span>
        </label>
      </div>

      {error ? <p className="mt-3 text-xs text-danger">{error}</p> : null}

      {confirmDelete ? (
        <div className="mt-4 border border-danger bg-canvas p-3 text-xs">
          <p className="text-ink">
            Remove partition metadata only? Remote cloud files will NOT be deleted.
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <button
              autoFocus
              className="border border-line px-3 py-1"
              onClick={() => setConfirmDelete(false)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="border border-danger bg-danger px-3 py-1 text-white"
              disabled={busy}
              onClick={() => void handleDelete()}
              type="button"
            >
              Remove Partition
            </button>
          </div>
        </div>
      ) : null}

      <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
        <div className="flex gap-2">
          <button
            className="border border-line px-3 py-1.5 text-xs hover:border-accent"
            disabled={busy}
            onClick={() => void handleRefresh()}
            type="button"
          >
            Refresh Usage
          </button>
          <button
            className="border border-line px-3 py-1.5 text-xs text-danger hover:border-danger"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
            type="button"
          >
            Delete
          </button>
        </div>
        <button
          className="border border-accent bg-accent px-4 py-1.5 text-xs text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void handleSave()}
          type="button"
        >
          Save
        </button>
      </div>
    </dialog>
  );
}
