import { useEffect, useState } from "react";
import { useExplorerStore } from "../../stores/explorerStore";

function safeGetWindow() {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return null;
  }
  return import("@tauri-apps/api/window").then((m) => m.getCurrentWindow());
}

export function TitleBar() {
  const tabs = useExplorerStore((s) => s.tabs);
  const activeTabId = useExplorerStore((s) => s.activeTabId);
  const switchTab = useExplorerStore((s) => s.switchTab);
  const closeTab = useExplorerStore((s) => s.closeTab);
  const newTab = useExplorerStore((s) => s.newTab);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const winPromise = safeGetWindow();
    if (!winPromise) return;
    void winPromise.then(async (appWin) => {
      try {
        setMaximized(await appWin.isMaximized());
        unlisten = await appWin.onResized(async () => {
          setMaximized(await appWin.isMaximized());
        });
      } catch {
        // Non-Tauri environment
      }
    });
    return () => {
      unlisten?.();
    };
  }, []);

  async function handleMinimize() {
    const appWin = await safeGetWindow();
    await appWin?.minimize();
  }

  async function handleToggleMaximize() {
    const appWin = await safeGetWindow();
    await appWin?.toggleMaximize();
    if (appWin) {
      setMaximized(await appWin.isMaximized());
    }
  }

  async function handleClose() {
    const appWin = await safeGetWindow();
    await appWin?.close();
  }

  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line/70 bg-panel-2/95 pl-3 backdrop-blur-xl">
      {/* ZeroDisk Minimal Brand */}
      <div
        className="flex h-full shrink-0 items-center gap-2 border-r border-line/60 pr-3"
        data-tauri-drag-region
        onDoubleClick={() => void handleToggleMaximize()}
      >
        <img
          alt=""
          className="pointer-events-none h-6 w-6 object-contain"
          draggable={false}
          src="/zerodisk-logo.png"
        />
        <span className="pointer-events-none text-xs font-semibold tracking-tight text-ink">
          ZeroDisk
        </span>
      </div>

      {/* Minimal Floating Pill Tabs */}
      <div
        aria-label="Explorer tabs"
        className="flex h-full min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        role="tablist"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              className={`group flex h-7 max-w-44 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs transition-all ${
                active
                  ? "border border-line/80 bg-panel text-ink shadow-xs"
                  : "border border-transparent text-muted hover:bg-panel/50 hover:text-ink"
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
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] text-muted opacity-0 transition-opacity hover:bg-panel-2 hover:text-ink group-hover:opacity-100"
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
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs text-muted transition-colors hover:bg-panel/60 hover:text-ink"
          onClick={newTab}
          title="New tab (Ctrl+T)"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-plus" />
        </button>

        <div
          className="h-full min-w-12 flex-1"
          data-tauri-drag-region
          onDoubleClick={() => void handleToggleMaximize()}
        />
      </div>

      {/* Windows 11 Window Controls */}
      <div className="flex h-full shrink-0 items-center">
        <button
          aria-label="Minimize window"
          className="inline-flex h-full w-11 items-center justify-center text-xs text-muted transition-colors hover:bg-panel hover:text-ink"
          onClick={() => void handleMinimize()}
          title="Minimize"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-minus text-[11px]" />
        </button>
        <button
          aria-label={maximized ? "Restore window" : "Maximize window"}
          className="inline-flex h-full w-11 items-center justify-center text-xs text-muted transition-colors hover:bg-panel hover:text-ink"
          onClick={() => void handleToggleMaximize()}
          title={maximized ? "Restore Down" : "Maximize"}
          type="button"
        >
          <i
            aria-hidden="true"
            className={`fa-regular ${maximized ? "fa-window-restore" : "fa-square"} text-[11px]`}
          />
        </button>
        <button
          aria-label="Close window"
          className="inline-flex h-full w-11 items-center justify-center text-xs text-muted transition-colors hover:bg-[#E81123] hover:text-white"
          onClick={() => void handleClose()}
          title="Close"
          type="button"
        >
          <i aria-hidden="true" className="fa-solid fa-xmark text-xs" />
        </button>
      </div>
    </header>
  );
}
