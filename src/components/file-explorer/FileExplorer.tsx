import { useVirtualizer } from "@tanstack/react-virtual";
import { useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { useExplorerStore } from "../../stores/explorerStore";
import type { CloudFile } from "../../types/filesystem";
import type { SortField, ViewMode } from "../../types/settings";
import {
  fileIconClass,
  formatBytes,
  formatDate,
  formatWinSizeKb,
  friendlyFileType,
  splitFileName,
} from "../../utils/format";
import type { NewItemTemplateKind } from "../context-menu/FolderContextMenu";

type FileExplorerProps = {
  items: CloudFile[];
  loading: boolean;
  error: string | null;
  hasNextPage: boolean;
  loadingMore: boolean;
  providerLabels: Record<string, string>;
  canWrite?: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onOpenItem: (item: CloudFile) => void;
  onContextMenu: (item: CloudFile, x: number, y: number) => void;
  onBackgroundContextMenu?: (x: number, y: number) => void;
  onDragStartItems: (items: CloudFile[], event: DragEvent) => void;
  onDropOnFolder: (folder: CloudFile, event: DragEvent) => void;
  onNewFolder?: () => void;
  onCreateTemplate?: (kind: NewItemTemplateKind) => void;
  onUpload?: () => void;
  onOpenWebPortal?: () => void;
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function FileExplorer({
  items,
  loading,
  error,
  hasNextPage,
  loadingMore,
  providerLabels,
  canWrite,
  onLoadMore,
  onRetry,
  onOpenItem,
  onContextMenu,
  onBackgroundContextMenu,
  onDragStartItems,
  onDropOnFolder,
  onNewFolder,
  onCreateTemplate,
  onUpload,
  onOpenWebPortal,
}: FileExplorerProps) {
  const activeTab = useExplorerStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const toggleSelection = useExplorerStore((s) => s.toggleSelection);
  const setSort = useExplorerStore((s) => s.setSort);

  const selectedIds = activeTab?.selectedIds ?? [];
  const viewMode: ViewMode = activeTab?.viewMode ?? "list";
  const sortBy: SortField = activeTab?.sortBy ?? "name";
  const sortDirection = activeTab?.sortDirection ?? "asc";

  const [columnParent, setColumnParent] = useState<CloudFile | null>(null);
  const [sortStatusText, setSortStatusText] = useState("");
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const sortedItems = useMemo(() => {
    const copy = [...items];
    const factor = sortDirection === "asc" ? 1 : -1;
    copy.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) {
        return a.isDirectory ? -1 : 1;
      }
      let cmp = 0;
      switch (sortBy) {
        case "name":
          cmp = collator.compare(a.name, b.name);
          break;
        case "size":
          cmp = (a.size ?? 0) - (b.size ?? 0);
          break;
        case "modifiedAt":
          cmp = (a.modifiedAt ?? "").localeCompare(b.modifiedAt ?? "");
          break;
        case "mimeType":
          cmp = collator.compare(a.mimeType, b.mimeType);
          break;
      }
      return cmp !== 0 ? cmp * factor : a.id.localeCompare(b.id);
    });
    return copy;
  }, [items, sortBy, sortDirection]);

  const rowVirtualizer = useVirtualizer({
    count: sortedItems.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 36,
    overscan: 12,
  });

  function handleSort(field: SortField, label: string) {
    const nextDir = sortBy === field && sortDirection === "asc" ? "desc" : "asc";
    setSort(field, nextDir);
    setSortStatusText(
      `Sorted by ${label}, ${nextDir === "asc" ? "ascending" : "descending"}, ${sortedItems.length} items`,
    );
  }

  function handleSelectRow(item: CloudFile, e: MouseEvent) {
    toggleSelection(item.id, e.ctrlKey || e.metaKey);
    if (viewMode === "columns" && item.isDirectory) {
      setColumnParent(item);
    }
  }

  function handleDragStart(item: CloudFile, e: DragEvent) {
    const dragged = selectedIds.includes(item.id)
      ? sortedItems.filter((it) => selectedIds.includes(it.id))
      : [item];
    onDragStartItems(dragged, e);
  }

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted">
        Loading remote cloud contents…
      </div>
    );
  }

  if (error && items.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-danger">{error}</p>
        <button
          className="border border-line bg-panel px-4 py-1.5 text-xs hover:border-accent"
          onClick={onRetry}
          type="button"
        >
          Retry
        </button>
      </div>
    );
  }

  if (sortedItems.length === 0) {
    return (
      <div
        className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-muted"
        onContextMenu={(e) => {
          if (!onBackgroundContextMenu) return;
          e.preventDefault();
          onBackgroundContextMenu(e.clientX, e.clientY);
        }}
      >
        <i aria-hidden="true" className="fa-regular fa-folder-open text-3xl text-[#FBBF24]" />
        <div>
          <p className="text-sm font-medium text-ink">This cloud folder is empty</p>
          <p className="mt-1 text-xs">
            Create folders, Word/Excel/PowerPoint/PDF files, upload from PC, or right-click anywhere.
          </p>
        </div>
        {canWrite ? (
          <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
            {onNewFolder ? (
              <button
                className="inline-flex items-center gap-1.5 rounded-lg border border-line/80 bg-panel px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent"
                onClick={onNewFolder}
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-folder-plus text-[#FBBF24]" />
                <span>New Folder</span>
              </button>
            ) : null}
            {onUpload ? (
              <button
                className="inline-flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
                onClick={onUpload}
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-cloud-arrow-up" />
                <span>Upload Files</span>
              </button>
            ) : null}
            {onCreateTemplate ? (
              <>
                <button
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line/80 bg-panel px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent"
                  onClick={() => onCreateTemplate("pdf")}
                  type="button"
                >
                  <i aria-hidden="true" className="fa-solid fa-file-pdf text-[#EF4444]" />
                  <span>New PDF</span>
                </button>
                <button
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line/80 bg-panel px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent"
                  onClick={() => onCreateTemplate("docx")}
                  type="button"
                >
                  <i aria-hidden="true" className="fa-solid fa-file-word text-[#3B82F6]" />
                  <span>New Doc</span>
                </button>
              </>
            ) : null}
            {onOpenWebPortal ? (
              <button
                className="inline-flex items-center gap-1.5 rounded-lg border border-line/80 bg-panel px-3 py-1.5 text-xs text-muted transition-colors hover:border-accent hover:text-ink"
                onClick={onOpenWebPortal}
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-globe text-accent" />
                <span>Open Cloud Web</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  const ariaSort = (field: SortField): "ascending" | "descending" | undefined => {
    if (sortBy !== field) return undefined;
    return sortDirection === "asc" ? "ascending" : "descending";
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onContextMenu={(e) => {
        if (!onBackgroundContextMenu) return;
        const target = e.target as HTMLElement;
        if (!target.closest("[data-explorer-item]")) {
          e.preventDefault();
          onBackgroundContextMenu(e.clientX, e.clientY);
        }
      }}
    >
      <p className="sr-only" role="status">
        {sortStatusText}
      </p>

      {viewMode === "list" ? (
        <div
          ref={scrollContainerRef}
          aria-label="Cloud files"
          className="min-h-0 flex-1 overflow-auto"
          role="region"
          tabIndex={0}
        >
          <table className="w-full table-fixed border-collapse text-left text-xs">
            <caption className="sr-only">Cloud files and folders</caption>
            <thead className="sticky top-0 z-10 border-b border-line/60 bg-panel/95 text-muted backdrop-blur-md">
              <tr>
                <th aria-sort={ariaSort("name")} className="w-[46%] font-medium" scope="col">
                  <button
                    className="flex w-full items-center gap-1.5 px-3 py-2 text-left hover:text-ink"
                    onClick={() => handleSort("name", "Name")}
                    type="button"
                  >
                    <span>Name</span>
                    {sortBy === "name" ? (
                      <i
                        aria-hidden="true"
                        className={`fa-solid ${sortDirection === "asc" ? "fa-arrow-up" : "fa-arrow-down"} text-[10px]`}
                      />
                    ) : null}
                  </button>
                </th>
                <th aria-sort={ariaSort("modifiedAt")} className="w-[22%] font-medium" scope="col">
                  <button
                    className="flex w-full items-center gap-1.5 px-2 py-2 text-left hover:text-ink"
                    onClick={() => handleSort("modifiedAt", "Date Modified")}
                    type="button"
                  >
                    <span>Date Modified</span>
                  </button>
                </th>
                <th aria-sort={ariaSort("mimeType")} className="w-[20%] font-medium" scope="col">
                  <button
                    className="flex w-full items-center gap-1.5 px-2 py-2 text-left hover:text-ink"
                    onClick={() => handleSort("mimeType", "Kind")}
                    type="button"
                  >
                    <span>Kind</span>
                  </button>
                </th>
                <th aria-sort={ariaSort("size")} className="w-[12%] font-medium" scope="col">
                  <button
                    className="flex w-full items-center justify-end gap-1.5 px-3 py-2 text-right hover:text-ink"
                    onClick={() => handleSort("size", "Size")}
                    type="button"
                  >
                    <span>Size</span>
                  </button>
                </th>
              </tr>
            </thead>
            <tbody
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const item = sortedItems[vRow.index];
                const isSelected = selectedIds.includes(item.id);
                const { stem, ext } = splitFileName(item.name, item.isDirectory);
                return (
                  <tr
                    key={item.id}
                    aria-selected={isSelected}
                    className={`absolute left-0 flex w-full cursor-default items-center border-b border-line/35 transition-colors ${
                      isSelected ? "bg-accent/16 text-ink" : "hover:bg-panel-2/70"
                    }`}
                    data-explorer-item="true"
                    draggable
                    onClick={(e) => handleSelectRow(item, e)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!isSelected) toggleSelection(item.id, false);
                      onContextMenu(item, e.clientX, e.clientY);
                    }}
                    onDoubleClick={() => onOpenItem(item)}
                    onDragOver={(e) => {
                      if (item.isDirectory && item.canWrite) e.preventDefault();
                    }}
                    onDragStart={(e) => handleDragStart(item, e)}
                    onDrop={(e) => {
                      if (item.isDirectory && item.canWrite) onDropOnFolder(item, e);
                    }}
                    style={{
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    title={`${item.name} · ${providerLabels[item.providerId] ?? item.providerId}`}
                  >
                    <td className="flex w-[46%] min-w-0 items-center justify-between gap-2 px-3 py-1.5">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <i aria-hidden="true" className={`${fileIconClass(item.mimeType, item.isDirectory, item.name)} shrink-0 text-sm`} />
                        <span className="flex min-w-0 whitespace-nowrap">
                          <span className="overflow-hidden text-ellipsis">{stem}</span>
                          {ext ? <span className="shrink-0">{ext}</span> : null}
                        </span>
                      </div>
                      <button
                        aria-haspopup="menu"
                        aria-label={`Actions for ${item.name}`}
                        className="inline-flex min-h-6 min-w-6 shrink-0 items-center justify-center text-muted hover:text-ink"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          onContextMenu(item, rect.left, rect.bottom);
                        }}
                        type="button"
                      >
                        <i aria-hidden="true" className="fa-solid fa-ellipsis-vertical text-[11px]" />
                      </button>
                    </td>
                    <td className="w-[22%] truncate px-2 text-muted">
                      {formatDate(item.modifiedAt)}
                    </td>
                    <td className="w-[20%] truncate px-2 text-muted">
                      {friendlyFileType(item.mimeType, item.name, item.isDirectory)}
                    </td>
                    <td className="w-[12%] truncate px-3 text-right text-muted">
                      {formatWinSizeKb(item.size, item.isDirectory)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {viewMode === "grid" ? (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(148px,1fr))] gap-3">
            {sortedItems.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  className={`flex flex-col rounded-xl border p-3 text-xs transition-colors ${
                    isSelected
                      ? "border-accent bg-accent/16"
                      : "border-line/80 bg-panel hover:border-accent/50"
                  }`}
                  data-explorer-item="true"
                  draggable
                  onClick={(e) => handleSelectRow(item, e)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!isSelected) toggleSelection(item.id, false);
                    onContextMenu(item, e.clientX, e.clientY);
                  }}
                  onDoubleClick={() => onOpenItem(item)}
                  onDragOver={(e) => {
                    if (item.isDirectory && item.canWrite) e.preventDefault();
                  }}
                  onDragStart={(e) => handleDragStart(item, e)}
                  onDrop={(e) => {
                    if (item.isDirectory && item.canWrite) onDropOnFolder(item, e);
                  }}
                >
                  <div className="flex items-start justify-between">
                    <i
                      aria-hidden="true"
                      className={`${fileIconClass(item.mimeType, item.isDirectory, item.name)} text-xl`}
                    />
                    <button
                      aria-haspopup="menu"
                      aria-label={`Actions for ${item.name}`}
                      className="inline-flex min-h-6 min-w-6 items-center justify-center text-muted hover:text-ink"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        onContextMenu(item, rect.left, rect.bottom);
                      }}
                      type="button"
                    >
                      <i aria-hidden="true" className="fa-solid fa-ellipsis-vertical text-[11px]" />
                    </button>
                  </div>
                  <div className="mt-3 truncate font-medium text-ink" title={item.name}>
                    {item.name}
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted">
                    {item.isDirectory ? "Folder" : formatBytes(item.size)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {viewMode === "columns" ? (
        <div className="flex min-h-0 flex-1 divide-x divide-line overflow-x-auto">
          <div className="w-72 shrink-0 overflow-y-auto bg-panel">
            {sortedItems.map((item) => {
              const isSelected = selectedIds.includes(item.id);
              return (
                <button
                  key={item.id}
                  className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs ${
                    isSelected ? "bg-accent/15 text-ink" : "hover:bg-panel-2"
                  }`}
                  onClick={(e) => handleSelectRow(item, e)}
                  onDoubleClick={() => onOpenItem(item)}
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <i aria-hidden="true" className={fileIconClass(item.mimeType, item.isDirectory)} />
                    <span className="truncate">{item.name}</span>
                  </span>
                  {item.isDirectory ? (
                    <i aria-hidden="true" className="fa-solid fa-chevron-right text-[10px] text-muted" />
                  ) : null}
                </button>
              );
            })}
          </div>
          <div className="flex flex-1 flex-col justify-center px-6 text-xs text-muted">
            {columnParent ? (
              <div>
                <p className="font-medium text-ink">{columnParent.name}</p>
                <p className="mt-1">Double-click to open this folder inside the active tab.</p>
                <button
                  className="mt-3 border border-line bg-panel px-3 py-1.5 text-ink hover:border-accent"
                  onClick={() => onOpenItem(columnParent)}
                  type="button"
                >
                  Open {columnParent.name}
                </button>
              </div>
            ) : (
              <p>Select a folder to preview or double-click any item to open it.</p>
            )}
          </div>
        </div>
      ) : null}

      {hasNextPage ? (
        <div className="flex justify-center border-t border-line bg-panel py-2">
          <button
            className="border border-line px-4 py-1 text-xs hover:border-accent disabled:opacity-50"
            disabled={loadingMore}
            onClick={onLoadMore}
            type="button"
          >
            {loadingMore ? "Loading more…" : "Load more items"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
