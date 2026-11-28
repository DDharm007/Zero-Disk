import { useEffect, useRef } from "react";
import type { CloudFile } from "../../types/filesystem";

export type ContextMenuState = {
  item: CloudFile;
  x: number;
  y: number;
  open: boolean;
} | null;

type ContextMenuProps = {
  state: ContextMenuState;
  isFavorite: boolean;
  onClose: () => void;
  onOpen: (item: CloudFile) => void;
  onOpenNewTab: (item: CloudFile) => void;
  onDownload: (item: CloudFile) => void;
  onCopy: (item: CloudFile) => void;
  onCut: (item: CloudFile) => void;
  onRename: (item: CloudFile) => void;
  onDelete: (item: CloudFile) => void;
  onToggleFavorite: (item: CloudFile) => void;
  onProperties: (item: CloudFile) => void;
};

export function ContextMenu({
  state,
  isFavorite,
  onClose,
  onOpen,
  onOpenNewTab,
  onDownload,
  onCopy,
  onCut,
  onRename,
  onDelete,
  onToggleFavorite,
  onProperties,
}: ContextMenuProps) {
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    if (state?.open) {
      const clampedX = Math.min(state.x, Math.max(8, window.innerWidth - 210));
      const clampedY = Math.min(state.y, Math.max(8, window.innerHeight - 320));
      el.style.left = `${clampedX}px`;
      el.style.top = `${clampedY}px`;
      try {
        if (!el.matches(":popover-open")) {
          el.showPopover();
        }
      } catch {
        el.classList.add(":popover-open");
      }
      const firstBtn = el.querySelector<HTMLButtonElement>("button:not(:disabled)");
      firstBtn?.focus();
    } else {
      try {
        if (el.matches(":popover-open")) {
          el.hidePopover();
        }
      } catch {
        el.classList.remove(":popover-open");
      }
    }
  }, [state]);

  const item = state?.item;
  const menuBtnCls =
    "flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-ink hover:bg-panel-2 disabled:cursor-not-allowed disabled:text-muted/45";

  return (
    <div
      ref={popoverRef}
      aria-label={item ? `Actions for ${item.name}` : "File actions"}
      className="fixed m-0 w-48 border border-line bg-panel p-1 text-ink"
      id="zerodisk-context-menu"
      onToggle={(e) => {
        if ((e.nativeEvent as ToggleEvent).newState === "closed") {
          onClose();
        }
      }}
      popover="auto"
      role="menu"
    >
      {item ? (
        <div className="flex flex-col">
          <button
            className={menuBtnCls}
            onClick={() => {
              onOpen(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>{item.isDirectory ? "Open" : "Preview"}</span>
          </button>
          {item.isDirectory ? (
            <button
              className={menuBtnCls}
              onClick={() => {
                onOpenNewTab(item);
                onClose();
              }}
              role="menuitem"
              type="button"
            >
              <span>Open in new tab</span>
            </button>
          ) : (
            <button
              className={menuBtnCls}
              disabled={!item.canRead}
              onClick={() => {
                onDownload(item);
                onClose();
              }}
              role="menuitem"
              type="button"
            >
              <span>Download</span>
            </button>
          )}
          <div className="my-1 border-t border-line" />
          <button
            className={menuBtnCls}
            disabled={!item.canCopy}
            onClick={() => {
              onCopy(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>Copy</span>
            <span className="text-[10px] text-muted">Ctrl+C</span>
          </button>
          <button
            className={menuBtnCls}
            disabled={!item.canMove}
            onClick={() => {
              onCut(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>Cut</span>
            <span className="text-[10px] text-muted">Ctrl+X</span>
          </button>
          <button
            className={menuBtnCls}
            disabled={!item.canRename}
            onClick={() => {
              onRename(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>Rename</span>
            <span className="text-[10px] text-muted">F2</span>
          </button>
          <button
            className={menuBtnCls}
            onClick={() => {
              onToggleFavorite(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>{isFavorite ? "Remove Favorite" : "Add to Favorites"}</span>
          </button>
          <button
            className={`${menuBtnCls} text-danger`}
            disabled={!item.canDelete}
            onClick={() => {
              onDelete(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>Delete</span>
            <span className="text-[10px] text-muted">Del</span>
          </button>
          <div className="my-1 border-t border-line" />
          <button
            className={menuBtnCls}
            onClick={() => {
              onProperties(item);
              onClose();
            }}
            role="menuitem"
            type="button"
          >
            <span>Properties</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
