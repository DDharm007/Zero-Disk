import { useEffect, useRef, useState } from "react";
import { useExplorerStore, type SearchScope } from "../../stores/explorerStore";
import type { SortField, ViewMode } from "../../types/settings";
import { Breadcrumbs } from "../breadcrumbs/Breadcrumbs";
import type { NewItemTemplateKind } from "../context-menu/FolderContextMenu";

type ToolbarProps = {
  canWrite: boolean;
  hasSelection: boolean;
  canPaste: boolean;
  canDelete: boolean;
  canRename: boolean;
  canDownload: boolean;
  backendConnected: boolean;
  isExplorerView: boolean;
  onNewFolder: () => void;
  onCreateTemplate?: (kind: NewItemTemplateKind) => void;
  onUpload: () => void;
  onDownload: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onRename: () => void;
  onDelete: () => void;
  onRefresh: () => void;
  onOpenPowerShell?: () => void;
  onOpenNotepad?: () => void;
  onOpenWebPortal?: () => void;
  onDropOnBreadcrumb?: (folderId: string, e: React.DragEvent) => void;
};

export function Toolbar({
  canWrite,
  hasSelection,
  canPaste,
  canDelete,
  canRename,
  canDownload,
  backendConnected,
  isExplorerView,
  onNewFolder,
  onCreateTemplate,
  onUpload,
  onDownload,
  onCut,
  onCopy,
  onPaste,
  onRename,
  onDelete,
  onRefresh,
  onOpenPowerShell,
  onOpenNotepad,
  onOpenWebPortal,
  onDropOnBreadcrumb,
}: ToolbarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const activeTab = useExplorerStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const goUp = useExplorerStore((s) => s.goUp);
  const setViewMode = useExplorerStore((s) => s.setViewMode);
  const setSort = useExplorerStore((s) => s.setSort);
  const toggleProperties = useExplorerStore((s) => s.toggleProperties);
  const propertiesOpen = useExplorerStore((s) => s.propertiesOpen);
  const searchQuery = useExplorerStore((s) => s.searchQuery);
  const searchScope = useExplorerStore((s) => s.searchScope);
  const searchOpen = useExplorerStore((s) => s.searchOpen);
  const setSearch = useExplorerStore((s) => s.setSearch);
  const setSearchOpen = useExplorerStore((s) => s.setSearchOpen);

  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);

  const canGoBack = (activeTab?.historyIndex ?? 0) > 0;
  const canGoForward =
    activeTab !== undefined && activeTab.historyIndex < activeTab.history.length - 1;
  const canGoUp = (activeTab?.breadcrumbs.length ?? 0) > 1;
  const viewMode: ViewMode = activeTab?.viewMode ?? "list";
  const sortBy: SortField = activeTab?.sortBy ?? "name";
  const sortDirection = activeTab?.sortDirection ?? "asc";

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
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const closeMenus = () => {
      setNewMenuOpen(false);
      setSortMenuOpen(false);
    };
    window.addEventListener("click", closeMenus);
    return () => window.removeEventListener("click", closeMenus);
  }, []);

  const navBtnCls = (enabled: boolean) =>
    `inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs transition-colors ${
      enabled ? "text-ink hover:bg-panel-2" : "cursor-not-allowed text-muted/35"
    }`;

  const cmdBtnCls = (enabled: boolean) =>
    `inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs transition-colors ${
      enabled ? "text-ink hover:bg-panel-2" : "cursor-not-allowed text-muted/35"
    }`;

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line/70 bg-panel/90 px-3 backdrop-blur-md">
      {/* Left: Finder Back/Forward/Up/Refresh + Minimal Inline Breadcrumbs */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            aria-disabled={!canGoBack}
            aria-label="Back"
            className={navBtnCls(canGoBack)}
            onClick={() => canGoBack && goBack()}
            title="Back (Alt+Left)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-chevron-left text-[11px]" />
          </button>
          <button
            aria-disabled={!canGoForward}
            aria-label="Forward"
            className={navBtnCls(canGoForward)}
            onClick={() => canGoForward && goForward()}
            title="Forward (Alt+Right)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-chevron-right text-[11px]" />
          </button>
          <button
            aria-disabled={!canGoUp}
            aria-label="Up one folder"
            className={navBtnCls(canGoUp)}
            onClick={() => canGoUp && goUp()}
            title="Up (Backspace)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-arrow-up text-[11px]" />
          </button>
          <button
            aria-label="Refresh"
            className={navBtnCls(true)}
            onClick={onRefresh}
            title="Refresh (F5)"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-rotate-right text-[11px]" />
          </button>
        </div>

        <div className="min-w-0 flex-1 truncate pl-1">
          <Breadcrumbs onDropOnFolder={onDropOnBreadcrumb} />
        </div>
      </div>

      {/* Right: macOS Segmented Controls + Minimal Actions + Capsule Search */}
      <div
        ref={barRef}
        aria-label="Explorer actions"
        className="flex shrink-0 items-center gap-1.5"
        {...({ focusgroup: "toolbar wrap" } as Record<string, string>)}
        role="toolbar"
      >
        {isExplorerView ? (
          <div className="flex items-center rounded-lg border border-line/70 bg-panel-2 p-0.5">
            {(
              [
                ["list", "fa-solid fa-list", "List view"],
                ["grid", "fa-solid fa-border-all", "Icon view"],
                ["columns", "fa-solid fa-table-columns", "Column view"],
              ] as [ViewMode, string, string][]
            ).map(([mode, icon, label]) => (
              <button
                key={mode}
                aria-label={label}
                aria-pressed={viewMode === mode}
                className={`inline-flex h-6 w-7 items-center justify-center rounded-md text-[11px] transition-colors ${
                  viewMode === mode ? "bg-panel text-ink shadow-xs" : "text-muted hover:text-ink"
                }`}
                onClick={() => setViewMode(mode)}
                title={label}
                type="button"
              >
                <i aria-hidden="true" className={icon} />
              </button>
            ))}
          </div>
        ) : null}

        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            aria-disabled={!canWrite}
            aria-expanded={newMenuOpen}
            aria-label="New"
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-opacity ${
              canWrite
                ? "bg-accent text-white hover:opacity-90"
                : "cursor-not-allowed bg-panel-2 text-muted/40"
            }`}
            onClick={() => {
              if (!canWrite) return;
              setNewMenuOpen((o) => !o);
              setSortMenuOpen(false);
            }}
            title="New folder, PDF, Doc, Sheet, Slide, or Note"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-plus text-[10px]" />
            <span>New</span>
          </button>
          {newMenuOpen ? (
            <div className="absolute top-full right-0 z-40 mt-1.5 w-56 rounded-xl border border-line/80 bg-panel/95 p-1.5 shadow-2xl backdrop-blur-xl">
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
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink hover:bg-panel-2"
                  onClick={() => {
                    setNewMenuOpen(false);
                    if (kind === "folder") onNewFolder();
                    else onCreateTemplate?.(kind);
                  }}
                  type="button"
                >
                  <i aria-hidden="true" className={`${icon} w-4 text-center`} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <button
          aria-disabled={!canWrite}
          aria-label="Upload"
          className={cmdBtnCls(canWrite)}
          onClick={() => canWrite && onUpload()}
          title="Upload files"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-cloud-arrow-up" />
        </button>
        <button
          aria-disabled={!canDownload}
          aria-label="Download"
          className={cmdBtnCls(canDownload)}
          onClick={() => canDownload && onDownload()}
          title="Download selected"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-download" />
        </button>

        <span aria-orientation="vertical" className="mx-0.5 h-4 border-l border-line/70" role="separator" />

        <button
          aria-disabled={!hasSelection}
          aria-label="Cut"
          className={cmdBtnCls(hasSelection)}
          onClick={() => hasSelection && onCut()}
          title="Cut (Ctrl+X)"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-scissors" />
        </button>
        <button
          aria-disabled={!hasSelection}
          aria-label="Copy"
          className={cmdBtnCls(hasSelection)}
          onClick={() => hasSelection && onCopy()}
          title="Copy (Ctrl+C)"
          type="button"
        >
          <i aria-hidden="true" className="fa-regular fa-copy" />
        </button>
        <button
          aria-disabled={!canPaste}
          aria-label="Paste"
          className={cmdBtnCls(canPaste)}
          onClick={() => canPaste && onPaste()}
          title="Paste (Ctrl+V)"
          type="button"
        >
          <i aria-hidden="true" className="fa-regular fa-paste" />
        </button>
        <button
          aria-disabled={!canRename}
          aria-label="Rename"
          className={cmdBtnCls(canRename)}
          onClick={() => canRename && onRename()}
          title="Rename (F2)"
          type="button"
        >
          <i aria-hidden="true" className="fa-regular fa-pen-to-square" />
        </button>
        <button
          aria-disabled={!canDelete}
          aria-label="Delete"
          className={cmdBtnCls(canDelete)}
          onClick={() => canDelete && onDelete()}
          title="Delete (Del)"
          type="button"
        >
          <i aria-hidden="true" className="fa-regular fa-trash-can" />
        </button>

        {isExplorerView ? (
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button
              aria-expanded={sortMenuOpen}
              aria-label="Sort"
              className={cmdBtnCls(true)}
              onClick={() => {
                setSortMenuOpen((o) => !o);
                setNewMenuOpen(false);
              }}
              title="Sort by"
              type="button"
            >
              <i aria-hidden="true" className="fa-solid fa-arrow-up-a-z" />
            </button>
            {sortMenuOpen ? (
              <div className="absolute top-full right-0 z-40 mt-1.5 w-44 rounded-xl border border-line/80 bg-panel/95 p-1.5 shadow-2xl backdrop-blur-xl">
                {(
                  [
                    ["name", "Name"],
                    ["modifiedAt", "Date Modified"],
                    ["mimeType", "Kind"],
                    ["size", "Size"],
                  ] as [SortField, string][]
                ).map(([field, label]) => (
                  <button
                    key={field}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs ${
                      sortBy === field ? "bg-accent/18 text-ink" : "text-muted hover:bg-panel-2 hover:text-ink"
                    }`}
                    onClick={() => {
                      const nextDir = sortBy === field && sortDirection === "asc" ? "desc" : "asc";
                      setSort(field, nextDir);
                      setSortMenuOpen(false);
                    }}
                    type="button"
                  >
                    <span>{label}</span>
                    {sortBy === field ? <span>{sortDirection === "asc" ? "↑" : "↓"}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <span aria-orientation="vertical" className="mx-0.5 h-4 border-l border-line/70" role="separator" />

        <button
          aria-label="Notepad"
          className={cmdBtnCls(true)}
          onClick={() => onOpenNotepad?.()}
          title="Open Cloud Notepad"
          type="button"
        >
          <i aria-hidden="true" className="fa-regular fa-note-sticky text-accent" />
        </button>
        <button
          aria-label="PowerShell"
          className={cmdBtnCls(true)}
          onClick={() => onOpenPowerShell?.()}
          title="Open PowerShell (Ctrl+`)"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-terminal text-accent" />
        </button>
        {onOpenWebPortal ? (
          <button
            aria-label="Cloud Web"
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line/70 bg-panel-2 px-2 text-xs text-ink transition-colors hover:border-accent"
            onClick={onOpenWebPortal}
            title="Open live signed-in cloud web session"
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-globe text-[11px] text-accent" />
            <span className="hidden xl:inline">Web</span>
          </button>
        ) : null}
        <button
          aria-label="Properties panel"
          aria-pressed={propertiesOpen}
          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs transition-colors ${
            propertiesOpen ? "bg-accent/18 text-accent" : "text-muted hover:bg-panel-2 hover:text-ink"
          }`}
          onClick={toggleProperties}
          title="Get Info"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-circle-info" />
        </button>

        <div className="ml-1 flex h-7 items-center rounded-lg border border-line/70 bg-panel-2 px-2">
          <i aria-hidden="true" className="fa-solid fa-magnifying-glass mr-1.5 text-[10px] text-muted" />
          <input
            ref={searchInputRef}
            aria-label="Search cloud files"
            className="w-28 bg-transparent text-xs text-ink outline-none placeholder:text-muted sm:w-36"
            onChange={(e) => {
              setSearchOpen(true);
              setSearch(e.target.value);
            }}
            placeholder="Search"
            type="search"
            value={searchQuery}
          />
          <select
            aria-label="Search scope"
            className="border-l border-line/70 bg-transparent pl-1.5 text-[10px] text-muted outline-none"
            onChange={(e) => setSearch(searchQuery, e.target.value as SearchScope)}
            value={searchScope}
          >
            <option value="directory">Folder</option>
            <option value="provider">Drive</option>
            <option value="partition">Partition</option>
            <option value="global">All</option>
          </select>
        </div>
        <span
          aria-label={backendConnected ? "Backend connected" : "Backend unavailable"}
          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
            backendConnected ? "bg-success" : "bg-warning"
          }`}
          title={backendConnected ? "Backend connected" : "Backend unavailable"}
        />
      </div>
    </header>
  );
}
