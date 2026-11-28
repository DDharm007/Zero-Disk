export type PartitionView = {
  id: string;
  name: string;
  providerId: string;
  remoteRootId: string;
  remoteRootPath: string;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  availableBytes: number;
  isReadOnly: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CreatePartitionRequest = {
  name: string;
  providerId: string;
  remoteRootId: string;
  remoteRootPath: string;
  quotaBytes: number;
  isReadOnly: boolean;
};

export type UpdatePartitionRequest = {
  id: string;
  name?: string | null;
  quotaBytes?: number | null;
  remoteRootId?: string | null;
  remoteRootPath?: string | null;
  isReadOnly?: boolean | null;
};
