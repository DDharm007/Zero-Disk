import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TitleBar } from "../../src/components/layout/TitleBar";
import { useKeyboardShortcuts } from "../../src/hooks/useKeyboardShortcuts";
import { useExplorerStore } from "../../src/stores/explorerStore";

function ShortcutHarness({
  onRefresh,
  onGoBack,
  onGoForward,
  onNewTab,
}: {
  onRefresh: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onNewTab: () => void;
}) {
  useKeyboardShortcuts({
    onCopy: () => {},
    onCut: () => {},
    onPaste: () => {},
    onSelectAll: () => {},
    onSearch: () => {},
    onNewFolder: () => {},
    onRename: () => {},
    onDelete: () => {},
    onOpenSelected: () => {},
    onGoUp: () => {},
    onGoBack,
    onGoForward,
    onRefresh,
    onNewTab,
    onNextTab: () => {},
    onPrevTab: () => {},
    onCloseTab: () => {},
  });
  return <div>harness</div>;
}

describe("Native Desktop Shell", () => {
  beforeEach(() => {
    useExplorerStore.setState((s) => ({
      ...s,
      tabs: [
        {
          id: "tab-1",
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
          viewMode: "list",
          sortBy: "name",
          sortDirection: "asc",
        },
      ],
      activeTabId: "tab-1",
    }));
  });

  it("renders TitleBar with window controls, brand, and integrated tabs", async () => {
    const user = userEvent.setup();
    render(<TitleBar />);

    expect(screen.getByText("ZeroDisk")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Minimize window" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Maximize window" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close window" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "New tab" }));
    expect(useExplorerStore.getState().tabs).toHaveLength(2);
  });

  it("handles desktop shortcuts (F5, Ctrl+R, Alt+ArrowLeft/Right, Ctrl+T)", () => {
    const onRefresh = vi.fn();
    const onGoBack = vi.fn();
    const onGoForward = vi.fn();
    const onNewTab = vi.fn();

    render(
      <ShortcutHarness
        onGoBack={onGoBack}
        onGoForward={onGoForward}
        onNewTab={onNewTab}
        onRefresh={onRefresh}
      />,
    );

    fireEvent.keyDown(window, { key: "F5" });
    fireEvent.keyDown(window, { key: "r", ctrlKey: true });
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    fireEvent.keyDown(window, { key: "t", ctrlKey: true });

    expect(onRefresh).toHaveBeenCalledTimes(2);
    expect(onGoBack).toHaveBeenCalledTimes(1);
    expect(onGoForward).toHaveBeenCalledTimes(1);
    expect(onNewTab).toHaveBeenCalledTimes(1);
  });
});
