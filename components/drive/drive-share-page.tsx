"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Clock,
  Cloud,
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
  Image as ImageIcon,
  LockKey,
  WarningCircle,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { openPdf, isPdfName } from "../pdf-viewer";
import { openOffice } from "../office-viewer";
import { openSheet } from "../sheet-viewer";
import { ImageViewer } from "../image-viewer";
import { isPreviewableOffice } from "@/lib/office-files";
import { isPreviewableSheet } from "@/lib/sheet-files";
import { localeTag } from "@/lib/i18n";
import {
  formatDriveBytes,
  type DriveFileKind,
  type PublicDriveSharePayload,
} from "@/lib/drive-shared";

function FileKindIcon({ kind, size = 22 }: { kind: DriveFileKind; size?: number }) {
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

function formatExpiry(ms: number, tag: string): string {
  return new Intl.DateTimeFormat(tag, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(ms));
}

export function DriveSharePage({ token }: { token: string }) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);

  const [data, setData] = useState<PublicDriveSharePayload | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [loading, setLoading] = useState(true);

  const [passcode, setPasscode] = useState("");
  const [unlocking, setUnlocking] = useState(false);
  const [unlockErr, setUnlockErr] = useState("");
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/drive-share/${encodeURIComponent(token)}`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as PublicDriveSharePayload & { error?: string };
      if (!res.ok) {
        setError({ status: res.status, message: body.error || t("Freigabe nicht verfügbar.", "Share not available.") });
        setData(null);
      } else {
        setData(body);
      }
    } catch {
      setError({ status: 0, message: t("Verbindung fehlgeschlagen.", "Connection failed.") });
    } finally {
      setLoading(false);
    }
  }, [token, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const submitPasscode = async (e: FormEvent) => {
    e.preventDefault();
    if (!passcode.trim() || unlocking) return;
    setUnlocking(true);
    setUnlockErr("");
    try {
      const res = await fetch(`/api/drive-share/${encodeURIComponent(token)}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode: passcode.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setUnlockErr(body.error || t("Zugangscode ist falsch.", "Incorrect passcode."));
        return;
      }
      setPasscode("");
      await load();
    } catch {
      setUnlockErr(t("Prüfung fehlgeschlagen.", "Verification failed."));
    } finally {
      setUnlocking(false);
    }
  };

  const openFilePreview = (file: { name: string; kind: DriveFileKind; previewUrl: string; downloadUrl: string }) => {
    if (file.kind === "image") {
      setLightbox({ src: file.previewUrl, alt: file.name });
      return;
    }
    if (file.kind === "pdf" || isPdfName(file.name)) {
      openPdf(file.previewUrl, file.name);
      return;
    }
    if (isPreviewableOffice(file.name)) {
      openOffice(file.previewUrl, file.name);
      return;
    }
    if (isPreviewableSheet(file.name)) {
      openSheet(file.previewUrl, file.name);
      return;
    }
    window.open(file.previewUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <main className="drive-pub-shell">
      <div className="drive-pub-card">
        <header className="drive-pub-brand">
          <span className="drive-pub-logo">
            <Cloud size={18} weight="duotone" />
          </span>
          <span>Flowplan Drive</span>
        </header>

        {loading ? (
          <div className="drive-pub-state muted">{t("Wird geladen …", "Loading …")}</div>
        ) : error ? (
          <div className="drive-pub-state">
            <WarningCircle size={36} weight="duotone" className="drive-pub-err-icon" />
            <h1>{error.status === 410 ? t("Freigabe abgelaufen", "Share expired") : t("Nicht gefunden", "Not found")}</h1>
            <p className="muted">{error.message}</p>
          </div>
        ) : !data ? null : data.status === "locked" ? (
          <form className="drive-pub-lock" onSubmit={(e) => void submitPasscode(e)}>
            <span className="drive-pub-lock-badge">
              <LockKey size={26} weight="duotone" />
            </span>
            <h1>{data.targetName}</h1>
            <p className="muted">
              {t("Diese Freigabe ist mit einem Zugangscode geschützt.", "This share link is protected by an access code.")}
            </p>
            <div className="drive-pub-expiry">
              <Clock size={14} />
              <span>
                {t("Gültig bis {0}", "Valid until {0}").replace("{0}", formatExpiry(data.expiresAt, tag))}
              </span>
            </div>
            <div className="drive-pub-pass-row">
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={t("Zugangscode eingeben …", "Enter access code …")}
                autoFocus
                maxLength={16}
              />
              <button type="submit" className="button primary" disabled={unlocking || !passcode.trim()}>
                {unlocking ? t("Prüft …", "Checking …") : t("Öffnen", "Unlock")}
              </button>
            </div>
            {unlockErr && <p className="drive-pub-pass-err">{unlockErr}</p>}
          </form>
        ) : data.targetKind === "file" ? (
          <div className="drive-pub-file">
            <div className="drive-pub-file-head">
              <div className="drive-pub-file-title">
                <span className={`drive-kind-badge kind-${data.file.kind}`}>
                  <FileKindIcon kind={data.file.kind} size={22} />
                </span>
                <div>
                  <h1>{data.file.name}</h1>
                  <div className="drive-pub-meta">
                    <span>{formatDriveBytes(data.file.size)}</span>
                    <span>·</span>
                    <span className="drive-pub-expiry-inline">
                      <Clock size={13} />
                      {t("Gültig bis {0}", "Valid until {0}").replace("{0}", formatExpiry(data.expiresAt, tag))}
                    </span>
                  </div>
                </div>
              </div>
              <div className="drive-pub-actions">
                {(data.file.kind === "pdf" ||
                  isPreviewableOffice(data.file.name) ||
                  isPreviewableSheet(data.file.name)) && (
                  <button
                    type="button"
                    className="button"
                    onClick={() => openFilePreview(data.file)}
                  >
                    <Eye size={15} />
                    {t("Vorschau", "Preview")}
                  </button>
                )}
                <a className="button primary" href={data.file.downloadUrl} download={data.file.name}>
                  <DownloadSimple size={15} />
                  {t("Herunterladen", "Download")}
                </a>
              </div>
            </div>

            {data.file.kind === "image" && (
              <div className="drive-pub-preview-media">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={data.file.previewUrl}
                  alt={data.file.name}
                  onClick={() => setLightbox({ src: data.file.previewUrl, alt: data.file.name })}
                />
              </div>
            )}
            {data.file.kind === "video" && (
              <div className="drive-pub-preview-media">
                <video controls preload="metadata" src={data.file.previewUrl} />
              </div>
            )}
            {data.file.kind === "audio" && (
              <div className="drive-pub-preview-audio">
                <audio controls preload="metadata" src={data.file.previewUrl} />
              </div>
            )}
          </div>
        ) : (
          <div className="drive-pub-folder">
            <div className="drive-pub-file-head">
              <div className="drive-pub-file-title">
                <span className="drive-kind-badge kind-folder">
                  <Folder size={22} weight="duotone" />
                </span>
                <div>
                  <h1>{data.folderName}</h1>
                  <div className="drive-pub-meta">
                    <span>{t("{0} Dateien", "{0} files").replace("{0}", String(data.files.length))}</span>
                    <span>·</span>
                    <span className="drive-pub-expiry-inline">
                      <Clock size={13} />
                      {t("Gültig bis {0}", "Valid until {0}").replace("{0}", formatExpiry(data.expiresAt, tag))}
                    </span>
                  </div>
                </div>
              </div>
              {data.files.length > 0 && (
                <a className="button primary" href={data.zipUrl}>
                  <DownloadSimple size={15} />
                  {t("Als ZIP laden", "Download ZIP")}
                </a>
              )}
            </div>

            {!data.files.length ? (
              <p className="muted drive-pub-empty">{t("Dieser Ordner ist leer.", "This folder is empty.")}</p>
            ) : (
              <ul className="drive-pub-list">
                {data.files.map((f) => (
                  <li key={f.id} className="drive-pub-row">
                    <span className={`drive-kind-badge sm kind-${f.kind}`}>
                      <FileKindIcon kind={f.kind} size={16} />
                    </span>
                    <div className="drive-pub-row-info">
                      <strong>{f.relativePath}</strong>
                      <small className="muted">{formatDriveBytes(f.size)}</small>
                    </div>
                    <div className="drive-pub-row-actions">
                      {(f.kind === "image" ||
                        f.kind === "pdf" ||
                        f.kind === "video" ||
                        f.kind === "audio" ||
                        isPreviewableOffice(f.name) ||
                        isPreviewableSheet(f.name)) && (
                        <button type="button" className="button compact" onClick={() => openFilePreview(f)}>
                          <Eye size={14} />
                          {t("Ansehen", "Preview")}
                        </button>
                      )}
                      <a className="button compact" href={f.downloadUrl} download={f.name}>
                        <DownloadSimple size={14} />
                        {t("Laden", "Download")}
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {lightbox && <ImageViewer image={lightbox} onClose={() => setLightbox(null)} />}
    </main>
  );
}
