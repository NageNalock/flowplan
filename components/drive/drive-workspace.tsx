"use client";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { createPortal } from "react-dom";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  ArrowCounterClockwise,
  CaretRight,
  Check,
  CheckCircle,
  Clock,
  Cloud,
  CloudArrowUp,
  Copy,
  DotsThree,
  DownloadSimple,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileDoc,
  FilePdf,
  FileVideo,
  FileXls,
  Folder,
  FolderPlus,
  FolderSimple,
  HardDrives,
  Image as ImageIcon,
  LinkSimple,
  List,
  LockKey,
  MagnifyingGlass,
  PencilSimple,
  ShareNetwork,
  SidebarSimple,
  SortAscending,
  SortDescending,
  SquaresFour,
  Star,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { safeCollisionPadding } from "../safe-area";
import { PdfThumbnail, isPdfName, openPdf, openPdfPanel, pdfPanelAvailable } from "../pdf-viewer";
import { openOffice } from "../office-viewer";
import { openSheet } from "../sheet-viewer";
import { openHtml } from "../html-viewer";
import { openModel } from "../model-viewer";
import { ImageViewer } from "../image-viewer";
import { isPreviewableOffice } from "@/lib/office-files";
import { isPreviewableSheet } from "@/lib/sheet-files";
import { isHtmlName } from "@/lib/html-files";
import { isModelName } from "@/lib/model-formats";
import { localeTag } from "@/lib/i18n";
import {
  formatDriveBytes,
  type DriveFileKind,
  type DriveFolder,
  type DriveItem,
  type DriveListPayload,
  type DriveLocatePayload,
  type DriveShareEntry,
  type DriveViewMode,
} from "@/lib/drive-shared";
import { DriveShareModal } from "./drive-share-modal";

type UploadTask = {
  id: string;
  name: string;
  size: number;
  progress: number;
  status: "queued" | "uploading" | "done" | "error";
  error?: string;
};

type QueuedFile = {
  file: File;
  relativePath: string;
};

function DriveGlyph({ kind, size = 18 }: { kind: DriveFileKind; size?: number }) {
  switch (kind) {
    case "image":
      return <ImageIcon size={size} weight="duotone" />;
    case "pdf":
      return <FilePdf size={size} weight="duotone" />;
    case "office":
      return <FileDoc size={size} weight="duotone" />;
    case "sheet":
      return <FileXls size={size} weight="duotone" />;
    case "video":
      return <FileVideo size={size} weight="duotone" />;
    case "audio":
      return <FileAudio size={size} weight="duotone" />;
    case "archive":
      return <FileArchive size={size} weight="duotone" />;
    case "code":
      return <FileCode size={size} weight="duotone" />;
    default:
      return <FileIcon size={size} weight="duotone" />;
  }
}

function formatDate(iso: string, tag: string): string {
  const d = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(tag, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

// Recursively traverse dropped files and directories (macOS Finder folder drag-and-drop).
async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<QueuedFile[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((it) => (it as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.())
    .filter((e): e is FileSystemEntry => !!e);

  if (!entries.length) {
    return Array.from(dataTransfer.files || []).map((file) => ({
      file,
      relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    }));
  }

  const out: QueuedFile[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      await new Promise<void>((resolve) => {
        (entry as FileSystemFileEntry).file(
          (file) => {
            if (file.name !== ".DS_Store") {
              out.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : file.name });
            }
            resolve();
          },
          () => resolve(),
        );
      });
      return;
    }
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve) => {
          reader.readEntries(
            (list) => resolve(list),
            () => resolve([]),
          );
        });
        if (!batch.length) break;
        for (const child of batch) await walk(child, nextPrefix);
      }
    }
  };

  for (const entry of entries) await walk(entry, "");
  return out;
}

export function DriveWorkspace({
  workspaceId,
  initialFolderId,
  focusFileId,
  initialView,
  onClearFocus,
  notify,
  notifyError,
}: {
  workspaceId: string;
  initialFolderId?: string;
  focusFileId?: string;
  initialView?: DriveViewMode;
  onClearFocus?: () => void;
  notify: (msg: string) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);

  const [view, setView] = useState<DriveViewMode>(initialView || "browse");
  const [folderId, setFolderId] = useState<string | null>(initialFolderId || null);
  const [categoryKind, setCategoryKind] = useState<DriveFileKind | "all">("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"updated" | "name" | "size" | "created">("updated");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [layout, setLayout] = useState<"list" | "grid">("list");

  const [data, setData] = useState<DriveListPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Selection & Inspector (Browse mode!)
  const [selectedFolders, setSelectedFolders] = useState<Set<string>>(new Set());
  const [selectedItems, setSelectedItems] = useState<Set<string>>(new Set());
  const [inspectItem, setInspectItem] = useState<DriveItem | null>(null);
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);
  const [codePreview, setCodePreview] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  // Modals
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [renameTarget, setRenameTarget] = useState<{ kind: "file" | "folder"; id: string; name: string } | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTargets, setMoveTargets] = useState<{ folderIds: string[]; itemIds: string[] } | null>(null);
  const [moveFolders, setMoveFolders] = useState<DriveFolder[]>([]);
  const [moveDest, setMoveDest] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<{ kind: "file" | "folder"; id: string; name: string } | null>(null);

  // Upload queue & Drag state
  const [dragOver, setDragOver] = useState(false);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);
  const lastFocusHandledRef = useRef<string>("");

  const clearSelection = () => {
    setSelectedFolders(new Set());
    setSelectedItems(new Set());
  };

  const loadDrive = useCallback(
    async (
      nextView: DriveViewMode,
      nextFolderId: string | null,
      nextKind: DriveFileKind | "all",
      nextQuery: string,
      nextSort: "updated" | "name" | "size" | "created",
      nextDir: "asc" | "desc",
    ) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError("");
      try {
        const qs = new URLSearchParams({
          workspaceId,
          view: nextView,
          sort: nextSort,
          dir: nextDir,
        });
        if (nextView === "browse" && nextFolderId) qs.set("folderId", nextFolderId);
        if (nextView === "category" && nextKind !== "all") qs.set("kind", nextKind);
        if (nextQuery.trim()) qs.set("q", nextQuery.trim());
        const res = await api<DriveListPayload>(`/api/drive/list?${qs.toString()}`);
        if (seq !== reqSeqRef.current) return;
        setData(res);
      } catch (e) {
        if (seq !== reqSeqRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [workspaceId],
  );

  const reloadNow = useCallback(async () => {
    await loadDrive(view, folderId, categoryKind, query, sort, dir);
  }, [loadDrive, view, folderId, categoryKind, query, sort, dir]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDrive(view, folderId, categoryKind, query, sort, dir);
    }, query ? 180 : 0);
    return () => clearTimeout(timer);
  }, [view, folderId, categoryKind, query, sort, dir, loadDrive]);

  // Sync external folder/view hash changes
  useEffect(() => {
    if (initialView && initialView !== view) setView(initialView);
    if (initialFolderId !== undefined && !focusFileId) {
      setView("browse");
      setFolderId(initialFolderId || null);
    }
  }, [initialFolderId, initialView, focusFileId, view]);

  // Deep-link from notes/TODOs/memos (`/#drive?file=<itemId>`): locate folder, highlight item, open Browse Drawer!
  useEffect(() => {
    if (!focusFileId || !workspaceId) return;
    const key = `${workspaceId}:${focusFileId}`;
    if (lastFocusHandledRef.current === key) return;
    lastFocusHandledRef.current = key;
    let alive = true;
    void api<DriveLocatePayload>(
      `/api/drive/locate?workspaceId=${encodeURIComponent(workspaceId)}&itemId=${encodeURIComponent(focusFileId)}`,
    )
      .then((res) => {
        if (!alive) return;
        if (res.item.deletedAt) {
          setView("trash");
          setFolderId(null);
          setQuery("");
          setFocusedItemId(res.item.id);
          setInspectItem(res.item);
          notify(t("Diese Datei liegt im Papierkorb.", "This file is currently in the Drive trash."));
        } else {
          setView("browse");
          setCategoryKind("all");
          setQuery("");
          setFolderId(res.item.folderId);
          setFocusedItemId(res.item.id);
          setInspectItem(res.item);
        }
        onClearFocus?.();
      })
      .catch((e) => {
        if (alive) notifyError(e);
      });
    return () => {
      alive = false;
    };
  }, [focusFileId, workspaceId, notify, notifyError, onClearFocus, t]);

  // Scroll focused item into view smoothly
  useEffect(() => {
    if (!focusedItemId || loading) return;
    const el = document.querySelector<HTMLElement>(`[data-drive-item="${CSS.escape(focusedItemId)}"]`);
    if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
    const timer = setTimeout(() => setFocusedItemId(null), 4000);
    return () => clearTimeout(timer);
  }, [focusedItemId, loading, data]);

  // Fetch inline plain text/code preview when inspecting a code/text file (<= 512 KB)
  useEffect(() => {
    setCodePreview(null);
    if (!inspectItem || inspectItem.kind !== "code" || inspectItem.size > 512 * 1024) return;
    let alive = true;
    void fetch(inspectItem.url)
      .then((r) => (r.ok ? r.text() : Promise.reject()))
      .then((text) => {
        if (alive) setCodePreview(text.slice(0, 60_000));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [inspectItem]);

  // ---- Upload Queue ----
  const enqueueUploads = useCallback(
    async (files: QueuedFile[]) => {
      if (!files.length) return;
      const destFolder = view === "browse" ? folderId : null;
      const tasks: UploadTask[] = files.map((f, idx) => ({
        id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        name: f.file.name,
        size: f.file.size,
        progress: 0,
        status: "queued",
      }));
      setUploads((prev) => [...tasks, ...prev].slice(0, 40));

      let succeeded = 0;
      for (let i = 0; i < files.length; i++) {
        const entry = files[i];
        const task = tasks[i];
        setUploads((prev) => prev.map((u) => (u.id === task.id ? { ...u, status: "uploading", progress: 4 } : u)));
        try {
          await new Promise<void>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", "/api/drive/upload");
            xhr.upload.onprogress = (ev) => {
              if (ev.lengthComputable && ev.total > 0) {
                const pct = Math.min(98, Math.round((ev.loaded / ev.total) * 100));
                setUploads((prev) => prev.map((u) => (u.id === task.id ? { ...u, progress: pct } : u)));
              }
            };
            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) resolve();
              else {
                let msg = t("Upload fehlgeschlagen.", "Upload failed.");
                try {
                  const parsed = JSON.parse(xhr.responseText) as { error?: string };
                  if (parsed.error) msg = parsed.error;
                } catch {}
                reject(new Error(msg));
              }
            };
            xhr.onerror = () => reject(new Error(t("Netzwerkfehler beim Hochladen.", "Network error during upload.")));

            const form = new FormData();
            form.set("workspaceId", workspaceId);
            if (destFolder) form.set("folderId", destFolder);
            if (entry.relativePath && entry.relativePath.includes("/")) {
              form.set("relativePath", entry.relativePath);
            }
            form.set("file", entry.file, entry.file.name);
            xhr.send(form);
          });
          succeeded++;
          setUploads((prev) => prev.map((u) => (u.id === task.id ? { ...u, status: "done", progress: 100 } : u)));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setUploads((prev) => prev.map((u) => (u.id === task.id ? { ...u, status: "error", error: msg } : u)));
        }
      }

      if (succeeded > 0) {
        if (view !== "browse") setView("browse");
        await reloadNow();
        notify(
          succeeded === 1
            ? t("1 Datei hochgeladen.", "1 file uploaded.")
            : t("{0} Dateien hochgeladen.", "{0} files uploaded.").replace("{0}", String(succeeded)),
        );
      }
    },
    [workspaceId, view, folderId, reloadNow, notify, t],
  );

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    if (!data?.editable || view === "trash" || view === "shares") return;
    const dropped = await collectDroppedFiles(e.dataTransfer);
    if (dropped.length) void enqueueUploads(dropped);
  };

  // ---- Preview launcher (reuses ALL Flowplan built-in viewers!) ----
  const openFullPreview = (item: DriveItem) => {
    if (item.kind === "image") {
      setLightbox({ src: item.url, alt: item.name });
      return;
    }
    if (item.kind === "pdf" || isPdfName(item.name)) {
      openPdf(item.url, item.name);
      return;
    }
    if (isPreviewableOffice(item.name)) {
      openOffice(item.url, item.name);
      return;
    }
    if (isPreviewableSheet(item.name)) {
      openSheet(item.url, item.name);
      return;
    }
    if (isHtmlName(item.name)) {
      openHtml(item.url, item.name);
      return;
    }
    if (isModelName(item.name)) {
      openModel(item.url, item.name);
      return;
    }
    setInspectItem(item);
  };

  const canFullPreview = (item: DriveItem) =>
    item.kind === "image" ||
    item.kind === "pdf" ||
    isPdfName(item.name) ||
    isPreviewableOffice(item.name) ||
    isPreviewableSheet(item.name) ||
    isHtmlName(item.name) ||
    isModelName(item.name);

  // ---- Copy Note Reference ----
  const copyReference = async (item: DriveItem) => {
    const md = `[${item.name}](${item.referenceUrl})`;
    try {
      await navigator.clipboard.writeText(md);
      notify(t("Verweis kopiert – direkt in Notizen oder Schnellnotizen einfügbar.", "Drive reference copied — paste into any note or quick memo."));
    } catch {
      notifyError(new Error(t("Kopieren fehlgeschlagen.", "Failed to copy.")));
    }
  };

  // ---- Mutations ----
  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim() || busy) return;
    setBusy(true);
    try {
      await api("/api/drive/folder", {
        workspaceId,
        parentId: view === "browse" ? folderId : null,
        name: newFolderName.trim(),
      });
      setNewFolderOpen(false);
      setNewFolderName("");
      if (view !== "browse") setView("browse");
      await reloadNow();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleRename = async (e: FormEvent) => {
    e.preventDefault();
    if (!renameTarget || !renameValue.trim() || busy) return;
    setBusy(true);
    try {
      const res = await api<{ item?: DriveItem }>("/api/drive/rename", {
        workspaceId,
        kind: renameTarget.kind,
        id: renameTarget.id,
        name: renameValue.trim(),
      });
      if (res.item && inspectItem?.id === res.item.id) setInspectItem(res.item);
      setRenameTarget(null);
      await reloadNow();
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const openMoveModal = async (folderIds: string[], itemIds: string[]) => {
    setMoveTargets({ folderIds, itemIds });
    setMoveDest(null);
    setMoveOpen(true);
    try {
      const res = await api<{ folders: DriveFolder[] }>(`/api/drive/folders?workspaceId=${encodeURIComponent(workspaceId)}`);
      const excluded = new Set(folderIds);
      setMoveFolders(res.folders.filter((f) => !excluded.has(f.id)));
    } catch (err) {
      notifyError(err);
    }
  };

  const handleMoveConfirm = async () => {
    if (!moveTargets || busy) return;
    setBusy(true);
    try {
      await api("/api/drive/move", {
        workspaceId,
        folderIds: moveTargets.folderIds,
        itemIds: moveTargets.itemIds,
        targetFolderId: moveDest,
      });
      setMoveOpen(false);
      setMoveTargets(null);
      clearSelection();
      await reloadNow();
      notify(t("Verschoben.", "Moved."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleStar = async (kind: "file" | "folder", entryId: string, starred: boolean) => {
    try {
      await api("/api/drive/star", { workspaceId, kind, id: entryId, starred: !starred });
      if (kind === "file" && inspectItem?.id === entryId) {
        setInspectItem((cur) => (cur ? { ...cur, starred: !starred } : null));
      }
      await reloadNow();
    } catch (err) {
      notifyError(err);
    }
  };

  const handleTrash = async (folderIds: string[], itemIds: string[]) => {
    try {
      await api("/api/drive/trash", { workspaceId, folderIds, itemIds });
      if (inspectItem && itemIds.includes(inspectItem.id)) setInspectItem(null);
      clearSelection();
      await reloadNow();
      notify(t("In den Papierkorb verschoben.", "Moved to trash."));
    } catch (err) {
      notifyError(err);
    }
  };

  const handleRestore = async (folderIds: string[], itemIds: string[]) => {
    try {
      await api("/api/drive/restore", { workspaceId, folderIds, itemIds });
      clearSelection();
      await reloadNow();
      notify(t("Wiederhergestellt.", "Restored."));
    } catch (err) {
      notifyError(err);
    }
  };

  const handlePurge = async (opts: { folderIds?: string[]; itemIds?: string[]; emptyTrash?: boolean }) => {
    try {
      await api("/api/drive/purge", { workspaceId, ...opts });
      if (inspectItem && opts.itemIds?.includes(inspectItem.id)) setInspectItem(null);
      clearSelection();
      await reloadNow();
      notify(t("Endgültig gelöscht.", "Permanently deleted."));
    } catch (err) {
      notifyError(err);
    }
  };

  const handleRevokeShare = async (share: DriveShareEntry) => {
    try {
      await api("/api/drive/share-revoke", { workspaceId, shareId: share.id });
      await reloadNow();
      notify(t("Freigabelink widerrufen.", "Share link revoked."));
    } catch (err) {
      notifyError(err);
    }
  };

  const downloadSelectedZip = () => {
    const qs = new URLSearchParams({ workspaceId });
    if (selectedItems.size) qs.set("items", [...selectedItems].join(","));
    if (selectedFolders.size) qs.set("folders", [...selectedFolders].join(","));
    window.location.href = `/api/drive/zip?${qs.toString()}`;
  };

  const folders = data?.folders ?? [];
  const items = data?.items ?? [];
  const shares = data?.shares ?? [];
  const editable = data?.editable ?? false;
  const stats = data?.stats ?? { totalFiles: 0, totalFolders: 0, totalBytes: 0, activeShares: 0, trashedCount: 0 };
  const selectedCount = selectedFolders.size + selectedItems.size;

  const toggleSelectFolder = (id: string) =>
    setSelectedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleSelectItem = (id: string) =>
    setSelectedItems((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const activeUploadCount = uploads.filter((u) => u.status === "queued" || u.status === "uploading").length;

  const categoryNav: Array<{ kind: DriveFileKind; label: string }> = useMemo(
    () => [
      { kind: "image", label: t("Bilder", "Images") },
      { kind: "pdf", label: "PDF" },
      { kind: "office", label: t("Dokumente", "Documents") },
      { kind: "sheet", label: t("Tabellen", "Spreadsheets") },
      { kind: "video", label: t("Videos", "Videos") },
      { kind: "audio", label: t("Audio", "Audio") },
      { kind: "archive", label: t("Archive & Pakete", "Archives & Installers") },
    ],
    [t],
  );

  return (
    <div
      className={`drive-shell${dragOver ? " is-dragover" : ""}${inspectItem ? " has-inspector" : ""}`}
      onDragOver={(e) => {
        if (editable && view !== "trash" && view !== "shares" && Array.from(e.dataTransfer?.types || []).includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      {/* Left compact sub-rail */}
      <aside className="drive-rail" aria-label={t("Drive-Navigation", "Drive navigation")}>
        <div className="drive-rail-brand">
          <Cloud size={18} weight="duotone" />
          <span>{t("Cloud Drive", "Drive")}</span>
        </div>

        <nav className="drive-rail-nav">
          <button
            type="button"
            className={view === "browse" ? "active" : ""}
            onClick={() => {
              setView("browse");
              setCategoryKind("all");
              setFolderId(null);
              clearSelection();
            }}
          >
            <HardDrives size={16} />
            <span>{t("Alle Dateien", "All files")}</span>
            {stats.totalFiles > 0 && <small>{stats.totalFiles}</small>}
          </button>

          <button
            type="button"
            className={view === "starred" ? "active" : ""}
            onClick={() => {
              setView("starred");
              clearSelection();
            }}
          >
            <Star size={16} />
            <span>{t("Markiert", "Starred")}</span>
          </button>

          <button
            type="button"
            className={view === "shares" ? "active" : ""}
            onClick={() => {
              setView("shares");
              setInspectItem(null);
              clearSelection();
            }}
          >
            <ShareNetwork size={16} />
            <span>{t("Freigaben", "Shared links")}</span>
            {stats.activeShares > 0 && <small>{stats.activeShares}</small>}
          </button>

          <button
            type="button"
            className={view === "trash" ? "active" : ""}
            onClick={() => {
              setView("trash");
              setInspectItem(null);
              clearSelection();
            }}
          >
            <Trash size={16} />
            <span>{t("Papierkorb", "Trash")}</span>
            {stats.trashedCount > 0 && <small>{stats.trashedCount}</small>}
          </button>
        </nav>

        <div className="drive-rail-sep" />
        <div className="drive-rail-label">{t("Dateitypen", "File types")}</div>
        <nav className="drive-rail-nav compact">
          {categoryNav.map((c) => (
            <button
              key={c.kind}
              type="button"
              className={view === "category" && categoryKind === c.kind ? "active" : ""}
              onClick={() => {
                setView("category");
                setCategoryKind(c.kind);
                clearSelection();
              }}
            >
              <DriveGlyph kind={c.kind} size={15} />
              <span>{c.label}</span>
            </button>
          ))}
        </nav>

        <div className="drive-rail-storage">
          <div className="drive-storage-row">
            <span>{t("Belegter Speicher", "Storage used")}</span>
            <strong>{formatDriveBytes(stats.totalBytes)}</strong>
          </div>
          <small className="muted">
            {t("{0} Dateien · {1} Ordner", "{0} files · {1} folders")
              .replace("{0}", String(stats.totalFiles))
              .replace("{1}", String(stats.totalFolders))}
          </small>
        </div>
      </aside>

      {/* Main Content */}
      <section className="drive-main">
        <header className="drive-topbar">
          <div className="drive-crumbs">
            {view === "browse" ? (
              <>
                <button
                  type="button"
                  className={!folderId && !query ? "active" : ""}
                  onClick={() => {
                    setFolderId(null);
                    setQuery("");
                    clearSelection();
                  }}
                >
                  {t("Cloud Drive", "Drive")}
                </button>
                {(data?.ancestors ?? []).map((anc) => (
                  <span key={anc.id} className="drive-crumb-seg">
                    <CaretRight size={12} aria-hidden />
                    <button
                      type="button"
                      className={folderId === anc.id ? "active" : ""}
                      onClick={() => {
                        setFolderId(anc.id);
                        setQuery("");
                        clearSelection();
                      }}
                    >
                      {anc.name}
                    </button>
                  </span>
                ))}
              </>
            ) : view === "starred" ? (
              <h1>{t("Markiert", "Starred")}</h1>
            ) : view === "shares" ? (
              <h1>{t("Externe Freigaben", "Shared links")}</h1>
            ) : view === "trash" ? (
              <h1>{t("Papierkorb", "Trash")}</h1>
            ) : (
              <h1>{categoryNav.find((c) => c.kind === categoryKind)?.label || t("Dateien", "Files")}</h1>
            )}
          </div>

          <div className="drive-topbar-actions">
            {view !== "shares" && view !== "trash" && (
              <div className="qm-search-box drive-search">
                <MagnifyingGlass size={14} aria-hidden />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("Dateinamen & Inhalte suchen …", "Search files & PDF/doc content …")}
                />
                {query && (
                  <button type="button" className="qm-search-clear" onClick={() => setQuery("")}>
                    <X size={12} />
                  </button>
                )}
              </div>
            )}

            {view !== "shares" && (
              <>
                <Dropdown.Root>
                  <Dropdown.Trigger asChild>
                    <button type="button" className="qm-icon-btn" title={t("Sortieren", "Sort")}>
                      {dir === "asc" ? <SortAscending size={16} /> : <SortDescending size={16} />}
                    </button>
                  </Dropdown.Trigger>
                  <Dropdown.Portal>
                    <Dropdown.Content className="menu" align="end" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                      {(
                        [
                          ["updated", t("Zuletzt geändert", "Last modified")],
                          ["name", t("Name", "Name")],
                          ["size", t("Größe", "Size")],
                          ["created", t("Hochgeladen", "Uploaded")],
                        ] as const
                      ).map(([k, label]) => (
                        <Dropdown.Item
                          key={k}
                          className="menu-item"
                          onSelect={() => {
                            if (sort === k) setDir((d) => (d === "asc" ? "desc" : "asc"));
                            else {
                              setSort(k);
                              setDir(k === "name" ? "asc" : "desc");
                            }
                          }}
                        >
                          <span className="qm-menu-check">{sort === k ? <Check size={13} /> : null}</span>
                          <span>{label}</span>
                        </Dropdown.Item>
                      ))}
                    </Dropdown.Content>
                  </Dropdown.Portal>
                </Dropdown.Root>

                <button
                  type="button"
                  className="qm-icon-btn"
                  onClick={() => setLayout((l) => (l === "list" ? "grid" : "list"))}
                  title={layout === "list" ? t("Kachelansicht", "Grid view") : t("Listenansicht", "List view")}
                >
                  {layout === "list" ? <SquaresFour size={16} /> : <List size={16} />}
                </button>
              </>
            )}

            {view === "trash" && editable && stats.trashedCount > 0 && (
              <button
                type="button"
                className="button compact danger"
                onClick={() => void handlePurge({ emptyTrash: true })}
              >
                <Trash size={14} />
                <span>{t("Papierkorb leeren", "Empty trash")}</span>
              </button>
            )}

            {editable && view !== "trash" && view !== "shares" && (
              <>
                <button
                  type="button"
                  className="qm-ghost-btn"
                  onClick={() => {
                    setNewFolderName("");
                    setNewFolderOpen(true);
                  }}
                >
                  <FolderPlus size={15} />
                  <span>{t("Neuer Ordner", "New folder")}</span>
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const list = Array.from(e.target.files || []).map((file) => ({ file, relativePath: file.name }));
                    e.target.value = "";
                    if (list.length) void enqueueUploads(list);
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  hidden
                  // @ts-expect-error webkitdirectory is supported in Chromium/WebKit/Electron
                  webkitdirectory=""
                  onChange={(e) => {
                    const list = Array.from(e.target.files || [])
                      .filter((f) => f.name !== ".DS_Store")
                      .map((file) => ({
                        file,
                        relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
                      }));
                    e.target.value = "";
                    if (list.length) void enqueueUploads(list);
                  }}
                />

                <div className="drive-upload-split">
                  <button
                    type="button"
                    className="button primary compact"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <UploadSimple size={14} />
                    <span>{t("Hochladen", "Upload")}</span>
                  </button>
                  <button
                    type="button"
                    className="qm-ghost-btn"
                    onClick={() => folderInputRef.current?.click()}
                    title={t("Ganzen Ordner hochladen", "Upload entire folder")}
                  >
                    <FolderSimple size={14} />
                  </button>
                </div>
              </>
            )}
          </div>
        </header>

        {/* Multi-select Bulk Bar */}
        {selectedCount > 0 && (
          <div className="drive-bulk-bar">
            <span>{t("{0} ausgewählt", "{0} selected").replace("{0}", String(selectedCount))}</span>
            <div className="drive-bulk-actions">
              {view === "trash" ? (
                <>
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => void handleRestore([...selectedFolders], [...selectedItems])}
                  >
                    <ArrowCounterClockwise size={14} />
                    {t("Wiederherstellen", "Restore")}
                  </button>
                  <button
                    type="button"
                    className="button compact danger"
                    onClick={() => void handlePurge({ folderIds: [...selectedFolders], itemIds: [...selectedItems] })}
                  >
                    <Trash size={14} />
                    {t("Endgültig löschen", "Delete permanently")}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="button compact" onClick={downloadSelectedZip}>
                    <DownloadSimple size={14} />
                    {t("ZIP laden", "Download ZIP")}
                  </button>
                  {editable && (
                    <>
                      <button
                        type="button"
                        className="button compact"
                        onClick={() => void openMoveModal([...selectedFolders], [...selectedItems])}
                      >
                        <Folder size={14} />
                        {t("Verschieben", "Move")}
                      </button>
                      <button
                        type="button"
                        className="button compact danger"
                        onClick={() => void handleTrash([...selectedFolders], [...selectedItems])}
                      >
                        <Trash size={14} />
                        {t("Löschen", "Trash")}
                      </button>
                    </>
                  )}
                </>
              )}
              <button type="button" className="text-button" onClick={clearSelection}>
                {t("Aufheben", "Clear")}
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="drive-body">
          {error ? (
            <div className="qm-error">
              <span>{error}</span>
              <button type="button" className="button compact" onClick={() => void reloadNow()}>
                {t("Erneut versuchen", "Try again")}
              </button>
            </div>
          ) : view === "shares" ? (
            !shares.length ? (
              <div className="drive-empty">
                <ShareNetwork size={36} weight="duotone" />
                <h3>{t("Noch keine Freigabelinks", "No shared links yet")}</h3>
                <p className="muted">
                  {t(
                    "Erstelle für jede Datei oder jeden Ordner einen zeitlich begrenzten Freigabelink – optional mit Zugangscode.",
                    "Share any file or folder with a required expiration time and optional access code.",
                  )}
                </p>
              </div>
            ) : (
              <div className="drive-shares-list">
                {shares.map((s) => {
                  const active = !s.revokedAt && !s.expired && !s.targetDeleted;
                  return (
                    <div key={s.id} className={`drive-share-card${active ? "" : " is-inactive"}`}>
                      <div className="drive-share-card-main">
                        <span className={`drive-kind-badge sm ${s.targetKind === "folder" ? "kind-folder" : "kind-other"}`}>
                          {s.targetKind === "folder" ? <Folder size={16} weight="duotone" /> : <FileIcon size={16} weight="duotone" />}
                        </span>
                        <div className="drive-share-card-info">
                          <strong>{s.targetName}</strong>
                          <div className="drive-share-card-meta">
                            <span className={`drive-share-status ${active ? "is-live" : "is-dead"}`}>
                              {s.revokedAt
                                ? t("Widerrufen", "Revoked")
                                : s.expired
                                  ? t("Abgelaufen", "Expired")
                                  : s.targetDeleted
                                    ? t("Ziel gelöscht", "Target deleted")
                                    : t("Aktiv", "Active")}
                            </span>
                            <span>
                              <Clock size={12} /> {formatDate(new Date(s.expiresAt).toISOString(), tag)}
                            </span>
                            {s.hasPasscode && (
                              <span>
                                <LockKey size={12} /> {t("Code", "Passcode")}
                              </span>
                            )}
                            <span>
                              {t("{0} Aufrufe · {1} Downloads", "{0} views · {1} downloads")
                                .replace("{0}", String(s.views))
                                .replace("{1}", String(s.downloads))}
                            </span>
                          </div>
                        </div>
                      </div>
                      <div className="drive-share-card-actions">
                        {active && (
                          <>
                            <button
                              type="button"
                              className="button compact"
                              onClick={async () => {
                                await navigator.clipboard.writeText(`${window.location.origin}${s.url}`);
                                notify(t("Link kopiert.", "Link copied."));
                              }}
                            >
                              <Copy size={13} />
                              {t("Kopieren", "Copy")}
                            </button>
                            {editable && (
                              <button
                                type="button"
                                className="button compact danger"
                                onClick={() => void handleRevokeShare(s)}
                              >
                                {t("Widerrufen", "Revoke")}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : loading && !data ? (
            <div className="drive-empty muted">{t("Wird geladen …", "Loading …")}</div>
          ) : !folders.length && !items.length ? (
            <div className="drive-empty">
              <CloudArrowUp size={40} weight="duotone" />
              <h3>
                {query
                  ? t("Keine passenden Dateien gefunden", "No matching files found")
                  : view === "trash"
                    ? t("Der Papierkorb ist leer", "Trash is empty")
                    : view === "starred"
                      ? t("Noch keine markierten Dateien", "No starred files yet")
                      : t("Dateien oder Ordner hier ablegen", "Drop files or folders here")}
              </h3>
              <p className="muted">
                {view === "browse" && !query
                  ? t(
                      "Dokumente, PDFs, Bilder oder kleine Pakete bis 500 MB – automatisch in COS gespeichert und per OCR/Volltext durchsuchbar.",
                      "Documents, PDFs, photos, or archives up to 500 MB — synced to COS with built-in previews & full-text search.",
                    )
                  : ""}
              </p>
              {editable && view === "browse" && !query && (
                <button type="button" className="button primary" onClick={() => fileInputRef.current?.click()}>
                  <UploadSimple size={15} />
                  {t("Dateien auswählen", "Choose files")}
                </button>
              )}
            </div>
          ) : layout === "list" ? (
            <div className="drive-table">
              <div className="drive-table-head">
                <span className="col-check" />
                <span className="col-name">{t("Name", "Name")}</span>
                <span className="col-size">{t("Größe", "Size")}</span>
                <span className="col-date">{t("Geändert", "Modified")}</span>
                <span className="col-actions" />
              </div>

              {folders.map((folder) => (
                <div
                  key={folder.id}
                  className={`drive-row is-folder${selectedFolders.has(folder.id) ? " is-selected" : ""}`}
                  onClick={() => {
                    if (view === "trash") return;
                    setView("browse");
                    setQuery("");
                    setFolderId(folder.id);
                    clearSelection();
                  }}
                >
                  <span className="col-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedFolders.has(folder.id)}
                      onChange={() => toggleSelectFolder(folder.id)}
                      aria-label={folder.name}
                    />
                  </span>
                  <span className="col-name">
                    <span className="drive-kind-badge sm kind-folder">
                      <Folder size={16} weight="duotone" />
                    </span>
                    <strong className="drive-entry-name">{folder.name}</strong>
                    {folder.starred && <Star size={12} weight="fill" className="drive-star-mark" />}
                  </span>
                  <span className="col-size muted">
                    {folder.childCount !== undefined
                      ? t("{0} Elemente", "{0} items").replace("{0}", String(folder.childCount))
                      : "—"}
                  </span>
                  <span className="col-date muted">{formatDate(folder.updatedAt, tag)}</span>
                  <span className="col-actions" onClick={(e) => e.stopPropagation()}>
                    {view === "trash" ? (
                      <>
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void handleRestore([folder.id], [])}
                          title={t("Wiederherstellen", "Restore")}
                        >
                          <ArrowCounterClockwise size={14} />
                        </button>
                        <button
                          type="button"
                          className="qm-card-action danger"
                          onClick={() => void handlePurge({ folderIds: [folder.id] })}
                          title={t("Endgültig löschen", "Delete permanently")}
                        >
                          <Trash size={14} />
                        </button>
                      </>
                    ) : (
                      <>
                        {editable && (
                          <button
                            type="button"
                            className="qm-card-action"
                            onClick={() => setShareTarget({ kind: "folder", id: folder.id, name: folder.name })}
                            title={t("Freigeben", "Share")}
                          >
                            <ShareNetwork size={14} />
                          </button>
                        )}
                        <a
                          className="qm-card-action"
                          href={`/api/drive/zip?workspaceId=${encodeURIComponent(workspaceId)}&folders=${encodeURIComponent(folder.id)}&name=${encodeURIComponent(folder.name)}`}
                          title={t("Als ZIP laden", "Download ZIP")}
                        >
                          <DownloadSimple size={14} />
                        </a>
                        {editable && (
                          <Dropdown.Root>
                            <Dropdown.Trigger asChild>
                              <button type="button" className="qm-card-action" aria-label={t("Mehr", "More")}>
                                <DotsThree size={16} weight="bold" />
                              </button>
                            </Dropdown.Trigger>
                            <Dropdown.Portal>
                              <Dropdown.Content className="menu" align="end" sideOffset={4} collisionPadding={safeCollisionPadding()}>
                                <Dropdown.Item
                                  className="menu-item"
                                  onSelect={() => {
                                    setRenameTarget({ kind: "folder", id: folder.id, name: folder.name });
                                    setRenameValue(folder.name);
                                  }}
                                >
                                  <PencilSimple size={14} />
                                  <span>{t("Umbenennen", "Rename")}</span>
                                </Dropdown.Item>
                                <Dropdown.Item
                                  className="menu-item"
                                  onSelect={() => void openMoveModal([folder.id], [])}
                                >
                                  <Folder size={14} />
                                  <span>{t("Verschieben …", "Move …")}</span>
                                </Dropdown.Item>
                                <Dropdown.Item
                                  className="menu-item"
                                  onSelect={() => void handleToggleStar("folder", folder.id, folder.starred)}
                                >
                                  <Star size={14} weight={folder.starred ? "fill" : "regular"} />
                                  <span>{folder.starred ? t("Markierung entfernen", "Unstar") : t("Markieren", "Star")}</span>
                                </Dropdown.Item>
                                <Dropdown.Separator className="menu-sep" />
                                <Dropdown.Item
                                  className="menu-item danger"
                                  onSelect={() => void handleTrash([folder.id], [])}
                                >
                                  <Trash size={14} />
                                  <span>{t("In Papierkorb", "Move to trash")}</span>
                                </Dropdown.Item>
                              </Dropdown.Content>
                            </Dropdown.Portal>
                          </Dropdown.Root>
                        )}
                      </>
                    )}
                  </span>
                </div>
              ))}

              {items.map((item) => (
                <div
                  key={item.id}
                  data-drive-item={item.id}
                  className={`drive-row${selectedItems.has(item.id) ? " is-selected" : ""}${inspectItem?.id === item.id ? " is-active" : ""}${focusedItemId === item.id ? " is-focused" : ""}`}
                  onClick={() => setInspectItem(item)}
                  onDoubleClick={() => openFullPreview(item)}
                >
                  <span className="col-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedItems.has(item.id)}
                      onChange={() => toggleSelectItem(item.id)}
                      aria-label={item.name}
                    />
                  </span>
                  <span className="col-name">
                    <span className={`drive-kind-badge sm kind-${item.kind}`}>
                      <DriveGlyph kind={item.kind} size={15} />
                    </span>
                    <span className="drive-entry-name-wrap">
                      <strong className="drive-entry-name">{item.name}</strong>
                      {item.folderName && (view !== "browse" || query) && (
                        <small className="drive-entry-sub">{item.folderName}</small>
                      )}
                    </span>
                    {item.starred && <Star size={12} weight="fill" className="drive-star-mark" />}
                  </span>
                  <span className="col-size muted">{formatDriveBytes(item.size)}</span>
                  <span className="col-date muted">{formatDate(item.updatedAt, tag)}</span>
                  <span className="col-actions" onClick={(e) => e.stopPropagation()}>
                    {view === "trash" ? (
                      <>
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void handleRestore([], [item.id])}
                          title={t("Wiederherstellen", "Restore")}
                        >
                          <ArrowCounterClockwise size={14} />
                        </button>
                        <button
                          type="button"
                          className="qm-card-action danger"
                          onClick={() => void handlePurge({ itemIds: [item.id] })}
                          title={t("Endgültig löschen", "Delete permanently")}
                        >
                          <Trash size={14} />
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void copyReference(item)}
                          title={t("Notiz-Verweis kopieren", "Copy note reference")}
                        >
                          <LinkSimple size={14} />
                        </button>
                        {editable && (
                          <button
                            type="button"
                            className="qm-card-action"
                            onClick={() => setShareTarget({ kind: "file", id: item.id, name: item.name })}
                            title={t("Freigeben", "Share")}
                          >
                            <ShareNetwork size={14} />
                          </button>
                        )}
                        <a
                          className="qm-card-action"
                          href={item.downloadUrl}
                          download={item.name}
                          title={t("Herunterladen", "Download")}
                        >
                          <DownloadSimple size={14} />
                        </a>
                        {editable && (
                          <Dropdown.Root>
                            <Dropdown.Trigger asChild>
                              <button type="button" className="qm-card-action" aria-label={t("Mehr", "More")}>
                                <DotsThree size={16} weight="bold" />
                              </button>
                            </Dropdown.Trigger>
                            <Dropdown.Portal>
                              <Dropdown.Content className="menu" align="end" sideOffset={4} collisionPadding={safeCollisionPadding()}>
                                <Dropdown.Item className="menu-item" onSelect={() => openFullPreview(item)}>
                                  <Eye size={14} />
                                  <span>{t("Vorschau", "Preview")}</span>
                                </Dropdown.Item>
                                <Dropdown.Item
                                  className="menu-item"
                                  onSelect={() => {
                                    setRenameTarget({ kind: "file", id: item.id, name: item.name });
                                    setRenameValue(item.name);
                                  }}
                                >
                                  <PencilSimple size={14} />
                                  <span>{t("Umbenennen", "Rename")}</span>
                                </Dropdown.Item>
                                <Dropdown.Item className="menu-item" onSelect={() => void openMoveModal([], [item.id])}>
                                  <Folder size={14} />
                                  <span>{t("Verschieben …", "Move …")}</span>
                                </Dropdown.Item>
                                <Dropdown.Item
                                  className="menu-item"
                                  onSelect={() => void handleToggleStar("file", item.id, item.starred)}
                                >
                                  <Star size={14} weight={item.starred ? "fill" : "regular"} />
                                  <span>{item.starred ? t("Markierung entfernen", "Unstar") : t("Markieren", "Star")}</span>
                                </Dropdown.Item>
                                <Dropdown.Separator className="menu-sep" />
                                <Dropdown.Item className="menu-item danger" onSelect={() => void handleTrash([], [item.id])}>
                                  <Trash size={14} />
                                  <span>{t("In Papierkorb", "Move to trash")}</span>
                                </Dropdown.Item>
                              </Dropdown.Content>
                            </Dropdown.Portal>
                          </Dropdown.Root>
                        )}
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="drive-grid">
              {folders.map((folder) => (
                <article
                  key={folder.id}
                  className={`drive-card is-folder${selectedFolders.has(folder.id) ? " is-selected" : ""}`}
                  onClick={() => {
                    if (view === "trash") return;
                    setView("browse");
                    setQuery("");
                    setFolderId(folder.id);
                    clearSelection();
                  }}
                >
                  <div className="drive-card-thumb">
                    <Folder size={38} weight="duotone" className="drive-folder-icon" />
                  </div>
                  <div className="drive-card-foot">
                    <strong title={folder.name}>{folder.name}</strong>
                    <small className="muted">
                      {t("{0} Elemente", "{0} items").replace("{0}", String(folder.childCount ?? 0))}
                    </small>
                  </div>
                </article>
              ))}

              {items.map((item) => (
                <article
                  key={item.id}
                  data-drive-item={item.id}
                  className={`drive-card${selectedItems.has(item.id) ? " is-selected" : ""}${inspectItem?.id === item.id ? " is-active" : ""}${focusedItemId === item.id ? " is-focused" : ""}`}
                  onClick={() => setInspectItem(item)}
                  onDoubleClick={() => openFullPreview(item)}
                >
                  <label className="drive-card-check" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedItems.has(item.id)}
                      onChange={() => toggleSelectItem(item.id)}
                      aria-label={item.name}
                    />
                  </label>
                  <div className="drive-card-thumb">
                    {item.kind === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={item.url} alt="" loading="lazy" />
                    ) : item.kind === "pdf" ? (
                      <PdfThumbnail src={item.url} width={180} />
                    ) : (
                      <span className={`drive-kind-badge lg kind-${item.kind}`}>
                        <DriveGlyph kind={item.kind} size={30} />
                      </span>
                    )}
                  </div>
                  <div className="drive-card-foot">
                    <strong title={item.name}>{item.name}</strong>
                    <small className="muted">{formatDriveBytes(item.size)}</small>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Right-side Browse & Preview Inspector (opens on click or from a note reference!) */}
      {inspectItem && (
        <aside className="drive-inspector" aria-label={inspectItem.name}>
          <header className="drive-inspector-head">
            <div className="drive-inspector-title">
              <span className={`drive-kind-badge sm kind-${inspectItem.kind}`}>
                <DriveGlyph kind={inspectItem.kind} size={16} />
              </span>
              <h2 title={inspectItem.name}>{inspectItem.name}</h2>
            </div>
            <button
              type="button"
              className="qm-icon-btn"
              onClick={() => setInspectItem(null)}
              aria-label={t("Schließen", "Close")}
            >
              <X size={16} />
            </button>
          </header>

          <div className="drive-inspector-body">
            {/* Inline visual preview */}
            <div className="drive-inspector-preview">
              {inspectItem.kind === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={inspectItem.url}
                  alt={inspectItem.name}
                  className="drive-inspector-img"
                  onClick={() => setLightbox({ src: inspectItem.url, alt: inspectItem.name })}
                />
              ) : inspectItem.kind === "video" ? (
                <video controls preload="metadata" src={inspectItem.url} className="drive-inspector-video" />
              ) : inspectItem.kind === "audio" ? (
                <audio controls preload="metadata" src={inspectItem.url} className="drive-inspector-audio" />
              ) : inspectItem.kind === "pdf" ? (
                <div className="drive-inspector-pdf" onClick={() => openPdf(inspectItem.url, inspectItem.name)}>
                  <PdfThumbnail src={inspectItem.url} width={280} />
                </div>
              ) : codePreview !== null ? (
                <pre className="drive-inspector-code">{codePreview}</pre>
              ) : (
                <div className="drive-inspector-placeholder">
                  <span className={`drive-kind-badge lg kind-${inspectItem.kind}`}>
                    <DriveGlyph kind={inspectItem.kind} size={36} />
                  </span>
                </div>
              )}
            </div>

            {/* Primary Browse / Preview CTA */}
            <div className="drive-inspector-cta">
              {canFullPreview(inspectItem) && (
                <button type="button" className="button primary" onClick={() => openFullPreview(inspectItem)}>
                  <Eye size={15} />
                  <span>{t("Im Viewer öffnen", "Open viewer")}</span>
                </button>
              )}
              {(inspectItem.kind === "pdf" || isPdfName(inspectItem.name)) && pdfPanelAvailable() && (
                <button
                  type="button"
                  className="button"
                  onClick={() => openPdfPanel(inspectItem.url, inspectItem.name)}
                >
                  <SidebarSimple size={15} />
                  <span>{t("Seitenfenster", "Side panel")}</span>
                </button>
              )}
              <a className="button" href={inspectItem.downloadUrl} download={inspectItem.name}>
                <DownloadSimple size={15} />
                <span>{t("Laden", "Download")}</span>
              </a>
            </div>

            {/* Secondary quick actions */}
            {!inspectItem.deletedAt && (
              <div className="drive-inspector-actions">
                <button type="button" onClick={() => void copyReference(inspectItem)}>
                  <LinkSimple size={14} />
                  <span>{t("Notiz-Verweis kopieren", "Copy note reference")}</span>
                </button>
                {editable && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShareTarget({ kind: "file", id: inspectItem.id, name: inspectItem.name })}
                    >
                      <ShareNetwork size={14} />
                      <span>{t("Freigabelink erstellen", "Create share link")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameTarget({ kind: "file", id: inspectItem.id, name: inspectItem.name });
                        setRenameValue(inspectItem.name);
                      }}
                    >
                      <PencilSimple size={14} />
                      <span>{t("Umbenennen", "Rename")}</span>
                    </button>
                    <button type="button" onClick={() => void openMoveModal([], [inspectItem.id])}>
                      <Folder size={14} />
                      <span>{t("Verschieben …", "Move …")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleStar("file", inspectItem.id, inspectItem.starred)}
                    >
                      <Star size={14} weight={inspectItem.starred ? "fill" : "regular"} />
                      <span>{inspectItem.starred ? t("Markierung entfernen", "Unstar") : t("Markieren", "Star")}</span>
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => void handleTrash([], [inspectItem.id])}
                    >
                      <Trash size={14} />
                      <span>{t("In Papierkorb", "Move to trash")}</span>
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Metadata */}
            <dl className="drive-inspector-meta">
              <div>
                <dt>{t("Größe", "Size")}</dt>
                <dd>{formatDriveBytes(inspectItem.size)}</dd>
              </div>
              <div>
                <dt>{t("Typ", "Type")}</dt>
                <dd>{inspectItem.mime}</dd>
              </div>
              <div>
                <dt>{t("Hochgeladen", "Uploaded")}</dt>
                <dd>{formatDate(inspectItem.createdAt, tag)}</dd>
              </div>
              <div>
                <dt>{t("Geändert", "Modified")}</dt>
                <dd>{formatDate(inspectItem.updatedAt, tag)}</dd>
              </div>
            </dl>
          </div>
        </aside>
      )}

      {/* Drag-and-drop overlay */}
      {dragOver && (
        <div className="drive-drop-overlay" aria-hidden>
          <div className="drive-drop-card">
            <CloudArrowUp size={42} weight="duotone" />
            <strong>{t("Dateien oder Ordner zum Hochladen loslassen", "Drop files or folders to upload")}</strong>
          </div>
        </div>
      )}

      {/* Floating Upload Queue */}
      {uploads.length > 0 && (
        <div className="drive-upload-queue" role="status" aria-live="polite">
          <div className="drive-upload-queue-head">
            <span>
              {activeUploadCount > 0
                ? t("Lädt {0} Dateien hoch …", "Uploading {0} files …").replace("{0}", String(activeUploadCount))
                : t("Uploads abgeschlossen", "Uploads finished")}
            </span>
            <button type="button" className="qm-search-clear" onClick={() => setUploads([])} aria-label={t("Schließen", "Close")}>
              <X size={13} />
            </button>
          </div>
          <ul>
            {uploads.slice(0, 6).map((u) => (
              <li key={u.id}>
                <div className="drive-upload-row">
                  <span className="drive-upload-name" title={u.name}>{u.name}</span>
                  {u.status === "done" ? (
                    <CheckCircle size={14} weight="fill" className="ok" />
                  ) : u.status === "error" ? (
                    <WarningCircle size={14} weight="fill" className="err" />
                  ) : (
                    <small>{u.progress}%</small>
                  )}
                </div>
                {u.status === "uploading" && (
                  <div className="drive-upload-bar">
                    <span style={{ width: `${u.progress}%` }} />
                  </div>
                )}
                {u.error && <small className="drive-upload-err">{u.error}</small>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* New Folder Modal */}
      {newFolderOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="daily-drawer-backdrop mode-center" onMouseDown={(e) => e.target === e.currentTarget && setNewFolderOpen(false)}>
            <div className="drive-modal sm" role="dialog" aria-modal="true">
              <header className="drive-modal-head">
                <div className="drive-modal-title">
                  <FolderPlus size={17} />
                  <h2>{t("Neuer Ordner", "New folder")}</h2>
                </div>
                <button type="button" className="qm-icon-btn" onClick={() => setNewFolderOpen(false)}>
                  <X size={16} />
                </button>
              </header>
              <form className="drive-simple-form" onSubmit={(e) => void handleCreateFolder(e)}>
                <input
                  type="text"
                  autoFocus
                  maxLength={120}
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder={t("Ordnername …", "Folder name …")}
                />
                <div className="drive-modal-foot">
                  <button type="button" className="button" onClick={() => setNewFolderOpen(false)}>
                    {t("Abbrechen", "Cancel")}
                  </button>
                  <button type="submit" className="button primary" disabled={busy || !newFolderName.trim()}>
                    {t("Erstellen", "Create")}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}

      {/* Rename Modal */}
      {renameTarget &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="daily-drawer-backdrop mode-center" onMouseDown={(e) => e.target === e.currentTarget && setRenameTarget(null)}>
            <div className="drive-modal sm" role="dialog" aria-modal="true">
              <header className="drive-modal-head">
                <div className="drive-modal-title">
                  <PencilSimple size={17} />
                  <h2>{t("Umbenennen", "Rename")}</h2>
                </div>
                <button type="button" className="qm-icon-btn" onClick={() => setRenameTarget(null)}>
                  <X size={16} />
                </button>
              </header>
              <form className="drive-simple-form" onSubmit={(e) => void handleRename(e)}>
                <input
                  type="text"
                  autoFocus
                  maxLength={160}
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                />
                <div className="drive-modal-foot">
                  <button type="button" className="button" onClick={() => setRenameTarget(null)}>
                    {t("Abbrechen", "Cancel")}
                  </button>
                  <button type="submit" className="button primary" disabled={busy || !renameValue.trim()}>
                    {t("Speichern", "Save")}
                  </button>
                </div>
              </form>
            </div>
          </div>,
          document.body,
        )}

      {/* Move Modal */}
      {moveOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="daily-drawer-backdrop mode-center" onMouseDown={(e) => e.target === e.currentTarget && setMoveOpen(false)}>
            <div className="drive-modal sm" role="dialog" aria-modal="true">
              <header className="drive-modal-head">
                <div className="drive-modal-title">
                  <Folder size={17} />
                  <h2>{t("Zielordner wählen", "Choose destination folder")}</h2>
                </div>
                <button type="button" className="qm-icon-btn" onClick={() => setMoveOpen(false)}>
                  <X size={16} />
                </button>
              </header>
              <div className="drive-move-list">
                <button
                  type="button"
                  className={moveDest === null ? "active" : ""}
                  onClick={() => setMoveDest(null)}
                >
                  <HardDrives size={15} />
                  <span>{t("Cloud Drive (Stammverzeichnis)", "Drive (Root)")}</span>
                </button>
                {moveFolders.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={moveDest === f.id ? "active" : ""}
                    onClick={() => setMoveDest(f.id)}
                  >
                    <Folder size={15} weight="duotone" />
                    <span>{f.name}</span>
                  </button>
                ))}
              </div>
              <div className="drive-modal-foot">
                <button type="button" className="button" onClick={() => setMoveOpen(false)}>
                  {t("Abbrechen", "Cancel")}
                </button>
                <button type="button" className="button primary" disabled={busy} onClick={() => void handleMoveConfirm()}>
                  {t("Hierher verschieben", "Move here")}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* External Share Modal (mandatory expiry + optional passcode) */}
      <DriveShareModal
        open={!!shareTarget}
        workspaceId={workspaceId}
        target={shareTarget}
        onClose={() => setShareTarget(null)}
        onCreated={() => void reloadNow()}
        notify={notify}
        notifyError={notifyError}
      />

      {/* Fullscreen Image Lightbox */}
      {lightbox && <ImageViewer image={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}
