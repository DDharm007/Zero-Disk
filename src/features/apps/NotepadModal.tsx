import { useEffect, useRef, useState } from "react";
import { extractErrorMessage, vfsReadFileBytes, vfsWriteFileBytes } from "../../services/ipc";
import type { CloudFile } from "../../types/filesystem";
import { base64ToUint8, uint8ToBase64 } from "./officeCodecs";

type NotepadModalProps = {
  open: boolean;
  item: CloudFile | null;
  providerId: string | null;
  parentId: string;
  partitionId: string | null;
  onClose: () => void;
  onSaved: () => void;
  onDownload?: (item: CloudFile) => void;
};

export function NotepadModal({
  open,
  item,
  providerId,
  parentId,
  partitionId,
  onClose,
  onSaved,
  onDownload,
}: NotepadModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [fileName, setFileName] = useState("Untitled.txt");
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [wordWrap, setWordWrap] = useState(true);
  const [fontSize, setFontSize] = useState(14);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [cursorInfo, setCursorInfo] = useState({ ln: 1, col: 1 });
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setStatus(null);
    setDirty(false);
    if (!item) {
      setFileName("Notes.txt");
      setText("");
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
      .then((payload) => {
        if (cancelled) return;
        const decoded = new TextDecoder("utf-8", { fatal: false }).decode(
          base64ToUint8(payload.dataBase64),
        );
        setText(decoded);
        setDirty(false);
      })
      .catch((err) => {
        if (!cancelled) setError(extractErrorMessage(err, "Failed to read file from cloud."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, item, partitionId]);

  function updateCursor() {
    const el = textareaRef.current;
    if (!el) return;
    const before = el.value.slice(0, el.selectionStart);
    const lines = before.split("\n");
    setCursorInfo({ ln: lines.length, col: lines[lines.length - 1].length + 1 });
  }

  async function handleSave() {
    const targetProvider = item?.providerId ?? providerId;
    if (!targetProvider) {
      setError("Connect and open a cloud drive to save directly to the cloud.");
      return;
    }
    const cleanName = fileName.trim() || "Untitled.txt";
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const encoded = new TextEncoder().encode(text);
      await vfsWriteFileBytes({
        providerId: targetProvider,
        parentId: item?.parentId ?? parentId ?? "root",
        existingItemId: item?.id ?? null,
        name: cleanName,
        mimeType: "text/plain",
        dataBase64: uint8ToBase64(encoded),
        partitionId,
      });
      setDirty(false);
      setStatus(`Saved ${cleanName} to cloud`);
      onSaved();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to save to cloud."));
    } finally {
      setSaving(false);
    }
  }

  function handleReplaceAll() {
    if (!findQuery) return;
    const next = text.split(findQuery).join(replaceQuery);
    setText(next);
    setDirty(true);
    setStatus(`Replaced occurrences of "${findQuery}"`);
  }

  function insertTimestamp() {
    const el = textareaRef.current;
    const stamp = new Date().toLocaleString();
    if (!el) {
      setText((prev) => `${prev}${stamp}`);
      setDirty(true);
      return;
    }
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const next = text.slice(0, start) + stamp + text.slice(end);
    setText(next);
    setDirty(true);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="notepad-title"
      className="m-auto hidden open:flex h-[84vh] w-[88vw] max-w-5xl flex-col rounded-2xl border border-line/80 bg-panel p-0 text-ink shadow-2xl"
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="flex items-center justify-between border-b border-line bg-panel-2 px-4 py-2.5">
        <div className="flex items-center gap-3">
          <i aria-hidden="true" className="fa-regular fa-file-lines text-accent" />
          <h1 className="text-xs font-medium text-ink" id="notepad-title">
            Notepad —
          </h1>
          <input
            aria-label="Document filename"
            className="rounded border border-line bg-panel px-2 py-0.5 text-xs text-ink outline-none focus:border-accent"
            onChange={(e) => {
              setFileName(e.target.value);
              setDirty(true);
            }}
            value={fileName}
          />
          {dirty ? <span className="text-[11px] text-warning">Modified</span> : null}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            className="rounded border border-accent bg-accent px-3 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            type="button"
          >
            {saving ? "Saving…" : "Save to Cloud"}
          </button>
          {item && onDownload ? (
            <button
              className="rounded border border-line bg-panel px-2.5 py-1 text-xs hover:border-accent"
              onClick={() => onDownload(item)}
              type="button"
            >
              Download
            </button>
          ) : null}
          <button
            className="rounded px-2.5 py-1 text-xs text-muted hover:bg-panel hover:text-ink"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-line bg-panel px-3 py-1.5 text-xs">
        <button
          className="rounded px-2 py-1 text-muted hover:bg-panel-2 hover:text-ink"
          onClick={() => setFindOpen((v) => !v)}
          type="button"
        >
          Find / Replace
        </button>
        <button
          className="rounded px-2 py-1 text-muted hover:bg-panel-2 hover:text-ink"
          onClick={() => setWordWrap((w) => !w)}
          type="button"
        >
          Word Wrap: {wordWrap ? "On" : "Off"}
        </button>
        <button
          className="rounded px-2 py-1 text-muted hover:bg-panel-2 hover:text-ink"
          onClick={insertTimestamp}
          type="button"
        >
          Time/Date
        </button>
        <button
          className="rounded px-2 py-1 text-muted hover:bg-panel-2 hover:text-ink"
          onClick={() => setFontSize((s) => Math.max(11, s - 1))}
          type="button"
        >
          A-
        </button>
        <button
          className="rounded px-2 py-1 text-muted hover:bg-panel-2 hover:text-ink"
          onClick={() => setFontSize((s) => Math.min(24, s + 1))}
          type="button"
        >
          A+
        </button>
      </div>

      {findOpen ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel-2 px-4 py-2 text-xs">
          <input
            className="rounded border border-line bg-panel px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            onChange={(e) => setFindQuery(e.target.value)}
            placeholder="Find text…"
            value={findQuery}
          />
          <input
            className="rounded border border-line bg-panel px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            onChange={(e) => setReplaceQuery(e.target.value)}
            placeholder="Replace with…"
            value={replaceQuery}
          />
          <button
            className="rounded border border-line bg-panel px-2.5 py-1 hover:border-accent"
            onClick={handleReplaceAll}
            type="button"
          >
            Replace All
          </button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 bg-canvas">
        {loading ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted">
            Streaming cloud file into Notepad…
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            className={`h-full w-full resize-none bg-canvas p-5 font-mono text-ink outline-none ${
              wordWrap ? "whitespace-pre-wrap" : "whitespace-pre overflow-x-auto"
            }`}
            onChange={(e) => {
              setText(e.target.value);
              setDirty(true);
              updateCursor();
            }}
            onClick={updateCursor}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                void handleSave();
              } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "h") {
                e.preventDefault();
                setFindOpen(true);
              }
            }}
            onKeyUp={updateCursor}
            spellCheck={false}
            style={{ fontSize: `${fontSize}px`, lineHeight: 1.55 }}
            value={text}
          />
        )}
      </div>

      <div className="flex items-center justify-between border-t border-line bg-panel-2 px-4 py-1.5 text-[11px] text-muted">
        <div className="flex items-center gap-3">
          <span>
            Ln {cursorInfo.ln}, Col {cursorInfo.col}
          </span>
          <span>{text.length} characters</span>
          {status ? <span className="text-success">{status}</span> : null}
          {error ? <span className="text-danger">{error}</span> : null}
        </div>
        <div className="flex items-center gap-3">
          <span>Windows (CRLF)</span>
          <span>UTF-8</span>
          <span>{Math.round((fontSize / 14) * 100)}%</span>
        </div>
      </div>
    </dialog>
  );
}
