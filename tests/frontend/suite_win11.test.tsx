import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { FolderContextMenu } from "../../src/components/context-menu/FolderContextMenu";
import { NotepadModal } from "../../src/features/apps/NotepadModal";
import {
  applyPdfOperations,
  buildDocxBytes,
  buildPptxBytes,
  buildSpreadsheetBytes,
  createStarterPdfBytes,
  evalCellDisplay,
  loadPdfPageCount,
  parseDocxBytes,
  parsePptxBytes,
  parseSpreadsheetBytes,
} from "../../src/features/apps/officeCodecs";
import { detectStudioKind, OfficePdfStudio } from "../../src/features/apps/OfficePdfStudio";
import { driveLettersForProviders } from "../../src/features/apps/PowerShellView";
import type { ProviderRecord } from "../../src/types/providers";

describe("Windows 11 Cloud Suite & Office/PDF Codecs", () => {
  it("detects studio file kinds accurately", () => {
    expect(detectStudioKind("Quarterly.pdf")).toBe("pdf");
    expect(detectStudioKind("Proposal.docx")).toBe("word");
    expect(detectStudioKind("Budget.xlsx")).toBe("excel");
    expect(detectStudioKind("Metrics.csv")).toBe("excel");
    expect(detectStudioKind("Deck.pptx")).toBe("powerpoint");
    expect(detectStudioKind("notes.txt")).toBeNull();
  });

  it("round-trips Word (.docx) documents", async () => {
    const bytes = await buildDocxBytes("# ZeroDisk Spec\nCloud-only desktop suite");
    const parsed = await parseDocxBytes(bytes);
    expect(parsed).toContain("# ZeroDisk Spec");
    expect(parsed).toContain("Cloud-only desktop suite");
  });

  it("round-trips Excel (.xlsx) workbooks and evaluates formulas", () => {
    const bytes = buildSpreadsheetBytes({
      sheetNames: ["Sheet1"],
      sheets: { Sheet1: [["10", "20", "=SUM(A1:B1)"]] },
    });
    const parsed = parseSpreadsheetBytes(bytes);
    expect(parsed.sheetNames).toEqual(["Sheet1"]);
    expect(parsed.sheets.Sheet1[0][0]).toBe("10");
    expect(parsed.sheets.Sheet1[0][2]).toBe("=SUM(A1:B1)");
    expect(evalCellDisplay("=SUM(A1:B1)", parsed.sheets.Sheet1)).toBe("30");
  });

  it("round-trips PowerPoint (.pptx) decks", async () => {
    const bytes = await buildPptxBytes([
      { title: "Roadmap", body: "Drive Letters\nBuilt-in Office" },
    ]);
    const slides = await parsePptxBytes(bytes);
    expect(slides).toHaveLength(1);
    expect(slides[0].title).toBe("Roadmap");
    expect(slides[0].body).toContain("Built-in Office");
  });

  it("creates, edits, and counts PDF pages cleanly", async () => {
    const starter = await createStarterPdfBytes("Test PDF", "Hello cloud");
    expect(await loadPdfPageCount(starter)).toBe(1);
    const updated = await applyPdfOperations(starter, {
      addBlankPage: true,
      stamp: { pageIndex: 0, text: "APPROVED", x: 72, y: 72 },
    });
    expect(updated.pageCount).toBe(2);
    expect(await loadPdfPageCount(updated.bytes)).toBe(2);
  });

  it("assigns Windows drive letters to native cloud drives and skips portals", () => {
    const providers: ProviderRecord[] = [
      {
        id: "1",
        providerType: "google_drive",
        displayName: "Google Drive",
        accountIdentifier: "a@gmail.com",
        rootIdentifier: "root",
        connectionStatus: "connected",
        totalBytes: 100,
        usedBytes: 10,
      },
      {
        id: "2",
        providerType: "dropbox",
        displayName: "Dropbox",
        accountIdentifier: "a@dropbox.com",
        rootIdentifier: "",
        connectionStatus: "connected",
        totalBytes: 100,
        usedBytes: 20,
      },
      {
        id: "3",
        providerType: "portal_terabox",
        displayName: "TeraBox",
        accountIdentifier: "direct",
        rootIdentifier: "terabox",
        connectionStatus: "connected",
        totalBytes: null,
        usedBytes: null,
      },
    ];
    const mapped = driveLettersForProviders(providers);
    expect(mapped.map((m) => m.letter)).toEqual(["G", "D"]);
  });

  it("invokes FolderContextMenu actions cleanly", async () => {
    const user = userEvent.setup();
    const onOpenPowerShell = vi.fn();
    const onUndoDelete = vi.fn();
    const onClose = vi.fn();

    render(
      <FolderContextMenu
        canPaste={false}
        canUndoDelete={true}
        canWrite={true}
        onClose={onClose}
        onCreateNew={vi.fn()}
        onOpenNotepad={vi.fn()}
        onOpenPowerShell={onOpenPowerShell}
        onPaste={vi.fn()}
        onProperties={vi.fn()}
        onRefresh={vi.fn()}
        onSetSort={vi.fn()}
        onSetViewMode={vi.fn()}
        onUndoDelete={onUndoDelete}
        sortBy="name"
        sortDirection="asc"
        state={{ x: 100, y: 100, open: true }}
        viewMode="details"
      />,
    );

    await user.click(screen.getByRole("menuitem", { name: /Open in PowerShell/i, hidden: true }));
    expect(onOpenPowerShell).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("menuitem", { name: /Undo Delete/i, hidden: true }));
    expect(onUndoDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps closed OfficePdfStudio and NotepadModal dialogs hidden on initial render", () => {
    const { container } = render(
      <div>
        <OfficePdfStudio
          item={null}
          kind={null}
          onClose={vi.fn()}
          onSaved={vi.fn()}
          open={false}
          parentId="root"
          partitionId={null}
          providerId={null}
        />
        <NotepadModal
          item={null}
          onClose={vi.fn()}
          onSaved={vi.fn()}
          open={false}
          parentId="root"
          partitionId={null}
          providerId={null}
        />
      </div>,
    );

    const dialogs = container.querySelectorAll("dialog");
    expect(dialogs).toHaveLength(2);
    for (const dlg of dialogs) {
      expect(dlg.open).toBe(false);
      expect(dlg.className).toContain("hidden");
      expect(dlg.className).toContain("open:flex");
      const tokens = dlg.className.split(/\s+/);
      expect(tokens).not.toContain("flex");
    }
  });
});
