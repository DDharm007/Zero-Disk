import { useEffect, useRef } from "react";
import { useExplorerStore, type SearchScope } from "../../stores/explorerStore";
import type { ViewMode } from "../../types/settings";

type ToolbarProps = {
  canWrite: boolean;
  hasSelection: boolean;
  canPaste: boolean;
  canDelete: boolean;
  canRename: boolean;
  canDownload: boolean;
  backendConnected: boolean;
  onNewFolder: () => void;
  onUpload: () => void;
  onDownload: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onRename: () => void;
  onDelete: () => void;
  onRefresh: () => void;
};

export function Toolbar({
  canWrite,
  hasSelection,
  canPaste,
  canDelete,
  canRename,
  canDownload,
  backendConnected,
  onNewFolder,
  onUpload,
  onDownload,
  onCut,
  onCopy,
  onPaste,
  onRename,
  onDelete,
  onRefresh,
}: ToolbarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const activeTab = useExplorerStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const goUp = useExplorerStore((s) => s.goUp);
  const setViewMode = useExplorerStore((s) => s.setViewMode);
  const toggleProperties = useExplorerStore((s) => s.toggleProperties);
  const propertiesOpen = useExplorerStore((s) => s.propertiesOpen);
  const searchQuery = useExplorerStore((s) => s.searchQuery);
  const searchScope = useExplorerStore((s) => s.searchScope);
  const searchOpen = useExplorerStore((s) => s.searchOpen);
  const setSearch = useExplorerStore((s) => s.setSearch);
  const setSearchOpen = useExplorerStore((s) => s.setSearchOpen);

  const canGoBack = (activeTab?.historyIndex ?? 0) > 0;
  const canGoForward =
    activeTab !== undefined && activeTab.historyIndex < activeTab.history.length - 1;
  const canGoUp = (activeTab?.breadcrumbs.length ?? 0) > 1;
  const viewMode: ViewMode = activeTab?.viewMode ?? "list";

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || "focusGroup" in HTMLElement.prototype) return;

    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>("button"));
    buttons.forEach((b, idx) => {
      b.tabIndex = idx === 0 ? 0 : -1;
    });

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLButtonElement | null;
      if (target && buttons.includes(target)) {
        buttons.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLButtonElement | null;
      const idx = target ? buttons.indexOf(target) : -1;
      if (idx < 0) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        buttons[(idx + 1) % buttons.length]?.focus();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        buttons[(idx - 1 + buttons.length) % buttons.length]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        buttons[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        buttons[buttons.length - 1]?.focus();
      }
    };

    bar.addEventListener("focusin", onFocusIn);
    bar.addEventListener("keydown", onKeyDown);
    return () => {
      bar.removeEventListener("focusin", onFocusIn);
      bar.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

  const btnCls = (enabled: boolean) =>
    `inline-flex min-h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors ${
      enabled
        ? "text-ink hover:bg-panel-2"
        : "cursor-not-allowed text-muted/45"
    }`;

  return (
    <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-3 py-1.5">
      <div
        ref={barRef}
        aria-label="Explorer actions"
        className="flex flex-nowrap items-center gap-1 overflow-x-auto"
        {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
        role="toolbar"
      >
        <div aria-label="Navigation" className="flex items-center gap-0.5" role="group">
          <button
            aria-disabled={!canGoBack}
            aria-label="Back"
            className={btnCls(canGoBack)}
            onClick={() => canGoBack && goBack()}
            title="Back"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-arrow-left" />
          </button>
          <button
            aria-disabled={!canGoForward}
            aria-label="Forward"
            className={btnCls(canGoForward)}
            onClick={() => canGoForward && goForward()}
            title="Forward"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-arrow-right" />
          </button>
          <button
            aria-disabled={!canGoUp}
            aria-label="Up one folder"
            className={btnCls(canGoUp)}
            onClick={() => canGoUp && goUp()}
            title="Up (Backspace)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-arrow-up" />
          </button>
          <button
            aria-label="Refresh"
            className={btnCls(true)}
            onClick={onRefresh}
            title="Refresh"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-rotate-right" />
          </button>
        </div>

        <span aria-orientation="vertical" className="mx-1 h-4 border-l border-line" role="separator" />

        <div aria-label="Cloud file creation and transfer" className="flex items-center gap-0.5" role="group">
          <button
            aria-disabled={!canWrite}
            aria-label="New folder"
            className={btnCls(canWrite)}
            onClick={() => canWrite && onNewFolder()}
            title="New folder (Ctrl+N)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-folder-plus" />
            <span className="hidden sm:inline">New Folder</span>
          </button>
          <button
            aria-disabled={!canWrite}
            aria-label="Upload"
            className={btnCls(canWrite)}
            onClick={() => canWrite && onUpload()}
            title="Upload files"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-upload" />
            <span className="hidden sm:inline">Upload</span>
          </button>
          <button
            aria-disabled={!canDownload}
            aria-label="Download"
            className={btnCls(canDownload)}
            onClick={() => canDownload && onDownload()}
            title="Download selected file"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-download" />
          </button>
        </div>

        <span aria-orientation="vertical" className="mx-1 h-4 border-l border-line" role="separator" />

        <div aria-label="Clipboard and editing" className="flex items-center gap-0.5" role="group">
          <button
            aria-disabled={!hasSelection}
            aria-label="Cut"
            className={btnCls(hasSelection)}
            onClick={() => hasSelection && onCut()}
            title="Cut (Ctrl+X)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-scissors" />
          </button>
          <button
            aria-disabled={!hasSelection}
            aria-label="Copy"
            className={btnCls(hasSelection)}
            onClick={() => hasSelection && onCopy()}
            title="Copy (Ctrl+C)"
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-copy" />
          </button>
          <button
            aria-disabled={!canPaste}
            aria-label="Paste"
            className={btnCls(canPaste)}
            onClick={() => canPaste && onPaste()}
            title="Paste (Ctrl+V)"
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-paste" />
          </button>
          <button
            aria-disabled={!canRename}
            aria-label="Rename"
            className={btnCls(canRename)}
            onClick={() => canRename && onRename()}
            title="Rename (F2)"
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-pen-to-square" />
          </button>
          <button
            aria-disabled={!canDelete}
            aria-label="Delete"
            className={btnCls(canDelete)}
            onClick={() => canDelete && onDelete()}
            title="Delete (Del)"
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-trash-can" />
          </button>
        </div>

        <span aria-orientation="vertical" className="mx-1 h-4 border-l border-line" role="separator" />

        <div aria-label="View mode and inspector" className="flex items-center gap-0.5" role="group">
          <button
            aria-label="List view"
            aria-pressed={viewMode === "list"}
            className={`inline-flex min-h-6 min-w-6 items-center justify-center px-2 py-1 text-xs ${
              viewMode === "list" ? "bg-panel-2 text-accent" : "text-muted hover:text-ink"
            }`}
            onClick={() => setViewMode("list")}
            title="List view"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-list" />
          </button>
          <button
            aria-label="Grid view"
            aria-pressed={viewMode === "grid"}
            className={`inline-flex min-h-6 min-w-6 items-center justify-center px-2 py-1 text-xs ${
              viewMode === "grid" ? "bg-panel-2 text-accent" : "text-muted hover:text-ink"
            }`}
            onClick={() => setViewMode("grid")}
            title="Grid view"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-grip" />
          </button>
          <button
            aria-label="Column view"
            aria-pressed={viewMode === "columns"}
            className={`inline-flex min-h-6 min-w-6 items-center justify-center px-2 py-1 text-xs ${
              viewMode === "columns" ? "bg-panel-2 text-accent" : "text-muted hover:text-ink"
            }`}
            onClick={() => setViewMode("columns")}
            title="Column view"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-table-columns" />
          </button>
          <button
            aria-label="Properties panel"
            aria-pressed={propertiesOpen}
            className={`inline-flex min-h-6 min-w-6 items-center justify-center px-2 py-1 text-xs ${
              propertiesOpen ? "bg-panel-2 text-accent" : "text-muted hover:text-ink"
            }`}
            onClick={toggleProperties}
            title="Properties"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-circle-info" />
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex items-center border border-line bg-canvas">
          <i aria-hidden="true" className="fa-solid fa-magnifying-glass pl-2.5 text-[11px] text-muted" />
          <input
            ref={searchInputRef}
            aria-label="Search cloud files"
            className="w-36 bg-transparent px-2 py-1 text-xs text-ink outline-none placeholder:text-muted sm:w-48"
            onChange={(e) => {
              setSearchOpen(true);
              setSearch(e.target.value);
            }}
            placeholder="Search cloud…"
            type="search"
            value={searchQuery}
          />
          <select
            aria-label="Search scope"
            className="border-l border-line bg-canvas px-1.5 py-1 text-[11px] text-muted outline-none"
            onChange={(e) => setSearch(searchQuery, e.target.value as SearchScope)}
            value={searchScope}
          >
            <option value="directory">Folder</option>
            <option value="provider">Provider</option>
            <option value="partition">Partition</option>
            <option value="global">All Connected</option>
          </select>
        </div>
        <span
          aria-label={backendConnected ? "Backend connected" : "Backend unavailable"}
          className={`inline-block h-2 w-2 rounded-full ${
            backendConnected ? "bg-success" : "bg-warning"
          }`}
          title={backendConnected ? "Backend connected" : "Backend unavailable"}
        />
      </div>
    </header>
  );
}
