import { useEffect } from "react";

type ShortcutHandlers = {
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
  onSearch: () => void;
  onNewFolder: () => void;
  onRename: () => void;
  onDelete: () => void;
  onOpenSelected: () => void;
  onGoUp: () => void;
  onGoBack?: () => void;
  onGoForward?: () => void;
  onRefresh?: () => void;
  onNewTab?: () => void;
  onUndo?: () => void;
  onOpenTerminal?: () => void;
  onNextTab: () => void;
  onPrevTab: () => void;
  onCloseTab: () => void;
};

export function useKeyboardShortcuts(handlers: ShortcutHandlers) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (document.querySelector("dialog[open]")) {
        return;
      }

      if (event.key === "F5") {
        event.preventDefault();
        handlers.onRefresh?.();
        return;
      }

      if (event.key === "F3" || event.key === "F7") {
        event.preventDefault();
        return;
      }

      if (event.altKey) {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          handlers.onGoBack?.();
          return;
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          handlers.onGoForward?.();
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          handlers.onGoUp();
          return;
        }
      }

      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        if (event.shiftKey) {
          handlers.onPrevTab();
        } else {
          handlers.onNextTab();
        }
        return;
      }

      if (event.ctrlKey) {
        const lower = event.key.toLowerCase();
        if (lower === "w") {
          event.preventDefault();
          handlers.onCloseTab();
          return;
        }
        if (lower === "t") {
          event.preventDefault();
          handlers.onNewTab?.();
          return;
        }
        if (lower === "r") {
          event.preventDefault();
          handlers.onRefresh?.();
          return;
        }
        if (lower === "f") {
          event.preventDefault();
          handlers.onSearch();
          return;
        }
        if (lower === "p" || lower === "s" || lower === "u") {
          event.preventDefault();
          return;
        }
      }

      if (isEditable) return;

      if (event.ctrlKey) {
        switch (event.key.toLowerCase()) {
          case "c":
            event.preventDefault();
            handlers.onCopy();
            return;
          case "x":
            event.preventDefault();
            handlers.onCut();
            return;
          case "v":
            event.preventDefault();
            handlers.onPaste();
            return;
          case "a":
            event.preventDefault();
            handlers.onSelectAll();
            return;
          case "n":
            event.preventDefault();
            handlers.onNewFolder();
            return;
          case "z":
            event.preventDefault();
            handlers.onUndo?.();
            return;
          case "`":
            event.preventDefault();
            handlers.onOpenTerminal?.();
            return;
        }
      }

      switch (event.key) {
        case "F2":
          event.preventDefault();
          handlers.onRename();
          break;
        case "Delete":
          event.preventDefault();
          handlers.onDelete();
          break;
        case "Enter":
          event.preventDefault();
          handlers.onOpenSelected();
          break;
        case "Backspace":
          event.preventDefault();
          handlers.onGoUp();
          break;
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handlers]);
}
