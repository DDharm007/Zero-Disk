export function Sidebar() {
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-line bg-panel-2">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <img alt="" className="h-6 w-6" src="/zerodisk-logo.svg" />
        <span className="text-sm font-medium tracking-tight">ZeroDisk</span>
      </div>
      <nav className="px-2 py-3">
        <div className="flex items-center gap-2 bg-panel px-3 py-2 text-sm">
          <i aria-hidden="true" className="fa-solid fa-house w-4 text-center text-xs text-muted" />
          Home
        </div>
      </nav>
      <div className="mt-auto border-t border-line px-4 py-3 text-xs leading-5 text-muted">
        Cloud accounts are not connected yet. Storage appears here after a provider is linked.
      </div>
    </aside>
  );
}
