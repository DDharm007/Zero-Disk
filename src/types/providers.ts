import type { ProviderType } from "./filesystem";

export type ProviderCatalogEntry = {
  providerType: ProviderType;
  displayName: string;
  authKind: string;
  available: boolean;
  statusNote: string;
};

export type ProviderRecord = {
  id: string;
  providerType: ProviderType;
  displayName: string;
  accountIdentifier: string;
  connectionStatus: string;
  rootIdentifier: string;
  configJson: string;
  totalBytes: number | null;
  usedBytes: number | null;
  createdAt: string;
  updatedAt: string;
};
