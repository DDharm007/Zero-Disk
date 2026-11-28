type ToolbarProps = {
  backendConnected: boolean;
  backendStatus: string;
};

export function Toolbar({ backendConnected, backendStatus }: ToolbarProps) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line bg-panel px-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <i aria-hidden="true" className="fa-solid fa-house text-xs text-muted" />
        <span>Home</span>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted">
        <span
          aria-hidden="true"
          className={`inline-block h-2 w-2 rounded-full ${
            backendConnected ? "bg-success" : "bg-warning"
          }`}
        />
        <span>{backendStatus}</span>
      </div>
    </header>
  );
}
