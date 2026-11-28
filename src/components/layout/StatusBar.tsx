type StatusBarProps = {
  itemSummary: string;
  storageSummary: string;
};

export function StatusBar({ itemSummary, storageSummary }: StatusBarProps) {
  return (
    <footer className="flex h-8 shrink-0 items-center justify-between border-t border-line bg-panel-2 px-4 text-xs text-muted">
      <span>{itemSummary}</span>
      <span>{storageSummary}</span>
    </footer>
  );
}
