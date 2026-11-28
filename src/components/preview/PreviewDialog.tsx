import { useEffect, useMemo, useRef, useState } from "react";
import { extractErrorMessage, vfsReadPreview } from "../../services/ipc";
import type { CloudFile, PreviewPayload } from "../../types/filesystem";
import { formatBytes } from "../../utils/format";

type PreviewDialogProps = {
  item: CloudFile | null;
  partitionId: string | null;
  onClose: () => void;
  onDownload: (item: CloudFile) => void;
};

export function PreviewDialog({
  item,
  partitionId,
  onClose,
  onDownload,
}: PreviewDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [payload, setPayload] = useState<PreviewPayload | null>(null);
  const [exportMime, setExportMime] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (item && !dialog.open) {
      const defaultExport = item.exportFormats[0]?.mimeType ?? null;
      setExportMime(defaultExport);
      dialog.showModal();
    } else if (!item && dialog.open) {
      dialog.close();
      setPayload(null);
      setError(null);
    }
  }, [item]);

  useEffect(() => {
    if (!item) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void vfsReadPreview({
      providerId: item.providerId,
      itemId: item.id,
      partitionId,
      maxBytes: 2 * 1024 * 1024,
      exportMime,
    })
      .then((res) => {
        if (!cancelled) setPayload(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(extractErrorMessage(err, "Could not preview this file."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item, partitionId, exportMime]);

  const objectUrl = useMemo(() => {
    if (!payload) return null;
    if (
      payload.mimeType.startsWith("image/") ||
      payload.mimeType === "application/pdf" ||
      payload.mimeType.startsWith("audio/") ||
      payload.mimeType.startsWith("video/")
    ) {
      const binary = atob(payload.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return URL.createObjectURL(new Blob([bytes], { type: payload.mimeType }));
    }
    return null;
  }, [payload]);

  useEffect(() => {
    return () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [objectUrl]);

  const textPreview = useMemo(() => {
    if (!payload) return null;
    if (
      payload.mimeType.startsWith("text/") ||
      payload.mimeType.includes("json") ||
      payload.mimeType.includes("xml") ||
      payload.mimeType.includes("javascript") ||
      payload.mimeType.includes("typescript")
    ) {
      const binary = atob(payload.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    }
    return null;
  }, [payload]);

  function handleClose() {
    if (dialogRef.current) dialogRef.current.returnValue = "";
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="preview-dialog-title"
      className="m-auto w-full max-w-3xl border border-line bg-panel p-5 text-ink"
      onClose={handleClose}
    >
      <div className="flex items-center justify-between gap-4 border-b border-line pb-3">
        <div className="min-w-0">
          <h1 className="truncate text-base font-medium" id="preview-dialog-title">
            {item?.name ?? "Preview"}
          </h1>
          {item ? (
            <p className="text-xs text-muted">
              {payload?.mimeType ?? item.mimeType} · {formatBytes(item.size)}
              {payload?.truncated ? " (bounded 2 MB preview)" : ""}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {item && item.exportFormats.length > 0 ? (
            <select
              aria-label="Export format"
              className="border border-line bg-canvas px-2 py-1 text-xs text-ink"
              onChange={(e) => setExportMime(e.target.value)}
              value={exportMime ?? ""}
            >
              {item.exportFormats.map((fmt) => (
                <option key={fmt.mimeType} value={fmt.mimeType}>
                  {fmt.label}
                </option>
              ))}
            </select>
          ) : null}
          {item ? (
            <button
              className="border border-line px-3 py-1 text-xs hover:border-accent"
              onClick={() => onDownload(item)}
              type="button"
            >
              Download
            </button>
          ) : null}
          <button
            autoFocus
            className="border border-line px-3 py-1 text-xs text-muted hover:text-ink"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
        </div>
      </div>

      <div className="mt-4 flex max-h-[65vh] min-h-60 items-center justify-center overflow-auto border border-line bg-canvas p-4">
        {loading ? (
          <p className="text-sm text-muted">Streaming bounded preview…</p>
        ) : error ? (
          <p className="text-sm text-danger">{error}</p>
        ) : textPreview !== null ? (
          <pre className="w-full self-start overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5 text-ink">
            {textPreview}
          </pre>
        ) : objectUrl && payload?.mimeType.startsWith("image/") ? (
          <img alt={item?.name ?? ""} className="max-h-[58vh] object-contain" src={objectUrl} />
        ) : objectUrl && payload?.mimeType === "application/pdf" ? (
          <iframe className="h-[58vh] w-full border-0" src={objectUrl} title={item?.name ?? "PDF"} />
        ) : objectUrl && payload?.mimeType.startsWith("audio/") ? (
          <audio className="w-full max-w-md" controls src={objectUrl} />
        ) : objectUrl && payload?.mimeType.startsWith("video/") ? (
          <video className="max-h-[58vh] w-full" controls src={objectUrl} />
        ) : (
          <div className="text-center text-xs text-muted">
            <p>Inline preview is not available for MIME type {payload?.mimeType ?? item?.mimeType}.</p>
            <p className="mt-1">Use Download to save and open this file locally.</p>
          </div>
        )}
      </div>
    </dialog>
  );
}
