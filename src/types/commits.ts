import type { CloudFile } from "./filesystem";

export type CommitOpStatus = "staged" | "committing" | "retrying" | "committed" | "failed";

export type CommitOpKind =
  | "create_folder"
  | "write_file"
  | "rename"
  | "move"
  | "copy"
  | "delete";

export type CommitOpRecord = {
  id: string;
  providerId: string;
  partitionId: string | null;
  opKind: CommitOpKind | string;
  itemName: string;
  targetId: string;
  destinationId: string | null;
  mimeType: string | null;
  payloadPath: string | null;
  extraJson: string | null;
  status: CommitOpStatus | string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  remoteItemId: string | null;
  createdAt: string;
  updatedAt: string;
  committedAt: string | null;
};

export type CommitStats = {
  autoCommit: boolean;
  virtualRamUsedBytes: number;
  virtualRamLimitBytes: number;
  stagedCount: number;
  retryingCount: number;
  failedCount: number;
  committedCount: number;
};

export type AgentMutationResult = {
  committed: boolean;
  item: CloudFile | null;
  operation: CommitOpRecord;
};

export type CommitBatchReport = {
  attempted: number;
  succeeded: number;
  failed: number;
  retrying: number;
  results: CommitOpRecord[];
};
