import { useEffect, useRef, useState, type FormEvent } from "react";

export type PromptDialogMode =
  | { kind: "new_folder" }
  | { kind: "rename"; initialName: string; itemId: string }
  | { kind: "delete"; itemNames: string[] }
  | null;

type PromptDialogProps = {
  mode: PromptDialogMode;
  busy: boolean;
  onClose: () => void;
  onConfirmNewFolder: (name: string) => void;
  onConfirmRename: (itemId: string, newName: string) => void;
  onConfirmDelete: () => void;
};

export function PromptDialog({
  mode,
  busy,
  onClose,
  onConfirmNewFolder,
  onConfirmRename,
  onConfirmDelete,
}: PromptDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (mode && !dialog.open) {
      setValue(mode.kind === "rename" ? mode.initialName : "");
      dialog.showModal();
    } else if (!mode && dialog.open) {
      dialog.close();
    }
  }, [mode]);

  function handleClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!mode) return;
    if (mode.kind === "new_folder" && value.trim()) {
      onConfirmNewFolder(value.trim());
    } else if (mode.kind === "rename" && value.trim()) {
      onConfirmRename(mode.itemId, value.trim());
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="prompt-dialog-title"
      className="m-auto w-full max-w-md border border-line bg-panel p-5 text-ink"
      onClose={handleClose}
    >
      {mode ? (
        mode.kind === "delete" ? (
          <div>
            <h1 className="text-base font-medium" id="prompt-dialog-title">
              Delete {mode.itemNames.length === 1 ? mode.itemNames[0] : `${mode.itemNames.length} items`}?
            </h1>
            <p className="mt-2 text-xs leading-5 text-muted">
              This action applies directly to your remote cloud storage provider.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                autoFocus
                className="border border-line px-4 py-1.5 text-xs hover:border-muted"
                onClick={onClose}
                type="button"
              >
                Cancel
              </button>
              <button
                className="border border-danger bg-danger px-4 py-1.5 text-xs text-white disabled:opacity-50"
                disabled={busy}
                onClick={onConfirmDelete}
                type="button"
              >
                {busy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit}>
            <h1 className="text-base font-medium" id="prompt-dialog-title">
              {mode.kind === "new_folder" ? "Create New Folder" : "Rename Item"}
            </h1>
            <input
              autoFocus
              className="mt-3 w-full border border-line bg-canvas px-3 py-2 text-sm text-ink outline-none focus:border-accent"
              maxLength={255}
              onChange={(e) => setValue(e.target.value)}
              placeholder={mode.kind === "new_folder" ? "Folder name" : "New name"}
              required
              value={value}
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                className="border border-line px-4 py-1.5 text-xs hover:border-muted"
                onClick={onClose}
                type="button"
              >
                Cancel
              </button>
              <button
                className="border border-accent bg-accent px-4 py-1.5 text-xs text-white disabled:opacity-50"
                disabled={busy || !value.trim()}
                type="submit"
              >
                {busy ? "Working…" : mode.kind === "new_folder" ? "Create" : "Rename"}
              </button>
            </div>
          </form>
        )
      ) : null}
    </dialog>
  );
}
