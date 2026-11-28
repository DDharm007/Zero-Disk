export type TransferStatus =
  | "Queued"
  | "Preparing"
  | "Transferring"
  | "Paused"
  | "Retrying"
  | "Verifying"
  | "Completed"
  | "Failed"
  | "Cancelled";

export type TransferJobRecord = {
  id: string;
  jobKind: string;
  sourceProviderId: string | null;
  sourceItemId: string;
  sourceName: string;
  destinationProviderId: string | null;
  destinationFolderId: string;
  destinationPartitionId: string | null;
  totalBytes: number | null;
  transferredBytes: number;
  status: TransferStatus | string;
  errorDetails: string | null;
  sourceChecksum: string | null;
  destinationChecksum: string | null;
  verificationNote: string | null;
  resumeSessionUri: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

export type TransferProgressEvent = {
  job: TransferJobRecord;
  speedBytesPerSec: number;
};
