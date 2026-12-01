"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaretRight,
  Cloud,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileDoc,
  FilePdf,
  FileVideo,
  FileXls,
  Folder,
  Image as ImageIcon,
  MagnifyingGlass,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import {
  formatDriveBytes,
  type DriveFileKind,
  type DriveFolder,
  type DriveItem,
  type DriveListPayload,
} from "@/lib/drive-shared";

function KindGlyph({ kind }: { kind: DriveFileKind }) {
  switch (kind) {
    case "image":
      return <ImageIcon size={16} weight="duotone" />;
    case "pdf":
      return <FilePdf size={16} weight="duotone" />;
    case "office":
      return <FileDoc size={16} weight="duotone" />;
    case "sheet":
      return <FileXls size={16} weight="duotone" />;
    case "video":
      return <FileVideo size={16} weight="duotone" />;
    case "audio":
      return <FileAudio size={16} weight="duotone" />;
    case "archive":
      return <FileArchive size={16} weight="duotone" />;
    case "code":
      return <FileCode size={16} weight="duotone" />;
    default:
      return <FileIcon size={16} weight="duotone" />;
  }
}

export function DrivePickerModal({
  open,
  workspaceId,
  onClose,
  onPick,
}: {
  open: boolean;
  workspaceId: string;
  onClose: () => void;
  onPick: (item: DriveItem) => void;
}) {
  const t = useT();
  const [folderId, setFolderId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [data, setData] = useState<DriveListPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(
    async (fid: string | null, q: string) => {
      if (!workspaceId) return;
      setLoading(true);
      setError("");
      try {
        const qs = new URLSearchParams({
          workspaceId,
          view: "browse",
          sort: "updated",
          dir: "desc",
        });
        if (fid && !q.trim()) qs.set("folderId", fid);
        if (q.trim()) qs.set("q", q.trim());
        const res = await api<DriveListPayload>(`/api/drive/list?${qs.toString()}`);
        setData(res);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    if (!open) return;
    setFolderId(null);
    setQuery("");
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void load(folderId, query);
    }, query ? 150 : 0);
    return () => clearTimeout(timer);
  }, [open, folderId, query, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const uploadAndPick = async (file: File) => {
    setUploading(true);
    setError("");
    try {
      const form = new FormData();
      form.set("workspaceId", workspaceId);
      if (folderId) form.set("folderId", folderId);
      form.set("file", file, file.name);
      const res = await fetch("/api/drive/upload", { method: "POST", body: form });
      const body = (await res.json().catch(() => ({}))) as { item?: DriveItem; error?: string };
      if (!res.ok || !body.item) throw new Error(body.error || t("Upload fehlgeschlagen.", "Upload failed."));
      onPick(body.item);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  };

  const folders: DriveFolder[] = data?.folders ?? [];
  const items: DriveItem[] = data?.items ?? [];

  return createPortal(
    <div
      className="daily-drawer-backdrop mode-center"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="drive-modal drive-picker-modal" role="dialog" aria-modal="true" aria-label={t("Drive-Datei verknüpfen", "Link Drive file")}>
        <header className="drive-modal-head">
          <div className="drive-modal-title">
            <Cloud size={17} weight="duotone" />
            <h2>{t("Drive-Datei verknüpfen", "Link Drive file")}</h2>
          </div>
          <button type="button" className="qm-icon-btn" onClick={onClose} aria-label={t("Schließen", "Close")}>
            <X size={16} />
          </button>
        </header>

        <div className="drive-picker-toolbar">
          <div className="qm-search-box drive-picker-search">
            <MagnifyingGlass size={14} aria-hidden />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Dateien durchsuchen …", "Search Drive files …")}
            />
            {query && (
              <button type="button" className="qm-search-clear" onClick={() => setQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void uploadAndPick(f);
            }}
          />
          <button
            type="button"
            className="button compact"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadSimple size={14} />
            <span>{uploading ? t("Lädt hoch …", "Uploading …") : t("Hochladen & verknüpfen", "Upload & link")}</span>
          </button>
        </div>

        {!query && (
          <nav className="drive-picker-crumbs" aria-label={t("Pfad", "Path")}>
            <button
              type="button"
              className={!folderId ? "active" : ""}
              onClick={() => setFolderId(null)}
            >
              {t("Cloud Drive", "Drive")}
            </button>
            {(data?.ancestors ?? []).map((a) => (
              <span key={a.id} className="drive-crumb-seg">
                <CaretRight size={11} aria-hidden />
                <button
                  type="button"
                  className={folderId === a.id ? "active" : ""}
                  onClick={() => setFolderId(a.id)}
                >
                  {a.name}
                </button>
              </span>
            ))}
          </nav>
        )}

        {error && <p className="drive-picker-error">{error}</p>}

        <div className="drive-picker-list">
          {loading && !data ? (
            <div className="drive-picker-empty muted">{t("Wird geladen …", "Loading …")}</div>
          ) : !folders.length && !items.length ? (
            <div className="drive-picker-empty muted">
              {query
                ? t("Keine passenden Dateien gefunden.", "No matching Drive files found.")
                : t("Noch keine Dateien in diesem Ordner.", "No files in this folder yet.")}
            </div>
          ) : (
            <>
              {folders.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="drive-picker-row is-folder"
                  onClick={() => {
                    setQuery("");
                    setFolderId(f.id);
                  }}
                >
                  <span className="drive-kind-badge sm kind-folder">
                    <Folder size={16} weight="duotone" />
                  </span>
                  <span className="drive-picker-name">{f.name}</span>
                  <CaretRight size={14} className="muted" />
                </button>
              ))}
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="drive-picker-row"
                  onClick={() => onPick(item)}
                >
                  <span className={`drive-kind-badge sm kind-${item.kind}`}>
                    <KindGlyph kind={item.kind} />
                  </span>
                  <span className="drive-picker-name">{item.name}</span>
                  <span className="drive-picker-meta">
                    {item.folderName && query ? `${item.folderName} · ` : ""}
                    {formatDriveBytes(item.size)}
                  </span>
                </button>
              ))}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
