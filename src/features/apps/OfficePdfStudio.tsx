import { useEffect, useMemo, useRef, useState } from "react";
import { extractErrorMessage, vfsReadFileBytes, vfsWriteFileBytes } from "../../services/ipc";
import type { CloudFile } from "../../types/filesystem";
import {
  applyPdfOperations,
  base64ToUint8,
  buildDocxBytes,
  buildPptxBytes,
  buildSpreadsheetBytes,
  createStarterPdfBytes,
  evalCellDisplay,
  loadPdfPageCount,
  parseDocxBytes,
  parsePptxBytes,
  parseSpreadsheetBytes,
  uint8ToBase64,
  type SlideItem,
  type WorkbookModel,
} from "./officeCodecs";

export type StudioKind = "pdf" | "word" | "excel" | "powerpoint";

export function detectStudioKind(name: string, mimeType = ""): StudioKind | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || mimeType === "application/pdf") return "pdf";
  if (
    lower.endsWith(".docx") ||
    lower.endsWith(".doc") ||
    mimeType.includes("wordprocessingml") ||
    mimeType === "application/msword"
  ) {
    return "word";
  }
  if (
    lower.endsWith(".xlsx") ||
    lower.endsWith(".xls") ||
    lower.endsWith(".csv") ||
    mimeType.includes("spreadsheetml") ||
    mimeType === "text/csv"
  ) {
    return "excel";
  }
  if (
    lower.endsWith(".pptx") ||
    lower.endsWith(".ppt") ||
    mimeType.includes("presentationml")
  ) {
    return "powerpoint";
  }
  return null;
}

type OfficePdfStudioProps = {
  open: boolean;
  kind: StudioKind | null;
  item: CloudFile | null;
  providerId: string | null;
  parentId: string;
  partitionId: string | null;
  embedded?: boolean;
  onClose: () => void;
  onSaved: () => void;
  onDownload?: (item: CloudFile) => void;
  onOpenInSuiteWindow?: (kind: StudioKind) => void;
};

function studioBrandInfo(kind: StudioKind | null): { label: string; logo: string } {
  switch (kind) {
    case "pdf":
      return { label: "ZeroPDF", logo: "/logos/zeropdf.svg" };
    case "word":
      return { label: "ZeroDoc (.docx)", logo: "/logos/zerodoc.svg" };
    case "excel":
      return { label: "ZeroGrid (.xlsx)", logo: "/logos/zerogrid.svg" };
    case "powerpoint":
      return { label: "ZeroPPT (.pptx)", logo: "/logos/zeroppt.svg" };
    default:
      return { label: "ZeroDisk Studio", logo: "/logos/zerodoc.svg" };
  }
}

function colLabel(idx: number): string {
  let n = idx;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

export function OfficePdfStudio({
  open,
  kind,
  item,
  providerId,
  parentId,
  partitionId,
  embedded = false,
  onClose,
  onSaved,
  onDownload,
  onOpenInSuiteWindow,
}: OfficePdfStudioProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [fileName, setFileName] = useState("Document");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  // Word state
  const [docText, setDocText] = useState("");
  // Excel state
  const [workbook, setWorkbook] = useState<WorkbookModel>({
    sheetNames: ["Sheet1"],
    sheets: { Sheet1: Array.from({ length: 16 }, () => Array(8).fill("")) },
  });
  const [activeSheet, setActiveSheet] = useState("Sheet1");
  const [selectedCell, setSelectedCell] = useState<{ r: number; c: number }>({ r: 0, c: 0 });
  // PowerPoint state
  const [slides, setSlides] = useState<SlideItem[]>([
    { title: "Presentation Title", body: "Key point 1\nKey point 2" },
  ]);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [presenting, setPresenting] = useState(false);
  // PDF state
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfPageIdx, setPdfPageIdx] = useState(0);
  const [pdfStampText, setPdfStampText] = useState("");

  const pdfBlobUrl = useMemo(() => {
    if (!pdfBytes || kind !== "pdf") return null;
    const copy = new Uint8Array(pdfBytes.byteLength);
    copy.set(pdfBytes);
    return URL.createObjectURL(new Blob([copy], { type: "application/pdf" }));
  }, [pdfBytes, kind]);

  useEffect(() => {
    return () => {
      if (pdfBlobUrl) URL.revokeObjectURL(pdfBlobUrl);
    };
  }, [pdfBlobUrl]);

  useEffect(() => {
    if (embedded) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [embedded, open]);

  useEffect(() => {
    if (!open || !kind) return;
    setError(null);
    setStatus(null);
    setPresenting(false);

    if (!item) {
      if (kind === "word") {
        setFileName("Document.docx");
        setDocText("# Untitled Document\n\nWrite your document content here.");
      } else if (kind === "excel") {
        setFileName("Workbook.xlsx");
        const grid = Array.from({ length: 16 }, () => Array(8).fill(""));
        grid[0][0] = "Item";
        grid[0][1] = "Value";
        grid[1][0] = "Cloud Budget";
        grid[1][1] = "120";
        grid[2][0] = "Reserve";
        grid[2][1] = "80";
        grid[3][0] = "Total";
        grid[3][1] = "=SUM(B2:B3)";
        setWorkbook({ sheetNames: ["Sheet1"], sheets: { Sheet1: grid } });
        setActiveSheet("Sheet1");
      } else if (kind === "powerpoint") {
        setFileName("Presentation.pptx");
        setSlides([{ title: "ZeroDisk Cloud Deck", body: "Built-in slide editor" }]);
        setActiveSlideIdx(0);
      } else if (kind === "pdf") {
        setFileName("Document.pdf");
        void createStarterPdfBytes("ZeroDisk Cloud PDF", "Edited natively without external apps.").then(
          (bytes) => {
            setPdfBytes(bytes);
            setPdfPageCount(1);
            setPdfPageIdx(0);
          },
        );
      }
      return;
    }

    setFileName(item.name);
    let cancelled = false;
    setLoading(true);
    void vfsReadFileBytes({
      providerId: item.providerId,
      itemId: item.id,
      partitionId,
    })
      .then(async (payload) => {
        if (cancelled) return;
        const rawBytes = base64ToUint8(payload.dataBase64);
        if (kind === "word") {
          setDocText(await parseDocxBytes(rawBytes));
        } else if (kind === "excel") {
          const parsed = parseSpreadsheetBytes(rawBytes);
          setWorkbook(parsed);
          setActiveSheet(parsed.sheetNames[0] ?? "Sheet1");
        } else if (kind === "powerpoint") {
          setSlides(await parsePptxBytes(rawBytes));
          setActiveSlideIdx(0);
        } else if (kind === "pdf") {
          setPdfBytes(rawBytes);
          setPdfPageCount(await loadPdfPageCount(rawBytes));
          setPdfPageIdx(0);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(extractErrorMessage(err, "Failed to open cloud document."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, kind, item, partitionId]);

  async function buildCurrentOutput(): Promise<{
    bytes: Uint8Array;
    mimeType: string;
    targetName: string;
  } | null> {
    if (!kind) return null;
    let outBytes: Uint8Array;
    let mimeType: string;
    let targetName = fileName.trim();
    if (kind === "word") {
      if (!targetName.toLowerCase().endsWith(".docx")) targetName = `${targetName}.docx`;
      outBytes = await buildDocxBytes(docText);
      mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    } else if (kind === "excel") {
      if (!targetName.toLowerCase().endsWith(".xlsx")) targetName = `${targetName}.xlsx`;
      outBytes = buildSpreadsheetBytes(workbook);
      mimeType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    } else if (kind === "powerpoint") {
      if (!targetName.toLowerCase().endsWith(".pptx")) targetName = `${targetName}.pptx`;
      outBytes = await buildPptxBytes(slides);
      mimeType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    } else {
      if (!targetName.toLowerCase().endsWith(".pdf")) targetName = `${targetName}.pdf`;
      outBytes = pdfBytes ?? (await createStarterPdfBytes(targetName));
      mimeType = "application/pdf";
    }
    return { bytes: outBytes, mimeType, targetName };
  }

  async function handleExportLocal() {
    try {
      const built = await buildCurrentOutput();
      if (!built) return;
      const copy = new Uint8Array(built.bytes.byteLength);
      copy.set(built.bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: built.mimeType }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = built.targetName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Exported ${built.targetName}.`);
    } catch (err) {
      setError(extractErrorMessage(err, "Export failed."));
    }
  }

  async function handleSave() {
    if (!kind) return;
    const targetProvider = item?.providerId ?? providerId;
    if (!targetProvider) {
      setError("Connect a cloud drive first, or use Export to save locally.");
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const built = await buildCurrentOutput();
      if (!built) return;

      await vfsWriteFileBytes({
        providerId: targetProvider,
        parentId: item?.parentId ?? parentId ?? "root",
        existingItemId: item?.id ?? null,
        name: built.targetName,
        mimeType: built.mimeType,
        dataBase64: uint8ToBase64(built.bytes),
        partitionId,
      });
      setFileName(built.targetName);
      setStatus(`Saved ${built.targetName} directly to cloud.`);
      onSaved();
    } catch (err) {
      setError(extractErrorMessage(err, "Could not save document to cloud."));
    } finally {
      setSaving(false);
    }
  }

  async function runPdfOp(op: Parameters<typeof applyPdfOperations>[1], label: string) {
    if (!pdfBytes) return;
    try {
      const updated = await applyPdfOperations(pdfBytes, op);
      setPdfBytes(updated.bytes);
      setPdfPageCount(updated.pageCount);
      setPdfPageIdx((i) => Math.min(i, updated.pageCount - 1));
      setStatus(label);
    } catch (err) {
      setError(extractErrorMessage(err, "PDF edit failed."));
    }
  }

  const activeGrid = workbook.sheets[activeSheet] ?? [[]];
  const activeSlide = slides[activeSlideIdx] ?? { title: "", body: "" };
  const brand = studioBrandInfo(kind);

  const innerContent = (
    <>
      <div className="flex items-center justify-between border-b border-line bg-panel-2 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <img alt="" className="h-5 w-5 shrink-0 rounded" src={brand.logo} />
          <h1 className="text-xs font-semibold uppercase tracking-wide text-ink" id="office-studio-title">
            {brand.label}
          </h1>
          <input
            aria-label="File name"
            className="rounded border border-line bg-panel px-2.5 py-1 text-xs text-ink outline-none focus:border-accent"
            onChange={(e) => setFileName(e.target.value)}
            value={fileName}
          />
        </div>
        <div className="flex items-center gap-2">
          {status ? <span className="text-xs text-success">{status}</span> : null}
          {error ? <span className="text-xs text-danger">{error}</span> : null}
          {!embedded && onOpenInSuiteWindow && kind ? (
            <button
              className="rounded border border-line bg-panel px-2.5 py-1 text-xs text-ink hover:border-accent"
              onClick={() => {
                onClose();
                onOpenInSuiteWindow(kind);
              }}
              type="button"
            >
              Open in Suite Window
            </button>
          ) : null}
          <button
            className="rounded border border-accent bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            type="button"
          >
            {saving ? "Saving…" : "Save to Cloud"}
          </button>
          <button
            className="rounded border border-line bg-panel px-2.5 py-1 text-xs hover:border-accent"
            onClick={() => (item && onDownload ? onDownload(item) : void handleExportLocal())}
            type="button"
          >
            {item && onDownload ? "Download" : "Export"}
          </button>
          <button
            className="rounded px-2.5 py-1 text-xs text-muted hover:bg-panel hover:text-ink"
            onClick={onClose}
            type="button"
          >
            {embedded ? "Back to Cloud Files" : "Close"}
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">
          Streaming cloud document…
        </div>
      ) : kind === "word" ? (
        <div className="flex min-h-0 flex-1 flex-col bg-canvas">
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-1.5 text-xs">
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() => setDocText((t) => (t.startsWith("# ") ? t : `# ${t}`))}
              type="button"
            >
              H1 Title
            </button>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() => setDocText((t) => `${t}\n## Section Heading\n`)}
              type="button"
            >
              + H2 Section
            </button>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() => setDocText((t) => `${t}\n• Bullet item`)}
              type="button"
            >
              + Bullet
            </button>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() => setDocText((t) => `${t}\n1. Numbered point`)}
              type="button"
            >
              + Numbered
            </button>
            <span className="ml-auto text-[11px] text-muted">
              {docText.trim() ? docText.trim().split(/\s+/).length : 0} words
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-6">
            <div className="mx-auto min-h-full max-w-3xl rounded-xl border border-line bg-panel p-8">
              <textarea
                aria-label="Document editor"
                className="h-[62vh] w-full resize-none bg-transparent text-sm leading-7 text-ink outline-none"
                onChange={(e) => setDocText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
                value={docText}
              />
            </div>
          </div>
        </div>
      ) : kind === "excel" ? (
        <div className="flex min-h-0 flex-1 flex-col bg-canvas">
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-1.5 text-xs">
            <span className="rounded border border-line bg-panel-2 px-2 py-1 font-mono font-medium">
              {colLabel(selectedCell.c)}
              {selectedCell.r + 1}
            </span>
            <input
              aria-label="Formula bar"
              className="min-w-64 flex-1 rounded border border-line bg-panel-2 px-2.5 py-1 font-mono text-xs text-ink outline-none focus:border-accent"
              onChange={(e) => {
                const val = e.target.value;
                setWorkbook((prev) => {
                  const nextGrid = (prev.sheets[activeSheet] ?? []).map((row) => [...row]);
                  nextGrid[selectedCell.r][selectedCell.c] = val;
                  return {
                    ...prev,
                    sheets: { ...prev.sheets, [activeSheet]: nextGrid },
                  };
                });
              }}
              value={activeGrid[selectedCell.r]?.[selectedCell.c] ?? ""}
            />
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() =>
                setWorkbook((prev) => {
                  const cur = prev.sheets[activeSheet] ?? [];
                  const cols = cur[0]?.length ?? 8;
                  return {
                    ...prev,
                    sheets: { ...prev.sheets, [activeSheet]: [...cur, Array(cols).fill("")] },
                  };
                })
              }
              type="button"
            >
              + Row
            </button>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent"
              onClick={() =>
                setWorkbook((prev) => {
                  const cur = prev.sheets[activeSheet] ?? [];
                  return {
                    ...prev,
                    sheets: { ...prev.sheets, [activeSheet]: cur.map((r) => [...r, ""]) },
                  };
                })
              }
              type="button"
            >
              + Col
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-panel-2 text-muted">
                <tr>
                  <th className="w-10 border border-line px-2 py-1" />
                  {(activeGrid[0] ?? []).map((_, cIdx) => (
                    <th key={cIdx} className="min-w-28 border border-line px-2 py-1 font-medium">
                      {colLabel(cIdx)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeGrid.map((row, rIdx) => (
                  <tr key={rIdx}>
                    <td className="border border-line bg-panel-2 px-2 py-1 text-center text-muted">
                      {rIdx + 1}
                    </td>
                    {row.map((cell, cIdx) => {
                      const active = selectedCell.r === rIdx && selectedCell.c === cIdx;
                      return (
                        <td
                          key={cIdx}
                          className={`border p-0 ${active ? "border-accent bg-accent/10" : "border-line"}`}
                        >
                          <input
                            className="w-full bg-transparent px-2 py-1 text-xs text-ink outline-none"
                            onChange={(e) => {
                              const val = e.target.value;
                              setWorkbook((prev) => {
                                const nextGrid = (prev.sheets[activeSheet] ?? []).map((r) => [...r]);
                                nextGrid[rIdx][cIdx] = val;
                                return {
                                  ...prev,
                                  sheets: { ...prev.sheets, [activeSheet]: nextGrid },
                                };
                              });
                            }}
                            onFocus={() => setSelectedCell({ r: rIdx, c: cIdx })}
                            value={active ? cell : evalCellDisplay(cell, activeGrid)}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-1 border-t border-line bg-panel-2 px-3 py-1.5 text-xs">
            {workbook.sheetNames.map((name) => (
              <button
                key={name}
                className={`rounded px-2.5 py-1 ${
                  name === activeSheet ? "bg-accent text-white" : "text-muted hover:text-ink"
                }`}
                onClick={() => setActiveSheet(name)}
                type="button"
              >
                {name}
              </button>
            ))}
            <button
              className="rounded border border-line px-2 py-0.5 text-[11px] text-muted hover:text-ink"
              onClick={() => {
                const nextName = `Sheet${workbook.sheetNames.length + 1}`;
                setWorkbook((prev) => ({
                  sheetNames: [...prev.sheetNames, nextName],
                  sheets: {
                    ...prev.sheets,
                    [nextName]: Array.from({ length: 16 }, () => Array(8).fill("")),
                  },
                }));
                setActiveSheet(nextName);
              }}
              type="button"
            >
              + Sheet
            </button>
          </div>
        </div>
      ) : kind === "powerpoint" ? (
        <div className="flex min-h-0 flex-1 bg-canvas">
          {!presenting ? (
            <aside className="w-52 shrink-0 space-y-2 overflow-y-auto border-r border-line bg-panel-2 p-3">
              <button
                className="w-full rounded border border-line bg-panel px-2.5 py-1.5 text-xs hover:border-accent"
                onClick={() => {
                  setSlides((s) => [
                    ...s,
                    { title: `Slide ${s.length + 1}`, body: "Bullet point" },
                  ]);
                  setActiveSlideIdx(slides.length);
                }}
                type="button"
              >
                + New Slide
              </button>
              {slides.map((s, idx) => (
                <button
                  key={idx}
                  className={`block w-full rounded-lg border p-2.5 text-left text-xs ${
                    idx === activeSlideIdx
                      ? "border-accent bg-accent/15 text-ink"
                      : "border-line bg-panel text-muted hover:text-ink"
                  }`}
                  onClick={() => setActiveSlideIdx(idx)}
                  type="button"
                >
                  <div className="text-[10px] text-muted">Slide {idx + 1}</div>
                  <div className="truncate font-medium text-ink">{s.title || "Untitled"}</div>
                </button>
              ))}
            </aside>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-col p-6">
            <div className="mb-3 flex items-center justify-between text-xs">
              <span className="text-muted">
                Slide {activeSlideIdx + 1} of {slides.length}
              </span>
              <div className="flex items-center gap-2">
                {!presenting && slides.length > 0 ? (
                  <button
                    className="rounded border border-line px-2.5 py-1 hover:border-accent"
                    onClick={() => {
                      const cur = slides[activeSlideIdx];
                      if (!cur) return;
                      const next = [...slides];
                      next.splice(activeSlideIdx + 1, 0, { title: `${cur.title} (Copy)`, body: cur.body });
                      setSlides(next);
                      setActiveSlideIdx(activeSlideIdx + 1);
                    }}
                    type="button"
                  >
                    Duplicate
                  </button>
                ) : null}
                <button
                  className="rounded border border-line px-2.5 py-1 hover:border-accent"
                  onClick={() => setPresenting((p) => !p)}
                  type="button"
                >
                  {presenting ? "Exit Slideshow" : "Present"}
                </button>
                {slides.length > 1 && !presenting ? (
                  <button
                    className="rounded border border-line px-2.5 py-1 text-danger hover:border-danger"
                    onClick={() => {
                      setSlides((prev) => prev.filter((_, i) => i !== activeSlideIdx));
                      setActiveSlideIdx((i) => Math.max(0, i - 1));
                    }}
                    type="button"
                  >
                    Delete Slide
                  </button>
                ) : null}
              </div>
            </div>
            <div className="mx-auto flex aspect-video w-full max-w-4xl flex-col justify-center rounded-xl border border-line bg-panel p-10">
              {presenting ? (
                <>
                  <h2 className="text-3xl font-semibold text-ink">{activeSlide.title}</h2>
                  <div className="mt-6 whitespace-pre-wrap text-lg leading-8 text-muted">
                    {activeSlide.body}
                  </div>
                </>
              ) : (
                <>
                  <input
                    aria-label="Slide title"
                    className="border-b border-line bg-transparent pb-3 text-2xl font-semibold text-ink outline-none focus:border-accent"
                    onChange={(e) => {
                      const val = e.target.value;
                      setSlides((prev) =>
                        prev.map((s, idx) => (idx === activeSlideIdx ? { ...s, title: val } : s)),
                      );
                    }}
                    value={activeSlide.title}
                  />
                  <textarea
                    aria-label="Slide body"
                    className="mt-5 flex-1 resize-none bg-transparent text-base leading-7 text-ink outline-none"
                    onChange={(e) => {
                      const val = e.target.value;
                      setSlides((prev) =>
                        prev.map((s, idx) => (idx === activeSlideIdx ? { ...s, body: val } : s)),
                      );
                    }}
                    value={activeSlide.body}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-canvas">
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2 text-xs">
            <span className="text-muted">
              Page {pdfPageIdx + 1} / {pdfPageCount}
            </span>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent disabled:opacity-45"
              disabled={pdfPageIdx <= 0}
              onClick={() => setPdfPageIdx((i) => Math.max(0, i - 1))}
              type="button"
            >
              Prev
            </button>
            <button
              className="rounded border border-line px-2 py-1 hover:border-accent disabled:opacity-45"
              disabled={pdfPageIdx >= pdfPageCount - 1}
              onClick={() => setPdfPageIdx((i) => Math.min(pdfPageCount - 1, i + 1))}
              type="button"
            >
              Next
            </button>
            <button
              className="rounded border border-line px-2.5 py-1 hover:border-accent"
              onClick={() => void runPdfOp({ rotatePageIndex: pdfPageIdx }, "Rotated page 90°")}
              type="button"
            >
              Rotate 90°
            </button>
            <button
              className="rounded border border-line px-2.5 py-1 hover:border-accent"
              onClick={() => void runPdfOp({ addBlankPage: true }, "Added blank page")}
              type="button"
            >
              + Blank Page
            </button>
            <button
              className="rounded border border-line px-2.5 py-1 hover:border-danger disabled:opacity-45"
              disabled={pdfPageCount <= 1}
              onClick={() => void runPdfOp({ deletePageIndex: pdfPageIdx }, "Deleted page")}
              type="button"
            >
              Delete Page
            </button>
            <div className="ml-auto flex items-center gap-1.5">
              <input
                className="rounded border border-line bg-panel-2 px-2 py-1 text-xs text-ink outline-none focus:border-accent"
                onChange={(e) => setPdfStampText(e.target.value)}
                placeholder="Annotation text…"
                value={pdfStampText}
              />
              <button
                className="rounded border border-line px-2.5 py-1 hover:border-accent disabled:opacity-45"
                disabled={!pdfStampText.trim()}
                onClick={() => {
                  const text = pdfStampText;
                  setPdfStampText("");
                  void runPdfOp(
                    { stamp: { pageIndex: pdfPageIdx, text, x: 56, y: 740 } },
                    "Stamped annotation onto page",
                  );
                }}
                type="button"
              >
                Stamp Text
              </button>
            </div>
          </div>
          {pdfBlobUrl ? (
            <iframe className="min-h-0 flex-1 w-full border-0 bg-canvas" src={pdfBlobUrl} title={fileName} />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-muted">
              No PDF loaded.
            </div>
          )}
        </div>
      )}
    </>
  );

  if (embedded) {
    if (!open) return null;
    return <div className="flex min-h-0 flex-1 flex-col bg-panel text-ink">{innerContent}</div>;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="office-studio-title"
      className="m-auto hidden open:flex h-[88vh] w-[92vw] max-w-6xl flex-col rounded-2xl border border-line/80 bg-panel p-0 text-ink shadow-2xl"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      {innerContent}
    </dialog>
  );
}
