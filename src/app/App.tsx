import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { Breadcrumbs } from "../components/breadcrumbs/Breadcrumbs";
import { ContextMenu, type ContextMenuState } from "../components/context-menu/ContextMenu";
import {
  ConflictDialog,
  generateKeepBothName,
  type ConflictChoice,
} from "../components/dialogs/ConflictDialog";
import { PromptDialog, type PromptDialogMode } from "../components/dialogs/PromptDialog";
import { FileExplorer } from "../components/file-explorer/FileExplorer";
import { PropertiesPanel } from "../components/file-explorer/PropertiesPanel";
import { StatusBar } from "../components/layout/StatusBar";
import { TitleBar } from "../components/layout/TitleBar";
import { PreviewDialog } from "../components/preview/PreviewDialog";
import { Sidebar } from "../components/sidebar/Sidebar";
import { Toolbar } from "../components/toolbar/Toolbar";
import { FavoritesView, RecentView } from "../features/favorites/FavoritesAndRecentView";
import { PartitionDetailsDialog } from "../features/partitions/PartitionDetailsDialog";
import { PartitionWizardDialog } from "../features/partitions/PartitionWizardDialog";
import { ProviderDialog } from "../features/providers/ProviderDialog";
import { applyThemePreference, SettingsView } from "../features/settings/SettingsView";
import { TransferCentre } from "../features/transfers/TransferCentre";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import {
  addFavorite,
  cancelTransfer,
  clearCompletedTransfers,
  confirmAppExit,
  disconnectProvider,
  enqueueCrossProviderTransfer,
  extractErrorMessage,
  getIdentity,
  getSettings,
  listConnectedProviders,
  listFavorites,
  listPartitions,
  listRecentItems,
  listTransfers,
  openCloudPortal,
  pauseTransfer,
  pickAndDownloadFile,
  pickAndUploadFiles,
  pingBackend,
  recordRecentItem,
  removeFavorite,
  resumeTransfer,
  retryTransfer,
  setDisplayName,
  uploadLocalPaths,
  vfsCopySameProvider,
  vfsCreateDir,
  vfsDelete,
  vfsGetMetadata,
  vfsGlobalSearch,
  vfsListDir,
  vfsListTrash,
  vfsMove,
  vfsRename,
  vfsRestore,
  vfsSearch,
} from "../services/ipc";
import { useExplorerStore } from "../stores/explorerStore";
import { useTransferStore } from "../stores/transferStore";
import type { FavoriteRecord, RecentItemRecord, SkippedSearchProvider } from "../types/favorites";
import type { CloudFile } from "../types/filesystem";
import type { TerminalIdentity } from "../types/identity";
import type { PartitionView } from "../types/partitions";
import type { ProviderRecord } from "../types/providers";
import type { AppSettings } from "../types/settings";
import type { TransferJobRecord, TransferProgressEvent } from "../types/transfers";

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
  const goBack = useExplorerStore((s) => s.goBack);
  const goForward = useExplorerStore((s) => s.goForward);
  const newTab = useExplorerStore((s) => s.newTab);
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
  const transfers = useTransferStore((s) => s.jobs);
  const transferSpeeds = useTransferStore((s) => s.speeds);
  const setTransfers = useTransferStore((s) => s.setJobs);
  const applyTransferProgress = useTransferStore((s) => s.applyProgress);
  const applyTransferState = useTransferStore((s) => s.applyState);
  const [favorites, setFavorites] = useState<FavoriteRecord[]>([]);
  const [recentItems, setRecentItems] = useState<RecentItemRecord[]>([]);
  const [skippedSearchProviders, setSkippedSearchProviders] = useState<SkippedSearchProvider[]>([]);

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
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [closeConfirmCount, setCloseConfirmCount] = useState<number | null>(null);
  const [osDropActive, setOsDropActive] = useState(false);
  const closeDialogRef = useRef<HTMLDialogElement>(null);
  const forceRefreshRef = useRef(false);
  const dropTargetRef = useRef<{
    canWriteHere: boolean;
    providerId: string | null;
    folderId: string;
    partitionId: string | null;
  }>({ canWriteHere: false, providerId: null, folderId: "root", partitionId: null });

  useEffect(() => {
    const dialog = closeDialogRef.current;
    if (!dialog) return;
    if (closeConfirmCount !== null && !dialog.open) {
      dialog.showModal();
    } else if (closeConfirmCount === null && dialog.open) {
      dialog.close();
    }
  }, [closeConfirmCount]);

  const [conflictPrompt, setConflictPrompt] = useState<{
    fileName: string;
    remainingCount: number;
  } | null>(null);
  const conflictResolverRef = useRef<
    ((res: { choice: ConflictChoice; applyToAll: boolean }) => void) | null
  >(null);

  useEffect(() => {
    let cancelled = false;
    async function loadBoot() {
      try {
        const [
          ping,
          loaded,
          connected,
          loadedPartitions,
          loadedTransfers,
          settings,
          loadedFavs,
          loadedRecent,
        ] = await Promise.all([
          pingBackend(),
          getIdentity(),
          listConnectedProviders(),
          listPartitions(),
          listTransfers(),
          getSettings(),
          listFavorites(),
          listRecentItems(50),
        ]);
        if (cancelled) return;
        setBackendConnected(ping.ok);
        setBackendStatus(ping.ok ? "Backend connected" : "Backend unavailable");
        setIdentity(loaded);
        setDraftName(loaded.displayName);
        setProviders(connected);
        setPartitions(loadedPartitions);
        setTransfers(loadedTransfers);
        setFavorites(loadedFavs);
        setRecentItems(loadedRecent);
        setAppSettings(settings);
        applyThemePreference(settings.theme);
      } catch (error) {
        if (cancelled) return;
        setBackendConnected(false);
        setBackendStatus("Backend unavailable");
        setNotice(extractErrorMessage(error, "Could not reach the backend."));
      }
    }
    void loadBoot();
    let unlistenProgress: (() => void) | undefined;
    let unlistenState: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    let unlistenNavigate: (() => void) | undefined;
    let unlistenDragDrop: (() => void) | undefined;

    void listen<TransferProgressEvent>("transfer://progress", (event) => {
      applyTransferProgress(event.payload);
    }).then((fn) => {
      unlistenProgress = fn;
    });
    void listen<TransferJobRecord>("transfer://state", (event) => {
      applyTransferState(event.payload);
      if (event.payload.status === "Completed") {
        triggerRefresh();
        void listPartitions().then(setPartitions).catch(() => {});
      }
    }).then((fn) => {
      unlistenState = fn;
    });
    void listen<number>("app://close-requested", (event) => {
      setCloseConfirmCount(event.payload);
    }).then((fn) => {
      unlistenClose = fn;
    });
    void listen<"transfers" | "settings">("app://navigate", (event) => {
      if (event.payload === "transfers") {
        openSection({
          section: "transfers",
          title: "Transfers",
          breadcrumbs: [{ id: "transfers", label: "Transfers" }],
        });
      } else if (event.payload === "settings") {
        openSection({
          section: "settings",
          title: "Settings",
          breadcrumbs: [{ id: "settings", label: "Settings" }],
        });
      }
    }).then((fn) => {
      unlistenNavigate = fn;
    });

    const onContextMenuGlobal = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenuGlobal);

    if ("__TAURI_INTERNALS__" in window) {
      void import("@tauri-apps/api/window")
        .then((mod) =>
          mod.getCurrentWindow().onDragDropEvent((event) => {
            if (event.payload.type === "enter" || event.payload.type === "over") {
              setOsDropActive(true);
            } else if (event.payload.type === "leave") {
              setOsDropActive(false);
            } else if (event.payload.type === "drop") {
              setOsDropActive(false);
              const target = dropTargetRef.current;
              if (!target.canWriteHere || !target.providerId) {
                setNotice("Open a writable cloud folder before dropping files from Windows.");
                return;
              }
              void uploadLocalPaths({
                paths: event.payload.paths,
                destinationProviderId: target.providerId,
                destinationFolderId: target.folderId,
                destinationPartitionId: target.partitionId,
              })
                .then(async (jobs) => {
                  if (jobs.length > 0) {
                    setTransfers(await listTransfers());
                  }
                })
                .catch((err) => setNotice(extractErrorMessage(err, "Drag upload failed.")));
            }
          }),
        )
        .then((fn) => {
          unlistenDragDrop = fn;
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      window.removeEventListener("contextmenu", onContextMenuGlobal);
      unlistenProgress?.();
      unlistenState?.();
      unlistenClose?.();
      unlistenNavigate?.();
      unlistenDragDrop?.();
    };
  }, [applyTransferProgress, applyTransferState, openSection, setTransfers, triggerRefresh]);

  const loadExplorerItems = useCallback(
    async (cursor?: string | null, append = false) => {
      if (!activeTab) return;
      const trimmedSearch = searchQuery.trim();
      if (trimmedSearch && searchScope === "global") {
        setLoadingDir(true);
        setDirError(null);
        try {
          const res = await vfsGlobalSearch(trimmedSearch, 50);
          setItems(res.items);
          setSkippedSearchProviders(res.skippedProviders);
          setNextCursor(null);
        } catch (err) {
          setDirError(extractErrorMessage(err, "Global search failed."));
        } finally {
          setLoadingDir(false);
        }
        return;
      }

      setSkippedSearchProviders([]);
      if (
        activeTab.section !== "provider" &&
        activeTab.section !== "partition" &&
        activeTab.section !== "trash"
      ) {
        return;
      }
      if (!activeTab.providerId) return;
      if (append) setLoadingMore(true);
      else setLoadingDir(true);
      setDirError(null);

      try {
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
                  scopeFolderId: searchScope === "directory" ? activeTab.folderId : null,
                  partitionId: searchScope === "partition" ? activeTab.partitionId : null,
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
                  forceRefresh: forceRefreshRef.current,
                });
        forceRefreshRef.current = false;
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

  const favoriteKeys = useMemo(() => {
    const set = new Set<string>();
    for (const f of favorites) set.add(`${f.providerId}:${f.remoteItemId}`);
    return set;
  }, [favorites]);

  const isExplorerSection =
    activeTab.section === "provider" || activeTab.section === "partition";
  const canWriteHere =
    isExplorerSection &&
    Boolean(activeTab.providerId) &&
    !(activePartition?.isReadOnly ?? false) &&
    activeTab.folderId !== "__shared_drives__" &&
    activeTab.folderId !== "__shared__";

  function askConflictDecision(
    fileName: string,
    remainingCount: number,
  ): Promise<{ choice: ConflictChoice; applyToAll: boolean }> {
    return new Promise((resolve) => {
      conflictResolverRef.current = resolve;
      setConflictPrompt({ fileName, remainingCount });
    });
  }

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
      const existingPage = await vfsListDir({
        providerId: destProviderId,
        directoryId: destFolderId,
        partitionId: destPartitionId,
        limit: 500,
      });
      const existingByName = new Map(existingPage.items.map((it) => [it.name, it]));
      const existingNames = new Set(existingByName.keys());

      let rememberedChoice: ConflictChoice | null = null;
      const errors: string[] = [];

      for (let idx = 0; idx < clip.items.length; idx++) {
        const item = clip.items[idx];
        let targetName = item.name;
        const conflicting = existingByName.get(item.name);

        if (conflicting) {
          if (item.isDirectory || conflicting.isDirectory) {
            errors.push(`Skipped folder conflict '${item.name}' (automatic merge disabled).`);
            continue;
          }
          let decision: ConflictChoice | null = rememberedChoice;
          if (!decision) {
            const promptRes = await askConflictDecision(item.name, clip.items.length - idx);
            decision = promptRes.choice;
            if (promptRes.applyToAll) rememberedChoice = decision;
          }
          if (decision === "cancel") break;
          if (decision === "skip") continue;
          if (decision === "keep_both") {
            targetName = generateKeepBothName(item.name, existingNames);
            existingNames.add(targetName);
          } else if (decision === "replace") {
            await vfsDelete({
              providerId: destProviderId,
              itemId: conflicting.id,
              permanent: false,
              partitionId: destPartitionId,
            });
          }
        }

        try {
          if (item.providerId === destProviderId && !item.isDirectory) {
            if (clip.mode === "cut") {
              const moved = await vfsMove({
                providerId: destProviderId,
                itemId: item.id,
                destinationParentId: destFolderId,
                partitionId: destPartitionId,
              });
              if (targetName !== moved.name) {
                await vfsRename({
                  providerId: destProviderId,
                  itemId: moved.id,
                  newName: targetName,
                  partitionId: destPartitionId,
                });
              }
            } else {
              try {
                await vfsCopySameProvider({
                  providerId: destProviderId,
                  itemId: item.id,
                  destinationParentId: destFolderId,
                  newName: targetName !== item.name ? targetName : null,
                  partitionId: destPartitionId,
                });
              } catch {
                await enqueueCrossProviderTransfer({
                  sourceProviderId: item.providerId,
                  sourceItemId: item.id,
                  sourceName: targetName,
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
              sourceName: targetName,
              sourcePartitionId: clip.sourcePartitionId,
              destinationProviderId: destProviderId,
              destinationFolderId: destFolderId,
              destinationPartitionId: destPartitionId,
              isMove: clip.mode === "cut",
            });
          }
        } catch (itemErr) {
          errors.push(`${item.name}: ${extractErrorMessage(itemErr)}`);
        }
      }

      if (!overrideItems && clip.mode === "cut" && errors.length === 0) {
        setClipboard(null);
      }
      if (errors.length > 0) {
        setNotice(errors.join(" · "));
      }
      triggerRefresh();
      setTransfers(await listTransfers());
    } catch (err) {
      setNotice(extractErrorMessage(err, "Paste failed."));
    }
  }

  function handleOpenItem(item: CloudFile) {
    void recordRecentItem({
      providerId: item.providerId,
      remoteItemId: item.id,
      displayName: item.name,
      mimeType: item.mimeType,
      isDirectory: item.isDirectory,
      parentId: item.parentId,
    })
      .then(() => listRecentItems(50).then(setRecentItems))
      .catch(() => {});

    if (item.isDirectory) {
      openFolder(item.id, item.name);
    } else {
      setPreviewItem(item);
    }
  }

  async function handleToggleFavorite(item: CloudFile) {
    const key = `${item.providerId}:${item.id}`;
    try {
      if (favoriteKeys.has(key)) {
        await removeFavorite(item.providerId, item.id);
        setFavorites((prev) =>
          prev.filter((f) => !(f.providerId === item.providerId && f.remoteItemId === item.id)),
        );
      } else {
        const added = await addFavorite({
          providerId: item.providerId,
          remoteItemId: item.id,
          displayName: item.name,
          isDirectory: item.isDirectory,
          parentId: item.parentId,
        });
        setFavorites((prev) => [added, ...prev]);
      }
    } catch (err) {
      setNotice(extractErrorMessage(err, "Could not update favorites."));
    }
  }

  async function handleOpenRemoteShortcut(
    providerId: string,
    remoteItemId: string,
    displayName: string,
    isDirectory: boolean,
  ) {
    setNotice(null);
    try {
      const meta = await vfsGetMetadata({ providerId, itemId: remoteItemId });
      if (isDirectory || meta.isDirectory) {
        openSection({
          section: "provider",
          title: meta.name,
          providerId,
          folderId: meta.id,
          breadcrumbs: [{ id: meta.id, label: meta.name }],
        });
      } else {
        setPreviewItem(meta);
      }
    } catch (err) {
      setNotice(
        `'${displayName}' is no longer reachable remotely (${extractErrorMessage(err)}).`,
      );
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
    onGoBack: goBack,
    onGoForward: goForward,
    onNewTab: newTab,
    onRefresh: () => {
      forceRefreshRef.current = true;
      triggerRefresh();
    },
    onNextTab: () => cycleTab(1),
    onPrevTab: () => cycleTab(-1),
    onCloseTab: () => closeTab(activeTab.id),
  });

  dropTargetRef.current = {
    canWriteHere,
    providerId: activeTab.providerId,
    folderId: activeTab.folderId,
    partitionId: activeTab.partitionId,
  };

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

  const isGlobalSearchActive = searchQuery.trim().length > 0 && searchScope === "global";

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-canvas text-ink">
      <TitleBar />

      {osDropActive ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-canvas/85">
          <div className="border-2 border-dashed border-accent bg-panel px-8 py-6 text-center">
            <i aria-hidden="true" className="fa-solid fa-cloud-arrow-up text-2xl text-accent" />
            <p className="mt-2 text-sm font-medium text-ink">
              {canWriteHere
                ? `Drop files to stream directly into ${activeTab.title}`
                : "Open a writable cloud folder to upload dropped files"}
            </p>
          </div>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <Sidebar
          activeTransfersCount={activeTransfersCount}
          onDropOnTarget={handleDropOnTarget}
          onEditPartition={(part) => setEditingPartition(part)}
          onOpenConnect={() => setConnectOpen(true)}
          onOpenNewPartition={() => setWizardOpen(true)}
          partitions={partitions}
          providers={providers}
        />

        <div className="flex min-w-0 flex-1 flex-col">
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
          onRefresh={() => {
            forceRefreshRef.current = true;
            triggerRefresh();
          }}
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
          <div className="flex items-center gap-2">
            {activeTab.section === "trash" && selectedItems.length === 1 && activeTab.providerId ? (
              <button
                className="border border-line px-2 py-0.5 text-[11px] hover:border-accent"
                onClick={() => {
                  void vfsRestore({
                    providerId: activeTab.providerId!,
                    itemId: selectedItems[0].id,
                  })
                    .then(triggerRefresh)
                    .catch((err) => setNotice(extractErrorMessage(err, "Restore failed.")));
                }}
                type="button"
              >
                Restore Selected
              </button>
            ) : null}
            {activePartition?.isReadOnly ? (
              <span className="border border-line px-2 py-0.5 text-[10px] text-warning">
                Read-Only Partition
              </span>
            ) : null}
          </div>
        </div>

        {skippedSearchProviders.length > 0 ? (
          <div className="border-b border-line bg-panel px-4 py-1.5 text-[11px] text-muted">
            Global search skipped:{" "}
            {skippedSearchProviders.map((s) => `${s.displayName} (${s.reason})`).join("; ")}
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {isGlobalSearchActive ||
            activeTab.section === "provider" ||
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
            ) : activeTab.section === "favorites" ? (
              <FavoritesView
                favorites={favorites}
                onOpenFavorite={(fav) =>
                  void handleOpenRemoteShortcut(
                    fav.providerId,
                    fav.remoteItemId,
                    fav.displayName,
                    fav.isDirectory,
                  )
                }
                onRemoveFavorite={(fav) =>
                  void removeFavorite(fav.providerId, fav.remoteItemId).then(() =>
                    setFavorites((prev) => prev.filter((x) => x.id !== fav.id)),
                  )
                }
                providerLabels={providerLabels}
              />
            ) : activeTab.section === "recent" ? (
              <RecentView
                onOpenRecent={(rec) =>
                  void handleOpenRemoteShortcut(
                    rec.providerId,
                    rec.remoteItemId,
                    rec.displayName,
                    rec.isDirectory,
                  )
                }
                providerLabels={providerLabels}
                recent={recentItems}
              />
            ) : activeTab.section === "transfers" ? (
              <TransferCentre
                jobs={transfers}
                onCancel={(id) => void cancelTransfer(id)}
                onClearCompleted={() =>
                  void clearCompletedTransfers().then(() => listTransfers().then(setTransfers))
                }
                onPause={(id) =>
                  void pauseTransfer(id).catch((err) =>
                    setNotice(extractErrorMessage(err, "Pause unsupported.")),
                  )
                }
                onResume={(id) =>
                  void resumeTransfer(id).catch((err) =>
                    setNotice(extractErrorMessage(err, "Resume failed.")),
                  )
                }
                onRetry={(id) =>
                  void retryTransfer(id)
                    .then(() => listTransfers().then(setTransfers))
                    .catch((err) => setNotice(extractErrorMessage(err, "Retry failed.")))
                }
                providerLabels={providerLabels}
                speeds={transferSpeeds}
              />
            ) : activeTab.section === "home" ? (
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
                    <dd className="select-text font-mono text-[13px]">{identity?.terminalId ?? "—"}</dd>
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

                <section className="mt-8 max-w-2xl">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-medium text-ink">
                      Direct Cloud Windows (No API Key Required)
                    </h2>
                    <span className="text-[11px] text-muted">Sign in with your own account</span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {(
                      [
                        { id: "google_drive", label: "Google Drive", icon: "fa-brands fa-google-drive" },
                        { id: "onedrive", label: "OneDrive", icon: "fa-solid fa-cloud" },
                        { id: "dropbox", label: "Dropbox", icon: "fa-brands fa-dropbox" },
                        { id: "terabox", label: "TeraBox", icon: "fa-solid fa-box-archive" },
                      ] as const
                    ).map((portal) => (
                      <button
                        key={portal.id}
                        className="flex items-center gap-2 border border-line bg-panel px-3 py-2.5 text-left text-xs text-ink hover:border-accent"
                        onClick={() =>
                          void openCloudPortal(portal.id).catch((err) =>
                            setNotice(extractErrorMessage(err, "Could not open cloud portal.")),
                          )
                        }
                        type="button"
                      >
                        <i aria-hidden="true" className={`${portal.icon} text-accent`} />
                        <span>{portal.label}</span>
                      </button>
                    ))}
                  </div>
                </section>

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
            ) : activeTab.section === "settings" ? (
              <SettingsView
                initialSettings={appSettings}
                onSettingsSaved={(saved) => setAppSettings(saved)}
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
            isExplorerSection || activeTab.section === "trash" || isGlobalSearchActive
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
      </div>

      <ContextMenu
        isFavorite={
          contextMenu ? favoriteKeys.has(`${contextMenu.item.providerId}:${contextMenu.item.id}`) : false
        }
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
        onToggleFavorite={(item) => void handleToggleFavorite(item)}
        state={contextMenu}
      />

      <ConflictDialog
        fileName={conflictPrompt?.fileName ?? null}
        onResolve={(choice, applyToAll) => {
          setConflictPrompt(null);
          conflictResolverRef.current?.({ choice, applyToAll });
          conflictResolverRef.current = null;
        }}
        remainingCount={conflictPrompt?.remainingCount ?? 0}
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

      <dialog
        ref={closeDialogRef}
        aria-labelledby="close-confirm-title"
        className="m-auto w-full max-w-md border border-line bg-panel p-5 text-ink"
        onClose={() => {
          if (closeDialogRef.current) closeDialogRef.current.returnValue = "";
          setCloseConfirmCount(null);
        }}
      >
        <h2 id="close-confirm-title" className="text-base font-medium">
          Active Cloud Transfers
        </h2>
        <p className="mt-2 text-xs leading-5 text-muted">
          {closeConfirmCount ?? 0} cloud transfer{(closeConfirmCount ?? 0) === 1 ? "" : "s"}{" "}
          still running in the background. Exiting now will interrupt active transfers.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            className="border border-line px-3 py-1.5 text-xs hover:border-accent"
            onClick={() => closeDialogRef.current?.close("cancel")}
            type="button"
          >
            Keep Running
          </button>
          <button
            className="border border-danger bg-danger px-3 py-1.5 text-xs text-white hover:opacity-90"
            onClick={() => void confirmAppExit()}
            type="button"
          >
            Exit Anyway
          </button>
        </div>
      </dialog>
    </div>
  );
}
