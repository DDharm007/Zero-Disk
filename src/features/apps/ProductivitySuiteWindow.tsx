import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  agentCreateDir,
  agentMove,
  enqueueCrossProviderTransfer,
  extractErrorMessage,
  listConnectedProviders,
  listPartitions,
  vfsListDir,
} from "../../services/ipc";
import type { CloudFile } from "../../types/filesystem";
import type { PartitionView } from "../../types/partitions";
import type { ProviderRecord } from "../../types/providers";
import { providerIconClass } from "../../utils/format";
import { detectStudioKind, OfficePdfStudio, type StudioKind } from "./OfficePdfStudio";

type ToolId = "zeropdf" | "zerodoc" | "zeroppt" | "zerogrid";
type WorkspaceView = "hub" | ToolId;

type ToolCardSpec = {
  id: ToolId;
  studioKind: StudioKind;
  name: string;
  subtitle: string;
  logo: string;
  defaultFile: string;
};

const TOOLS: ToolCardSpec[] = [
  {
    id: "zeropdf",
    studioKind: "pdf",
    name: "ZeroPDF",
    subtitle: "Integrated PDF reader, page organizer & annotation workspace",
    logo: "/logos/zeropdf.svg",
    defaultFile: "ZeroDocument.pdf",
  },
  {
    id: "zerodoc",
    studioKind: "word",
    name: "ZeroDoc",
    subtitle: "Integrated Word (.docx) writer & structured document studio",
    logo: "/logos/zerodoc.svg",
    defaultFile: "ZeroDocument.docx",
  },
  {
    id: "zeroppt",
    studioKind: "powerpoint",
    name: "ZeroPPT",
    subtitle: "Integrated slide deck (.pptx) builder & presenter",
    logo: "/logos/zeroppt.svg",
    defaultFile: "ZeroDeck.pptx",
  },
  {
    id: "zerogrid",
    studioKind: "excel",
    name: "ZeroGrid",
    subtitle: "Integrated spreadsheet (.xlsx) grid, formulas & CSV studio",
    logo: "/logos/zerogrid.svg",
    defaultFile: "ZeroSheet.xlsx",
  },
];

function toolIdToStudioKind(id: ToolId): StudioKind {
  switch (id) {
    case "zeropdf":
      return "pdf";
    case "zerodoc":
      return "word";
    case "zeroppt":
      return "powerpoint";
    case "zerogrid":
      return "excel";
  }
}

function parseToolParam(raw: string | null): WorkspaceView {
  const param = raw?.trim().toLowerCase();
  if (param === "zeropdf" || param === "pdf") return "zeropdf";
  if (param === "zerodoc" || param === "word" || param === "doc") return "zerodoc";
  if (param === "zeroppt" || param === "ppt" || param === "powerpoint") return "zeroppt";
  if (param === "zerogrid" || param === "grid" || param === "excel") return "zerogrid";
  return "hub";
}

export function ProductivitySuiteWindow() {
  const initialView = useMemo<WorkspaceView>(() => {
    const param = new URLSearchParams(window.location.search).get("tool");
    return parseToolParam(param);
  }, []);

  const [workspaceView, setWorkspaceView] = useState<WorkspaceView>(initialView);
  const [selectedTool, setSelectedTool] = useState<ToolId>(
    initialView === "hub" ? "zeropdf" : initialView,
  );
  const [activeFile, setActiveFile] = useState<CloudFile | null>(null);
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [partitions, setPartitions] = useState<PartitionView[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>("");
  const [activePartitionId, setActivePartitionId] = useState<string | null>(null);
  const [folderId, setFolderId] = useState<string>("root");
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ id: string; label: string }>>([
    { id: "root", label: "Root" },
  ]);
  const [items, setItems] = useState<CloudFile[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [moveDestFolderId, setMoveDestFolderId] = useState<string>("root");
  const [moveDestProviderId, setMoveDestProviderId] = useState<string>("");
  const [newFolderName, setNewFolderName] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);

  const loadCloudTargets = useCallback(async () => {
    try {
      const [provs, parts] = await Promise.all([
        listConnectedProviders(),
        listPartitions(),
      ]);
      const writable = provs.filter((p) => !p.providerType.startsWith("portal_"));
      setProviders(writable);
      setPartitions(parts);
      if (writable.length > 0 && !activeProviderId) {
        const first = writable[0];
        const root = first.rootIdentifier || "root";
        setActiveProviderId(first.id);
        setMoveDestProviderId(first.id);
        setFolderId(root);
        setMoveDestFolderId(root);
        setBreadcrumbs([{ id: root, label: first.displayName }]);
      }
    } catch (err) {
      setStatus(extractErrorMessage(err, "Could not load ZeroDisk cloud drives."));
    }
  }, [activeProviderId]);

  const loadCurrentFolder = useCallback(async () => {
    if (!activeProviderId) {
      setItems([]);
      return;
    }
    try {
      const page = await vfsListDir({
        providerId: activeProviderId,
        directoryId: folderId,
        partitionId: activePartitionId,
        limit: 200,
      });
      setItems(page.items);
    } catch (err) {
      setStatus(extractErrorMessage(err, "Could not list cloud folder."));
    }
  }, [activeProviderId, activePartitionId, folderId]);

  useEffect(() => {
    void loadCloudTargets();
    let unlistenSelect: (() => void) | undefined;
    if ("__TAURI_INTERNALS__" in window) {
      void listen<string>("studio://select-tool", (ev) => {
        const parsed = parseToolParam(ev.payload);
        setActiveFile(null);
        setWorkspaceView(parsed);
        if (parsed !== "hub") {
          setSelectedTool(parsed);
        }
      }).then((fn) => {
        unlistenSelect = fn;
      });
    }
    return () => {
      unlistenSelect?.();
    };
  }, [loadCloudTargets]);

  useEffect(() => {
    void loadCurrentFolder();
  }, [loadCurrentFolder]);

  const foldersInView = useMemo(() => items.filter((it) => it.isDirectory), [items]);
  const selectedItems = useMemo(
    () => items.filter((it) => selectedIds.has(it.id)),
    [items, selectedIds],
  );

  function openIntegratedTool(id: ToolId, item: CloudFile | null = null) {
    setSelectedTool(id);
    setActiveFile(item);
    setWorkspaceView(id);
    setStatus(null);
  }

  function handleOpenCloudFile(item: CloudFile) {
    if (item.isDirectory) {
      setFolderId(item.id);
      setBreadcrumbs((prev) => [...prev, { id: item.id, label: item.name }]);
      setSelectedIds(new Set());
      return;
    }
    const kind = detectStudioKind(item.name, item.mimeType) ?? "pdf";
    const toolId: ToolId =
      kind === "pdf"
        ? "zeropdf"
        : kind === "word"
          ? "zerodoc"
          : kind === "powerpoint"
            ? "zeroppt"
            : "zerogrid";
    openIntegratedTool(toolId, item);
  }

  async function handleCreateCloudFolder() {
    const clean = newFolderName.trim();
    if (!clean || !activeProviderId) return;
    setBusy(true);
    setStatus(null);
    try {
      await agentCreateDir({
        providerId: activeProviderId,
        parentId: folderId,
        name: clean,
        partitionId: activePartitionId,
      });
      setNewFolderName("");
      setStatus(`Created cloud folder '${clean}'.`);
      await loadCurrentFolder();
    } catch (err) {
      setStatus(extractErrorMessage(err, "Could not create cloud folder."));
    } finally {
      setBusy(false);
    }
  }

  async function handleMoveSelectedInCloud() {
    if (!activeProviderId || selectedItems.length === 0) return;
    const destPid = moveDestProviderId || activeProviderId;
    setBusy(true);
    setStatus(null);
    try {
      let moved = 0;
      for (const item of selectedItems) {
        if (item.id === moveDestFolderId) continue;
        if (destPid === activeProviderId) {
          await agentMove({
            providerId: activeProviderId,
            itemId: item.id,
            destinationParentId: moveDestFolderId,
            partitionId: activePartitionId,
          });
        } else {
          await enqueueCrossProviderTransfer({
            sourceProviderId: item.providerId,
            sourceItemId: item.id,
            sourceName: item.name,
            sourcePartitionId: activePartitionId,
            destinationProviderId: destPid,
            destinationFolderId: moveDestFolderId,
            destinationPartitionId: null,
            isMove: true,
          });
        }
        moved += 1;
      }
      setSelectedIds(new Set());
      setStatus(`Moved ${moved} item(s) within ZeroDisk cloud storage.`);
      await loadCurrentFolder();
    } catch (err) {
      setStatus(extractErrorMessage(err, "Cloud move failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas text-ink select-none">
      {/* Integrated Productivity Window Titlebar */}
      <header className="flex h-10 shrink-0 items-center justify-between border-b border-line bg-panel px-3">
        <div
          className="flex flex-1 items-center gap-2.5 text-xs font-medium text-ink"
          data-tauri-drag-region
        >
          <img alt="" className="h-5 w-5 rounded object-contain" src="/zerodisk-logo.png" />
          <span>ZeroDisk Productivity Suite</span>
          <span className="rounded bg-panel-2 px-2 py-0.5 text-[10px] text-muted">
            ZeroPDF · ZeroDoc · ZeroPPT · ZeroGrid
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            aria-label="Minimize"
            className="flex h-7 w-9 items-center justify-center rounded text-xs text-muted hover:bg-panel-2 hover:text-ink"
            onClick={() => void getCurrentWindow().minimize().catch(() => {})}
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-minus" />
          </button>
          <button
            aria-label={maximized ? "Restore" : "Maximize"}
            className="flex h-7 w-9 items-center justify-center rounded text-xs text-muted hover:bg-panel-2 hover:text-ink"
            onClick={() => {
              const win = getCurrentWindow();
              void win.toggleMaximize().then(() => setMaximized((v) => !v)).catch(() => {});
            }}
            type="button"
          >
            <i aria-hidden="true" className={`fa-regular ${maximized ? "fa-clone" : "fa-square"}`} />
          </button>
          <button
            aria-label="Close"
            className="flex h-7 w-9 items-center justify-center rounded text-xs text-muted hover:bg-danger hover:text-white"
            onClick={() => void getCurrentWindow().close().catch(() => {})}
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-xmark" />
          </button>
        </div>
      </header>

      {/* Integrated In-Window Workspace Switcher */}
      <nav
        aria-label="Productivity workspaces"
        className="flex shrink-0 items-center gap-1.5 border-b border-line bg-panel-2 px-4 py-2 text-xs"
      >
        <button
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
            workspaceView === "hub"
              ? "bg-accent text-white"
              : "text-muted hover:bg-panel hover:text-ink"
          }`}
          onClick={() => {
            setActiveFile(null);
            setWorkspaceView("hub");
          }}
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-folder-tree text-[11px]" />
          <span>Cloud Files & Move</span>
        </button>

        <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />

        {TOOLS.map((tool) => {
          const active = workspaceView === tool.id;
          return (
            <button
              key={tool.id}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition-colors ${
                active
                  ? "border-accent bg-accent/15 text-ink"
                  : "border-transparent text-muted hover:border-line hover:bg-panel hover:text-ink"
              }`}
              onClick={() => openIntegratedTool(tool.id, null)}
              type="button"
            >
              <img alt="" className="h-4 w-4 shrink-0" src={tool.logo} />
              <span>{tool.name}</span>
            </button>
          );
        })}

        {activeProviderId ? (
          <span className="ml-auto truncate text-[11px] text-muted">
            Cloud Target: {breadcrumbs.map((b) => b.label).join(" / ")}
          </span>
        ) : null}
      </nav>

      {workspaceView !== "hub" ? (
        <OfficePdfStudio
          embedded
          item={activeFile}
          kind={toolIdToStudioKind(workspaceView)}
          onClose={() => {
            setActiveFile(null);
            setWorkspaceView("hub");
          }}
          onSaved={() => void loadCurrentFolder()}
          open
          parentId={folderId}
          partitionId={activePartitionId}
          providerId={activeFile?.providerId ?? (activeProviderId || null)}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-5">
          {/* 4 Integrated ZeroDisk Tool Cards */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {TOOLS.map((tool) => {
              const isSelected = selectedTool === tool.id;
              return (
                <div
                  key={tool.id}
                  className={`flex flex-col justify-between rounded-2xl border p-4 transition-all ${
                    isSelected
                      ? "border-accent bg-panel"
                      : "border-line/80 bg-panel/75 hover:border-accent/60"
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <img
                      alt={`${tool.name} logo`}
                      className="h-11 w-11 shrink-0 rounded-xl"
                      src={tool.logo}
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="text-sm font-semibold text-ink">{tool.name}</h2>
                        <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[9px] font-medium text-accent">
                          Integrated
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] leading-4 text-muted">{tool.subtitle}</p>
                    </div>
                  </div>
                  <button
                    className="mt-3 w-full rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                    disabled={busy}
                    onClick={() => openIntegratedTool(tool.id, null)}
                    type="button"
                  >
                    New {tool.name} File
                  </button>
                </div>
              );
            })}
          </section>

          {/* ZeroDisk Cloud-Only Folder Browser & Mover */}
          <section className="flex min-h-0 flex-1 flex-col rounded-2xl border border-line bg-panel">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted">
                  ZeroDisk Cloud Drives
                </span>
                {providers.map((p) => (
                  <button
                    key={p.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                      activeProviderId === p.id && !activePartitionId
                        ? "border-accent bg-accent/15 text-ink"
                        : "border-line bg-panel-2 text-muted hover:text-ink"
                    }`}
                    onClick={() => {
                      const root = p.rootIdentifier || "root";
                      setActiveProviderId(p.id);
                      setActivePartitionId(null);
                      setFolderId(root);
                      setMoveDestProviderId(p.id);
                      setMoveDestFolderId(root);
                      setBreadcrumbs([{ id: root, label: p.displayName }]);
                      setSelectedIds(new Set());
                    }}
                    type="button"
                  >
                    <i aria-hidden="true" className={`${providerIconClass(p.providerType)} text-accent`} />
                    <span>{p.displayName}</span>
                  </button>
                ))}
                {partitions.map((part) => (
                  <button
                    key={part.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                      activePartitionId === part.id
                        ? "border-accent bg-accent/15 text-ink"
                        : "border-line bg-panel-2 text-muted hover:text-ink"
                    }`}
                    onClick={() => {
                      setActiveProviderId(part.providerId);
                      setActivePartitionId(part.id);
                      setFolderId(part.remoteRootId);
                      setMoveDestProviderId(part.providerId);
                      setMoveDestFolderId(part.remoteRootId);
                      setBreadcrumbs([{ id: part.remoteRootId, label: part.name }]);
                      setSelectedIds(new Set());
                    }}
                    type="button"
                  >
                    <i aria-hidden="true" className="fa-solid fa-hard-drive text-accent" />
                    <span>{part.name}</span>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  className="rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink outline-none focus:border-accent"
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="New cloud folder..."
                  value={newFolderName}
                />
                <button
                  className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-xs text-ink hover:border-accent disabled:opacity-50"
                  disabled={busy || !newFolderName.trim() || !activeProviderId}
                  onClick={() => void handleCreateCloudFolder()}
                  type="button"
                >
                  + Folder
                </button>
              </div>
            </div>

            {/* Breadcrumbs + Cloud Move Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 bg-panel-2/60 px-4 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 text-muted">
                {breadcrumbs.map((seg, idx) => (
                  <span key={`${seg.id}-${idx}`} className="inline-flex items-center gap-1.5">
                    {idx > 0 ? <span>/</span> : null}
                    <button
                      className="hover:text-ink"
                      onClick={() => {
                        setFolderId(seg.id);
                        setBreadcrumbs((prev) => prev.slice(0, idx + 1));
                        setSelectedIds(new Set());
                      }}
                      type="button"
                    >
                      {seg.label}
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] text-muted">
                  Move {selectedItems.length} selected in ZeroDisk cloud to:
                </span>
                <select
                  aria-label="Destination cloud drive"
                  className="rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink"
                  onChange={(e) => {
                    const target = providers.find((p) => p.id === e.target.value);
                    setMoveDestProviderId(e.target.value);
                    setMoveDestFolderId(target?.rootIdentifier || "root");
                  }}
                  value={moveDestProviderId || activeProviderId}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Destination cloud folder"
                  className="rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink"
                  onChange={(e) => setMoveDestFolderId(e.target.value)}
                  value={moveDestFolderId}
                >
                  <option value={breadcrumbs[0]?.id ?? "root"}>
                    {breadcrumbs[0]?.label ?? "Drive"} Root
                  </option>
                  {breadcrumbs.length > 1 ? (
                    <option value={breadcrumbs[breadcrumbs.length - 2].id}>
                      Parent: {breadcrumbs[breadcrumbs.length - 2].label}
                    </option>
                  ) : null}
                  {foldersInView.map((fld) => (
                    <option key={fld.id} value={fld.id}>
                      Folder: {fld.name}
                    </option>
                  ))}
                </select>
                <button
                  className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  disabled={busy || selectedItems.length === 0 || !activeProviderId}
                  onClick={() => void handleMoveSelectedInCloud()}
                  type="button"
                >
                  Move in Cloud
                </button>
              </div>
            </div>

            {status ? (
              <div className="border-b border-line/70 bg-panel-2/40 px-4 py-1.5 text-xs text-accent">
                {status}
              </div>
            ) : null}

            <div className="flex-1 overflow-auto p-3">
              {!activeProviderId ? (
                <div className="py-10 text-center text-xs text-muted">
                  Connect Koofr or Nextcloud in the main ZeroDisk window to manage and edit cloud
                  files here.
                </div>
              ) : items.length === 0 ? (
                <div className="py-10 text-center text-xs text-muted">
                  This ZeroDisk cloud folder is empty. Create a file with ZeroPDF, ZeroDoc, ZeroPPT,
                  or ZeroGrid above.
                </div>
              ) : (
                <div className="space-y-1">
                  {items.map((item) => {
                    const checked = selectedIds.has(item.id);
                    const editable = !item.isDirectory && detectStudioKind(item.name, item.mimeType);
                    return (
                      <div
                        key={item.id}
                        className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs ${
                          checked
                            ? "border-accent/60 bg-accent/10"
                            : "border-transparent hover:border-line hover:bg-panel-2/60"
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <input
                            aria-label={`Select ${item.name}`}
                            checked={checked}
                            onChange={(e) => {
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(item.id);
                                else next.delete(item.id);
                                return next;
                              });
                            }}
                            type="checkbox"
                          />
                          <button
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            onClick={() => handleOpenCloudFile(item)}
                            type="button"
                          >
                            <i
                              aria-hidden="true"
                              className={`fa-solid ${
                                item.isDirectory ? "fa-folder text-amber-400" : "fa-file text-accent"
                              }`}
                            />
                            <span className="truncate font-medium text-ink">{item.name}</span>
                          </button>
                        </div>
                        {editable ? (
                          <button
                            className="rounded border border-line bg-canvas px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                            onClick={() => handleOpenCloudFile(item)}
                            type="button"
                          >
                            Open in{" "}
                            {editable === "pdf"
                              ? "ZeroPDF"
                              : editable === "word"
                                ? "ZeroDoc"
                                : editable === "powerpoint"
                                  ? "ZeroPPT"
                                  : "ZeroGrid"}
                          </button>
                        ) : item.isDirectory ? (
                          <button
                            className="rounded border border-line bg-canvas px-2.5 py-1 text-[11px] text-muted hover:border-accent hover:text-ink"
                            onClick={() => handleOpenCloudFile(item)}
                            type="button"
                          >
                            Open Folder
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
