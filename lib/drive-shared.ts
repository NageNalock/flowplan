// Client- & server-safe types and helpers for Flowplan Personal Drive.

export type DriveFileKind =
  | "image"
  | "pdf"
  | "office"
  | "sheet"
  | "video"
  | "audio"
  | "archive"
  | "code"
  | "other";

export type DriveViewMode = "browse" | "starred" | "shares" | "trash" | "category";

export type DriveFolder = {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  starred: boolean;
  childCount?: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type DriveItem = {
  id: string;
  workspaceId: string;
  folderId: string | null;
  fileId: string;
  name: string;
  mime: string;
  size: number;
  kind: DriveFileKind;
  starred: boolean;
  url: string;
  downloadUrl: string;
  referenceUrl: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  folderName?: string | null;
};

export type DriveShareEntry = {
  id: string;
  token: string;
  workspaceId: string;
  targetKind: "file" | "folder";
  targetId: string;
  targetName: string;
  targetMime?: string | null;
  targetSize?: number | null;
  targetDeleted: boolean;
  hasPasscode: boolean;
  expiresAt: number;
  expired: boolean;
  revokedAt: string | null;
  views: number;
  downloads: number;
  createdAt: string;
  url: string;
};

export type DriveAncestor = {
  id: string;
  name: string;
};

export type DriveListPayload = {
  workspaceId: string;
  view: DriveViewMode;
  folder: DriveFolder | null;
  ancestors: DriveAncestor[];
  folders: DriveFolder[];
  items: DriveItem[];
  shares?: DriveShareEntry[];
  stats: {
    totalFiles: number;
    totalFolders: number;
    totalBytes: number;
    activeShares: number;
    trashedCount: number;
  };
  editable: boolean;
};

export type DriveLocatePayload = {
  item: DriveItem;
  ancestors: DriveAncestor[];
};

export type PublicDriveSharePayload =
  | {
      status: "locked";
      token: string;
      targetKind: "file" | "folder";
      targetName: string;
      expiresAt: number;
    }
  | {
      status: "ok";
      token: string;
      targetKind: "file";
      expiresAt: number;
      hasPasscode: boolean;
      file: {
        id: string;
        name: string;
        mime: string;
        size: number;
        kind: DriveFileKind;
        previewUrl: string;
        downloadUrl: string;
      };
    }
  | {
      status: "ok";
      token: string;
      targetKind: "folder";
      expiresAt: number;
      hasPasscode: boolean;
      folderName: string;
      zipUrl: string;
      files: Array<{
        id: string;
        relativePath: string;
        name: string;
        mime: string;
        size: number;
        kind: DriveFileKind;
        previewUrl: string;
        downloadUrl: string;
      }>;
    };

const ARCHIVE_RE = /\.(zip|tar|gz|tgz|bz2|xz|7z|rar|dmg|pkg|iso|deb|rpm|apk|ipa)$/i;
const OFFICE_RE = /\.(docx?|pptx?|odt|odp|rtf)$/i;
const SHEET_RE = /\.(xlsx?|ods|csv|tsv)$/i;
const CODE_RE = /\.(md|txt|json|ya?ml|toml|xml|html?|css|scss|js|jsx|ts|tsx|mjs|cjs|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|sh|bash|zsh|sql|ini|conf|log)$/i;

export function driveKindOf(mime: string, name: string): DriveFileKind {
  const m = (mime || "").toLowerCase();
  const n = (name || "").trim();
  if (m.startsWith("image/")) return "image";
  if (m === "application/pdf" || /\.pdf$/i.test(n)) return "pdf";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (SHEET_RE.test(n) || /spreadsheet|excel|csv/.test(m)) return "sheet";
  if (OFFICE_RE.test(n) || /wordprocessing|presentation|msword|powerpoint/.test(m)) return "office";
  if (ARCHIVE_RE.test(n) || /zip|compressed|tar|gzip|x-7z|rar|apple-diskimage/.test(m)) return "archive";
  if (m.startsWith("text/") || CODE_RE.test(n) || m === "application/json" || m === "application/xml") return "code";
  return "other";
}

export function driveReferenceUrl(itemId: string): string {
  return `/#drive?file=${encodeURIComponent(itemId)}`;
}

export function parseDriveHash(fragment: string): { folderId?: string; fileId?: string; view?: DriveViewMode } | null {
  const clean = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  if (clean === "drive") return {};
  if (!clean.startsWith("drive?")) return null;
  const params = new URLSearchParams(clean.slice("drive?".length));
  const folderId = params.get("folder") || undefined;
  const fileId = params.get("file") || undefined;
  const rawView = params.get("view") || undefined;
  const view =
    rawView && ["browse", "starred", "shares", "trash", "category"].includes(rawView)
      ? (rawView as DriveViewMode)
      : undefined;
  return { folderId, fileId, view };
}

export function formatDriveBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
