export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function splitFileName(name: string, isDirectory: boolean): { stem: string; ext: string } {
  if (isDirectory) return { stem: name, ext: "" };
  const idx = name.lastIndexOf(".");
  if (idx <= 0 || idx === name.length - 1) {
    return { stem: name, ext: "" };
  }
  return {
    stem: name.slice(0, idx),
    ext: name.slice(idx),
  };
}

export function fileIconClass(mimeType: string, isDirectory: boolean): string {
  if (isDirectory) return "fa-solid fa-folder text-accent";
  if (mimeType.startsWith("image/")) return "fa-regular fa-file-image text-muted";
  if (mimeType.startsWith("video/")) return "fa-regular fa-file-video text-muted";
  if (mimeType.startsWith("audio/")) return "fa-regular fa-file-audio text-muted";
  if (mimeType === "application/pdf") return "fa-regular fa-file-pdf text-muted";
  if (
    mimeType.startsWith("text/") ||
    mimeType.includes("json") ||
    mimeType.includes("xml") ||
    mimeType.includes("document")
  ) {
    return "fa-regular fa-file-lines text-muted";
  }
  if (mimeType.includes("zip") || mimeType.includes("archive") || mimeType.includes("compressed")) {
    return "fa-regular fa-file-zipper text-muted";
  }
  return "fa-regular fa-file text-muted";
}

export function providerIconClass(providerType: string): string {
  switch (providerType) {
    case "google_drive":
    case "portal_google_drive":
      return "fa-brands fa-google-drive";
    case "onedrive":
    case "portal_onedrive":
      return "fa-brands fa-microsoft";
    case "portal_dropbox":
      return "fa-brands fa-dropbox";
    case "portal_terabox":
      return "fa-solid fa-box-archive";
    case "webdav":
      return "fa-solid fa-server";
    default:
      return "fa-solid fa-cloud";
  }
}
