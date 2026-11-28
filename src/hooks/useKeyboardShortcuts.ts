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

      if (event.ctrlKey && event.key === "Tab") {
        event.preventDefault();
        if (event.shiftKey) {
          handlers.onPrevTab();
        } else {
          handlers.onNextTab();
        }
        return;
      }

      if (event.ctrlKey && event.key.toLowerCase() === "w") {
        event.preventDefault();
        handlers.onCloseTab();
        return;
      }

      if (event.ctrlKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        handlers.onSearch();
        return;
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
