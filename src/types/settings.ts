export type ThemePreference = "system" | "light" | "dark";
export type ViewMode = "list" | "grid" | "columns";
export type SortField = "name" | "size" | "modifiedAt" | "mimeType";
export type SortDirection = "asc" | "desc";

export type AppSettings = {
  theme: ThemePreference;
  language: string;
  chunkSizeBytes: number;
  ramBufferBytes: number;
  concurrentTransfers: number;
  maxRetries: number;
  defaultViewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
  confirmDelete: boolean;
  cacheTtlSeconds: number;
  googleClientId?: string | null;
  googleClientSecret?: string | null;
  onedriveClientId?: string | null;
  dropboxClientId?: string | null;
  autoCommit?: boolean;
};
