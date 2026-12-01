import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProductivitySuiteWindow } from "../../src/features/apps/ProductivitySuiteWindow";
import type { CloudFile } from "../../src/types/filesystem";
import type { ProviderRecord } from "../../src/types/providers";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }),
}));

const koofrProvider: ProviderRecord = {
  id: "prov-koofr",
  providerType: "webdav",
  displayName: "Koofr",
  accountIdentifier: "user@example.com",
  connectionStatus: "connected",
  rootIdentifier: "root",
  totalBytes: 10 * 1024 * 1024 * 1024,
  usedBytes: 1024 * 1024,
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-01T00:00:00Z",
};

const sampleItems: CloudFile[] = [
  {
    id: "fld-work",
    providerId: "prov-koofr",
    name: "WorkDocs",
    parentId: "root",
    mimeType: "application/vnd.zerodisk.folder",
    size: null,
    modifiedAt: "2026-12-01T00:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    isDirectory: true,
    isTrashed: false,
    canRead: true,
    canWrite: true,
    canRename: true,
    canDelete: true,
    canMove: true,
    canCopy: true,
    isShared: false,
    exportFormats: [],
  },
  {
    id: "file-spec",
    providerId: "prov-koofr",
    name: "Plan.pdf",
    parentId: "root",
    mimeType: "application/pdf",
    size: 4096,
    modifiedAt: "2026-12-01T00:00:00Z",
    createdAt: "2026-12-01T00:00:00Z",
    isDirectory: false,
    isTrashed: false,
    canRead: true,
    canWrite: true,
    canRename: true,
    canDelete: true,
    canMove: true,
    canCopy: true,
    isShared: false,
    exportFormats: [],
  },
];

describe("ZeroDisk Productivity Suite Window", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("renders ZeroPDF, ZeroDoc, ZeroPPT, ZeroGrid with custom logos and moves items within ZeroDisk cloud", async () => {
    const user = userEvent.setup();
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_connected_providers") return [koofrProvider];
      if (cmd === "list_partitions") return [];
      if (cmd === "vfs_list_dir") return { items: sampleItems, nextCursor: null };
      if (cmd === "agent_move") return { committed: true, item: sampleItems[1], operation: { id: "cmt-1" } };
      return null;
    });

    render(<ProductivitySuiteWindow />);

    expect(screen.getByAltText("ZeroPDF logo")).toHaveAttribute("src", "/logos/zeropdf.svg");
    expect(screen.getByAltText("ZeroDoc logo")).toHaveAttribute("src", "/logos/zerodoc.svg");
    expect(screen.getByAltText("ZeroPPT logo")).toHaveAttribute("src", "/logos/zeroppt.svg");
    expect(screen.getByAltText("ZeroGrid logo")).toHaveAttribute("src", "/logos/zerogrid.svg");

    await waitFor(() => {
      expect(screen.getByText("Plan.pdf")).toBeInTheDocument();
    });

    await user.click(screen.getByLabelText("Select Plan.pdf"));
    await user.selectOptions(screen.getByLabelText("Destination cloud folder"), "fld-work");
    await user.click(screen.getByRole("button", { name: "Move in Cloud" }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith("agent_move", {
        providerId: "prov-koofr",
        itemId: "file-spec",
        destinationParentId: "fld-work",
        partitionId: null,
      });
    });

    // Switch directly inside the same ZeroDisk window into integrated ZeroDoc editor
    await user.click(screen.getByRole("button", { name: "New ZeroDoc File" }));
    expect(screen.getByLabelText("Document editor")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save to Cloud" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to Cloud Files" }));
    expect(screen.getByText("ZeroDisk Cloud Drives")).toBeInTheDocument();
  });
});
