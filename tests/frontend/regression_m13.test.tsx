import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenu } from "../../src/components/context-menu/ContextMenu";
import { FileExplorer } from "../../src/components/file-explorer/FileExplorer";
import { Sidebar } from "../../src/components/sidebar/Sidebar";
import { PartitionWizardDialog } from "../../src/features/partitions/PartitionWizardDialog";
import { ProviderDialog } from "../../src/features/providers/ProviderDialog";
import { useExplorerStore } from "../../src/stores/explorerStore";
import type { CloudFile } from "../../src/types/filesystem";
import type { ProviderCatalogEntry, ProviderRecord } from "../../src/types/providers";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

const sampleProvider: ProviderRecord = {
  id: "prov-m13",
  providerType: "google_drive",
  displayName: "Google Drive Personal",
  accountIdentifier: "user@example.com",
  connectionStatus: "connected",
  rootIdentifier: "root",
  totalBytes: 15 * 1024 * 1024 * 1024,
  usedBytes: 2 * 1024 * 1024 * 1024,
  createdAt: "2026-11-28T00:00:00Z",
  updatedAt: "2026-11-28T00:00:00Z",
};

const sampleItems: CloudFile[] = [
  {
    id: "item-1",
    providerId: "prov-m13",
    name: "Alpha.txt",
    parentId: "root",
    mimeType: "text/plain",
    size: 512,
    modifiedAt: "2026-11-28T00:00:00Z",
    createdAt: "2026-11-28T00:00:00Z",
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
  {
    id: "item-2",
    providerId: "prov-m13",
    name: "Beta.txt",
    parentId: "root",
    mimeType: "text/plain",
    size: 1024,
    modifiedAt: "2026-11-28T00:00:00Z",
    createdAt: "2026-11-28T00:00:00Z",
    isDirectory: false,
    isTrashed: false,
    canRead: true,
    canWrite: false,
    canRename: false,
    canDelete: false,
    canMove: false,
    canCopy: true,
    isShared: false,
    exportFormats: [],
  },
];

describe("Milestone 13 UI Regression Suite", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    useExplorerStore.setState((s) => ({
      ...s,
      tabs: [
        {
          id: "tab-test",
          title: "Home",
          section: "home",
          providerId: null,
          partitionId: null,
          folderId: "root",
          breadcrumbs: [{ id: "home", label: "Home" }],
          history: [
            {
              section: "home",
              providerId: null,
              partitionId: null,
              folderId: "root",
              breadcrumbs: [{ id: "home", label: "Home" }],
              title: "Home",
            },
          ],
          historyIndex: 0,
          selectedIds: [],
          viewMode: "grid",
          sortBy: "name",
          sortDirection: "asc",
        },
      ],
      activeTabId: "tab-test",
    }));
  });

  it("supports sidebar navigation across Home, Favorites, Recent, Transfers, and Settings", async () => {
    const user = userEvent.setup();
    render(
      <Sidebar
        activeTransfersCount={2}
        onEditPartition={() => {}}
        onOpenConnect={() => {}}
        onOpenNewPartition={() => {}}
        partitions={[]}
        providers={[sampleProvider]}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Favorites/i }));
    expect(useExplorerStore.getState().tabs[0].section).toBe("favorites");

    await user.click(screen.getByRole("button", { name: /Transfers/i }));
    expect(useExplorerStore.getState().tabs[0].section).toBe("transfers");
    expect(screen.getByText("2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Settings/i }));
    expect(useExplorerStore.getState().tabs[0].section).toBe("settings");
  });

  it("handles explorer multi-selection and error retry state", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();

    const { rerender } = render(
      <FileExplorer
        error={null}
        hasNextPage={false}
        items={sampleItems}
        loading={false}
        loadingMore={false}
        onContextMenu={() => {}}
        onDragStartItems={() => {}}
        onDropOnFolder={() => {}}
        onLoadMore={() => {}}
        onOpenItem={() => {}}
        onRetry={onRetry}
        providerLabels={{ "prov-m13": "Google Drive Personal" }}
      />,
    );

    const row1 = screen.getByText("Alpha.txt");
    const row2 = screen.getByText("Beta.txt");
    await user.click(row1);
    expect(useExplorerStore.getState().tabs[0].selectedIds).toEqual(["item-1"]);

    fireEvent.click(row2, { ctrlKey: true });
    expect(useExplorerStore.getState().tabs[0].selectedIds).toEqual(["item-1", "item-2"]);

    rerender(
      <FileExplorer
        error="Gateway timeout"
        hasNextPage={false}
        items={[]}
        loading={false}
        loadingMore={false}
        onContextMenu={() => {}}
        onDragStartItems={() => {}}
        onDropOnFolder={() => {}}
        onLoadMore={() => {}}
        onOpenItem={() => {}}
        onRetry={onRetry}
        providerLabels={{ "prov-m13": "Google Drive Personal" }}
      />,
    );

    expect(screen.getByText("Gateway timeout")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("respects item permissions in ContextMenu", () => {
    const onCopy = vi.fn();
    render(
      <ContextMenu
        isFavorite={false}
        onClose={() => {}}
        onCopy={onCopy}
        onCut={() => {}}
        onDelete={() => {}}
        onDownload={() => {}}
        onOpen={() => {}}
        onOpenNewTab={() => {}}
        onProperties={() => {}}
        onRename={() => {}}
        onToggleFavorite={() => {}}
        state={{ item: sampleItems[1], x: 100, y: 100, open: true }}
      />,
    );

    const renameBtn = screen.getByText("Rename").closest("button");
    const deleteBtn = screen.getByText("Delete").closest("button");
    const copyBtn = screen.getByText("Copy").closest("button");
    expect(renameBtn).toBeDisabled();
    expect(deleteBtn).toBeDisabled();
    expect(copyBtn).not.toBeDisabled();
    fireEvent.click(copyBtn!);
    expect(onCopy).toHaveBeenCalledWith(sampleItems[1]);
  });

  it("renders honest catalog and allows WebDAV connection in ProviderDialog and PartitionWizardDialog", async () => {
    const user = userEvent.setup();
    const catalog: ProviderCatalogEntry[] = [
      { providerType: "google_drive", displayName: "Google Drive", authKind: "oauth_pkce", available: true, statusNote: "OAuth 2.0" },
      { providerType: "onedrive", displayName: "OneDrive", authKind: "oauth_pkce", available: true, statusNote: "Graph" },
      { providerType: "webdav", displayName: "WebDAV", authKind: "basic_credentials", available: true, statusNote: "HTTPS" },
      { providerType: "terabox", displayName: "TeraBox", authKind: "unavailable", available: false, statusNote: "No official API" },
    ];
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_provider_catalog") return catalog;
      if (cmd === "connect_webdav") return { ...sampleProvider, providerType: "webdav", displayName: "Nextcloud" };
      if (cmd === "vfs_list_dir") return { items: [], nextCursor: null };
      return null;
    });

    const onConnected = vi.fn();
    render(<ProviderDialog onClose={() => {}} onConnected={onConnected} open />);

    await waitFor(() => {
      expect(screen.getByText("Desktop Portal")).toBeInTheDocument();
      expect(screen.getByText("No API Needed")).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /TeraBox/i }));
    expect(screen.getByText("No official API")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Open TeraBox Desktop Window/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /WebDAV/i }));
    await user.type(
      screen.getByPlaceholderText("https://cloud.example.com/remote.php/dav/files/user"),
      "https://dav.example.com/",
    );
    await user.type(screen.getByLabelText("Username"), "alice");
    await user.type(screen.getByLabelText("Password / App Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Connect WebDAV" }));

    await waitFor(() => {
      expect(onConnected).toHaveBeenCalled();
    });

    render(
      <PartitionWizardDialog
        onClose={() => {}}
        onCreated={() => {}}
        open
        providers={[sampleProvider]}
      />,
    );
    expect(screen.getByText(/New Virtual Partition/i)).toBeInTheDocument();
  });
});
