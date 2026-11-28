import type { PartitionView } from "../../types/partitions";
import type { ProviderRecord } from "../../types/providers";

type SidebarProps = {
  providers?: ProviderRecord[];
  partitions?: PartitionView[];
  onOpenConnect?: () => void;
  onOpenNewPartition?: () => void;
  onSelectPartition?: (partition: PartitionView) => void;
};

export function Sidebar({
  providers = [],
  partitions = [],
  onOpenConnect,
  onOpenNewPartition,
  onSelectPartition,
}: SidebarProps) {
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-line bg-panel-2">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <img alt="" className="h-6 w-6" src="/zerodisk-logo.svg" />
        <span className="text-sm font-medium tracking-tight">ZeroDisk</span>
      </div>
      <nav className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
        <div>
          <div className="flex items-center gap-2 bg-panel px-3 py-2 text-sm">
            <i aria-hidden="true" className="fa-solid fa-house w-4 text-center text-xs text-muted" />
            Home
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">
            <span>Connected Storage</span>
            {onOpenConnect ? (
              <button
                aria-label="Connect storage provider"
                className="px-1 text-muted hover:text-ink"
                onClick={onOpenConnect}
                title="Connect storage provider"
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-plus text-[11px]" />
              </button>
            ) : null}
          </div>
          {providers.length === 0 ? (
            <p className="px-3 py-1.5 text-xs text-muted">No cloud providers connected.</p>
          ) : (
            <ul className="space-y-1">
              {providers.map((p) => (
                <li
                  key={p.id}
                  className="flex items-center justify-between px-3 py-1.5 text-xs text-ink"
                >
                  <span className="truncate">{p.displayName}</span>
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      p.connectionStatus === "connected" ? "bg-success" : "bg-warning"
                    }`}
                    title={p.connectionStatus}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">
            <span>Virtual Partitions</span>
            {onOpenNewPartition ? (
              <button
                aria-label="Create virtual partition"
                className="px-1 text-muted hover:text-ink"
                onClick={onOpenNewPartition}
                title="Create virtual partition"
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-plus text-[11px]" />
              </button>
            ) : null}
          </div>
          {partitions.length === 0 ? (
            <p className="px-3 py-1.5 text-xs text-muted">No partitions configured.</p>
          ) : (
            <ul className="space-y-1">
              {partitions.map((part) => (
                <li key={part.id}>
                  <button
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-ink hover:bg-panel"
                    onClick={() => onSelectPartition?.(part)}
                    type="button"
                  >
                    <span className="truncate">{part.name}</span>
                    {part.isReadOnly ? (
                      <i
                        aria-label="Read-only"
                        className="fa-solid fa-lock text-[10px] text-muted"
                        title="Read-only"
                      />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </nav>
      <div className="mt-auto border-t border-line px-4 py-3 text-xs leading-5 text-muted">
        {providers.length === 0
          ? "Connect Google Drive, OneDrive, or WebDAV to manage cloud files."
          : `${providers.length} provider${providers.length === 1 ? "" : "s"} · ${partitions.length} partition${partitions.length === 1 ? "" : "s"}`}
      </div>
    </aside>
  );
}
