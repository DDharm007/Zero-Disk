import { useCallback, useEffect, useMemo, useState, type DragEvent, type FormEvent } from "react";
import { Breadcrumbs } from "../components/breadcrumbs/Breadcrumbs";
import { ContextMenu, type ContextMenuState } from "../components/context-menu/ContextMenu";
import { PromptDialog, type PromptDialogMode } from "../components/dialogs/PromptDialog";
import { FileExplorer } from "../components/file-explorer/FileExplorer";
import { PropertiesPanel } from "../components/file-explorer/PropertiesPanel";
import { StatusBar } from "../components/layout/StatusBar";
import { PreviewDialog } from "../components/preview/PreviewDialog";
import { Sidebar } from "../components/sidebar/Sidebar";
import { TabBar } from "../components/tabs/TabBar";
import { Toolbar } from "../components/toolbar/Toolbar";
import { PartitionDetailsDialog } from "../features/partitions/PartitionDetailsDialog";
import { PartitionWizardDialog } from "../features/partitions/PartitionWizardDialog";
import { ProviderDialog } from "../features/providers/ProviderDialog";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import {
  disconnectProvider,
  enqueueCrossProviderTransfer,
  extractErrorMessage,
  getIdentity,
  getSettings,
  listConnectedProviders,
  listPartitions,
  listTransfers,
  pickAndDownloadFile,
  pickAndUploadFiles,
  pingBackend,
  setDisplayName,
  vfsCopySameProvider,
  vfsCreateDir,
  vfsDelete,
  vfsListDir,
  vfsListTrash,
  vfsMove,
  vfsRename,
  vfsSearch,
} from "../services/ipc";
import { useExplorerStore } from "../stores/explorerStore";
import type { CloudFile } from "../types/filesystem";
import type { TerminalIdentity } from "../types/identity";
import type { PartitionView } from "../types/partitions";
import type { ProviderRecord } from "../types/providers";
import type { TransferJobRecord } from "../types/transfers";

export default function App() {
  const tabs = useExplorerStore((s) => s.tabs);
  const activeTabId = useExplorerStore((s) => s.activeTabId);
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId],
  );
  const openSection = useExplorerStore((s) => s.openSection);
  const openFolder = useExplorerStore((s) => s.openFolder);
  const goUp = useExplorerStore((s) => s.goUp);
  const cycleTab = useExplorerStore((s) => s.cycleTab);
  const closeTab = useExplorerStore((s) => s.closeTab);
  const setSelection = useExplorerStore((s) => s.setSelection);
  const setClipboard = useExplorerStore((s) => s.setClipboard);
  const clipboard = useExplorerStore((s) => s.clipboard);
  const propertiesOpen = useExplorerStore((s) => s.propertiesOpen);
  const toggleProperties = useExplorerStore((s) => s.toggleProperties);
  const searchQuery = useExplorerStore((s) => s.searchQuery);
  const searchScope = useExplorerStore((s) => s.searchScope);
  const setSearchOpen = useExplorerStore((s) => s.setSearchOpen);
  const refreshNonce = useExplorerStore((s) => s.refreshNonce);
  const triggerRefresh = useExplorerStore((s) => s.triggerRefresh);

  const [identity, setIdentity] = useState<TerminalIdentity | null>(null);
  const [providers, setProviders] = useState<ProviderRecord[]>([]);
  const [partitions, setPartitions] = useState<PartitionView[]>([]);
  const [transfers, setTransfers] = useState<TransferJobRecord[]>([]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingPartition, setEditingPartition] = useState<PartitionView | null>(null);
  const [draftName, setDraftName] = useState("");
  const [backendStatus, setBackendStatus] = useState("Checking backend…");
  const [backendConnected, setBackendConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [items, setItems] = useState<CloudFile[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [previewItem, setPreviewItem] = useState<CloudFile | null>(null);
  const [promptMode, setPromptMode] = useState<PromptDialogMode>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadBoot() {
      try {
        const [ping, loaded, connected, loadedPartitions, loadedTransfers, settings] =
          await Promise.all([
            pingBackend(),
            getIdentity(),
            listConnectedProviders(),
            listPartitions(),
            listTransfers(),
            getSettings(),
          ]);
        if (cancelled) return;
        setBackendConnected(ping.ok);
        setBackendStatus(ping.ok ? "Backend connected" : "Backend unavailable");
        setIdentity(loaded);
        setDraftName(loaded.displayName);
        setProviders(connected);
        setPartitions(loadedPartitions);
        setTransfers(loadedTransfers);
        const meta = document.querySelector('meta[name="color-scheme"]');
        if (meta) {
          meta.setAttribute(
            "content",
            settings.theme === "light" || settings.theme === "dark" ? settings.theme : "light dark",
          );
        }
      } catch (error) {
        if (cancelled) return;
        setBackendConnected(false);
        setBackendStatus("Backend unavailable");
        setNotice(extractErrorMessage(error, "Could not reach the backend."));
      }
    }
    void loadBoot();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadExplorerItems = useCallback(
    async (cursor?: string | null, append = false) => {
      if (
        !activeTab ||
        (activeTab.section !== "provider" &&
          activeTab.section !== "partition" &&
          activeTab.section !== "trash")
      ) {
        return;
      }
      if (!activeTab.providerId) return;
      if (append) setLoadingMore(true);
      else setLoadingDir(true);
      setDirError(null);

      try {
        const trimmedSearch = searchQuery.trim();
        const page =
          activeTab.section === "trash"
            ? await vfsListTrash({
                providerId: activeTab.providerId,
                cursor,
                limit: 100,
              })
            : trimmedSearch
              ? await vfsSearch({
                  providerId: activeTab.providerId,
                  query: trimmedSearch,
                  scopeFolderId:
                    searchScope === "directory" ? activeTab.folderId : null,
                  partitionId:
                    searchScope === "partition" ? activeTab.partitionId : null,
                  cursor,
                  limit: 100,
                })
              : await vfsListDir({
                  providerId: activeTab.providerId,
                  directoryId: activeTab.folderId,
                  partitionId: activeTab.partitionId,
                  cursor,
                  limit: 100,
                  sortBy: activeTab.sortBy,
                  sortDirection: activeTab.sortDirection,
                });
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setDirError(extractErrorMessage(err, "Failed to load directory."));
      } finally {
        setLoadingDir(false);
        setLoadingMore(false);
      }
    },
    [activeTab, searchQuery, searchScope],
  );

  useEffect(() => {
    void loadExplorerItems(null, false);
  }, [loadExplorerItems, refreshNonce]);

  const providerLabels = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of providers) map[p.id] = p.displayName;
    return map;
  }, [providers]);

  const activePartition = useMemo(
    () =>
      activeTab.partitionId
        ? partitions.find((p) => p.id === activeTab.partitionId) ?? null
        : null,
    [activeTab.partitionId, partitions],
  );

  const selectedItems = useMemo(
    () => items.filter((item) => activeTab.selectedIds.includes(item.id)),
    [items, activeTab.selectedIds],
  );

  const isExplorerSection =
    activeTab.section === "provider" || activeTab.section === "partition";
  const canWriteHere =
    isExplorerSection &&
    Boolean(activeTab.providerId) &&
    !(activePartition?.isReadOnly ?? false) &&
    activeTab.folderId !== "__shared_drives__" &&
    activeTab.folderId !== "__shared__";

  async function onRenameTerminal(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setSavedNotice(null);
    try {
      const updated = await setDisplayName(draftName);
      setIdentity(updated);
      setDraftName(updated.displayName);
      setSavedNotice("Display name updated.");
    } catch (error) {
      setNotice(extractErrorMessage(error, "Could not save the display name."));
    } finally {
      setBusy(false);
    }
  }

  async function onDisconnect(providerId: string) {
    try {
      await disconnectProvider(providerId);
      setProviders((prev) => prev.filter((p) => p.id !== providerId));
      setPartitions((prev) => prev.filter((pt) => pt.providerId !== providerId));
    } catch (error) {
      setNotice(extractErrorMessage(error, "Failed to disconnect provider."));
    }
  }

  async function executePaste(
    destProviderId: string,
    destFolderId: string,
    destPartitionId: string | null,
    overrideItems?: { mode: "copy" | "cut"; sourcePartitionId: string | null; items: CloudFile[] },
  ) {
    const clip = overrideItems ?? clipboard;
    if (!clip || clip.items.length === 0) return;
    setNotice(null);
    try {
      for (const item of clip.items) {
        if (item.providerId === destProviderId && !item.isDirectory) {
          if (clip.mode === "cut") {
            await vfsMove({
              providerId: destProviderId,
              itemId: item.id,
              destinationParentId: destFolderId,
              partitionId: destPartitionId,
            });
          } else {
            try {
              await vfsCopySameProvider({
                providerId: destProviderId,
                itemId: item.id,
                destinationParentId: destFolderId,
                partitionId: destPartitionId,
              });
            } catch {
              await enqueueCrossProviderTransfer({
                sourceProviderId: item.providerId,
                sourceItemId: item.id,
                sourceName: item.name,
                sourcePartitionId: clip.sourcePartitionId,
                destinationProviderId: destProviderId,
                destinationFolderId: destFolderId,
                destinationPartitionId: destPartitionId,
                isMove: false,
              });
            }
          }
        } else if (item.providerId === destProviderId && item.isDirectory && clip.mode === "cut") {
          await vfsMove({
            providerId: destProviderId,
            itemId: item.id,
            destinationParentId: destFolderId,
            partitionId: destPartitionId,
          });
        } else {
          await enqueueCrossProviderTransfer({
            sourceProviderId: item.providerId,
            sourceItemId: item.id,
            sourceName: item.name,
            sourcePartitionId: clip.sourcePartitionId,
            destinationProviderId: destProviderId,
            destinationFolderId: destFolderId,
            destinationPartitionId: destPartitionId,
            isMove: clip.mode === "cut",
          });
        }
      }
      if (!overrideItems && clip.mode === "cut") {
        setClipboard(null);
      }
      triggerRefresh();
      setTransfers(await listTransfers());
    } catch (err) {
      setNotice(extractErrorMessage(err, "Paste failed."));
    }
  }

  function handleOpenItem(item: CloudFile) {
    if (item.isDirectory) {
      openFolder(item.id, item.name);
    } else {
      setPreviewItem(item);
    }
  }

  async function handleUpload() {
    if (!activeTab.providerId || !canWriteHere) return;
    try {
      const jobs = await pickAndUploadFiles({
        destinationProviderId: activeTab.providerId,
        destinationFolderId: activeTab.folderId,
        destinationPartitionId: activeTab.partitionId,
      });
      if (jobs.length > 0) {
        setTransfers(await listTransfers());
        triggerRefresh();
      }
    } catch (err) {
      setNotice(extractErrorMessage(err, "Upload failed."));
    }
  }

  async function handleDownload(targetItem?: CloudFile) {
    const file = targetItem ?? selectedItems.find((i) => !i.isDirectory);
    if (!file) return;
    try {
      const job = await pickAndDownloadFile({
        sourceProviderId: file.providerId,
        sourceItemId: file.id,
        sourceName: file.name,
      });
      if (job) setTransfers(await listTransfers());
    } catch (err) {
      setNotice(extractErrorMessage(err, "Download failed."));
    }
  }

  useKeyboardShortcuts({
    onCopy: () => {
      if (selectedItems.length > 0) {
        setClipboard({
          mode: "copy",
          sourcePartitionId: activeTab.partitionId,
          items: selectedItems,
        });
      }
    },
    onCut: () => {
      if (selectedItems.length > 0) {
        setClipboard({
          mode: "cut",
          sourcePartitionId: activeTab.partitionId,
          items: selectedItems,
        });
      }
    },
    onPaste: () => {
      if (canWriteHere && activeTab.providerId && clipboard) {
        void executePaste(activeTab.providerId, activeTab.folderId, activeTab.partitionId);
      }
    },
    onSelectAll: () => {
      if (isExplorerSection) setSelection(items.map((i) => i.id));
    },
    onSearch: () => setSearchOpen(true),
    onNewFolder: () => {
      if (canWriteHere) setPromptMode({ kind: "new_folder" });
    },
    onRename: () => {
      if (selectedItems.length === 1 && selectedItems[0].canRename && !(activePartition?.isReadOnly)) {
        setPromptMode({
          kind: "rename",
          itemId: selectedItems[0].id,
          initialName: selectedItems[0].name,
        });
      }
    },
    onDelete: () => {
      if (selectedItems.length > 0 && !(activePartition?.isReadOnly)) {
        setPromptMode({ kind: "delete", itemNames: selectedItems.map((i) => i.name) });
      }
    },
    onOpenSelected: () => {
      if (selectedItems.length === 1) handleOpenItem(selectedItems[0]);
    },
    onGoUp: goUp,
    onNextTab: () => cycleTab(1),
    onPrevTab: () => cycleTab(-1),
    onCloseTab: () => closeTab(activeTab.id),
  });

  function handleDragStartItems(dragged: CloudFile[], e: DragEvent) {
    e.dataTransfer.setData(
      "application/x-zerodisk-items",
      JSON.stringify({ sourcePartitionId: activeTab.partitionId, items: dragged }),
    );
    e.dataTransfer.effectAllowed = "copyMove";
  }

  function handleDropOnTarget(
    dest: { providerId: string; folderId: string; partitionId: string | null },
    e: DragEvent,
  ) {
    e.preventDefault();
    const raw = e.dataTransfer.getData("application/x-zerodisk-items");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as {
        sourcePartitionId: string | null;
        items: CloudFile[];
      };
      const mode: "copy" | "cut" = e.ctrlKey || e.altKey ? "copy" : "cut";
      void executePaste(dest.providerId, dest.folderId, dest.partitionId, {
        mode,
        sourcePartitionId: parsed.sourcePartitionId,
        items: parsed.items,
      });
    } catch {
      // Ignore invalid drag payload
    }
  }

  const activeTransfersCount = transfers.filter((t) =>
    ["Queued", "Preparing", "Transferring", "Retrying", "Verifying"].includes(t.status),
  ).length;

  return (
    <div className="flex h-full min-h-0 bg-canvas text-ink">
      <Sidebar
        activeTransfersCount={activeTransfersCount}
        onEditPartition={(part) => setEditingPartition(part)}
        onOpenConnect={() => setConnectOpen(true)}
        onOpenNewPartition={() => setWizardOpen(true)}
        onDropOnTarget={handleDropOnTarget}
        partitions={partitions}
        providers={providers}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TabBar />
        <Toolbar
          backendConnected={backendConnected}
          canDelete={selectedItems.length > 0 && !(activePartition?.isReadOnly)}
          canDownload={selectedItems.some((i) => !i.isDirectory)}
          canPaste={canWriteHere && (clipboard?.items.length ?? 0) > 0}
          canRename={
            selectedItems.length === 1 &&
            selectedItems[0].canRename &&
            !(activePartition?.isReadOnly)
          }
          canWrite={canWriteHere}
          hasSelection={selectedItems.length > 0}
          onCopy={() =>
            setClipboard({
              mode: "copy",
              sourcePartitionId: activeTab.partitionId,
              items: selectedItems,
            })
          }
          onCut={() =>
            setClipboard({
              mode: "cut",
              sourcePartitionId: activeTab.partitionId,
              items: selectedItems,
            })
          }
          onDelete={() =>
            setPromptMode({ kind: "delete", itemNames: selectedItems.map((i) => i.name) })
          }
          onDownload={() => void handleDownload()}
          onNewFolder={() => setPromptMode({ kind: "new_folder" })}
          onPaste={() =>
            activeTab.providerId &&
            void executePaste(activeTab.providerId, activeTab.folderId, activeTab.partitionId)
          }
          onRefresh={triggerRefresh}
          onRename={() => {
            if (selectedItems.length === 1) {
              setPromptMode({
                kind: "rename",
                itemId: selectedItems[0].id,
                initialName: selectedItems[0].name,
              });
            }
          }}
          onUpload={() => void handleUpload()}
        />

        <div className="flex h-8 shrink-0 items-center justify-between border-b border-line bg-panel-2 px-4">
          <Breadcrumbs
            onDropOnFolder={(folderId, e) => {
              if (activeTab.providerId) {
                handleDropOnTarget(
                  {
                    providerId: activeTab.providerId,
                    folderId,
                    partitionId: activeTab.partitionId,
                  },
                  e,
                );
              }
            }}
          />
          {activePartition?.isReadOnly ? (
            <span className="border border-line px-2 py-0.5 text-[10px] text-warning">
              Read-Only Partition
            </span>
          ) : null}
        </div>

        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {activeTab.section === "home" ? (
              <div className="min-h-0 flex-1 overflow-auto px-8 py-7">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="text-xs uppercase tracking-wider text-muted">Installation</p>
                    <h1 className="mt-1 text-2xl font-medium tracking-tight">
                      {identity?.displayName ?? "Loading…"}
                    </h1>
                  </div>
                  <div className="flex gap-2">
                    <button
                      className="border border-line bg-panel px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                      disabled={providers.length === 0}
                      onClick={() => setWizardOpen(true)}
                      type="button"
                    >
                      New Partition
                    </button>
                    <button
                      className="border border-accent bg-accent px-4 py-2 text-sm text-white hover:opacity-90"
                      onClick={() => setConnectOpen(true)}
                      type="button"
                    >
                      Connect Cloud Storage
                    </button>
                  </div>
                </div>
                <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
                  ZeroDisk is a cloud-only desktop file explorer. Connect Google Drive, OneDrive, or
                  WebDAV to browse and stream files across clouds with bounded memory.
                </p>
                <dl className="mt-6 max-w-xl border border-line bg-panel">
                  <div className="grid grid-cols-[140px_1fr] border-b border-line px-4 py-3 text-sm">
                    <dt className="text-muted">Terminal ID</dt>
                    <dd className="font-mono text-[13px]">{identity?.terminalId ?? "—"}</dd>
                  </div>
                  <div className="grid grid-cols-[140px_1fr] px-4 py-3 text-sm">
                    <dt className="text-muted">Backend</dt>
                    <dd>{backendStatus}</dd>
                  </div>
                </dl>
                <form className="mt-6 flex max-w-xl items-end gap-3" onSubmit={onRenameTerminal}>
                  <label className="block flex-1 text-sm">
                    <span className="text-muted">Display name</span>
                    <input
                      className="mt-1 w-full border border-line bg-panel px-3 py-2 text-sm outline-none focus:border-accent"
                      maxLength={64}
                      onChange={(event) => setDraftName(event.target.value)}
                      value={draftName}
                    />
                  </label>
                  <button
                    className="border border-line bg-panel px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                    disabled={busy || !identity}
                    type="submit"
                  >
                    {busy ? "Saving…" : "Save"}
                  </button>
                </form>

                {providers.length > 0 ? (
                  <section className="mt-8 max-w-2xl">
                    <h2 className="text-sm font-medium text-ink">Connected Accounts</h2>
                    <div className="mt-2 divide-y divide-line border border-line bg-panel">
                      {providers.map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center justify-between px-4 py-3 text-sm"
                        >
                          <button
                            className="text-left hover:text-accent"
                            onClick={() =>
                              openSection({
                                section: "provider",
                                title: p.displayName,
                                providerId: p.id,
                                folderId: p.rootIdentifier || "root",
                                breadcrumbs: [
                                  { id: p.rootIdentifier || "root", label: p.displayName },
                                ],
                              })
                            }
                            type="button"
                          >
                            <div className="font-medium">{p.displayName}</div>
                            <div className="text-xs text-muted">
                              {p.accountIdentifier} · {p.connectionStatus}
                            </div>
                          </button>
                          <button
                            className="border border-line px-3 py-1 text-xs text-muted hover:border-danger hover:text-danger"
                            onClick={() => void onDisconnect(p.id)}
                            type="button"
                          >
                            Disconnect
                          </button>
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}

                {savedNotice ? <p className="mt-3 text-sm text-success">{savedNotice}</p> : null}
                {notice ? <p className="mt-3 text-sm text-danger">{notice}</p> : null}
              </div>
            ) : activeTab.section === "provider" ||
              activeTab.section === "partition" ||
              activeTab.section === "trash" ? (
              <FileExplorer
                error={dirError}
                hasNextPage={nextCursor !== null}
                items={items}
                loading={loadingDir}
                loadingMore={loadingMore}
                onContextMenu={(item, x, y) => setContextMenu({ item, x, y, open: true })}
                onDragStartItems={handleDragStartItems}
                onDropOnFolder={(folder, e) =>
                  handleDropOnTarget(
                    {
                      providerId: folder.providerId,
                      folderId: folder.id,
                      partitionId: activeTab.partitionId,
                    },
                    e,
                  )
                }
                onLoadMore={() => void loadExplorerItems(nextCursor, true)}
                onOpenItem={handleOpenItem}
                onRetry={() => void loadExplorerItems(null, false)}
                providerLabels={providerLabels}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center text-sm text-muted">
                Select a connected storage provider or partition from the sidebar.
              </div>
            )}
          </main>

          {propertiesOpen ? (
            <PropertiesPanel
              item={selectedItems[0] ?? null}
              onClose={toggleProperties}
              providerName={
                selectedItems[0] ? providerLabels[selectedItems[0].providerId] : undefined
              }
            />
          ) : null}
        </div>

        <StatusBar
          itemSummary={
            isExplorerSection || activeTab.section === "trash"
              ? `${items.length} item${items.length === 1 ? "" : "s"}${
                  selectedItems.length > 0 ? ` · ${selectedItems.length} selected` : ""
                }`
              : activeTab.title
          }
          storageSummary={
            notice
              ? notice
              : providers.length === 0
                ? "Cloud storage is not connected"
                : `${providers.length} cloud provider${providers.length === 1 ? "" : "s"} connected`
          }
        />
      </div>

      <ContextMenu
        isFavorite={false}
        onClose={() => setContextMenu(null)}
        onCopy={(item) =>
          setClipboard({
            mode: "copy",
            sourcePartitionId: activeTab.partitionId,
            items: [item],
          })
        }
        onCut={(item) =>
          setClipboard({
            mode: "cut",
            sourcePartitionId: activeTab.partitionId,
            items: [item],
          })
        }
        onDelete={(item) => setPromptMode({ kind: "delete", itemNames: [item.name] })}
        onDownload={(item) => void handleDownload(item)}
        onOpen={handleOpenItem}
        onOpenNewTab={(item) =>
          openSection({
            section: activeTab.section,
            title: item.name,
            providerId: item.providerId,
            partitionId: activeTab.partitionId,
            folderId: item.id,
            breadcrumbs: [...activeTab.breadcrumbs, { id: item.id, label: item.name }],
            newTab: true,
          })
        }
        onProperties={() => {
          if (!propertiesOpen) toggleProperties();
        }}
        onRename={(item) =>
          setPromptMode({ kind: "rename", itemId: item.id, initialName: item.name })
        }
        onToggleFavorite={() => {}}
        state={contextMenu}
      />

      <PreviewDialog
        item={previewItem}
        onClose={() => setPreviewItem(null)}
        onDownload={(item) => void handleDownload(item)}
        partitionId={activeTab.partitionId}
      />

      <PromptDialog
        busy={busy}
        mode={promptMode}
        onClose={() => setPromptMode(null)}
        onConfirmDelete={() => {
          if (!activeTab.providerId) return;
          setBusy(true);
          void Promise.all(
            selectedItems.map((it) =>
              vfsDelete({
                providerId: it.providerId,
                itemId: it.id,
                permanent: activeTab.section === "trash",
                partitionId: activeTab.partitionId,
              }),
            ),
          )
            .then(() => {
              setPromptMode(null);
              triggerRefresh();
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Delete failed.")))
            .finally(() => setBusy(false));
        }}
        onConfirmNewFolder={(name) => {
          if (!activeTab.providerId) return;
          setBusy(true);
          void vfsCreateDir({
            providerId: activeTab.providerId,
            parentId: activeTab.folderId,
            name,
            partitionId: activeTab.partitionId,
          })
            .then(() => {
              setPromptMode(null);
              triggerRefresh();
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Could not create folder.")))
            .finally(() => setBusy(false));
        }}
        onConfirmRename={(itemId, newName) => {
          if (!activeTab.providerId) return;
          setBusy(true);
          void vfsRename({
            providerId: activeTab.providerId,
            itemId,
            newName,
            partitionId: activeTab.partitionId,
          })
            .then(() => {
              setPromptMode(null);
              triggerRefresh();
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Rename failed.")))
            .finally(() => setBusy(false));
        }}
      />

      <ProviderDialog
        onClose={() => setConnectOpen(false)}
        onConnected={(provider) => setProviders((prev) => [...prev, provider])}
        open={connectOpen}
      />
      <PartitionWizardDialog
        onClose={() => setWizardOpen(false)}
        onCreated={(part) => setPartitions((prev) => [...prev, part])}
        open={wizardOpen}
        providers={providers}
      />
      <PartitionDetailsDialog
        onClose={() => setEditingPartition(null)}
        onDeleted={(id) => {
          setPartitions((prev) => prev.filter((p) => p.id !== id));
          setEditingPartition(null);
        }}
        onUpdated={(updated) => {
          setPartitions((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
          setEditingPartition(updated);
        }}
        partition={editingPartition}
      />
    </div>
  );
}
