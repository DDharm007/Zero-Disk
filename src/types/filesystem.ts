export type ProviderType = "google_drive" | "onedrive" | "dropbox" | "webdav" | "terabox";

export type ExportFormat = {
  mimeType: string;
  label: string;
  extension: string;
};

export type CloudFile = {
  id: string;
  providerId: string;
  name: string;
  parentId: string | null;
  mimeType: string;
  size: number | null;
  modifiedAt: string | null;
  createdAt: string | null;
  isDirectory: boolean;
  isTrashed: boolean;
  canRead: boolean;
  canWrite: boolean;
  canRename: boolean;
  canDelete: boolean;
  canMove: boolean;
  canCopy: boolean;
  isShared: boolean;
  checksum?: string | null;
  checksumAlgorithm?: string | null;
  exportFormats: ExportFormat[];
};

export type ProviderCapabilities = {
  supportsResumableUpload: boolean;
  supportsRangeRead: boolean;
  supportsTrash: boolean;
  supportsRestore: boolean;
  supportsSearch: boolean;
  supportsSharedDrives: boolean;
  supportsServerSideCopy: boolean;
  supportsChecksums: boolean;
  supportsPagination: boolean;
  supportsWorkspaceExport: boolean;
};

export type DirectoryPage = {
  items: CloudFile[];
  nextCursor: string | null;
  totalEstimate: number | null;
};

export type StorageQuota = {
  totalBytes: number | null;
  usedBytes: number | null;
  remainingBytes: number | null;
};

export type PreviewPayload = {
  item: CloudFile;
  mimeType: string;
  dataBase64: string;
  totalSize: number | null;
  truncated: boolean;
  exportedFromWorkspace: boolean;
};
