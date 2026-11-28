import type { DragEvent } from "react";
import { useExplorerStore } from "../../stores/explorerStore";

type BreadcrumbsProps = {
  onDropOnFolder?: (targetFolderId: string, event: DragEvent) => void;
};

export function Breadcrumbs({ onDropOnFolder }: BreadcrumbsProps) {
  const activeTab = useExplorerStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const navigateBreadcrumb = useExplorerStore((s) => s.navigateBreadcrumb);

  const crumbs = activeTab?.breadcrumbs ?? [{ id: "home", label: "Home" }];

  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs">
      {crumbs.map((crumb, idx) => {
        const isLast = idx === crumbs.length - 1;
        return (
          <div key={`${crumb.id}-${idx}`} className="flex shrink-0 items-center gap-1">
            {idx > 0 ? (
              <i aria-hidden="true" className="fa-solid fa-chevron-right text-[9px] text-muted" />
            ) : null}
            <button
              aria-current={isLast ? "location" : undefined}
              className={`max-w-40 truncate px-1.5 py-0.5 ${
                isLast ? "font-medium text-ink" : "text-muted hover:text-ink"
              }`}
              onClick={() => navigateBreadcrumb(crumb.id)}
              onDragOver={(e) => {
                if (onDropOnFolder && !isLast) e.preventDefault();
              }}
              onDrop={(e) => {
                if (onDropOnFolder && !isLast) onDropOnFolder(crumb.id, e);
              }}
              title={crumb.label}
              type="button"
            >
              {crumb.label}
            </button>
          </div>
        );
      })}
    </nav>
  );
}
