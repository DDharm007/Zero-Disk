import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { listen } from "@tauri-apps/api/event";
import { ContextMenu, type ContextMenuState } from "../components/context-menu/ContextMenu";
import {
  FolderContextMenu,
  type FolderContextMenuState,
  type NewItemTemplateKind,
} from "../components/context-menu/FolderContextMenu";
import {
  ConflictDialog,
  generateKeepBothName,
  type ConflictChoice,
} from "../components/dialogs/ConflictDialog";
import { PromptDialog, type PromptDialogMode } from "../components/dialogs/PromptDialog";
import { FileExplorer } from "../components/file-explorer/FileExplorer";
import { PropertiesPanel } from "../components/file-explorer/PropertiesPanel";
import { TitleBar } from "../components/layout/TitleBar";
import { PreviewDialog } from "../components/preview/PreviewDialog";
import { Sidebar } from "../components/sidebar/Sidebar";
import { Toolbar } from "../components/toolbar/Toolbar";
import { NotepadModal } from "../features/apps/NotepadModal";
import {
  detectStudioKind,
  OfficePdfStudio,
  type StudioKind,
} from "../features/apps/OfficePdfStudio";
import {
  buildDocxBytes,
  buildPptxBytes,
  buildSpreadsheetBytes,
  createStarterPdfBytes,
  uint8ToBase64,
} from "../features/apps/officeCodecs";
import { driveLettersForProviders, PowerShellView } from "../features/apps/PowerShellView";
import { FavoritesView, RecentView } from "../features/favorites/FavoritesAndRecentView";
import { PartitionDetailsDialog } from "../features/partitions/PartitionDetailsDialog";
import { PartitionWizardDialog } from "../features/partitions/PartitionWizardDialog";
import { ProviderDialog } from "../features/providers/ProviderDialog";
import { applyThemePreference, SettingsView } from "../features/settings/SettingsView";
import { CommitCenterView } from "../features/commits/CommitCenterView";
import { TransferCentre } from "../features/transfers/TransferCentre";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import {
  addFavorite,
  agentCopySameProvider,
  agentCreateDir,
  agentDelete,
  agentMove,
  agentRename,
  agentWriteFileBytes,
  beginPortalLogin,
  browserWebviewAction,
  cancelTransfer,
  checkPortalLoginStatus,
  clearCompletedTransfers,
  commitPendingOps,
  confirmAppExit,
  connectCloudPortal,
  disconnectProvider,
  enqueueCrossProviderTransfer,
  extractErrorMessage,
  getCommitStats,
  getIdentity,
  getSettings,
  hideEmbeddedPortals,
  listCommitOps,
  listConnectedProviders,
  listFavorites,
  listPartitions,
  listRecentItems,
  listTransfers,
  navigateBrowserWebview,
  openBrowserWindow,
  openProductivityWindow,
  pauseTransfer,
  pickAndDownloadFile,
  pickAndUploadFiles,
  pingBackend,
  recordRecentItem,
  removeFavorite,
  resumeTransfer,
  retryTransfer,
  showBrowserWebview,
  showEmbeddedPortal,
  updateSettings,
  uploadLocalPaths,
  type CloudPortalKind,
  vfsGetMetadata,
  vfsGlobalSearch,
  vfsListDir,
  vfsListTrash,
  vfsRestore,
  vfsSearch,
} from "../services/ipc";
import { useExplorerStore } from "../stores/explorerStore";
import { useTransferStore } from "../stores/transferStore";
import type { CommitOpRecord, CommitStats } from "../types/commits";
import type { FavoriteRecord, RecentItemRecord, SkippedSearchProvider } from "../types/favorites";
import type { CloudFile, ProviderType } from "../types/filesystem";
import type { TerminalIdentity } from "../types/identity";
import type { PartitionView } from "../types/partitions";
import type { ProviderRecord } from "../types/providers";
import type { AppSettings } from "../types/settings";
import type { TransferJobRecord, TransferProgressEvent } from "../types/transfers";
import { formatBytes, providerIconClass } from "../utils/format";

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
  const viewMode = activeTab.viewMode;
  const setViewMode = useExplorerStore((s) => s.setViewMode);
  const sortBy = activeTab.sortBy;
  const sortDirection = activeTab.sortDirection;
  const setSort = useExplorerStore((s) => s.setSort);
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
  const [connectInitialProvider, setConnectInitialProvider] = useState<ProviderType | null>(null);
  const [connectUpgradeNotice, setConnectUpgradeNotice] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingPartition, setEditingPartition] = useState<PartitionView | null>(null);
  const [backendConnected, setBackendConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [items, setItems] = useState<CloudFile[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingDir, setLoadingDir] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dirError, setDirError] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState>(null);
  const [folderMenu, setFolderMenu] = useState<FolderContextMenuState>(null);
  const [previewItem, setPreviewItem] = useState<CloudFile | null>(null);
  const [notepadState, setNotepadState] = useState<{ open: boolean; item: CloudFile | null }>({
    open: false,
    item: null,
  });
  const [studioState, setStudioState] = useState<{
    open: boolean;
    kind: StudioKind | null;
    item: CloudFile | null;
  }>({ open: false, kind: null, item: null });
  const [lastDeletedItems, setLastDeletedItems] = useState<CloudFile[]>([]);
  const [portalAuthError, setPortalAuthError] = useState<string | null>(null);
  const [promptMode, setPromptMode] = useState<PromptDialogMode>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [commitOps, setCommitOps] = useState<CommitOpRecord[]>([]);
  const [commitStats, setCommitStats] = useState<CommitStats | null>(null);
  const [closeConfirmCount, setCloseConfirmCount] = useState<number | null>(null);
  const [osDropActive, setOsDropActive] = useState(false);
  const [browserUrl, setBrowserUrl] = useState("https://app.koofr.net/");
  const [browserInput, setBrowserInput] = useState("https://app.koofr.net/");
  const browserUrlRef = useRef("https://app.koofr.net/");
  browserUrlRef.current = browserUrl;
  const closeDialogRef = useRef<HTMLDialogElement>(null);
  const portalHostRef = useRef<HTMLDivElement>(null);
  const browserHostRef = useRef<HTMLDivElement>(null);
  const forceRefreshRef = useRef(false);
  const completingPortalRef = useRef<string | null>(null);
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

  const completeVerifiedPortalLogin = useCallback(
    async (portal: CloudPortalKind) => {
      if (completingPortalRef.current === portal) return;
      completingPortalRef.current = portal;
      try {
        await hideEmbeddedPortals().catch(() => {});
        const record = await connectCloudPortal(portal);
        setPortalAuthError(null);
        setNotice(null);
        setProviders((prev) =>
          prev.some((p) => p.id === record.id)
            ? prev.map((p) => (p.id === record.id ? record : p))
            : [...prev, record],
        );
        openSection({
          section: "portal",
          title: `${record.displayName} Web`,
          providerId: record.id,
          folderId: portal,
          breadcrumbs: [{ id: portal, label: `${record.displayName} Web` }],
        });
      } catch (err) {
        setPortalAuthError(extractErrorMessage(err, "Cloud login verification failed."));
      } finally {
        completingPortalRef.current = null;
      }
    },
    [openSection],
  );

  const refreshCommits = useCallback(async () => {
    try {
      const [ops, stats] = await Promise.all([listCommitOps(null, 100), getCommitStats(null)]);
      setCommitOps(ops);
      setCommitStats(stats);
    } catch {
      // Ignore commit poll errors when running headless frontend tests.
    }
  }, []);

  const handleToggleAutoCommit = useCallback(
    async (nextAutoCommit: boolean) => {
      if (!appSettings) return;
      const saved = await updateSettings({ ...appSettings, autoCommit: nextAutoCommit });
      setAppSettings(saved);
      if (nextAutoCommit) {
        const report = await commitPendingOps(null);
        if (report.attempted > 0) {
          forceRefreshRef.current = true;
          triggerRefresh();
        }
      }
      await refreshCommits();
    },
    [appSettings, refreshCommits, triggerRefresh],
  );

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
          loadedOps,
          loadedCommitStats,
        ] = await Promise.all([
          pingBackend(),
          getIdentity(),
          listConnectedProviders(),
          listPartitions(),
          listTransfers(),
          getSettings(),
          listFavorites(),
          listRecentItems(50),
          listCommitOps(null, 100).catch(() => [] as CommitOpRecord[]),
          getCommitStats(null).catch(() => null),
        ]);
        if (cancelled) return;
        setBackendConnected(ping.ok);
        setIdentity(loaded);
        setProviders(connected);
        setPartitions(loadedPartitions);
        setTransfers(loadedTransfers);
        setFavorites(loadedFavs);
        setRecentItems(loadedRecent);
        setCommitOps(loadedOps);
        setCommitStats(loadedCommitStats);
        setAppSettings(settings);
        applyThemePreference(settings.theme);
      } catch (error) {
        if (cancelled) return;
        setBackendConnected(false);
        setNotice(extractErrorMessage(error, "Could not reach the backend."));
      }
    }
    void loadBoot();
    let unlistenProgress: (() => void) | undefined;
    let unlistenState: (() => void) | undefined;
    let unlistenClose: (() => void) | undefined;
    let unlistenNavigate: (() => void) | undefined;
    let unlistenDragDrop: (() => void) | undefined;
    let unlistenPortalVerified: (() => void) | undefined;
    let unlistenPortalError: (() => void) | undefined;
    let unlistenCommitUpdated: (() => void) | undefined;

    void listen<TransferProgressEvent>("transfer://progress", (event) => {
      applyTransferProgress(event.payload);
    }).then((fn) => {
      unlistenProgress = fn;
    });
    void listen<string>("commit://updated", () => {
      void refreshCommits();
    }).then((fn) => {
      unlistenCommitUpdated = fn;
    });
    let unlistenBrowserUrl: (() => void) | undefined;
    void listen<string>("browser://url-changed", (event) => {
      setBrowserUrl(event.payload);
      setBrowserInput(event.payload);
    }).then((fn) => {
      unlistenBrowserUrl = fn;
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
    void listen<{ portal: CloudPortalKind; url: string }>("portal-auth-verified", (event) => {
      void completeVerifiedPortalLogin(event.payload.portal);
    }).then((fn) => {
      unlistenPortalVerified = fn;
    });
    void listen<{ portal: CloudPortalKind; message: string }>("portal-auth-error", (event) => {
      setPortalAuthError(event.payload.message);
    }).then((fn) => {
      unlistenPortalError = fn;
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
      unlistenPortalVerified?.();
      unlistenPortalError?.();
      unlistenCommitUpdated?.();
      unlistenBrowserUrl?.();
    };
  }, [applyTransferProgress, applyTransferState, openSection, refreshCommits, setTransfers, triggerRefresh]);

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
    if (refreshNonce > 0) {
      void listConnectedProviders().then(setProviders).catch(() => {});
    }
  }, [loadExplorerItems, refreshNonce]);

  const activeProvider = useMemo(
    () =>
      activeTab.providerId
        ? providers.find((p) => p.id === activeTab.providerId) ?? null
        : null,
    [activeTab.providerId, providers],
  );
  const activePortalKey = activeProvider?.providerType.startsWith("portal_")
    ? activeProvider.providerType.replace("portal_", "")
    : null;
  const openActiveWebPortal =
    activeProvider && activePortalKey
      ? () =>
          openSection({
            section: "portal",
            title: `${activeProvider.displayName} Web`,
            providerId: activeProvider.id,
            folderId: activePortalKey,
            breadcrumbs: [{ id: activePortalKey, label: `${activeProvider.displayName} Web` }],
          })
      : undefined;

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

  const anyModalOpen =
    connectOpen ||
    wizardOpen ||
    editingPartition !== null ||
    promptMode !== null ||
    previewItem !== null ||
    notepadState.open ||
    studioState.open ||
    conflictPrompt !== null ||
    closeConfirmCount !== null;

  useEffect(() => {
    if ((activeTab.section !== "portal" && activeTab.section !== "portal_login") || anyModalOpen) {
      if (activeTab.section !== "browser") {
        void hideEmbeddedPortals().catch(() => {});
      }
      return;
    }

    const host = portalHostRef.current;
    if (!host) return;

    let rafId = 0;
    const syncBounds = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = host.getBoundingClientRect();
        if (rect.width < 100 || rect.height < 100) return;
        void showEmbeddedPortal({
          portal: activeTab.folderId,
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          mode: activeTab.section === "portal_login" ? "login" : "web",
        })
          .then(() => setNotice(null))
          .catch((err) => setNotice(extractErrorMessage(err, "Failed to display cloud view.")));
      });
    };

    const observer = new ResizeObserver(syncBounds);
    observer.observe(host);
    window.addEventListener("resize", syncBounds);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, [activeTab.section, activeTab.folderId, anyModalOpen]);

  useEffect(() => {
    if (activeTab.section !== "browser" || anyModalOpen) {
      if (activeTab.section !== "portal" && activeTab.section !== "portal_login") {
        void hideEmbeddedPortals().catch(() => {});
      }
      return;
    }

    const host = browserHostRef.current;
    if (!host) return;

    let rafId = 0;
    const syncBounds = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = host.getBoundingClientRect();
        if (rect.width < 100 || rect.height < 100) return;
        void showBrowserWebview({
          url: browserUrlRef.current,
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        })
          .then((resolved) => {
            if (resolved) {
              setBrowserUrl(resolved);
              setBrowserInput(resolved);
            }
          })
          .catch((err) => setNotice(extractErrorMessage(err, "Failed to display Web Browser.")));
      });
    };

    syncBounds();
    const observer = new ResizeObserver(syncBounds);
    observer.observe(host);
    window.addEventListener("resize", syncBounds);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
    };
  }, [activeTab.section, anyModalOpen]);

  useEffect(() => {
    if (activeTab.section !== "portal_login" || anyModalOpen) return;
    const portal = activeTab.folderId as CloudPortalKind;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await checkPortalLoginStatus(portal);
        if (cancelled) return;
        if (res.verified) {
          await completeVerifiedPortalLogin(portal);
        } else if (res.error) {
          setPortalAuthError(res.error);
        }
      } catch {
        // Ignore transient poll errors while sign-in page navigates
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeTab.section, activeTab.folderId, anyModalOpen, completeVerifiedPortalLogin]);

  function portalTitleForKind(portal: CloudPortalKind): string {
    switch (portal) {
      case "google_drive":
        return "Google Drive";
      case "onedrive":
        return "OneDrive";
      case "dropbox":
        return "Dropbox";
      case "terabox":
        return "TeraBox";
    }
  }

  async function handleConnectPortal(portal: CloudPortalKind) {
    setNotice(null);
    setPortalAuthError(null);
    const existing = providers.find((p) => p.providerType === `portal_${portal}`);
    if (existing) {
      openSection({
        section: "portal",
        title: `${existing.displayName} Web`,
        providerId: existing.id,
        folderId: portal,
        breadcrumbs: [{ id: portal, label: `${existing.displayName} Web` }],
      });
      return;
    }
    try {
      await beginPortalLogin(portal);
      const label = portalTitleForKind(portal);
      openSection({
        section: "portal_login",
        title: `Sign in — ${label}`,
        providerId: null,
        folderId: portal,
        breadcrumbs: [{ id: portal, label: `Sign in to ${label}` }],
      });
    } catch (err) {
      setNotice(extractErrorMessage(err, "Could not open cloud sign-in."));
    }
  }

  function openCloudDrive(p: ProviderRecord) {
    const isPortal = p.providerType.startsWith("portal_");
    if (!isPortal) {
      const rootId = p.rootIdentifier || "root";
      openSection({
        section: "provider",
        title: p.displayName,
        providerId: p.id,
        folderId: rootId,
        breadcrumbs: [{ id: rootId, label: p.displayName }],
      });
      return;
    }

    const portalKey = p.providerType.replace("portal_", "");
    if (portalKey === "terabox") {
      openSection({
        section: "portal",
        title: `${p.displayName} Web`,
        providerId: p.id,
        folderId: portalKey,
        breadcrumbs: [{ id: portalKey, label: `${p.displayName} Web` }],
      });
      return;
    }

    const matchingNative = providers.find((other) => other.providerType === portalKey);
    if (matchingNative) {
      const rootId = matchingNative.rootIdentifier || "root";
      openSection({
        section: "provider",
        title: matchingNative.displayName,
        providerId: matchingNative.id,
        folderId: rootId,
        breadcrumbs: [{ id: rootId, label: matchingNative.displayName }],
      });
      return;
    }

    const targetType = portalKey as ProviderType;
    setConnectInitialProvider(targetType);
    setConnectUpgradeNotice(
      `${p.displayName} is currently saved as Web View Only. Connect Explorer Drive below (Access Token or OAuth App Key) so clicking ${p.displayName} opens ZeroDisk's custom Windows-style Explorer and commits changes directly to your cloud.`,
    );
    setConnectOpen(true);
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
            await agentDelete({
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
              const moveRes = await agentMove({
                providerId: destProviderId,
                itemId: item.id,
                destinationParentId: destFolderId,
                partitionId: destPartitionId,
              });
              if (moveRes.item && targetName !== moveRes.item.name) {
                await agentRename({
                  providerId: destProviderId,
                  itemId: moveRes.item.id,
                  newName: targetName,
                  partitionId: destPartitionId,
                });
              }
            } else {
              try {
                await agentCopySameProvider({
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
            await agentMove({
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

  function isNotepadEditable(name: string, mimeType = ""): boolean {
    const lower = name.toLowerCase();
    return (
      mimeType.startsWith("text/") ||
      mimeType === "application/json" ||
      [
        ".txt",
        ".md",
        ".log",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".ini",
        ".cfg",
        ".ps1",
        ".psm1",
        ".sh",
        ".bat",
        ".cmd",
        ".xml",
        ".html",
        ".css",
        ".js",
        ".ts",
        ".tsx",
        ".jsx",
        ".rs",
        ".py",
        ".sql",
        ".env",
      ].some((ext) => lower.endsWith(ext))
    );
  }

  function openFileInBestApp(item: CloudFile) {
    const studioKind = detectStudioKind(item.name, item.mimeType);
    if (studioKind) {
      setStudioState({ open: true, kind: studioKind, item });
      return;
    }
    if (isNotepadEditable(item.name, item.mimeType)) {
      setNotepadState({ open: true, item });
      return;
    }
    setPreviewItem(item);
  }

  function openPowerShellTab() {
    openSection({
      section: "powershell",
      title: "PowerShell",
      breadcrumbs: [{ id: "powershell", label: "Windows PowerShell" }],
    });
  }

  async function handleCreateTemplate(kind: NewItemTemplateKind) {
    if (kind === "folder") {
      setPromptMode({ kind: "new_folder" });
      return;
    }
    if (!activeTab.providerId || !canWriteHere) {
      setNotice("Open a writable cloud drive or folder to create a file.");
      return;
    }
    const existingNames = new Set(items.map((i) => i.name.toLowerCase()));
    const baseSpec: Record<
      Exclude<NewItemTemplateKind, "folder">,
      { base: string; ext: string; mime: string }
    > = {
      txt: { base: "New Text Document", ext: ".txt", mime: "text/plain" },
      docx: {
        base: "New Document",
        ext: ".docx",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      xlsx: {
        base: "New Spreadsheet",
        ext: ".xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      pptx: {
        base: "New Presentation",
        ext: ".pptx",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      pdf: { base: "New Document", ext: ".pdf", mime: "application/pdf" },
    };
    const spec = baseSpec[kind];
    let fileName = `${spec.base}${spec.ext}`;
    let counter = 2;
    while (existingNames.has(fileName.toLowerCase())) {
      fileName = `${spec.base} (${counter})${spec.ext}`;
      counter += 1;
    }

    setBusy(true);
    setNotice(null);
    try {
      let bytes: Uint8Array;
      if (kind === "txt") {
        bytes = new TextEncoder().encode("");
      } else if (kind === "docx") {
        bytes = await buildDocxBytes("New Document\n\n");
      } else if (kind === "xlsx") {
        bytes = buildSpreadsheetBytes({
          sheetNames: ["Sheet1"],
          sheets: { Sheet1: [["Column A", "Column B", "Total"], ["Item 1", "10", "=B2"]] },
        });
      } else if (kind === "pptx") {
        bytes = await buildPptxBytes([
          { title: "New Presentation", body: "Click to edit subtitle or bullet points" },
        ]);
      } else {
        bytes = await createStarterPdfBytes("New ZeroDisk PDF Document");
      }

      const writeRes = await agentWriteFileBytes({
        providerId: activeTab.providerId,
        parentId: activeTab.folderId,
        name: fileName,
        dataBase64: uint8ToBase64(bytes),
        mimeType: spec.mime,
        partitionId: activeTab.partitionId,
      });
      await refreshCommits();
      if (writeRes.committed && writeRes.item) {
        forceRefreshRef.current = true;
        triggerRefresh();
        openFileInBestApp(writeRes.item);
      } else {
        setNotice(`Staged '${fileName}' in Virtual RAM. Click Commit Now to sync to cloud.`);
      }
    } catch (err) {
      setNotice(extractErrorMessage(err, `Failed to create ${fileName}.`));
    } finally {
      setBusy(false);
    }
  }

  async function handleUndoDelete() {
    if (lastDeletedItems.length === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      await Promise.all(
        lastDeletedItems.map((it) =>
          vfsRestore({ providerId: it.providerId, itemId: it.id }),
        ),
      );
      setLastDeletedItems([]);
      setNotice("Restored deleted item(s) to cloud folder.");
      forceRefreshRef.current = true;
      triggerRefresh();
    } catch (err) {
      setNotice(extractErrorMessage(err, "Undo Delete failed for this provider."));
    } finally {
      setBusy(false);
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
      openFileInBestApp(item);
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
        openFileInBestApp(meta);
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
    onUndo: () => void handleUndoDelete(),
    onOpenTerminal: openPowerShellTab,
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
          onOpenConnect={() => {
            setConnectInitialProvider(null);
            setConnectUpgradeNotice(null);
            setConnectOpen(true);
          }}
          onOpenNewPartition={() => setWizardOpen(true)}
          onOpenNotepad={() => setNotepadState({ open: true, item: null })}
          onOpenProductivitySuite={(tool) =>
            void openProductivityWindow(tool).catch((err) =>
              setNotice(extractErrorMessage(err, "Could not open Productivity Suite window.")),
            )
          }
          onOpenStudio={(kind) => setStudioState({ open: true, kind, item: null })}
          onSelectProvider={openCloudDrive}
          partitions={partitions}
          pendingCommitCount={
            (commitStats?.stagedCount ?? 0) +
            (commitStats?.retryingCount ?? 0) +
            (commitStats?.failedCount ?? 0)
          }
          providers={providers}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          {isExplorerSection || activeTab.section === "trash" || isGlobalSearchActive ? (
            <>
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
                isExplorerView={isExplorerSection || activeTab.section === "trash" || isGlobalSearchActive}
                onCopy={() =>
                  setClipboard({
                    mode: "copy",
                    sourcePartitionId: activeTab.partitionId,
                    items: selectedItems,
                  })
                }
                onCreateTemplate={(kind) => void handleCreateTemplate(kind)}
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
                onDropOnBreadcrumb={(folderId, e) => {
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
                onNewFolder={() => setPromptMode({ kind: "new_folder" })}
                onOpenNotepad={() => setNotepadState({ open: true, item: null })}
                onOpenPowerShell={openPowerShellTab}
                onOpenWebPortal={openActiveWebPortal}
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

              {isExplorerSection && canWriteHere ? (
                <div className="flex h-8 shrink-0 items-center justify-between border-b border-line/70 bg-panel-2/70 px-4 text-[11px]">
                  <div className="flex items-center gap-2 text-muted">
                    <span
                      className={`inline-block h-2 w-2 rounded-full ${
                        appSettings?.autoCommit ?? true ? "bg-emerald-400" : "bg-amber-400"
                      }`}
                    />
                    <span>
                      {(appSettings?.autoCommit ?? true)
                        ? `Live Auto-Commit ON (${activeProvider?.displayName ?? "Cloud"})`
                        : "Virtual-RAM Stage Mode ON (changes queued before pushing to cloud)"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {((commitStats?.stagedCount ?? 0) + (commitStats?.retryingCount ?? 0)) > 0 ? (
                      <button
                        className="rounded border border-accent bg-accent/15 px-2 py-0.5 text-[11px] font-medium text-ink hover:bg-accent hover:text-white"
                        onClick={() => {
                          void commitPendingOps(activeTab.providerId).then((report) => {
                            if (report.succeeded > 0) {
                              forceRefreshRef.current = true;
                              triggerRefresh();
                            }
                            void refreshCommits();
                          });
                        }}
                        type="button"
                      >
                        Commit Pending (
                        {(commitStats?.stagedCount ?? 0) + (commitStats?.retryingCount ?? 0)})
                      </button>
                    ) : null}
                    <button
                      className="rounded border border-line bg-panel px-2 py-0.5 text-[11px] text-muted hover:border-accent hover:text-ink"
                      onClick={() => void handleToggleAutoCommit(!(appSettings?.autoCommit ?? true))}
                      type="button"
                    >
                      {(appSettings?.autoCommit ?? true) ? "Switch to Stage Mode" : "Switch to Live Sync"}
                    </button>
                    <button
                      className="rounded border border-line bg-panel px-2 py-0.5 text-[11px] text-accent hover:border-accent"
                      onClick={() =>
                        openSection({
                          section: "commits",
                          title: "Commit Agent",
                          breadcrumbs: [{ id: "commits", label: "Commit Agent" }],
                        })
                      }
                      type="button"
                    >
                      Commit Log
                    </button>
                  </div>
                </div>
              ) : null}

              {activeTab.section === "trash" || activePartition?.isReadOnly ? (
                <div className="flex h-8 shrink-0 items-center justify-between border-b border-line bg-panel-2 px-4">
                  <div className="flex items-center gap-2 text-[11px] text-muted">
                    {activeTab.section === "trash" ? <span>Recycle Bin / Cloud Trash</span> : null}
                    {activePartition?.isReadOnly ? (
                      <span className="rounded border border-line px-2 py-0.5 text-[10px] text-warning">
                        Read-Only Partition
                      </span>
                    ) : null}
                  </div>
                  {activeTab.section === "trash" && selectedItems.length === 1 && activeTab.providerId ? (
                    <button
                      className="rounded border border-line px-2 py-0.5 text-[11px] hover:border-accent"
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
                </div>
              ) : null}
            </>
          ) : null}

        {skippedSearchProviders.length > 0 ? (
          <div className="border-b border-line bg-panel px-4 py-1.5 text-[11px] text-muted">
            Global search skipped:{" "}
            {skippedSearchProviders.map((s) => `${s.displayName} (${s.reason})`).join("; ")}
          </div>
        ) : null}

        {notice ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-panel px-4 py-1.5 text-xs text-danger">
            <span className="truncate">{notice}</span>
            <button
              aria-label="Dismiss notification"
              className="rounded px-1.5 py-0.5 text-[11px] text-muted hover:text-ink"
              onClick={() => setNotice(null)}
              type="button"
            >
              <i aria-hidden="true" className="fa-solid fa-xmark" />
            </button>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1">
          <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {isGlobalSearchActive ||
            activeTab.section === "provider" ||
            activeTab.section === "partition" ||
            activeTab.section === "trash" ? (
              <FileExplorer
                canWrite={canWriteHere}
                error={dirError}
                hasNextPage={nextCursor !== null}
                items={items}
                loading={loadingDir}
                loadingMore={loadingMore}
                onBackgroundContextMenu={(x, y) => setFolderMenu({ x, y, open: true })}
                onContextMenu={(item, x, y) => setContextMenu({ item, x, y, open: true })}
                onCreateTemplate={(kind) => void handleCreateTemplate(kind)}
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
                onNewFolder={() => setPromptMode({ kind: "new_folder" })}
                onOpenItem={handleOpenItem}
                onOpenWebPortal={openActiveWebPortal}
                onRetry={() => void loadExplorerItems(null, false)}
                onUpload={() => void handleUpload()}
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
            ) : activeTab.section === "commits" ? (
              <CommitCenterView
                autoCommit={appSettings?.autoCommit ?? true}
                onRefresh={refreshCommits}
                onToggleAutoCommit={handleToggleAutoCommit}
                operations={commitOps}
                providers={providers}
                stats={commitStats}
              />
            ) : activeTab.section === "powershell" ? (
              <PowerShellView
                onMutated={triggerRefresh}
                onOpenCloudFile={handleOpenItem}
                providers={providers}
              />
            ) : activeTab.section === "home" ? (
              <div className="min-h-0 flex-1 overflow-auto px-8 py-7">
                <div className="mx-auto max-w-5xl">
                  {providers.length > 0 ? (
                    <section>
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                          Cloud Drives ({providers.length})
                        </h2>
                        <button
                          className="inline-flex items-center gap-1.5 rounded-lg border border-line/80 bg-panel px-3 py-1.5 text-xs text-ink transition-colors hover:border-accent"
                          onClick={() => {
                            setConnectInitialProvider(null);
                            setConnectUpgradeNotice(null);
                            setConnectOpen(true);
                          }}
                          type="button"
                        >
                          <i aria-hidden="true" className="fa-solid fa-plus text-[10px] text-accent" />
                          <span>Connect Cloud</span>
                        </button>
                      </div>
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {(() => {
                          const driveLetters = new Map(
                            driveLettersForProviders(providers).map((d) => [d.provider.id, d.letter]),
                          );
                          return providers.map((p) => {
                            const total = p.totalBytes ?? 0;
                            const used = p.usedBytes ?? 0;
                            const hasQuota = total > 0;
                            const free = hasQuota ? Math.max(0, total - used) : 0;
                            const pct = hasQuota ? Math.min(100, Math.round((used / total) * 100)) : 0;
                            const isPortal = p.providerType.startsWith("portal_");
                            const portalKey = isPortal
                              ? p.providerType.replace("portal_", "")
                              : "";
                            const letter = driveLetters.get(p.id);

                            return (
                              <div
                                key={p.id}
                                className="group relative flex items-center gap-3.5 rounded-2xl border border-line/80 bg-panel p-4 transition-all hover:border-accent/60"
                              >
                                <button
                                  className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                                  onClick={() => openCloudDrive(p)}
                                  type="button"
                                >
                                  <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-line/80 bg-panel-2">
                                    <i
                                      aria-hidden="true"
                                      className={`${providerIconClass(p.providerType)} text-xl text-accent`}
                                    />
                                    <img
                                      alt=""
                                      className="pointer-events-none absolute -top-1.5 -left-1.5 h-5 w-5 rounded-xs object-contain"
                                      draggable={false}
                                      src="/zerodisk-logo.png"
                                    />
                                  </div>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center justify-between gap-2 pr-6">
                                      <span className="truncate text-sm font-medium text-ink">
                                        {p.displayName}
                                      </span>
                                      {isPortal ? (
                                        <span className="rounded border border-amber-500/40 bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-300">
                                          {portalKey === "terabox" ? "Web View" : "Switch to Explorer"}
                                        </span>
                                      ) : letter ? (
                                        <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-muted">
                                          {letter}:
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                                      <div
                                        className={`h-full rounded-full transition-all ${
                                          hasQuota
                                            ? pct >= 90
                                              ? "bg-danger"
                                              : "bg-accent"
                                            : "bg-accent/55"
                                        }`}
                                        style={{ width: hasQuota ? `${pct}%` : "100%" }}
                                      />
                                    </div>
                                    <div className="mt-1.5 truncate text-[11px] text-muted">
                                      {hasQuota
                                        ? `${formatBytes(free)} free of ${formatBytes(total)}`
                                        : isPortal
                                          ? portalKey === "terabox"
                                            ? "Browser web session · connected"
                                            : "Web session only · click to switch to Explorer"
                                          : `${p.accountIdentifier} · ${p.connectionStatus}`}
                                    </div>
                                  </div>
                                </button>

                                <button
                                  aria-label={`Disconnect ${p.displayName}`}
                                  className="absolute top-3 right-3 rounded p-1 text-xs text-muted opacity-65 transition-opacity hover:text-danger group-hover:opacity-100"
                                  onClick={() => void onDisconnect(p.id)}
                                  title={`Disconnect ${p.displayName}`}
                                  type="button"
                                >
                                  <i aria-hidden="true" className="fa-solid fa-xmark" />
                                </button>
                              </div>
                            );
                          });
                        })()}
                      </div>
                    </section>
                  ) : (
                    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-4 text-center">
                      <img
                        alt="ZeroDisk"
                        className="h-14 w-14 object-contain opacity-90"
                        draggable={false}
                        src="/zerodisk-logo.png"
                      />
                      <div>
                        <p className="text-sm font-medium text-ink">No cloud drives connected</p>
                        <p className="mt-1 text-xs text-muted">
                          Connect Koofr or Nextcloud (zero API keys required) to mount a ZeroDisk
                          virtual SSD drive.
                        </p>
                      </div>
                      <button
                        className="rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90"
                        onClick={() => {
                          setConnectInitialProvider(null);
                          setConnectUpgradeNotice(null);
                          setConnectOpen(true);
                        }}
                        type="button"
                      >
                        Connect Nextcloud / Koofr
                      </button>
                    </div>
                  )}

                  {partitions.length > 0 ? (
                    <section className="mt-7">
                      <div className="flex items-center justify-between">
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted">
                          Virtual Partitions ({partitions.length})
                        </h2>
                      </div>
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {partitions.map((part) => {
                          const total = part.quotaBytes;
                          const used = part.usedBytes + part.reservedBytes;
                          const free = Math.max(0, total - used);
                          const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;

                          return (
                            <div
                              key={part.id}
                              className="group relative flex items-center gap-3.5 rounded-2xl border border-line/80 bg-panel p-4 transition-all hover:border-accent/60"
                            >
                              <button
                                className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                                onClick={() =>
                                  openSection({
                                    section: "partition",
                                    title: part.name,
                                    providerId: part.providerId,
                                    partitionId: part.id,
                                    folderId: part.remoteRootId,
                                    breadcrumbs: [{ id: part.remoteRootId, label: part.name }],
                                  })
                                }
                                type="button"
                              >
                                <div className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-line bg-panel-2">
                                  <i aria-hidden="true" className="fa-solid fa-hard-drive text-xl text-accent" />
                                  <img
                                    alt=""
                                    className="pointer-events-none absolute -top-1.5 -left-1.5 h-5 w-5 rounded-xs object-contain"
                                    draggable={false}
                                    src="/zerodisk-logo.png"
                                  />
                                </div>
                                <div className="min-w-0 flex-1">
                                  <div className="truncate pr-6 text-sm font-medium text-ink">
                                    {part.name}
                                  </div>
                                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                                    <div
                                      className={`h-full rounded-full transition-all ${pct >= 90 ? "bg-danger" : "bg-accent"}`}
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                  <div className="mt-1 truncate text-[11px] text-muted">
                                    {formatBytes(free)} free of {formatBytes(total)}
                                    {part.isReadOnly ? " · Read-Only" : ""}
                                  </div>
                                </div>
                              </button>
                              <button
                                aria-label={`Settings for ${part.name}`}
                                className="absolute top-3 right-3 rounded p-1 text-xs text-muted opacity-0 transition-opacity hover:text-ink group-hover:opacity-100"
                                onClick={() => setEditingPartition(part)}
                                title="Partition settings"
                                type="button"
                              >
                                <i aria-hidden="true" className="fa-solid fa-sliders" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                </div>
              </div>
            ) : activeTab.section === "portal_login" ? (
              <div className="flex min-h-0 flex-1 flex-col bg-canvas">
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line/70 bg-panel/95 px-4 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-xs text-accent">
                      <i aria-hidden="true" className="fa-solid fa-lock" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium text-ink">
                        Sign in to {portalTitleForKind(activeTab.folderId as CloudPortalKind)} to connect your drive
                      </div>
                      <div
                        className={`truncate text-[11px] ${
                          portalAuthError ? "text-danger" : "text-muted"
                        }`}
                      >
                        {portalAuthError ??
                          "Complete login below — your cloud drive will connect and open automatically once signed in."}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
                      onClick={() => {
                        const portal = activeTab.folderId as CloudPortalKind;
                        void checkPortalLoginStatus(portal)
                          .then((res) => {
                            if (res.verified) {
                              void completeVerifiedPortalLogin(portal);
                            } else if (res.error) {
                              setPortalAuthError(res.error);
                            } else {
                              setPortalAuthError(
                                "Sign-in not completed yet — finish logging into your account below first.",
                              );
                            }
                          })
                          .catch((err) =>
                            setPortalAuthError(
                              extractErrorMessage(err, "Could not verify sign-in status."),
                            ),
                          );
                      }}
                      type="button"
                    >
                      Verify &amp; Connect
                    </button>
                    <button
                      className="rounded-lg border border-line/80 bg-panel-2 px-3 py-1 text-xs text-ink transition-colors hover:border-accent"
                      onClick={() => void handleConnectPortal(activeTab.folderId as CloudPortalKind)}
                      type="button"
                    >
                      Retry
                    </button>
                    <button
                      className="rounded-lg border border-line/80 bg-panel-2 px-3 py-1 text-xs text-muted transition-colors hover:text-ink"
                      onClick={() => {
                        setPortalAuthError(null);
                        void hideEmbeddedPortals().catch(() => {});
                        openSection({
                          section: "home",
                          title: "Home",
                          breadcrumbs: [{ id: "home", label: "Home" }],
                        });
                      }}
                      type="button"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
                <div
                  ref={portalHostRef}
                  className="flex min-h-0 flex-1 items-center justify-center bg-canvas text-xs text-muted"
                >
                  {anyModalOpen
                    ? "Dialog open…"
                    : `Opening ${portalTitleForKind(activeTab.folderId as CloudPortalKind)} sign-in…`}
                </div>
              </div>
            ) : activeTab.section === "browser" ? (
              <div className="flex min-h-0 flex-1 flex-col bg-canvas">
                <form
                  className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line/80 bg-panel px-3 py-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void navigateBrowserWebview(browserInput)
                      .then((resolved) => {
                        setBrowserUrl(resolved);
                        setBrowserInput(resolved);
                      })
                      .catch((err) => setNotice(extractErrorMessage(err, "Navigation failed.")));
                  }}
                >
                  <button
                    aria-label="Back"
                    className="rounded border border-line bg-panel-2 px-2 py-1 text-xs text-ink hover:border-accent"
                    onClick={() => void browserWebviewAction("back")}
                    type="button"
                  >
                    <i aria-hidden="true" className="fa-solid fa-arrow-left" />
                  </button>
                  <button
                    aria-label="Forward"
                    className="rounded border border-line bg-panel-2 px-2 py-1 text-xs text-ink hover:border-accent"
                    onClick={() => void browserWebviewAction("forward")}
                    type="button"
                  >
                    <i aria-hidden="true" className="fa-solid fa-arrow-right" />
                  </button>
                  <button
                    aria-label="Reload"
                    className="rounded border border-line bg-panel-2 px-2 py-1 text-xs text-ink hover:border-accent"
                    onClick={() => void browserWebviewAction("reload")}
                    type="button"
                  >
                    <i aria-hidden="true" className="fa-solid fa-rotate-right" />
                  </button>
                  <input
                    aria-label="Web Browser URL"
                    className="min-w-[200px] flex-1 rounded-lg border border-line bg-canvas px-3 py-1 text-xs text-ink outline-none focus:border-accent"
                    onChange={(e) => setBrowserInput(e.target.value)}
                    placeholder="Enter URL or search..."
                    value={browserInput}
                  />
                  <button
                    className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90"
                    type="submit"
                  >
                    Go
                  </button>
                  <button
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                    onClick={() => {
                      const target = "https://app.koofr.net/";
                      setBrowserInput(target);
                      setBrowserUrl(target);
                      void navigateBrowserWebview(target).catch(() => {});
                    }}
                    type="button"
                  >
                    Koofr Sign Up / In
                  </button>
                  <button
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                    onClick={() => {
                      const target = "https://app.koofr.net/app/admin/preferences/password";
                      setBrowserInput(target);
                      setBrowserUrl(target);
                      void navigateBrowserWebview(target).catch(() => {});
                    }}
                    type="button"
                  >
                    Koofr App Passwords
                  </button>
                  <button
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                    onClick={() => {
                      setConnectInitialProvider(null);
                      setConnectUpgradeNotice(null);
                      setConnectOpen(true);
                    }}
                    type="button"
                  >
                    Connect Drive
                  </button>
                  <button
                    className="rounded-lg border border-line bg-panel-2 px-2.5 py-1 text-[11px] text-ink hover:border-accent"
                    onClick={() =>
                      void openBrowserWindow(browserInput || browserUrl).catch((err) =>
                        setNotice(extractErrorMessage(err, "Could not open browser window.")),
                      )
                    }
                    type="button"
                  >
                    Pop Out Window
                  </button>
                </form>
                <div
                  ref={browserHostRef}
                  className="flex min-h-0 flex-1 items-center justify-center bg-canvas text-xs text-muted"
                >
                  {anyModalOpen ? "Dialog open…" : "Loading Web Browser…"}
                </div>
              </div>
            ) : activeTab.section === "portal" ? (
              <div
                ref={portalHostRef}
                className="flex min-h-0 flex-1 items-center justify-center bg-canvas text-xs text-muted"
              >
                {anyModalOpen ? "Dialog open…" : `Loading ${activeTab.title}…`}
              </div>
            ) : activeTab.section === "settings" ? (
              <SettingsView
                identity={identity}
                initialSettings={appSettings}
                onIdentityUpdated={(updated) => setIdentity(updated)}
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
        onDelete={(item) => {
          if (!selectedItems.some((s) => s.id === item.id)) {
            setSelection([item.id]);
            setPromptMode({ kind: "delete", itemNames: [item.name] });
          } else {
            setPromptMode({ kind: "delete", itemNames: selectedItems.map((i) => i.name) });
          }
        }}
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

      <FolderContextMenu
        canPaste={canWriteHere && (clipboard?.items.length ?? 0) > 0}
        canUndoDelete={lastDeletedItems.length > 0}
        canWrite={canWriteHere}
        onClose={() => setFolderMenu(null)}
        onCreateNew={(kind) => void handleCreateTemplate(kind)}
        onOpenNotepad={() => setNotepadState({ open: true, item: null })}
        onOpenPowerShell={openPowerShellTab}
        onPaste={() =>
          activeTab.providerId &&
          void executePaste(activeTab.providerId, activeTab.folderId, activeTab.partitionId)
        }
        onProperties={() => {
          if (!propertiesOpen) toggleProperties();
        }}
        onRefresh={() => {
          forceRefreshRef.current = true;
          triggerRefresh();
        }}
        onSetSort={(field, dir) => setSort(field, dir)}
        onSetViewMode={(mode) => setViewMode(mode)}
        onUndoDelete={() => void handleUndoDelete()}
        sortBy={sortBy}
        sortDirection={sortDirection}
        state={folderMenu}
        viewMode={viewMode}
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

      <NotepadModal
        item={notepadState.item}
        onClose={() => setNotepadState({ open: false, item: null })}
        onDownload={(item) => void handleDownload(item)}
        onSaved={() => {
          forceRefreshRef.current = true;
          triggerRefresh();
        }}
        open={notepadState.open}
        parentId={
          activeTab.providerId
            ? activeTab.folderId
            : (providers[0]?.rootIdentifier || "root")
        }
        partitionId={activeTab.partitionId}
        providerId={notepadState.item?.providerId ?? activeTab.providerId ?? providers[0]?.id ?? null}
      />

      <OfficePdfStudio
        item={studioState.item}
        kind={studioState.kind}
        onClose={() => setStudioState({ open: false, kind: null, item: null })}
        onDownload={(item) => void handleDownload(item)}
        onOpenInSuiteWindow={(k) => {
          const tool =
            k === "pdf"
              ? "zeropdf"
              : k === "word"
                ? "zerodoc"
                : k === "powerpoint"
                  ? "zeroppt"
                  : "zerogrid";
          void openProductivityWindow(tool).catch((err) =>
            setNotice(extractErrorMessage(err, "Could not open Productivity Suite window.")),
          );
        }}
        onSaved={() => {
          forceRefreshRef.current = true;
          triggerRefresh();
        }}
        open={studioState.open}
        parentId={
          activeTab.providerId
            ? activeTab.folderId
            : (providers[0]?.rootIdentifier || "root")
        }
        partitionId={activeTab.partitionId}
        providerId={studioState.item?.providerId ?? activeTab.providerId ?? providers[0]?.id ?? null}
      />

      <PromptDialog
        busy={busy}
        mode={promptMode}
        onClose={() => setPromptMode(null)}
        onConfirmDelete={() => {
          if (!activeTab.providerId) return;
          const deletedBatch = [...selectedItems];
          setBusy(true);
          void Promise.all(
            deletedBatch.map((it) =>
              agentDelete({
                providerId: it.providerId,
                itemId: it.id,
                permanent: activeTab.section === "trash",
                partitionId: activeTab.partitionId,
              }),
            ),
          )
            .then((results) => {
              const allCommitted = results.every((r) => r.committed);
              if (allCommitted && activeTab.section !== "trash" && deletedBatch.length > 0) {
                setLastDeletedItems(deletedBatch);
              }
              setPromptMode(null);
              void refreshCommits();
              if (allCommitted) {
                forceRefreshRef.current = true;
                triggerRefresh();
              } else {
                setNotice(`Staged ${results.length} delete operation(s). Click Commit Pending to apply to cloud.`);
              }
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Delete failed.")))
            .finally(() => setBusy(false));
        }}
        onConfirmNewFolder={(name) => {
          if (!activeTab.providerId) return;
          setBusy(true);
          void agentCreateDir({
            providerId: activeTab.providerId,
            parentId: activeTab.folderId,
            name,
            partitionId: activeTab.partitionId,
          })
            .then((res) => {
              setPromptMode(null);
              void refreshCommits();
              if (res.committed) {
                forceRefreshRef.current = true;
                triggerRefresh();
              } else {
                setNotice(`Staged folder '${name}'. Click Commit Pending to create it on cloud.`);
              }
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Could not create folder.")))
            .finally(() => setBusy(false));
        }}
        onConfirmRename={(itemId, newName) => {
          if (!activeTab.providerId) return;
          setBusy(true);
          void agentRename({
            providerId: activeTab.providerId,
            itemId,
            newName,
            partitionId: activeTab.partitionId,
          })
            .then((res) => {
              setPromptMode(null);
              void refreshCommits();
              if (res.committed) {
                forceRefreshRef.current = true;
                triggerRefresh();
              } else {
                setNotice(`Staged rename to '${newName}'. Click Commit Pending to sync to cloud.`);
              }
            })
            .catch((err) => setNotice(extractErrorMessage(err, "Rename failed.")))
            .finally(() => setBusy(false));
        }}
      />

      <ProviderDialog
        initialProvider={connectInitialProvider}
        onClose={() => {
          setConnectOpen(false);
          setConnectInitialProvider(null);
          setConnectUpgradeNotice(null);
        }}
        onConnected={(provider) => {
          const redundantPortal = providers.find(
            (existing) => existing.providerType === `portal_${provider.providerType}`,
          );
          if (redundantPortal) {
            void disconnectProvider(redundantPortal.id).catch(() => {});
          }
          setProviders((prev) => [
            ...prev.filter((existing) => existing.providerType !== `portal_${provider.providerType}`),
            provider,
          ]);
          openSection({
            section: "provider",
            title: provider.displayName,
            providerId: provider.id,
            folderId: provider.rootIdentifier || "root",
            breadcrumbs: [
              { id: provider.rootIdentifier || "root", label: provider.displayName },
            ],
          });
        }}
        upgradeNotice={connectUpgradeNotice}
        onRequestPortalLogin={(portal) => void handleConnectPortal(portal)}
        onPortalOpened={(record) => {
          const portalKey = record.providerType.replace("portal_", "");
          setProviders((prev) =>
            prev.some((p) => p.id === record.id)
              ? prev.map((p) => (p.id === record.id ? record : p))
              : [...prev, record],
          );
          openSection({
            section: "portal",
            title: `${record.displayName} Web`,
            providerId: record.id,
            folderId: portalKey,
            breadcrumbs: [{ id: portalKey, label: `${record.displayName} Web` }],
          });
        }}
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
