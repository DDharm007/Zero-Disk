export type FavoriteRecord = {
  id: string;
  providerId: string;
  remoteItemId: string;
  displayName: string;
  isDirectory: boolean;
  parentId: string | null;
  createdAt: string;
};

export type RecentItemRecord = {
  id: number;
  providerId: string;
  remoteItemId: string;
  displayName: string;
  mimeType: string;
  isDirectory: boolean;
  parentId: string | null;
  accessedAt: string;
};

export type SkippedSearchProvider = {
  providerId: string;
  displayName: string;
  reason: string;
};

export type GlobalSearchResult = {
  items: import("./filesystem").CloudFile[];
  skippedProviders: SkippedSearchProvider[];
};
