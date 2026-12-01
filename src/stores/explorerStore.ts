import { create } from "zustand";
import type { CloudFile } from "../types/filesystem";
import type { SortDirection, SortField, ViewMode } from "../types/settings";

export type NavSection =
  | "home"
  | "favorites"
  | "recent"
  | "provider"
  | "portal"
  | "portal_login"
  | "partition"
  | "trash"
  | "transfers"
  | "commits"
  | "browser"
  | "powershell"
  | "settings";

export type BreadcrumbSegment = {
  id: string;
  label: string;
};

export type HistoryEntry = {
  section: NavSection;
  providerId: string | null;
  partitionId: string | null;
  folderId: string;
  breadcrumbs: BreadcrumbSegment[];
  title: string;
};

export type ExplorerTab = {
  id: string;
  title: string;
  section: NavSection;
  providerId: string | null;
  partitionId: string | null;
  folderId: string;
  breadcrumbs: BreadcrumbSegment[];
  history: HistoryEntry[];
  historyIndex: number;
  selectedIds: string[];
  viewMode: ViewMode;
  sortBy: SortField;
  sortDirection: SortDirection;
};

export type ClipboardState = {
  mode: "copy" | "cut";
  sourcePartitionId: string | null;
  items: CloudFile[];
};

export type SearchScope = "directory" | "provider" | "partition" | "global";

function makeTab(overrides?: Partial<ExplorerTab>): ExplorerTab {
  const initialEntry: HistoryEntry = {
    section: overrides?.section ?? "home",
    providerId: overrides?.providerId ?? null,
    partitionId: overrides?.partitionId ?? null,
    folderId: overrides?.folderId ?? "root",
    breadcrumbs: overrides?.breadcrumbs ?? [{ id: "home", label: "Home" }],
    title: overrides?.title ?? "Home",
  };
  return {
    id: overrides?.id ?? `tab-${Math.random().toString(36).slice(2, 10)}`,
    title: initialEntry.title,
    section: initialEntry.section,
    providerId: initialEntry.providerId,
    partitionId: initialEntry.partitionId,
    folderId: initialEntry.folderId,
    breadcrumbs: initialEntry.breadcrumbs,
    history: [initialEntry],
    historyIndex: 0,
    selectedIds: [],
    viewMode: overrides?.viewMode ?? "list",
    sortBy: overrides?.sortBy ?? "name",
    sortDirection: overrides?.sortDirection ?? "asc",
  };
}

type ExplorerStore = {
  tabs: ExplorerTab[];
  activeTabId: string;
  clipboard: ClipboardState | null;
  propertiesOpen: boolean;
  searchQuery: string;
  searchScope: SearchScope;
  searchOpen: boolean;
  refreshNonce: number;

  openSection: (params: {
    section: NavSection;
    title: string;
    providerId?: string | null;
    partitionId?: string | null;
    folderId?: string;
    breadcrumbs?: BreadcrumbSegment[];
    newTab?: boolean;
  }) => void;
  openFolder: (folderId: string, folderName: string) => void;
  navigateBreadcrumb: (segmentId: string) => void;
  goBack: () => void;
  goForward: () => void;
  goUp: () => void;
  switchTab: (tabId: string) => void;
  cycleTab: (delta: 1 | -1) => void;
  closeTab: (tabId: string) => void;
  newTab: () => void;
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string, multi: boolean) => void;
  setViewMode: (mode: ViewMode) => void;
  setSort: (field: SortField, direction?: SortDirection) => void;
  setClipboard: (clipboard: ClipboardState | null) => void;
  toggleProperties: () => void;
  setSearch: (query: string, scope?: SearchScope) => void;
  setSearchOpen: (open: boolean) => void;
  triggerRefresh: () => void;
};

const initialTab = makeTab();

export const useExplorerStore = create<ExplorerStore>((set, get) => ({
  tabs: [initialTab],
  activeTabId: initialTab.id,
  clipboard: null,
  propertiesOpen: false,
  searchQuery: "",
  searchScope: "directory",
  searchOpen: false,
  refreshNonce: 0,

  openSection: ({
    section,
    title,
    providerId = null,
    partitionId = null,
    folderId = "root",
    breadcrumbs,
    newTab = false,
  }) => {
    const crumbs = breadcrumbs ?? [{ id: folderId, label: title }];
    if (newTab) {
      const created = makeTab({
        section,
        title,
        providerId,
        partitionId,
        folderId,
        breadcrumbs: crumbs,
      });
      set((state) => ({
        tabs: [...state.tabs, created],
        activeTabId: created.id,
        searchQuery: "",
      }));
      return;
    }

    set((state) => ({
      searchQuery: "",
      tabs: state.tabs.map((tab) => {
        if (tab.id !== state.activeTabId) return tab;
        const entry: HistoryEntry = {
          section,
          providerId,
          partitionId,
          folderId,
          breadcrumbs: crumbs,
          title,
        };
        const nextHistory = tab.history.slice(0, tab.historyIndex + 1);
        nextHistory.push(entry);
        return {
          ...tab,
          ...entry,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          selectedIds: [],
        };
      }),
    }));
  },

  openFolder: (folderId, folderName) => {
    set((state) => ({
      searchQuery: "",
      tabs: state.tabs.map((tab) => {
        if (tab.id !== state.activeTabId) return tab;
        const existingIdx = tab.breadcrumbs.findIndex((b) => b.id === folderId);
        const nextCrumbs =
          existingIdx >= 0
            ? tab.breadcrumbs.slice(0, existingIdx + 1)
            : [...tab.breadcrumbs, { id: folderId, label: folderName }];
        const entry: HistoryEntry = {
          section: tab.section,
          providerId: tab.providerId,
          partitionId: tab.partitionId,
          folderId,
          breadcrumbs: nextCrumbs,
          title: folderName,
        };
        const nextHistory = tab.history.slice(0, tab.historyIndex + 1);
        nextHistory.push(entry);
        return {
          ...tab,
          ...entry,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          selectedIds: [],
        };
      }),
    }));
  },

  navigateBreadcrumb: (segmentId) => {
    set((state) => ({
      searchQuery: "",
      tabs: state.tabs.map((tab) => {
        if (tab.id !== state.activeTabId) return tab;
        const idx = tab.breadcrumbs.findIndex((b) => b.id === segmentId);
        if (idx < 0) return tab;
        const nextCrumbs = tab.breadcrumbs.slice(0, idx + 1);
        const target = nextCrumbs[nextCrumbs.length - 1];
        const entry: HistoryEntry = {
          section: tab.section,
          providerId: tab.providerId,
          partitionId: tab.partitionId,
          folderId: target.id,
          breadcrumbs: nextCrumbs,
          title: target.label,
        };
        const nextHistory = tab.history.slice(0, tab.historyIndex + 1);
        nextHistory.push(entry);
        return {
          ...tab,
          ...entry,
          history: nextHistory,
          historyIndex: nextHistory.length - 1,
          selectedIds: [],
        };
      }),
    }));
  },

  goBack: () => {
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== state.activeTabId || tab.historyIndex <= 0) return tab;
        const idx = tab.historyIndex - 1;
        const entry = tab.history[idx];
        return {
          ...tab,
          ...entry,
          historyIndex: idx,
          selectedIds: [],
        };
      }),
    }));
  },

  goForward: () => {
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== state.activeTabId || tab.historyIndex >= tab.history.length - 1) {
          return tab;
        }
        const idx = tab.historyIndex + 1;
        const entry = tab.history[idx];
        return {
          ...tab,
          ...entry,
          historyIndex: idx,
          selectedIds: [],
        };
      }),
    }));
  },

  goUp: () => {
    const active = get().tabs.find((t) => t.id === get().activeTabId);
    if (!active || active.breadcrumbs.length <= 1) return;
    const parent = active.breadcrumbs[active.breadcrumbs.length - 2];
    get().navigateBreadcrumb(parent.id);
  },

  switchTab: (tabId) => set({ activeTabId: tabId }),

  cycleTab: (delta) => {
    const { tabs, activeTabId } = get();
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((t) => t.id === activeTabId);
    const next = (idx + delta + tabs.length) % tabs.length;
    set({ activeTabId: tabs[next].id });
  },

  closeTab: (tabId) => {
    set((state) => {
      if (state.tabs.length <= 1) return state;
      const idx = state.tabs.findIndex((t) => t.id === tabId);
      const nextTabs = state.tabs.filter((t) => t.id !== tabId);
      const nextActive =
        state.activeTabId === tabId
          ? nextTabs[Math.max(0, idx - 1)].id
          : state.activeTabId;
      return { tabs: nextTabs, activeTabId: nextActive };
    });
  },

  newTab: () => {
    const created = makeTab();
    set((state) => ({
      tabs: [...state.tabs, created],
      activeTabId: created.id,
    }));
  },

  setSelection: (ids) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === state.activeTabId ? { ...t, selectedIds: ids } : t,
      ),
    })),

  toggleSelection: (id, multi) =>
    set((state) => ({
      tabs: state.tabs.map((t) => {
        if (t.id !== state.activeTabId) return t;
        if (!multi) {
          return { ...t, selectedIds: [id] };
        }
        const exists = t.selectedIds.includes(id);
        return {
          ...t,
          selectedIds: exists
            ? t.selectedIds.filter((x) => x !== id)
            : [...t.selectedIds, id],
        };
      }),
    })),

  setViewMode: (mode) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === state.activeTabId ? { ...t, viewMode: mode } : t,
      ),
    })),

  setSort: (field, direction) =>
    set((state) => ({
      tabs: state.tabs.map((t) => {
        if (t.id !== state.activeTabId) return t;
        const nextDir =
          direction ??
          (t.sortBy === field && t.sortDirection === "asc" ? "desc" : "asc");
        return { ...t, sortBy: field, sortDirection: nextDir };
      }),
    })),

  setClipboard: (clipboard) => set({ clipboard }),
  toggleProperties: () => set((state) => ({ propertiesOpen: !state.propertiesOpen })),
  setSearch: (query, scope) =>
    set((state) => ({
      searchQuery: query,
      searchScope: scope ?? state.searchScope,
    })),
  setSearchOpen: (open) => set({ searchOpen: open }),
  triggerRefresh: () => set((state) => ({ refreshNonce: state.refreshNonce + 1 })),
}));
