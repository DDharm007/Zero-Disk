import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { TransferCentre } from "../../src/features/transfers/TransferCentre";
import { useTransferStore } from "../../src/stores/transferStore";
import type { TransferJobRecord } from "../../src/types/transfers";

const jobs: TransferJobRecord[] = [
  {
    id: "tx-1",
    jobKind: "cross_provider_copy",
    sourceProviderId: "gd",
    sourceItemId: "f1",
    sourceName: "Project-Archive.zip",
    destinationProviderId: "od",
    destinationFolderId: "root",
    destinationPartitionId: null,
    totalBytes: 1000,
    transferredBytes: 420,
    status: "Transferring",
    errorDetails: null,
    sourceChecksum: null,
    destinationChecksum: null,
    verificationNote: null,
    resumeSessionUri: "https://example.com/session",
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    completedAt: null,
  },
  {
    id: "tx-2",
    jobKind: "upload",
    sourceProviderId: null,
    sourceItemId: "C:\\tmp\\fail.bin",
    sourceName: "fail.bin",
    destinationProviderId: "od",
    destinationFolderId: "root",
    destinationPartitionId: null,
    totalBytes: 500,
    transferredBytes: 100,
    status: "Failed",
    errorDetails: "Network timeout",
    sourceChecksum: null,
    destinationChecksum: null,
    verificationNote: null,
    resumeSessionUri: null,
    createdAt: "2026-11-28T00:00:00Z",
    updatedAt: "2026-11-28T00:00:00Z",
    completedAt: null,
  },
];

describe("Milestone 9 Transfer Centre", () => {
  it("renders transfer routes, speed, filters, pause/cancel/retry, and store events", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const onRetry = vi.fn();

    render(
      <TransferCentre
        jobs={jobs}
        onCancel={onCancel}
        onClearCompleted={vi.fn()}
        onPause={vi.fn()}
        onResume={vi.fn()}
        onRetry={onRetry}
        providerLabels={{ gd: "Google Drive", od: "OneDrive" }}
        speeds={{ "tx-1": 18 * 1024 * 1024 }}
      />,
    );

    expect(screen.getByText("Project-Archive.zip")).toBeInTheDocument();
    expect(screen.getByText("Google Drive → OneDrive")).toBeInTheDocument();
    expect(screen.getByText("18.0 MB/s")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledWith("tx-1");

    await user.click(screen.getByRole("button", { name: /Failed \/ Cancelled/i }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledWith("tx-2");

    useTransferStore.getState().setJobs(jobs);
    useTransferStore.getState().applyProgress({
      job: { ...jobs[0], transferredBytes: 900 },
      speedBytesPerSec: 2048,
    });
    expect(useTransferStore.getState().jobs[0].transferredBytes).toBe(900);
  });
});
