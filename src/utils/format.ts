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

export function formatWinSizeKb(bytes: number | null | undefined, isDirectory: boolean): string {
  if (isDirectory || bytes === null || bytes === undefined) return "";
  const kb = Math.max(1, Math.ceil(bytes / 1024));
  return `${kb.toLocaleString()} KB`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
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

export function friendlyFileType(mimeType: string, name: string, isDirectory: boolean): string {
  if (isDirectory) return "File folder";
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || mimeType === "application/pdf") return "PDF Document";
  if (lower.endsWith(".docx") || lower.endsWith(".doc") || mimeType.includes("wordprocessingml")) {
    return "Microsoft Word Document";
  }
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls") || mimeType.includes("spreadsheetml")) {
    return "Microsoft Excel Worksheet";
  }
  if (lower.endsWith(".pptx") || lower.endsWith(".ppt") || mimeType.includes("presentationml")) {
    return "Microsoft PowerPoint Presentation";
  }
  if (lower.endsWith(".csv") || mimeType === "text/csv") return "CSV File";
  if (lower.endsWith(".zip") || mimeType.includes("zip") || mimeType.includes("compressed")) {
    return "Compressed (zipped) Folder";
  }
  if (lower.endsWith(".ps1")) return "Windows PowerShell Script";
  if (lower.endsWith(".txt") || lower.endsWith(".md") || mimeType.startsWith("text/")) {
    return "Text Document";
  }
  if (mimeType.startsWith("image/")) return "Image File";
  if (mimeType.startsWith("video/")) return "Video File";
  if (mimeType.startsWith("audio/")) return "Audio File";
  return mimeType || "File";
}

export function fileIconClass(mimeType: string, isDirectory: boolean, name = ""): string {
  if (isDirectory) return "fa-solid fa-folder text-[#FBBF24]";
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || mimeType === "application/pdf") {
    return "fa-solid fa-file-pdf text-[#EF4444]";
  }
  if (lower.endsWith(".docx") || lower.endsWith(".doc") || mimeType.includes("wordprocessingml")) {
    return "fa-solid fa-file-word text-[#3B82F6]";
  }
  if (
    lower.endsWith(".xlsx") ||
    lower.endsWith(".xls") ||
    lower.endsWith(".csv") ||
    mimeType.includes("spreadsheetml")
  ) {
    return "fa-solid fa-file-excel text-[#22C55E]";
  }
  if (lower.endsWith(".pptx") || lower.endsWith(".ppt") || mimeType.includes("presentationml")) {
    return "fa-solid fa-file-powerpoint text-[#F97316]";
  }
  if (mimeType.startsWith("image/")) return "fa-regular fa-file-image text-[#A78BFA]";
  if (mimeType.startsWith("video/")) return "fa-regular fa-file-video text-[#EC4899]";
  if (mimeType.startsWith("audio/")) return "fa-regular fa-file-audio text-[#06B6D4]";
  if (
    mimeType.startsWith("text/") ||
    mimeType.includes("json") ||
    mimeType.includes("xml") ||
    lower.endsWith(".ps1") ||
    lower.endsWith(".md")
  ) {
    return "fa-regular fa-file-lines text-muted";
  }
  if (mimeType.includes("zip") || mimeType.includes("archive") || mimeType.includes("compressed")) {
    return "fa-solid fa-file-zipper text-[#F59E0B]";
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
    case "dropbox":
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
