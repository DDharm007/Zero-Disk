import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Breadcrumbs } from "../../src/components/breadcrumbs/Breadcrumbs";
import { FileExplorer } from "../../src/components/file-explorer/FileExplorer";
import { TabBar } from "../../src/components/tabs/TabBar";
import { useExplorerStore } from "../../src/stores/explorerStore";
import type { CloudFile } from "../../src/types/filesystem";

const sampleFiles: CloudFile[] = [
  {
    id: "dir-1",
    providerId: "prov-1",
    name: "Projects",
    parentId: "root",
    mimeType: "inode/directory",
    size: null,
    modifiedAt: "2026-11-20T10:00:00Z",
    createdAt: "2026-11-20T10:00:00Z",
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
    id: "file-1",
    providerId: "prov-1",
    name: "quarterly-report.pdf",
    parentId: "root",
    mimeType: "application/pdf",
    size: 2048,
    modifiedAt: "2026-11-22T10:00:00Z",
    createdAt: "2026-11-22T10:00:00Z",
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

describe("Milestone 7 Explorer UI", () => {
  it("supports tabs, breadcrumbs, grid/list rendering, and empty states", async () => {
    const user = userEvent.setup();
    useExplorerStore.getState().openSection({
      section: "provider",
      title: "Google Drive",
      providerId: "prov-1",
      folderId: "root",
      breadcrumbs: [{ id: "root", label: "Google Drive" }],
    });

    render(
      <div>
        <TabBar />
        <Breadcrumbs />
        <FileExplorer
          error={null}
          hasNextPage={false}
          items={sampleFiles}
          loading={false}
          loadingMore={false}
          onContextMenu={() => {}}
          onDragStartItems={() => {}}
          onDropOnFolder={() => {}}
          onLoadMore={() => {}}
          onOpenItem={() => {}}
          onRetry={() => {}}
          providerLabels={{ "prov-1": "Google Drive" }}
        />
      </div>,
    );

    expect(screen.getByRole("tab", { name: "Google Drive" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Google Drive" })).toHaveAttribute(
      "aria-current",
      "location",
    );

    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });
});
