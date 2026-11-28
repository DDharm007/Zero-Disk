import type { CloudFile } from "../../types/filesystem";
import { formatBytes, formatDate } from "../../utils/format";

type PropertiesPanelProps = {
  item: CloudFile | null;
  providerName?: string;
  onClose: () => void;
};

export function PropertiesPanel({ item, providerName, onClose }: PropertiesPanelProps) {
  return (
    <aside
      aria-label="Item properties"
      className="flex w-72 shrink-0 flex-col border-l border-line bg-panel p-4 text-xs"
    >
      <div className="flex items-center justify-between border-b border-line pb-2.5">
        <h2 className="font-medium text-ink">Properties</h2>
        <button
          aria-label="Close properties"
          className="px-1.5 py-0.5 text-muted hover:text-ink"
          onClick={onClose}
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-xmark" />
        </button>
      </div>

      {!item ? (
        <p className="mt-4 text-muted">Select a file or folder to inspect its remote metadata.</p>
      ) : (
        <dl className="mt-4 space-y-3 overflow-y-auto">
          <div>
            <dt className="text-muted">Name</dt>
            <dd className="mt-0.5 break-all font-medium text-ink">{item.name}</dd>
          </div>
          <div>
            <dt className="text-muted">Type</dt>
            <dd className="mt-0.5 text-ink">
              {item.isDirectory ? "Folder" : item.mimeType}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Size</dt>
            <dd className="mt-0.5 text-ink">{formatBytes(item.size)}</dd>
          </div>
          <div>
            <dt className="text-muted">Provider</dt>
            <dd className="mt-0.5 text-ink">{providerName ?? item.providerId}</dd>
          </div>
          <div>
            <dt className="text-muted">Remote ID</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-ink">{item.id}</dd>
          </div>
          <div>
            <dt className="text-muted">Created</dt>
            <dd className="mt-0.5 text-ink">{formatDate(item.createdAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Modified</dt>
            <dd className="mt-0.5 text-ink">{formatDate(item.modifiedAt)}</dd>
          </div>
          <div>
            <dt className="text-muted">Checksum</dt>
            <dd className="mt-0.5 break-all font-mono text-[11px] text-ink">
              {item.checksum
                ? `${item.checksumAlgorithm ?? "hash"}: ${item.checksum}`
                : "Not exposed by provider"}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Capabilities</dt>
            <dd className="mt-1 flex flex-wrap gap-1">
              {[
                ["Read", item.canRead],
                ["Write", item.canWrite],
                ["Rename", item.canRename],
                ["Move", item.canMove],
                ["Copy", item.canCopy],
                ["Delete", item.canDelete],
              ].map(([label, allowed]) => (
                <span
                  key={label as string}
                  className={`border px-1.5 py-0.5 text-[10px] ${
                    allowed
                      ? "border-line text-ink"
                      : "border-line/50 text-muted/50 line-through"
                  }`}
                >
                  {label as string}
                </span>
              ))}
            </dd>
          </div>
        </dl>
      )}
    </aside>
  );
}
