import type { FavoriteRecord, RecentItemRecord } from "../../types/favorites";
import { formatDate } from "../../utils/format";

type FavoritesViewProps = {
  favorites: FavoriteRecord[];
  providerLabels: Record<string, string>;
  onOpenFavorite: (fav: FavoriteRecord) => void;
  onRemoveFavorite: (fav: FavoriteRecord) => void;
};

export function FavoritesView({
  favorites,
  providerLabels,
  onOpenFavorite,
  onRemoveFavorite,
}: FavoritesViewProps) {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-6">
      <h1 className="text-lg font-medium text-ink">Favorites</h1>
      <p className="mt-1 text-xs text-muted">
        Persistent shortcuts to remote cloud files and folders.
      </p>
      {favorites.length === 0 ? (
        <div className="mt-10 border border-line bg-panel p-6 text-center text-xs text-muted">
          No favorites pinned yet. Right-click any cloud item and choose Add to Favorites.
        </div>
      ) : (
        <div className="mt-4 divide-y divide-line border border-line bg-panel">
          {favorites.map((fav) => (
            <div key={fav.id} className="flex items-center justify-between px-4 py-2.5 text-xs">
              <button
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left hover:text-accent"
                onClick={() => onOpenFavorite(fav)}
                type="button"
              >
                <i
                  aria-hidden="true"
                  className={
                    fav.isDirectory
                      ? "fa-solid fa-folder text-accent"
                      : "fa-regular fa-file text-muted"
                  }
                />
                <span className="truncate font-medium text-ink">{fav.displayName}</span>
                <span className="shrink-0 text-muted">
                  · {providerLabels[fav.providerId] ?? fav.providerId}
                </span>
              </button>
              <button
                className="border border-line px-2.5 py-1 text-[11px] text-muted hover:border-danger hover:text-danger"
                onClick={() => onRemoveFavorite(fav)}
                type="button"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type RecentViewProps = {
  recent: RecentItemRecord[];
  providerLabels: Record<string, string>;
  onOpenRecent: (item: RecentItemRecord) => void;
};

export function RecentView({ recent, providerLabels, onOpenRecent }: RecentViewProps) {
  return (
    <div className="min-h-0 flex-1 overflow-auto p-6">
      <h1 className="text-lg font-medium text-ink">Recent</h1>
      <p className="mt-1 text-xs text-muted">Recently opened and previewed remote cloud items.</p>
      {recent.length === 0 ? (
        <div className="mt-10 border border-line bg-panel p-6 text-center text-xs text-muted">
          No recent cloud activity recorded yet.
        </div>
      ) : (
        <div className="mt-4 divide-y divide-line border border-line bg-panel">
          {recent.map((item) => (
            <button
              key={item.id}
              className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs hover:bg-panel-2"
              onClick={() => onOpenRecent(item)}
              type="button"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <i
                  aria-hidden="true"
                  className={
                    item.isDirectory
                      ? "fa-solid fa-folder text-accent"
                      : "fa-regular fa-file text-muted"
                  }
                />
                <span className="truncate font-medium text-ink">{item.displayName}</span>
                <span className="shrink-0 text-muted">
                  · {providerLabels[item.providerId] ?? item.providerId}
                </span>
              </span>
              <span className="shrink-0 text-muted">{formatDate(item.accessedAt)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
