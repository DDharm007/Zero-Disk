import { useEffect, useRef, useState } from "react";
import { createPartition, extractErrorMessage, vfsListDir } from "../../services/ipc";
import type { CloudFile } from "../../types/filesystem";
import type { PartitionView } from "../../types/partitions";
import type { ProviderRecord } from "../../types/providers";

type PartitionWizardDialogProps = {
  open: boolean;
  providers: ProviderRecord[];
  onClose: () => void;
  onCreated: (partition: PartitionView) => void;
};

const GB = 1024 * 1024 * 1024;

export function PartitionWizardDialog({
  open,
  providers,
  onClose,
  onCreated,
}: PartitionWizardDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState(1);
  const [name, setName] = useState("");
  const [providerId, setProviderId] = useState("");
  const [browseFolderId, setBrowseFolderId] = useState("root");
  const [browsePath, setBrowsePath] = useState("/");
  const [folders, setFolders] = useState<CloudFile[]>([]);
  const [selectedRootId, setSelectedRootId] = useState("root");
  const [selectedRootPath, setSelectedRootPath] = useState("/");
  const [quotaGb, setQuotaGb] = useState("50");
  const [isReadOnly, setIsReadOnly] = useState(false);
  const [loadingFolders, setLoadingFolders] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setStep(1);
      setName("");
      setProviderId(providers[0]?.id ?? "");
      setBrowseFolderId("root");
      setBrowsePath("/");
      setSelectedRootId("root");
      setSelectedRootPath("/");
      setQuotaGb("50");
      setIsReadOnly(false);
      setError(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, providers]);

  useEffect(() => {
    if (!open || step !== 3 || !providerId) return;
    let cancelled = false;
    setLoadingFolders(true);
    setError(null);
    void vfsListDir({ providerId, directoryId: browseFolderId, limit: 200 })
      .then((page) => {
        if (cancelled) return;
        setFolders(page.items.filter((item) => item.isDirectory));
      })
      .catch((err) => {
        if (cancelled) return;
        setError(extractErrorMessage(err, "Could not list remote folders."));
      })
      .finally(() => {
        if (!cancelled) setLoadingFolders(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, providerId, browseFolderId]);

  function handleClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  }

  async function handleCreate() {
    const parsedGb = Number(quotaGb);
    if (!Number.isFinite(parsedGb) || parsedGb <= 0) {
      setError("Quota must be a positive number in GB.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await createPartition({
        name: name.trim(),
        providerId,
        remoteRootId: selectedRootId,
        remoteRootPath: selectedRootPath,
        quotaBytes: Math.round(parsedGb * GB),
        isReadOnly,
      });
      onCreated(created);
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to create virtual partition."));
    } finally {
      setBusy(false);
    }
  }

  const chosenProvider = providers.find((p) => p.id === providerId);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="partition-wizard-title"
      className="m-auto w-full max-w-lg border border-line bg-panel p-6 text-ink"
      onClose={handleClose}
    >
      <div className="flex items-center justify-between border-b border-line pb-3">
        <div>
          <h1 className="text-base font-medium" id="partition-wizard-title">
            New Virtual Partition
          </h1>
          <p className="text-xs text-muted">Step {step} of 7</p>
        </div>
        <button className="px-2 py-1 text-xs text-muted hover:text-ink" onClick={onClose} type="button">
          Close
        </button>
      </div>

      <div className="mt-4 min-h-44">
        {step === 1 ? (
          <label className="block text-sm">
            <span className="text-muted">1. Partition Name</span>
            <input
              autoFocus
              className="mt-2 w-full border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-accent"
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Work, Personal, Projects"
              value={name}
            />
          </label>
        ) : null}

        {step === 2 ? (
          <div className="space-y-2">
            <p className="text-sm text-muted">2. Select Cloud Provider</p>
            {providers.length === 0 ? (
              <p className="text-xs text-warning">Connect at least one cloud provider first.</p>
            ) : (
              providers.map((p) => (
                <button
                  key={p.id}
                  className={`flex w-full items-center justify-between border px-3 py-2 text-left text-sm ${
                    providerId === p.id ? "border-accent bg-panel-2" : "border-line bg-canvas"
                  }`}
                  onClick={() => {
                    setProviderId(p.id);
                    setBrowseFolderId(p.rootIdentifier || "root");
                    setSelectedRootId(p.rootIdentifier || "root");
                    setBrowsePath("/");
                    setSelectedRootPath("/");
                  }}
                  type="button"
                >
                  <span>{p.displayName}</span>
                  <span className="text-xs text-muted">{p.accountIdentifier}</span>
                </button>
              ))
            )}
          </div>
        ) : null}

        {step === 3 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted">3. Select Remote Root Folder</p>
              <button
                className="border border-line px-2 py-1 text-xs hover:border-accent"
                onClick={() => {
                  setBrowseFolderId(chosenProvider?.rootIdentifier || "root");
                  setBrowsePath("/");
                  setSelectedRootId(chosenProvider?.rootIdentifier || "root");
                  setSelectedRootPath("/");
                }}
                type="button"
              >
                Use Root (/)
              </button>
            </div>
            <p className="text-xs text-muted">
              Selected: <span className="font-mono text-ink">{selectedRootPath}</span>
            </p>
            <div className="max-h-40 divide-y divide-line overflow-y-auto border border-line bg-canvas">
              {loadingFolders ? (
                <p className="p-3 text-xs text-muted">Loading remote folders…</p>
              ) : folders.length === 0 ? (
                <p className="p-3 text-xs text-muted">No subfolders found in this directory.</p>
              ) : (
                folders.map((folder) => (
                  <div key={folder.id} className="flex items-center justify-between px-3 py-2 text-xs">
                    <button
                      className="truncate text-left hover:text-accent"
                      onClick={() => {
                        const nextPath =
                          browsePath === "/" ? `/${folder.name}` : `${browsePath}/${folder.name}`;
                        setSelectedRootId(folder.id);
                        setSelectedRootPath(nextPath);
                      }}
                      type="button"
                    >
                      <i aria-hidden="true" className="fa-solid fa-folder mr-2 text-muted" />
                      {folder.name}
                    </button>
                    <button
                      className="text-muted hover:text-ink"
                      onClick={() => {
                        const nextPath =
                          browsePath === "/" ? `/${folder.name}` : `${browsePath}/${folder.name}`;
                        setBrowseFolderId(folder.id);
                        setBrowsePath(nextPath);
                        setSelectedRootId(folder.id);
                        setSelectedRootPath(nextPath);
                      }}
                      type="button"
                    >
                      Open
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}

        {step === 4 ? (
          <label className="block text-sm">
            <span className="text-muted">4. Configure Quota (GB)</span>
            <input
              className="mt-2 w-full border border-line bg-canvas px-3 py-2 text-sm outline-none focus:border-accent"
              min="0.1"
              onChange={(e) => setQuotaGb(e.target.value)}
              step="0.5"
              type="number"
              value={quotaGb}
            />
          </label>
        ) : null}

        {step === 5 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">5. Access Permissions</p>
            <label className="flex items-center gap-2 text-sm">
              <input
                checked={!isReadOnly}
                name="rw-mode"
                onChange={() => setIsReadOnly(false)}
                type="radio"
              />
              <span>Read & Write</span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                checked={isReadOnly}
                name="rw-mode"
                onChange={() => setIsReadOnly(true)}
                type="radio"
              />
              <span>Read-only (blocks uploads, renames, moves, and deletes in backend)</span>
            </label>
          </div>
        ) : null}

        {step === 6 ? (
          <dl className="divide-y divide-line border border-line bg-canvas text-xs">
            <div className="grid grid-cols-[120px_1fr] px-3 py-2">
              <dt className="text-muted">Name</dt>
              <dd>{name.trim()}</dd>
            </div>
            <div className="grid grid-cols-[120px_1fr] px-3 py-2">
              <dt className="text-muted">Provider</dt>
              <dd>{chosenProvider?.displayName ?? providerId}</dd>
            </div>
            <div className="grid grid-cols-[120px_1fr] px-3 py-2">
              <dt className="text-muted">Remote root</dt>
              <dd className="font-mono">{selectedRootPath}</dd>
            </div>
            <div className="grid grid-cols-[120px_1fr] px-3 py-2">
              <dt className="text-muted">Quota</dt>
              <dd>{quotaGb} GB</dd>
            </div>
            <div className="grid grid-cols-[120px_1fr] px-3 py-2">
              <dt className="text-muted">Mode</dt>
              <dd>{isReadOnly ? "Read-only" : "Read / Write"}</dd>
            </div>
          </dl>
        ) : null}

        {step === 7 ? (
          <p className="text-sm leading-6 text-muted">
            7. Ready to create logical partition <strong>{name.trim()}</strong>. Existing remote
            cloud usage under <span className="font-mono">{selectedRootPath}</span> will be scanned
            and enforced against the {quotaGb} GB quota.
          </p>
        ) : null}
      </div>

      {error ? <p className="mt-3 text-xs text-danger">{error}</p> : null}

      <div className="mt-5 flex justify-between border-t border-line pt-4">
        <button
          className="border border-line px-4 py-2 text-sm disabled:opacity-40"
          disabled={step === 1 || busy}
          onClick={() => setStep((s) => Math.max(1, s - 1))}
          type="button"
        >
          Back
        </button>
        {step < 7 ? (
          <button
            className="border border-accent bg-accent px-4 py-2 text-sm text-white disabled:opacity-40"
            disabled={(step === 1 && !name.trim()) || (step === 2 && !providerId)}
            onClick={() => setStep((s) => Math.min(7, s + 1))}
            type="button"
          >
            Next
          </button>
        ) : (
          <button
            className="border border-accent bg-accent px-4 py-2 text-sm text-white disabled:opacity-50"
            disabled={busy}
            onClick={() => void handleCreate()}
            type="button"
          >
            {busy ? "Creating…" : "Create Partition"}
          </button>
        )}
      </div>
    </dialog>
  );
}
