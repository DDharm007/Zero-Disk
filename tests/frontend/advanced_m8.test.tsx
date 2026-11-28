import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ConflictDialog, generateKeepBothName } from "../../src/components/dialogs/ConflictDialog";
import { FavoritesView } from "../../src/features/favorites/FavoritesAndRecentView";

describe("Milestone 8 Advanced File Management", () => {
  it("generates unique keep-both filenames preserving extensions", () => {
    const existing = new Set(["report.pdf", "report (1).pdf"]);
    expect(generateKeepBothName("report.pdf", existing)).toBe("report (2).pdf");
    expect(generateKeepBothName("README", new Set(["README"]))).toBe("README (1)");
  });

  it("renders ConflictDialog with Replace/Keep both/Skip/Cancel and Apply to all", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(<ConflictDialog fileName="budget.xlsx" onResolve={onResolve} remainingCount={3} />);

    await user.click(screen.getByLabelText(/Apply this choice/i));
    await user.click(screen.getByRole("button", { name: "Keep both" }));
    expect(onResolve).toHaveBeenCalledWith("keep_both", true);
  });

  it("renders FavoritesView and handles opening or removing shortcuts", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    const fav = {
      id: "fav-1",
      providerId: "prov-1",
      remoteItemId: "dir-9",
      displayName: "Specs",
      isDirectory: true,
      parentId: "root",
      createdAt: "2026-11-28T00:00:00Z",
    };

    render(
      <FavoritesView
        favorites={[fav]}
        onOpenFavorite={onOpen}
        onRemoveFavorite={onRemove}
        providerLabels={{ "prov-1": "Google Drive" }}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Specs/i }));
    expect(onOpen).toHaveBeenCalledWith(fav);

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(onRemove).toHaveBeenCalledWith(fav);
  });
});
