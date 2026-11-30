import { useEffect, useRef } from "react";
import type { SortDirection, SortField, ViewMode } from "../../types/settings";

export type NewItemTemplateKind = "folder" | "txt" | "docx" | "xlsx" | "pptx" | "pdf";

export type FolderContextMenuState = {
  x: number;
  y: number;
  open: boolean;
} | null;

type FolderContextMenuProps = {
  state: FolderContextMenuState;
  canWrite: boolean;
  canPaste: boolean;
  canUndoDelete: boolean;
  viewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
  onClose: () => void;
  onSetViewMode: (mode: ViewMode) => void;
  onSetSort: (field: SortField, dir: SortDirection) => void;
  onRefresh: () => void;
  onPaste: () => void;
  onUndoDelete: () => void;
  onCreateNew: (kind: NewItemTemplateKind) => void;
  onOpenPowerShell: () => void;
  onOpenNotepad: () => void;
  onProperties: () => void;
};

export function FolderContextMenu({
  state,
  canWrite,
  canPaste,
  canUndoDelete,
  viewMode,
  sortBy,
  sortDirection,
  onClose,
  onSetViewMode,
  onSetSort,
  onRefresh,
  onPaste,
  onUndoDelete,
  onCreateNew,
  onOpenPowerShell,
  onOpenNotepad,
  onProperties,
}: FolderContextMenuProps) {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    if (state?.open) {
      el.style.left = `${Math.min(state.x, Math.max(8, window.innerWidth - 260))}px`;
      el.style.top = `${Math.min(state.y, Math.max(8, window.innerHeight - 400))}px`;
      try {
        if (!el.matches(":popover-open")) el.showPopover();
      } catch {
        el.classList.add(":popover-open");
      }
    } else {
      try {
        if (el.matches(":popover-open")) el.hidePopover();
      } catch {
        el.classList.remove(":popover-open");
      }
    }
  }, [state]);

  const rowCls =
    "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs text-ink hover:bg-panel-2 disabled:cursor-not-allowed disabled:text-muted/45";

  return (
    <div
      ref={popoverRef}
      aria-label="Folder background menu"
      className="fixed m-0 w-60 rounded-xl border border-line/80 bg-panel/95 p-1.5 text-ink shadow-2xl backdrop-blur-xl"
      id="zerodisk-folder-menu"
      onToggle={(e) => {
        if ((e.nativeEvent as ToggleEvent).newState === "closed") onClose();
      }}
      popover="auto"
      role="menu"
    >
      <div className="space-y-0.5">
        <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
          View
        </div>
        <div className="grid grid-cols-3 gap-1 px-1 pb-1">
          {(["list", "grid", "columns"] as ViewMode[]).map((mode) => (
            <button
              key={mode}
              className={`rounded px-2 py-1 text-[11px] capitalize ${
                viewMode === mode ? "bg-accent text-white" : "bg-panel-2 text-muted hover:text-ink"
              }`}
              onClick={() => {
                onSetViewMode(mode);
                onClose();
              }}
              role="menuitem"
              type="button"
            >
              {mode === "list" ? "Details" : mode}
            </button>
          ))}
        </div>

        <div className="px-2.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
          Sort by
        </div>
        <div className="grid grid-cols-2 gap-1 px-1 pb-1">
          {(
            [
              ["name", "Name"],
              ["modifiedAt", "Modified"],
              ["mimeType", "Type"],
              ["size", "Size"],
            ] as [SortField, string][]
          ).map(([field, label]) => (
            <button
              key={field}
              className={`rounded px-2 py-1 text-left text-[11px] ${
                sortBy === field ? "bg-accent/20 text-ink" : "bg-panel-2 text-muted hover:text-ink"
              }`}
              onClick={() => {
                const nextDir = sortBy === field && sortDirection === "asc" ? "desc" : "asc";
                onSetSort(field, nextDir);
                onClose();
              }}
              role="menuitem"
              type="button"
            >
              {label} {sortBy === field ? (sortDirection === "asc" ? "↑" : "↓") : ""}
            </button>
          ))}
        </div>

        <div className="my-1 border-t border-line" />

        <button
          className={rowCls}
          onClick={() => {
            onRefresh();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span>Refresh</span>
          <span className="text-[10px] text-muted">F5</span>
        </button>

        <button
          className={rowCls}
          disabled={!canPaste}
          onClick={() => {
            onPaste();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span>Paste</span>
          <span className="text-[10px] text-muted">Ctrl+V</span>
        </button>

        <button
          className={rowCls}
          disabled={!canUndoDelete}
          onClick={() => {
            onUndoDelete();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span>Undo Delete</span>
          <span className="text-[10px] text-muted">Ctrl+Z</span>
        </button>

        <div className="my-1 border-t border-line" />

        <div className="px-2.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
          New
        </div>
        {(
          [
            ["folder", "Folder", "fa-solid fa-folder text-[#FBBF24]"],
            ["txt", "Text Document (.txt)", "fa-regular fa-file-lines text-muted"],
            ["docx", "Word Document (.docx)", "fa-solid fa-file-word text-[#3B82F6]"],
            ["xlsx", "Excel Worksheet (.xlsx)", "fa-solid fa-file-excel text-[#22C55E]"],
            ["pptx", "PowerPoint (.pptx)", "fa-solid fa-file-powerpoint text-[#F97316]"],
            ["pdf", "PDF Document (.pdf)", "fa-solid fa-file-pdf text-[#EF4444]"],
          ] as [NewItemTemplateKind, string, string][]
        ).map(([kind, label, icon]) => (
          <button
            key={kind}
            className={rowCls}
            disabled={!canWrite}
            onClick={() => {
              onCreateNew(kind);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span className="flex items-center gap-2">
              <i aria-hidden="true" className={`${icon} w-3.5 text-center`} />
              <span>{label}</span>
            </span>
          </button>
        ))}

        <div className="my-1 border-t border-line" />

        <button
          className={rowCls}
          onClick={() => {
            onOpenPowerShell();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="fa-solid fa-terminal w-3.5 text-center text-accent" />
            <span>Open in PowerShell</span>
          </span>
        </button>

        <button
          className={rowCls}
          onClick={() => {
            onOpenNotepad();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span className="flex items-center gap-2">
            <i aria-hidden="true" className="fa-regular fa-note-sticky w-3.5 text-center text-accent" />
            <span>Open Cloud Notepad</span>
          </span>
        </button>

        <button
          className={rowCls}
          onClick={() => {
            onProperties();
            onClose();
          }}
          role="menuitem"
          type="button"
        >
          <span>Properties</span>
          <span className="text-[10px] text-muted">Alt+Enter</span>
        </button>
      </div>
    </div>
  );
}
