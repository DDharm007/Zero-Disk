import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommitCenterView } from "../../src/features/commits/CommitCenterView";
import type { CommitOpRecord, CommitStats } from "../../src/types/commits";
import type { ProviderRecord } from "../../src/types/providers";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const sampleProvider: ProviderRecord = {
  id: "prov-dbx",
  providerType: "dropbox",
  displayName: "Dropbox (alice@example.com)",
  accountIdentifier: "alice@example.com",
  connectionStatus: "connected",
  rootIdentifier: "root",
  totalBytes: 2 * 1024 * 1024 * 1024,
  usedBytes: 512 * 1024,
  createdAt: "2026-11-30T00:00:00Z",
  updatedAt: "2026-11-30T00:00:00Z",
};

const sampleOps: CommitOpRecord[] = [
  {
    id: "cmt-1",
    providerId: "prov-dbx",
    partitionId: null,
    opKind: "create_folder",
    itemName: "Projects",
    targetId: "root",
    destinationId: null,
    mimeType: "application/vnd.zerodisk.folder",
    payloadPath: null,
    extraJson: null,
    status: "staged",
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    remoteItemId: null,
    createdAt: "2026-11-30T10:00:00Z",
    updatedAt: "2026-11-30T10:00:00Z",
    committedAt: null,
  },
];

const sampleStats: CommitStats = {
  autoCommit: false,
  virtualRamUsedBytes: 2048,
  virtualRamLimitBytes: 64 * 1024 * 1024,
  stagedCount: 1,
  retryingCount: 0,
  failedCount: 0,
  committedCount: 0,
};

describe("Agentic Commit Center", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("renders Virtual-RAM stats, toggles mode, and commits pending operations to selected cloud", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn(async () => {});
    const onRefresh = vi.fn(async () => {});

    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "commit_pending_ops") {
        return { attempted: 1, succeeded: 1, failed: 0, retrying: 0, results: [] };
      }
      return undefined;
    });

    render(
      <CommitCenterView
        autoCommit={false}
        onRefresh={onRefresh}
        onToggleAutoCommit={onToggle}
        operations={sampleOps}
        providers={[sampleProvider]}
        stats={sampleStats}
      />,
    );

    expect(screen.getByText("Agentic Cloud Commit Engine")).toBeInTheDocument();
    expect(screen.getByText("Projects")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Mode: Virtual-RAM Stage" }));
    expect(onToggle).toHaveBeenCalledWith(true);

    await user.click(screen.getByRole("button", { name: "Commit Pending (1)" }));
    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("commit_pending_ops", { providerId: null });
      expect(onRefresh).toHaveBeenCalled();
    });
  });
});
