import { useEffect, useRef, useState } from "react";

export type ConflictChoice = "replace" | "keep_both" | "skip" | "cancel";

type ConflictDialogProps = {
  fileName: string | null;
  remainingCount: number;
  onResolve: (choice: ConflictChoice, applyToAll: boolean) => void;
};

export function ConflictDialog({
  fileName,
  remainingCount,
  onResolve,
}: ConflictDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [applyAll, setApplyAll] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (fileName && !dialog.open) {
      setApplyAll(false);
      dialog.showModal();
    } else if (!fileName && dialog.open) {
      dialog.close();
    }
  }, [fileName]);

  function handleClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="conflict-dialog-title"
      className="m-auto w-full max-w-md border border-line bg-panel p-5 text-ink"
      onCancel={(e) => {
        e.preventDefault();
        onResolve("cancel", false);
      }}
      onClose={handleClose}
    >
      {fileName ? (
        <div>
          <h1 className="text-base font-medium" id="conflict-dialog-title">
            Item already exists
          </h1>
          <p className="mt-2 text-xs leading-5 text-muted">
            The destination already contains <strong className="text-ink">{fileName}</strong>. Choose
            how to handle this conflict.
          </p>

          {remainingCount > 1 ? (
            <label className="mt-3 flex items-center gap-2 text-xs text-ink">
              <input
                checked={applyAll}
                onChange={(e) => setApplyAll(e.target.checked)}
                type="checkbox"
              />
              <span>Apply this choice to all remaining conflicts ({remainingCount})</span>
            </label>
          ) : null}

          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              autoFocus
              className="border border-line px-3 py-1.5 text-xs hover:border-muted"
              onClick={() => onResolve("cancel", false)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="border border-line px-3 py-1.5 text-xs hover:border-accent"
              onClick={() => onResolve("skip", applyAll)}
              type="button"
            >
              Skip
            </button>
            <button
              className="border border-line px-3 py-1.5 text-xs hover:border-accent"
              onClick={() => onResolve("keep_both", applyAll)}
              type="button"
            >
              Keep both
            </button>
            <button
              className="border border-accent bg-accent px-3 py-1.5 text-xs text-white"
              onClick={() => onResolve("replace", applyAll)}
              type="button"
            >
              Replace
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

export function generateKeepBothName(original: string, existingNames: Set<string>): string {
  const dot = original.lastIndexOf(".");
  const hasExt = dot > 0 && dot < original.length - 1;
  const stem = hasExt ? original.slice(0, dot) : original;
  const ext = hasExt ? original.slice(dot) : "";
  let idx = 1;
  while (idx < 1000) {
    const candidate = `${stem} (${idx})${ext}`;
    if (!existingNames.has(candidate)) {
      return candidate;
    }
    idx += 1;
  }
  return `${stem} (${Date.now()})${ext}`;
}
