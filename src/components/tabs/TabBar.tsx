import { useExplorerStore } from "../../stores/explorerStore";

export function TabBar() {
  const tabs = useExplorerStore((s) => s.tabs);
  const activeTabId = useExplorerStore((s) => s.activeTabId);
  const switchTab = useExplorerStore((s) => s.switchTab);
  const closeTab = useExplorerStore((s) => s.closeTab);
  const newTab = useExplorerStore((s) => s.newTab);

  return (
    <div
      aria-label="Explorer tabs"
      className="flex h-9 shrink-0 items-center overflow-x-auto border-b border-line bg-panel-2 px-2"
      role="tablist"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        return (
          <div
            key={tab.id}
            className={`group flex h-7 max-w-44 shrink-0 items-center gap-1.5 border-r border-line px-3 text-xs ${
              active
                ? "border-b-2 border-b-accent bg-panel text-ink"
                : "text-muted hover:bg-panel/60 hover:text-ink"
            }`}
          >
            <button
              aria-selected={active}
              className="min-w-0 flex-1 truncate text-left"
              onClick={() => switchTab(tab.id)}
              role="tab"
              title={tab.title}
              type="button"
            >
              {tab.title}
            </button>
            {tabs.length > 1 ? (
              <button
                aria-label={`Close ${tab.title} tab`}
                className="inline-flex h-4 w-4 items-center justify-center text-[10px] text-muted hover:text-ink"
                onClick={() => closeTab(tab.id)}
                type="button"
              >
                <i aria-hidden="true" className="fa-solid fa-xmark" />
              </button>
            ) : null}
          </div>
        );
      })}
      <button
        aria-label="New tab"
        className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center text-xs text-muted hover:text-ink"
        onClick={newTab}
        title="New tab"
        type="button"
      >
        <i aria-hidden="true" className="fa-solid fa-plus" />
      </button>
    </div>
  );
}
