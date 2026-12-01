import { invoke } from "@tauri-apps/api/core";
import type {
  FavoriteRecord,
  GlobalSearchResult,
  RecentItemRecord,
} from "../types/favorites";
import type {
  CloudFile,
  DirectoryPage,
  PreviewPayload,
  ProviderCapabilities,
  ProviderType,
  StorageQuota,
} from "../types/filesystem";
import type { IpcPing, TerminalIdentity } from "../types/identity";
import type {
  CreatePartitionRequest,
  PartitionView,
  UpdatePartitionRequest,
} from "../types/partitions";
import type { ProviderCatalogEntry, ProviderRecord } from "../types/providers";
import type { AppSettings, SortDirection, SortField } from "../types/settings";
import type { TransferJobRecord } from "../types/transfers";
import type {
  AgentMutationResult,
  CommitBatchReport,
  CommitOpRecord,
  CommitStats,
} from "../types/commits";

export type StructuredIpcError = {
  code?: string;
  message?: string;
};

export function extractErrorMessage(error: unknown, fallback = "An unexpected error occurred."): string {
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const maybeMessage = (error as StructuredIpcError).message;
    if (typeof maybeMessage === "string" && maybeMessage.trim().length > 0) {
      return maybeMessage;
    }
  }
  return fallback;
}

export function pingBackend(): Promise<IpcPing> {
  return invoke<IpcPing>("ipc_ping");
}

export function getIdentity(): Promise<TerminalIdentity> {
  return invoke<TerminalIdentity>("get_identity");
}

export function setDisplayName(displayName: string): Promise<TerminalIdentity> {
  return invoke<TerminalIdentity>("set_display_name", { displayName });
}

export function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export function updateSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>("update_settings", { settings });
}

export function listProviderCatalog(): Promise<ProviderCatalogEntry[]> {
  return invoke<ProviderCatalogEntry[]>("list_provider_catalog");
}

export function listConnectedProviders(): Promise<ProviderRecord[]> {
  return invoke<ProviderRecord[]>("list_connected_providers");
}

export function connectWebdav(params: {
  serverUrl: string;
  username: string;
  password: string;
  displayName?: string | null;
}): Promise<ProviderRecord> {
  return invoke<ProviderRecord>("connect_webdav", {
    serverUrl: params.serverUrl,
    username: params.username,
    password: params.password,
    displayName: params.displayName ?? null,
  });
}

export function startOAuthProvider(params: {
  providerType: ProviderType;
  clientId?: string | null;
  clientSecret?: string | null;
  displayName?: string | null;
}): Promise<ProviderRecord> {
  return invoke<ProviderRecord>("start_oauth_provider", {
    providerType: params.providerType,
    clientId: params.clientId ?? null,
    clientSecret: params.clientSecret ?? null,
    displayName: params.displayName ?? null,
  });
}

export function disconnectProvider(providerId: string): Promise<void> {
  return invoke<void>("disconnect_provider", { providerId });
}

export function connectDropboxToken(params: {
  accessToken: string;
  displayName?: string | null;
}): Promise<ProviderRecord> {
  return invoke<ProviderRecord>("connect_dropbox_token", {
    accessToken: params.accessToken,
    displayName: params.displayName ?? null,
  });
}

export type CloudPortalKind = "google_drive" | "onedrive" | "dropbox" | "terabox";

export type PortalLoginStatus = {
  verified: boolean;
  currentUrl: string | null;
  error: string | null;
};

export function openCloudPortal(portal: CloudPortalKind): Promise<void> {
  return invoke<void>("open_cloud_portal", { portal });
}

export function beginPortalLogin(portal: CloudPortalKind): Promise<void> {
  return invoke<void>("begin_portal_login", { portal });
}

export function checkPortalLoginStatus(portal: CloudPortalKind): Promise<PortalLoginStatus> {
  return invoke<PortalLoginStatus>("check_portal_login_status", { portal });
}

export function connectCloudPortal(portal: CloudPortalKind): Promise<ProviderRecord> {
  return invoke<ProviderRecord>("connect_cloud_portal", { portal });
}

export function showEmbeddedPortal(params: {
  portal: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mode?: "login" | "web";
}): Promise<void> {
  return invoke<void>("show_embedded_portal", {
    portal: params.portal,
    x: params.x,
    y: params.y,
    width: params.width,
    height: params.height,
    mode: params.mode ?? null,
  });
}

export function hideEmbeddedPortals(): Promise<void> {
  return invoke<void>("hide_embedded_portals");
}

export function showBrowserWebview(params: {
  url: string;
  x: number;
  y: number;
  width: number;
  height: number;
}): Promise<string> {
  return invoke<string>("show_browser_webview", params);
}

export function navigateBrowserWebview(url: string): Promise<string> {
  return invoke<string>("navigate_browser_webview", { url });
}

export function browserWebviewAction(action: "back" | "forward" | "reload"): Promise<void> {
  return invoke<void>("browser_webview_action", { action });
}

export function openBrowserWindow(url: string): Promise<string> {
  return invoke<string>("open_browser_window", { url });
}

export function listPartitions(): Promise<PartitionView[]> {
  return invoke<PartitionView[]>("list_partitions");
}

export function createPartition(request: CreatePartitionRequest): Promise<PartitionView> {
  return invoke<PartitionView>("create_partition", { request });
}

export function updatePartition(request: UpdatePartitionRequest): Promise<PartitionView> {
  return invoke<PartitionView>("update_partition", { request });
}

export function deletePartition(partitionId: string): Promise<void> {
  return invoke<void>("delete_partition", { partitionId });
}

export function refreshPartitionUsage(partitionId: string): Promise<PartitionView> {
  return invoke<PartitionView>("refresh_partition_usage", { partitionId });
}

export function listTransfers(): Promise<TransferJobRecord[]> {
  return invoke<TransferJobRecord[]>("list_transfers");
}

export function enqueueCrossProviderTransfer(params: {
  sourceProviderId: string;
  sourceItemId: string;
  sourceName: string;
  sourcePartitionId?: string | null;
  destinationProviderId: string;
  destinationFolderId: string;
  destinationPartitionId?: string | null;
  isMove: boolean;
}): Promise<TransferJobRecord> {
  return invoke<TransferJobRecord>("enqueue_cross_provider_transfer", {
    sourceProviderId: params.sourceProviderId,
    sourceItemId: params.sourceItemId,
    sourceName: params.sourceName,
    sourcePartitionId: params.sourcePartitionId ?? null,
    destinationProviderId: params.destinationProviderId,
    destinationFolderId: params.destinationFolderId,
    destinationPartitionId: params.destinationPartitionId ?? null,
    isMove: params.isMove,
  });
}

export function pickAndUploadFiles(params: {
  destinationProviderId: string;
  destinationFolderId: string;
  destinationPartitionId?: string | null;
}): Promise<TransferJobRecord[]> {
  return invoke<TransferJobRecord[]>("pick_and_upload_files", {
    destinationProviderId: params.destinationProviderId,
    destinationFolderId: params.destinationFolderId,
    destinationPartitionId: params.destinationPartitionId ?? null,
  });
}

export function uploadLocalPaths(params: {
  paths: string[];
  destinationProviderId: string;
  destinationFolderId: string;
  destinationPartitionId?: string | null;
}): Promise<TransferJobRecord[]> {
  return invoke<TransferJobRecord[]>("upload_local_paths", {
    paths: params.paths,
    destinationProviderId: params.destinationProviderId,
    destinationFolderId: params.destinationFolderId,
    destinationPartitionId: params.destinationPartitionId ?? null,
  });
}

export function pickAndDownloadFile(params: {
  sourceProviderId: string;
  sourceItemId: string;
  sourceName: string;
}): Promise<TransferJobRecord | null> {
  return invoke<TransferJobRecord | null>("pick_and_download_file", params);
}

export function cancelTransfer(jobId: string): Promise<void> {
  return invoke<void>("cancel_transfer", { jobId });
}

export function pauseTransfer(jobId: string): Promise<void> {
  return invoke<void>("pause_transfer", { jobId });
}

export function resumeTransfer(jobId: string): Promise<void> {
  return invoke<void>("resume_transfer", { jobId });
}

export function retryTransfer(jobId: string): Promise<TransferJobRecord> {
  return invoke<TransferJobRecord>("retry_transfer", { jobId });
}

export function clearCompletedTransfers(): Promise<number> {
  return invoke<number>("clear_completed_transfers");
}

export function listFavorites(): Promise<FavoriteRecord[]> {
  return invoke<FavoriteRecord[]>("list_favorites");
}

export function addFavorite(params: {
  providerId: string;
  remoteItemId: string;
  displayName: string;
  isDirectory: boolean;
  parentId?: string | null;
}): Promise<FavoriteRecord> {
  return invoke<FavoriteRecord>("add_favorite", {
    providerId: params.providerId,
    remoteItemId: params.remoteItemId,
    displayName: params.displayName,
    isDirectory: params.isDirectory,
    parentId: params.parentId ?? null,
  });
}

export function removeFavorite(providerId: string, remoteItemId: string): Promise<void> {
  return invoke<void>("remove_favorite", { providerId, remoteItemId });
}

export function listRecentItems(limit?: number): Promise<RecentItemRecord[]> {
  return invoke<RecentItemRecord[]>("list_recent_items", { limit: limit ?? 50 });
}

export function recordRecentItem(params: {
  providerId: string;
  remoteItemId: string;
  displayName: string;
  mimeType: string;
  isDirectory: boolean;
  parentId?: string | null;
}): Promise<void> {
  return invoke<void>("record_recent_item", {
    providerId: params.providerId,
    remoteItemId: params.remoteItemId,
    displayName: params.displayName,
    mimeType: params.mimeType,
    isDirectory: params.isDirectory,
    parentId: params.parentId ?? null,
  });
}

export function vfsGlobalSearch(
  query: string,
  limitPerProvider?: number,
): Promise<GlobalSearchResult> {
  return invoke<GlobalSearchResult>("vfs_global_search", {
    query,
    limitPerProvider: limitPerProvider ?? 50,
  });
}

export function clearMetadataCache(): Promise<void> {
  return invoke<void>("clear_metadata_cache");
}

export function confirmAppExit(): Promise<void> {
  return invoke<void>("confirm_app_exit");
}

export function vfsReadFileBytes(params: {
  providerId: string;
  itemId: string;
  partitionId?: string | null;
}): Promise<PreviewPayload> {
  return invoke<PreviewPayload>("vfs_read_file_bytes", {
    providerId: params.providerId,
    itemId: params.itemId,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsWriteFileBytes(params: {
  providerId: string;
  parentId: string;
  existingItemId?: string | null;
  name: string;
  mimeType: string;
  dataBase64: string;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_write_file_bytes", {
    providerId: params.providerId,
    parentId: params.parentId,
    existingItemId: params.existingItemId ?? null,
    name: params.name,
    mimeType: params.mimeType,
    dataBase64: params.dataBase64,
    partitionId: params.partitionId ?? null,
  });
}

export type PowerShellResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwd: string;
};

export function execPowerShell(command: string, cwd?: string | null): Promise<PowerShellResult> {
  return invoke<PowerShellResult>("exec_powershell", {
    command,
    cwd: cwd ?? null,
  });
}

export function vfsGetCapabilities(providerId: string): Promise<ProviderCapabilities> {
  return invoke<ProviderCapabilities>("vfs_get_capabilities", { providerId });
}

export function vfsGetQuota(providerId: string): Promise<StorageQuota> {
  return invoke<StorageQuota>("vfs_get_quota", { providerId });
}

export function vfsListDir(params: {
  providerId: string;
  directoryId: string;
  partitionId?: string | null;
  cursor?: string | null;
  limit?: number;
  sortBy?: SortField;
  sortDirection?: SortDirection;
  forceRefresh?: boolean;
}): Promise<DirectoryPage> {
  return invoke<DirectoryPage>("vfs_list_dir", {
    providerId: params.providerId,
    directoryId: params.directoryId,
    partitionId: params.partitionId ?? null,
    cursor: params.cursor ?? null,
    limit: params.limit ?? 100,
    sortBy: params.sortBy ?? null,
    sortDirection: params.sortDirection ?? null,
    forceRefresh: params.forceRefresh ?? false,
  });
}

export function vfsListTrash(params: {
  providerId: string;
  cursor?: string | null;
  limit?: number;
}): Promise<DirectoryPage> {
  return invoke<DirectoryPage>("vfs_list_trash", {
    providerId: params.providerId,
    cursor: params.cursor ?? null,
    limit: params.limit ?? 100,
  });
}

export function vfsGetMetadata(params: {
  providerId: string;
  itemId: string;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_get_metadata", {
    providerId: params.providerId,
    itemId: params.itemId,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsCreateDir(params: {
  providerId: string;
  parentId: string;
  name: string;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_create_dir", {
    providerId: params.providerId,
    parentId: params.parentId,
    name: params.name,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsRename(params: {
  providerId: string;
  itemId: string;
  newName: string;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_rename", {
    providerId: params.providerId,
    itemId: params.itemId,
    newName: params.newName,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsDelete(params: {
  providerId: string;
  itemId: string;
  permanent?: boolean;
  partitionId?: string | null;
}): Promise<void> {
  return invoke<void>("vfs_delete", {
    providerId: params.providerId,
    itemId: params.itemId,
    permanent: params.permanent ?? false,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsRestore(params: { providerId: string; itemId: string }): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_restore", params);
}

export function vfsMove(params: {
  providerId: string;
  itemId: string;
  destinationParentId: string;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_move", {
    providerId: params.providerId,
    itemId: params.itemId,
    destinationParentId: params.destinationParentId,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsCopySameProvider(params: {
  providerId: string;
  itemId: string;
  destinationParentId: string;
  newName?: string | null;
  partitionId?: string | null;
}): Promise<CloudFile> {
  return invoke<CloudFile>("vfs_copy_same_provider", {
    providerId: params.providerId,
    itemId: params.itemId,
    destinationParentId: params.destinationParentId,
    newName: params.newName ?? null,
    partitionId: params.partitionId ?? null,
  });
}

export function vfsSearch(params: {
  providerId: string;
  query: string;
  scopeFolderId?: string | null;
  partitionId?: string | null;
  cursor?: string | null;
  limit?: number;
}): Promise<DirectoryPage> {
  return invoke<DirectoryPage>("vfs_search", {
    providerId: params.providerId,
    query: params.query,
    scopeFolderId: params.scopeFolderId ?? null,
    partitionId: params.partitionId ?? null,
    cursor: params.cursor ?? null,
    limit: params.limit ?? 100,
  });
}

export function vfsReadPreview(params: {
  providerId: string;
  itemId: string;
  partitionId?: string | null;
  maxBytes?: number;
  exportMime?: string | null;
}): Promise<PreviewPayload> {
  return invoke<PreviewPayload>("vfs_read_preview", {
    providerId: params.providerId,
    itemId: params.itemId,
    partitionId: params.partitionId ?? null,
    maxBytes: params.maxBytes ?? null,
    exportMime: params.exportMime ?? null,
  });
}

export function agentCreateDir(params: {
  providerId: string;
  parentId: string;
  name: string;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_create_dir", {
    providerId: params.providerId,
    parentId: params.parentId,
    name: params.name,
    partitionId: params.partitionId ?? null,
  });
}

export function agentWriteFileBytes(params: {
  providerId: string;
  parentId: string;
  existingItemId?: string | null;
  name: string;
  mimeType: string;
  dataBase64: string;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_write_file_bytes", {
    providerId: params.providerId,
    parentId: params.parentId,
    existingItemId: params.existingItemId ?? null,
    name: params.name,
    mimeType: params.mimeType,
    dataBase64: params.dataBase64,
    partitionId: params.partitionId ?? null,
  });
}

export function agentRename(params: {
  providerId: string;
  itemId: string;
  newName: string;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_rename", {
    providerId: params.providerId,
    itemId: params.itemId,
    newName: params.newName,
    partitionId: params.partitionId ?? null,
  });
}

export function agentMove(params: {
  providerId: string;
  itemId: string;
  destinationParentId: string;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_move", {
    providerId: params.providerId,
    itemId: params.itemId,
    destinationParentId: params.destinationParentId,
    partitionId: params.partitionId ?? null,
  });
}

export function agentCopySameProvider(params: {
  providerId: string;
  itemId: string;
  destinationParentId: string;
  newName?: string | null;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_copy_same_provider", {
    providerId: params.providerId,
    itemId: params.itemId,
    destinationParentId: params.destinationParentId,
    newName: params.newName ?? null,
    partitionId: params.partitionId ?? null,
  });
}

export function agentDelete(params: {
  providerId: string;
  itemId: string;
  permanent?: boolean;
  partitionId?: string | null;
}): Promise<AgentMutationResult> {
  return invoke<AgentMutationResult>("agent_delete", {
    providerId: params.providerId,
    itemId: params.itemId,
    permanent: params.permanent ?? false,
    partitionId: params.partitionId ?? null,
  });
}

export function getCommitStats(providerId?: string | null): Promise<CommitStats> {
  return invoke<CommitStats>("get_commit_stats", { providerId: providerId ?? null });
}

export function listCommitOps(providerId?: string | null, limit = 100): Promise<CommitOpRecord[]> {
  return invoke<CommitOpRecord[]>("list_commit_ops", {
    providerId: providerId ?? null,
    limit,
  });
}

export function commitPendingOps(providerId?: string | null): Promise<CommitBatchReport> {
  return invoke<CommitBatchReport>("commit_pending_ops", {
    providerId: providerId ?? null,
  });
}

export function retryCommitOp(opId: string): Promise<CommitOpRecord> {
  return invoke<CommitOpRecord>("retry_commit_op", { opId });
}

export function discardCommitOp(opId: string): Promise<void> {
  return invoke<void>("discard_commit_op", { opId });
}

export function clearCommittedOps(providerId?: string | null): Promise<number> {
  return invoke<number>("clear_committed_ops", { providerId: providerId ?? null });
}

export function openProductivityWindow(tool?: string | null): Promise<void> {
  return invoke<void>("open_productivity_window", { tool: tool ?? null });
}
