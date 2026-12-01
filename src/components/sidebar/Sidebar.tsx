import { useState, type DragEvent } from "react";
import type { StudioKind } from "../../features/apps/OfficePdfStudio";
import { useExplorerStore } from "../../stores/explorerStore";
import type { PartitionView } from "../../types/partitions";
import type { ProviderRecord } from "../../types/providers";
import { formatBytes, providerIconClass } from "../../utils/format";

type SidebarProps = {
  providers: ProviderRecord[];
  partitions: PartitionView[];
  activeTransfersCount: number;
  pendingCommitCount?: number;
  onOpenConnect: () => void;
  onSelectProvider?: (provider: ProviderRecord) => void;
  onOpenNewPartition: () => void;
  onEditPartition: (partition: PartitionView) => void;
  onOpenNotepad?: () => void;
  onOpenStudio?: (kind: StudioKind) => void;
  onOpenProductivitySuite?: (tool?: string) => void;
  onDropOnTarget?: (target: {
    providerId: string;
    folderId: string;
    partitionId: string | null;
  }, e: DragEvent) => void;
};

export function Sidebar({
  providers,
  partitions,
  activeTransfersCount,
  pendingCommitCount = 0,
  onOpenConnect,
  onSelectProvider,
  onOpenNewPartition,
  onEditPartition,
  onOpenNotepad,
  onOpenStudio,
  onOpenProductivitySuite,
  onDropOnTarget,
}: SidebarProps) {
  const activeTab = useExplorerStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const openSection = useExplorerStore((s) => s.openSection);
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({});
  const [partitionsOpen, setPartitionsOpen] = useState(true);
  const [notepadToolsOpen, setNotepadToolsOpen] = useState(true);

  const navCls = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
      active
        ? "bg-accent/18 font-medium text-ink"
        : "text-muted hover:bg-panel/60 hover:text-ink"
    }`;

  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-line/70 bg-panel-2/90 backdrop-blur-xl">
      <nav aria-label="Primary navigation" className="flex-1 space-y-4 overflow-y-auto px-2.5 py-3">
        <div className="space-y-0.5">
          <button
            className={navCls(activeTab?.section === "home")}
            onClick={() =>
              openSection({
                section: "home",
                title: "Home",
                breadcrumbs: [{ id: "home", label: "Home" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-house w-4 text-center text-[11px]" />
            <span>Home</span>
          </button>
          <button
            className={navCls(activeTab?.section === "favorites")}
            onClick={() =>
              openSection({
                section: "favorites",
                title: "Favorites",
                breadcrumbs: [{ id: "favorites", label: "Favorites" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-star w-4 text-center text-[11px]" />
            <span>Favorites</span>
          </button>
          <button
            className={navCls(activeTab?.section === "recent")}
            onClick={() =>
              openSection({
                section: "recent",
                title: "Recent",
                breadcrumbs: [{ id: "recent", label: "Recent" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-regular fa-clock w-4 text-center text-[11px]" />
            <span>Recent</span>
          </button>
        </div>

        <div>
          <div className="flex items-center justify-between px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">
            <span>Connected Storage</span>
            <button
              aria-label="Connect storage provider"
              className="px-1 text-muted hover:text-ink"
              onClick={onOpenConnect}
              title="Connect storage provider"
              type="button"
            >
              <i aria-hidden="true" className="fa-solid fa-plus text-[11px]" />
            </button>
          </div>
          {providers.length === 0 ? (
            <p className="px-3 py-1 text-xs text-muted">No accounts connected.</p>
          ) : (
            <ul className="space-y-0.5">
              {providers.map((p) => {
                const pt = String(p.providerType);
                const isPortal = pt.startsWith("portal_");
                const portalKey = isPortal ? pt.replace("portal_", "") : "";
                const expanded = !isPortal && (expandedProviders[p.id] ?? true);
                const isProviderActive =
                  (activeTab?.section === "provider" || activeTab?.section === "portal") &&
                  activeTab.providerId === p.id;
                const rootId = isPortal ? portalKey : p.rootIdentifier || "root";
                const rootLabel =
                  pt === "google_drive"
                    ? "My Drive"
                    : pt === "onedrive"
                      ? "My Files"
                      : pt === "dropbox"
                        ? "All Files"
                        : "Remote Root";

                return (
                  <li key={p.id}>
                    <div className="flex items-center">
                      {!isPortal ? (
                        <button
                          aria-expanded={expanded}
                          aria-label={`Toggle ${p.displayName}`}
                          className="px-1.5 py-1 text-[10px] text-muted hover:text-ink"
                          onClick={() =>
                            setExpandedProviders((prev) => ({ ...prev, [p.id]: !expanded }))
                          }
                          type="button"
                        >
                          <i
                            aria-hidden="true"
                            className={`fa-solid ${expanded ? "fa-chevron-down" : "fa-chevron-right"}`}
                          />
                        </button>
                      ) : null}
                      <button
                        className={`flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                          isProviderActive && (isPortal || activeTab?.folderId === rootId)
                            ? "bg-accent/15 font-medium text-ink"
                            : "text-ink hover:bg-panel/60"
                        }`}
                        onClick={() => {
                          if (onSelectProvider) {
                            onSelectProvider(p);
                            return;
                          }
                          openSection({
                            section: isPortal ? "portal" : "provider",
                            title: isPortal ? `${p.displayName} Web` : p.displayName,
                            providerId: p.id,
                            folderId: rootId,
                            breadcrumbs: [{ id: rootId, label: p.displayName }],
                          });
                        }}
                        onDragOver={(e) => {
                          if (onDropOnTarget && !isPortal) e.preventDefault();
                        }}
                        onDrop={(e) => {
                          if (!isPortal) {
                            onDropOnTarget?.(
                              {
                                providerId: p.id,
                                folderId: rootId,
                                partitionId: null,
                              },
                              e,
                            );
                          }
                        }}
                        type="button"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <i
                            aria-hidden="true"
                            className={`${providerIconClass(p.providerType)} w-3.5 text-center text-[11px] text-muted`}
                          />
                          <span className="truncate">{p.displayName}</span>
                        </span>
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            p.connectionStatus === "connected" ? "bg-success" : "bg-warning"
                          }`}
                          title={p.connectionStatus}
                        />
                      </button>
                    </div>

                    {expanded ? (
                      <ul className="ml-6 space-y-0.5 border-l border-line pl-2">
                        <li>
                          <button
                            className={navCls(
                              isProviderActive && activeTab?.folderId === rootId,
                            )}
                            onClick={() =>
                              openSection({
                                section: "provider",
                                title: rootLabel,
                                providerId: p.id,
                                folderId: rootId,
                                breadcrumbs: [
                                  { id: rootId, label: `${p.displayName} / ${rootLabel}` },
                                ],
                              })
                            }
                            type="button"
                          >
                            <span>{rootLabel}</span>
                          </button>
                        </li>
                        {p.providerType === "google_drive" ? (
                          <li>
                            <button
                              className={navCls(
                                isProviderActive && activeTab?.folderId === "__shared_drives__",
                              )}
                              onClick={() =>
                                openSection({
                                  section: "provider",
                                  title: "Shared Drives",
                                  providerId: p.id,
                                  folderId: "__shared_drives__",
                                  breadcrumbs: [
                                    { id: "__shared_drives__", label: `${p.displayName} / Shared Drives` },
                                  ],
                                })
                              }
                              type="button"
                            >
                              <span>Shared Drives</span>
                            </button>
                          </li>
                        ) : null}
                        {p.providerType === "onedrive" ? (
                          <li>
                            <button
                              className={navCls(
                                isProviderActive && activeTab?.folderId === "__shared__",
                              )}
                              onClick={() =>
                                openSection({
                                  section: "provider",
                                  title: "Shared",
                                  providerId: p.id,
                                  folderId: "__shared__",
                                  breadcrumbs: [
                                    { id: "__shared__", label: `${p.displayName} / Shared` },
                                  ],
                                })
                              }
                              type="button"
                            >
                              <span>Shared</span>
                            </button>
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">
            <button
              className="flex items-center gap-1 hover:text-ink"
              onClick={() => setPartitionsOpen((v) => !v)}
              type="button"
            >
              <i
                aria-hidden="true"
                className={`fa-solid ${partitionsOpen ? "fa-chevron-down" : "fa-chevron-right"} text-[9px]`}
              />
              <span>Virtual Partitions</span>
            </button>
            <button
              aria-label="Create virtual partition"
              className="px-1 text-muted hover:text-ink"
              onClick={onOpenNewPartition}
              title="Create virtual partition"
              type="button"
            >
              <i aria-hidden="true" className="fa-solid fa-plus text-[11px]" />
            </button>
          </div>
          {partitionsOpen ? (
            partitions.length === 0 ? (
              <p className="px-3 py-1 text-xs text-muted">No partitions configured.</p>
            ) : (
              <ul className="space-y-1">
                {partitions.map((part) => {
                  const pct = Math.min(
                    100,
                    Math.round((part.usedBytes / Math.max(1, part.quotaBytes)) * 100),
                  );
                  const active =
                    activeTab?.section === "partition" && activeTab.partitionId === part.id;
                  return (
                    <li key={part.id} className="px-1">
                      <div className="flex items-center justify-between gap-1">
                        <button
                          className={`min-w-0 flex-1 px-2 py-1.5 text-left text-xs ${
                            active ? "bg-panel font-medium text-ink" : "text-ink hover:bg-panel/60"
                          }`}
                          onClick={() =>
                            openSection({
                              section: "partition",
                              title: part.name,
                              providerId: part.providerId,
                              partitionId: part.id,
                              folderId: part.remoteRootId,
                              breadcrumbs: [{ id: part.remoteRootId, label: part.name }],
                            })
                          }
                          onDragOver={(e) => {
                            if (onDropOnTarget && !part.isReadOnly) e.preventDefault();
                          }}
                          onDrop={(e) => {
                            if (!part.isReadOnly) {
                              onDropOnTarget?.(
                                {
                                  providerId: part.providerId,
                                  folderId: part.remoteRootId,
                                  partitionId: part.id,
                                },
                                e,
                              );
                            }
                          }}
                          type="button"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="truncate">{part.name}</span>
                            {part.isReadOnly ? (
                              <i
                                aria-label="Read-only"
                                className="fa-solid fa-lock text-[10px] text-muted"
                                title="Read-only"
                              />
                            ) : null}
                          </div>
                          <div className="mt-1 h-1 w-full bg-line">
                            <div className="h-1 bg-accent" style={{ width: `${pct}%` }} />
                          </div>
                          <div className="mt-0.5 text-[10px] text-muted">
                            {formatBytes(part.usedBytes)} / {formatBytes(part.quotaBytes)}
                          </div>
                        </button>
                        <button
                          aria-label={`Manage partition ${part.name}`}
                          className="px-1.5 py-1 text-[11px] text-muted hover:text-ink"
                          onClick={() => onEditPartition(part)}
                          title="Partition settings"
                          type="button"
                        >
                          <i aria-hidden="true" className="fa-solid fa-sliders" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )
          ) : null}
        </div>

        <div className="space-y-0.5 border-t border-line pt-3">
          <button
            className={navCls(activeTab?.section === "browser")}
            onClick={() =>
              openSection({
                section: "browser",
                title: "Web Browser",
                breadcrumbs: [{ id: "browser", label: "Web Browser" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-globe w-4 text-center text-[11px] text-accent" />
            <span>Web Browser</span>
          </button>

          {onOpenNotepad || onOpenStudio ? (
            <div className="space-y-0.5">
              <div className="flex items-center">
                <button
                  aria-expanded={notepadToolsOpen}
                  aria-label="Toggle Cloud Notepad tools"
                  className="px-1 py-1 text-[10px] text-muted hover:text-ink"
                  onClick={() => setNotepadToolsOpen((v) => !v)}
                  type="button"
                >
                  <i
                    aria-hidden="true"
                    className={`fa-solid ${notepadToolsOpen ? "fa-chevron-down" : "fa-chevron-right"}`}
                  />
                </button>
                <button
                  className={navCls(false)}
                  onClick={() => {
                    if (onOpenNotepad) onOpenNotepad();
                    else setNotepadToolsOpen((v) => !v);
                  }}
                  type="button"
                >
                  <i aria-hidden="true" className="fa-regular fa-note-sticky w-4 text-center text-[11px] text-accent" />
                  <span>Cloud Notepad</span>
                </button>
              </div>
              {notepadToolsOpen ? (
                <ul className="space-y-0.5 pl-6">
                  {onOpenNotepad ? (
                    <li>
                      <button
                        className={navCls(false)}
                        onClick={onOpenNotepad}
                        type="button"
                      >
                        <i aria-hidden="true" className="fa-regular fa-file-lines w-4 text-center text-[11px] text-muted" />
                        <span>Notes (.txt)</span>
                      </button>
                    </li>
                  ) : null}
                  {onOpenStudio || onOpenProductivitySuite ? (
                    <>
                      <li>
                        <button
                          className={navCls(false)}
                          onClick={() =>
                            onOpenProductivitySuite
                              ? onOpenProductivitySuite("zerodoc")
                              : onOpenStudio?.("word")
                          }
                          type="button"
                        >
                          <img alt="" className="h-3.5 w-3.5 shrink-0" src="/logos/zerodoc.svg" />
                          <span>ZeroDoc (.docx)</span>
                        </button>
                      </li>
                      <li>
                        <button
                          className={navCls(false)}
                          onClick={() =>
                            onOpenProductivitySuite
                              ? onOpenProductivitySuite("zerogrid")
                              : onOpenStudio?.("excel")
                          }
                          type="button"
                        >
                          <img alt="" className="h-3.5 w-3.5 shrink-0" src="/logos/zerogrid.svg" />
                          <span>ZeroGrid (.xlsx)</span>
                        </button>
                      </li>
                      <li>
                        <button
                          className={navCls(false)}
                          onClick={() =>
                            onOpenProductivitySuite
                              ? onOpenProductivitySuite("zeroppt")
                              : onOpenStudio?.("powerpoint")
                          }
                          type="button"
                        >
                          <img alt="" className="h-3.5 w-3.5 shrink-0" src="/logos/zeroppt.svg" />
                          <span>ZeroPPT (.pptx)</span>
                        </button>
                      </li>
                      <li>
                        <button
                          className={navCls(false)}
                          onClick={() =>
                            onOpenProductivitySuite
                              ? onOpenProductivitySuite("zeropdf")
                              : onOpenStudio?.("pdf")
                          }
                          type="button"
                        >
                          <img alt="" className="h-3.5 w-3.5 shrink-0" src="/logos/zeropdf.svg" />
                          <span>ZeroPDF (.pdf)</span>
                        </button>
                      </li>
                    </>
                  ) : null}
                  {onOpenProductivitySuite ? (
                    <li>
                      <button
                        className={navCls(false)}
                        onClick={() => onOpenProductivitySuite("hub")}
                        type="button"
                      >
                        <i aria-hidden="true" className="fa-solid fa-up-right-from-square w-4 text-center text-[10px] text-accent" />
                        <span>Open Suite Window</span>
                      </button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          ) : null}

          <button
            className={navCls(activeTab?.section === "transfers")}
            onClick={() =>
              openSection({
                section: "transfers",
                title: "Transfers",
                breadcrumbs: [{ id: "transfers", label: "Transfers" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-right-left w-4 text-center text-[11px]" />
            <span className="flex-1">Transfers</span>
            {activeTransfersCount > 0 ? (
              <span className="rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-medium text-white">
                {activeTransfersCount}
              </span>
            ) : null}
          </button>
          <button
            className={navCls(activeTab?.section === "commits")}
            onClick={() =>
              openSection({
                section: "commits",
                title: "Commit Agent",
                breadcrumbs: [{ id: "commits", label: "Commit Agent" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-cloud-arrow-up w-4 text-center text-[11px] text-accent" />
            <span className="flex-1">Commit Agent</span>
            {pendingCommitCount > 0 ? (
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                {pendingCommitCount}
              </span>
            ) : null}
          </button>
          {providers.some((p) => p.providerType === "google_drive") ? (
            <button
              className={navCls(activeTab?.section === "trash")}
              onClick={() => {
                const firstTrashProvider = providers.find((p) => p.providerType === "google_drive");
                openSection({
                  section: "trash",
                  title: "Trash",
                  providerId: firstTrashProvider?.id ?? null,
                  breadcrumbs: [{ id: "trash", label: "Trash" }],
                });
              }}
              type="button"
            >
              <i aria-hidden="true" className="fa-regular fa-trash-can w-4 text-center text-[11px]" />
              <span>Trash</span>
            </button>
          ) : null}
          <button
            className={navCls(activeTab?.section === "powershell")}
            onClick={() =>
              openSection({
                section: "powershell",
                title: "PowerShell",
                breadcrumbs: [{ id: "powershell", label: "Windows PowerShell" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-terminal w-4 text-center text-[11px] text-accent" />
            <span>PowerShell</span>
          </button>
          <button
            className={navCls(activeTab?.section === "settings")}
            onClick={() =>
              openSection({
                section: "settings",
                title: "Settings",
                breadcrumbs: [{ id: "settings", label: "Settings" }],
              })
            }
            type="button"
          >
            <i aria-hidden="true" className="fa-solid fa-gear w-4 text-center text-[11px]" />
            <span>Settings</span>
          </button>
        </div>
      </nav>

      {providers.length > 0 ? (
        <div className="mt-auto border-t border-line px-4 py-2.5 text-[11px] leading-4 text-muted">
          {`${providers.length} cloud${providers.length === 1 ? "" : "s"} · ${partitions.length} partition${partitions.length === 1 ? "" : "s"}`}
        </div>
      ) : null}
    </aside>
  );
}
