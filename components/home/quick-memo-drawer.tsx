"use client";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  ArrowSquareOut,
  CheckCircle,
  CornersOut,
  FilePlus,
  PushPin,
  SidebarSimple,
  TextAa,
  Trash,
  X,
} from "@phosphor-icons/react";
import { ViewBoundary, loadView } from "@/components/view-fallback";
import { useLocale, useStatusLabel, useT } from "../i18n";
import { api } from "../ui";
import { RecordSkeleton } from "../skeleton";
import { appCache, recordCachePolicy, rowKey } from "@/lib/swr-cache";
import { localeTag } from "@/lib/i18n";
import type { SaveStatus } from "@/lib/save-status";
import type { Page, User } from "@/lib/types";
import type { QuickMemoItem } from "@/lib/quick-memos";

const DocumentEditor = dynamic(() => loadView(() => import("../editor")), { ssr: false });

type RowDocumentData = {
  html: string;
  state: string;
  generation: string;
  snapshots: { id: string; created_at: string }[];
};

function formatFullTimestamp(iso: string, tag: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16).replace("T", " ");
  return new Intl.DateTimeFormat(tag, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function QuickMemoDrawer({
  open,
  databaseId,
  memo,
  peekMode,
  editable,
  hasDailyTodo,
  userId,
  pages,
  members,
  onClose,
  onTogglePeekMode,
  onTogglePin,
  onToggleArchive,
  onConvertToTodo,
  onPromoteToPage,
  onDelete,
  onOpenFullPage,
  onSynced,
  notifyError,
}: {
  open: boolean;
  databaseId: string;
  memo: QuickMemoItem | null;
  peekMode: "side" | "center";
  editable: boolean;
  hasDailyTodo: boolean;
  userId: string;
  pages: Page[];
  members: User[];
  onClose: () => void;
  onTogglePeekMode: () => void;
  onTogglePin: (memo: QuickMemoItem) => Promise<void>;
  onToggleArchive: (memo: QuickMemoItem) => Promise<void>;
  onConvertToTodo: (memo: QuickMemoItem) => Promise<void>;
  onPromoteToPage: (memo: QuickMemoItem) => Promise<void>;
  onDelete: (memo: QuickMemoItem) => Promise<void>;
  onOpenFullPage: (rowId: string) => void;
  onSynced: (memo: QuickMemoItem) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);
  const statusLabel = useStatusLabel();

  const [docData, setDocData] = useState<RowDocumentData | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [showToolbar, setShowToolbar] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const dirtyRef = useRef(false);
  const memoRef = useRef(memo);
  memoRef.current = memo;

  const rowId = memo?.id ?? null;

  useEffect(() => {
    if (!open || !rowId) {
      setDocData(null);
      return;
    }
    let alive = true;
    dirtyRef.current = false;
    setStatus("saved");
    const cached = appCache().get<RowDocumentData>(rowKey(databaseId, rowId))?.value ?? null;
    if (cached) {
      setDocData(cached);
      setLoadingDoc(false);
    } else {
      setLoadingDoc(true);
    }
    void api<RowDocumentData>(`/api/pages/${databaseId}/rows/${rowId}`, undefined, { "X-Flowplan-Visit": "1" })
      .then((res) => {
        if (!alive) return;
        const cache = appCache();
        cache.set(rowKey(databaseId, rowId), res, { policy: recordCachePolicy(cache, databaseId) });
        setDocData(res);
      })
      .catch((e) => {
        if (alive) notifyError(e);
      })
      .finally(() => {
        if (alive) setLoadingDoc(false);
      });
    return () => {
      alive = false;
    };
  }, [open, databaseId, rowId, notifyError]);

  const resyncNow = useCallback(async () => {
    const cur = memoRef.current;
    if (!cur || !editable || !dirtyRef.current) return;
    dirtyRef.current = false;
    try {
      const res = await api<{ memo: QuickMemoItem }>("/api/quick-memos/update", {
        pageId: databaseId,
        rowId: cur.id,
        resyncFromDoc: true,
      });
      onSynced(res.memo);
    } catch {
      // Non-fatal; list reload will still pick up edits
    }
  }, [databaseId, editable, onSynced]);

  const handleClose = useCallback(() => {
    void resyncNow().finally(() => {
      onClose();
    });
  }, [resyncNow, onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, handleClose]);

  const handleHtmlChange = useCallback(
    (html: string) => {
      dirtyRef.current = true;
      if (rowId) {
        const cache = appCache();
        const cached = cache.get<RowDocumentData>(rowKey(databaseId, rowId))?.value;
        if (cached) cache.set(rowKey(databaseId, rowId), { ...cached, html }, { policy: recordCachePolicy(cache, databaseId) });
      }
    },
    [databaseId, rowId],
  );

  // Also sync card preview shortly after editor reaches saved state while drawer is open.
  useEffect(() => {
    if (!open || !rowId || (status !== "saved" && status !== "changes-saved") || !dirtyRef.current) return;
    const timer = setTimeout(() => {
      void resyncNow();
    }, 500);
    return () => clearTimeout(timer);
  }, [open, rowId, status, resyncNow]);

  if (!open || !memo || typeof document === "undefined") return null;

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyAction(key);
    try {
      if (dirtyRef.current) await resyncNow();
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  return createPortal(
    <div
      className={`daily-drawer-backdrop qm-drawer-backdrop mode-${peekMode}`}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <aside
        className={`daily-drawer-panel qm-drawer mode-${peekMode}`}
        role="dialog"
        aria-modal="true"
        aria-label={memo.title || t("Schnellnotiz", "Quick memo")}
      >
        <div className="daily-drawer-topbar">
          <div className="qm-drawer-stamp">
            <span>{formatFullTimestamp(memo.createdAt, tag)}</span>
            {memo.todoDate && (
              <span className="qm-todo-pill" title={memo.todoDate}>
                <CheckCircle size={12} weight="fill" aria-hidden />
                {t("Als Aufgabe übernommen", "Sent to TODO")}
              </span>
            )}
          </div>

          <div className="daily-drawer-controls">
            {editable && (
              <span className="daily-drawer-save-status" aria-live="polite">
                {status === "saved" ? "" : statusLabel(status)}
              </span>
            )}

            {editable && (
              <button
                type="button"
                className={`qm-icon-btn${memo.pinned ? " active" : ""}`}
                disabled={busyAction !== null}
                onClick={() => void runAction("pin", () => onTogglePin(memo))}
                aria-label={memo.pinned ? t("Lösen", "Unpin") : t("Anheften", "Pin")}
                title={memo.pinned ? t("Lösen", "Unpin") : t("Anheften", "Pin")}
              >
                <PushPin size={15} weight={memo.pinned ? "fill" : "regular"} />
              </button>
            )}

            {editable && hasDailyTodo && (
              <button
                type="button"
                className="qm-icon-btn"
                disabled={busyAction !== null}
                onClick={() => void runAction("todo", () => onConvertToTodo(memo))}
                aria-label={t("Zu heutigen Aufgaben hinzufügen", "Send to today's TODO")}
                title={t("Zu heutigen Aufgaben hinzufügen", "Send to today's TODO")}
              >
                <CheckCircle size={15} />
              </button>
            )}

            {editable && (
              <button
                type="button"
                className="qm-icon-btn"
                disabled={busyAction !== null}
                onClick={() => void runAction("promote", () => onPromoteToPage(memo))}
                aria-label={t("In eigene Seite umwandeln", "Promote to standalone page")}
                title={t("In eigene Seite umwandeln", "Promote to standalone page")}
              >
                <FilePlus size={15} />
              </button>
            )}

            {editable && (
              <button
                type="button"
                className="qm-icon-btn"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("archive", async () => {
                    await onToggleArchive(memo);
                    onClose();
                  })
                }
                aria-label={memo.archived ? t("Wiederherstellen", "Restore") : t("Archivieren", "Archive")}
                title={memo.archived ? t("Wiederherstellen", "Restore") : t("Archivieren", "Archive")}
              >
                {memo.archived ? <ArrowCounterClockwise size={15} /> : <Archive size={15} />}
              </button>
            )}

            {editable && (
              <button
                type="button"
                className={`qm-icon-btn${showToolbar ? " active" : ""}`}
                onClick={() => setShowToolbar((v) => !v)}
                aria-label={t("Formatierungsleiste", "Formatting toolbar")}
                title={t("Formatierungsleiste", "Formatting toolbar")}
              >
                <TextAa size={15} />
              </button>
            )}

            <button
              type="button"
              className="qm-icon-btn"
              onClick={onTogglePeekMode}
              aria-label={peekMode === "side" ? t("Zentriert öffnen", "Switch to center view") : t("Als Seitenleiste öffnen", "Switch to side peek")}
              title={peekMode === "side" ? t("Zentriert öffnen", "Switch to center view") : t("Als Seitenleiste öffnen", "Switch to side peek")}
            >
              {peekMode === "side" ? <CornersOut size={15} /> : <SidebarSimple size={15} />}
            </button>

            <button
              type="button"
              className="qm-icon-btn"
              onClick={() => {
                void resyncNow().finally(() => {
                  onClose();
                  onOpenFullPage(memo.id);
                });
              }}
              aria-label={t("Als ganze Seite öffnen", "Open as full page")}
              title={t("Als ganze Seite öffnen", "Open as full page")}
            >
              <ArrowSquareOut size={15} />
            </button>

            {editable && (
              <button
                type="button"
                className="qm-icon-btn danger"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction("delete", async () => {
                    await onDelete(memo);
                    onClose();
                  })
                }
                aria-label={t("Löschen", "Delete")}
                title={t("Löschen", "Delete")}
              >
                <Trash size={15} />
              </button>
            )}

            <button
              type="button"
              className="qm-icon-btn"
              onClick={handleClose}
              aria-label={t("Schließen", "Close")}
              title={t("Schließen", "Close")}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {memo.tags.length > 0 && (
          <div className="qm-drawer-tags">
            {memo.tags.map((tg) => (
              <span key={tg} className="qm-tag-pill">
                #{tg}
              </span>
            ))}
          </div>
        )}

        <div className="daily-drawer-body qm-drawer-body">
          {loadingDoc || !docData ? (
            <RecordSkeleton />
          ) : (
            <div className={`daily-drawer-editor qm-drawer-editor${showToolbar ? " with-toolbar" : ""}`}>
              <ViewBoundary key={`${memo.id}-${docData.generation}`}>
                <DocumentEditor
                  key={`${memo.id}-${docData.generation}`}
                  pageId={databaseId}
                  rowId={memo.id}
                  userId={userId}
                  pages={pages}
                  members={members}
                  state={docData.state}
                  html={docData.html}
                  generation={docData.generation}
                  editable={editable}
                  onStatus={setStatus}
                  onError={(msg) => notifyError(new Error(msg))}
                  onHtml={handleHtmlChange}
                  toolbarInPlace
                  hideToolbar={!showToolbar}
                />
              </ViewBoundary>
            </div>
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}
