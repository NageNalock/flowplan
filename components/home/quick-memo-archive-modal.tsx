"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useState } from "react";
import {
  Archive,
  ArrowCounterClockwise,
  CheckCircle,
  FilePlus,
  MagnifyingGlass,
  PushPin,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { localeTag } from "@/lib/i18n";
import type { QuickMemoItem, QuickMemoListPayload, QuickMemoTagStat } from "@/lib/quick-memos";

type ArchiveTab = "active" | "pinned" | "archived";

function formatShortTime(iso: string, tag: string): string {
  const d = new Date(iso);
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

export function QuickMemoArchiveModal({
  open,
  databaseId,
  editable,
  hasDailyTodo,
  initialTags,
  onClose,
  onOpenMemo,
  onTogglePin,
  onToggleArchive,
  onConvertToTodo,
  onPromoteToPage,
  onDelete,
  notifyError,
}: {
  open: boolean;
  databaseId: string;
  editable: boolean;
  hasDailyTodo: boolean;
  initialTags: QuickMemoTagStat[];
  onClose: () => void;
  onOpenMemo: (memo: QuickMemoItem) => void;
  onTogglePin: (memo: QuickMemoItem) => Promise<void>;
  onToggleArchive: (memo: QuickMemoItem) => Promise<void>;
  onConvertToTodo: (memo: QuickMemoItem) => Promise<void>;
  onPromoteToPage: (memo: QuickMemoItem) => Promise<void>;
  onDelete: (memo: QuickMemoItem) => Promise<void>;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const tag = localeTag(locale);

  const [tab, setTab] = useState<ArchiveTab>("active");
  const [selectedTag, setSelectedTag] = useState("");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<QuickMemoItem[]>([]);
  const [tags, setTags] = useState<QuickMemoTagStat[]>(initialTags);
  const [counts, setCounts] = useState({ active: 0, pinned: 0, archived: 0 });
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(30);

  const load = useCallback(async () => {
    if (!open || !databaseId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        pageId: databaseId,
        archived: tab === "archived" ? "1" : "0",
        limit: String(limit),
      });
      if (selectedTag && tab !== "archived") qs.set("tag", selectedTag);
      if (query.trim()) qs.set("q", query.trim());
      const res = await api<QuickMemoListPayload>(`/api/quick-memos/list?${qs.toString()}`);
      const list = tab === "pinned" ? res.memos.filter((m) => m.pinned) : res.memos;
      setItems(list);
      setTags(res.tags);
      setCounts(res.counts);
      setHasMore(tab === "pinned" ? false : res.hasMore);
    } catch (e) {
      notifyError(e);
    } finally {
      setLoading(false);
    }
  }, [open, databaseId, tab, selectedTag, query, limit, notifyError]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void load();
    }, query ? 180 : 0);
    return () => clearTimeout(timer);
  }, [open, load, query]);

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

  const act = async (fn: () => Promise<void>) => {
    await fn();
    await load();
  };

  return createPortal(
    <div
      className="daily-drawer-backdrop mode-center"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="daily-review-modal qm-archive-modal" role="dialog" aria-modal="true" aria-label={t("Alle Schnellnotizen", "All quick memos")}>
        <header className="daily-review-head">
          <div className="daily-review-title-group">
            <div>
              <h2>{t("Alle Schnellnotizen", "All quick memos")}</h2>
              <p className="qm-archive-sub">
                {counts.active} {t("aktiv", "active")} · {counts.archived} {t("archiviert", "archived")}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="qm-icon-btn"
            onClick={onClose}
            aria-label={t("Schließen", "Close")}
          >
            <X size={16} />
          </button>
        </header>

        <div className="qm-archive-controls">
          <div className="qm-archive-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "active"}
              className={`qm-archive-tab${tab === "active" ? " active" : ""}`}
              onClick={() => {
                setTab("active");
                setLimit(30);
              }}
            >
              {t("Aktiv", "Active")}
              <span>{counts.active}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "pinned"}
              className={`qm-archive-tab${tab === "pinned" ? " active" : ""}`}
              onClick={() => {
                setTab("pinned");
                setLimit(30);
              }}
            >
              {t("Angeheftet", "Pinned")}
              <span>{counts.pinned}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "archived"}
              className={`qm-archive-tab${tab === "archived" ? " active" : ""}`}
              onClick={() => {
                setTab("archived");
                setSelectedTag("");
                setLimit(30);
              }}
            >
              {t("Archiv", "Archived")}
              <span>{counts.archived}</span>
            </button>
          </div>

          <div className="qm-search-box">
            <MagnifyingGlass size={14} aria-hidden />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Notizen durchsuchen …", "Search memos …")}
              aria-label={t("Notizen durchsuchen …", "Search memos …")}
            />
            {query && (
              <button type="button" className="qm-search-clear" onClick={() => setQuery("")} aria-label={t("Leeren", "Clear")}>
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        {tab !== "archived" && tags.length > 0 && (
          <div className="qm-archive-tags">
            <button
              type="button"
              className={`qm-filter-pill${!selectedTag ? " active" : ""}`}
              onClick={() => setSelectedTag("")}
            >
              {t("Alle", "All")}
            </button>
            {tags.map((tg) => (
              <button
                key={tg.tag}
                type="button"
                className={`qm-filter-pill${selectedTag === tg.tag ? " active" : ""}`}
                onClick={() => setSelectedTag((cur) => (cur === tg.tag ? "" : tg.tag))}
              >
                #{tg.tag}
                <span>{tg.count}</span>
              </button>
            ))}
          </div>
        )}

        <div className="qm-archive-body">
          {loading && !items.length ? (
            <div className="qm-archive-empty muted">{t("Wird geladen …", "Loading …")}</div>
          ) : !items.length ? (
            <div className="qm-archive-empty muted">
              {query
                ? t("Keine passenden Notizen gefunden.", "No matching memos found.")
                : tab === "archived"
                  ? t("Noch keine archivierten Notizen.", "No archived memos yet.")
                  : t("Noch keine Notizen vorhanden.", "No memos yet.")}
            </div>
          ) : (
            <div className="qm-archive-list">
              {items.map((item) => (
                <article
                  key={item.id}
                  className={`qm-archive-row${item.pinned ? " is-pinned" : ""}`}
                  onClick={() => onOpenMemo(item)}
                >
                  <div className="qm-archive-row-meta">
                    <div className="qm-archive-row-left">
                      {item.pinned && <PushPin size={12} weight="fill" className="qm-pin-mark" aria-hidden />}
                      <time>{formatShortTime(item.createdAt, tag)}</time>
                      {item.todoDate && (
                        <span className="qm-todo-pill">
                          <CheckCircle size={11} weight="fill" aria-hidden />
                          {t("Aufgabe", "TODO")}
                        </span>
                      )}
                    </div>
                    {editable && (
                      <div
                        className="qm-card-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!item.archived && (
                          <button
                            type="button"
                            className={`qm-card-action${item.pinned ? " active" : ""}`}
                            onClick={() => void act(() => onTogglePin(item))}
                            title={item.pinned ? t("Lösen", "Unpin") : t("Anheften", "Pin")}
                          >
                            <PushPin size={13} weight={item.pinned ? "fill" : "regular"} />
                          </button>
                        )}
                        {hasDailyTodo && (
                          <button
                            type="button"
                            className="qm-card-action"
                            onClick={() => void act(() => onConvertToTodo(item))}
                            title={t("Zu heutigen Aufgaben hinzufügen", "Send to today's TODO")}
                          >
                            <CheckCircle size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void act(() => onPromoteToPage(item))}
                          title={t("In eigene Seite umwandeln", "Promote to standalone page")}
                        >
                          <FilePlus size={13} />
                        </button>
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void act(() => onToggleArchive(item))}
                          title={item.archived ? t("Wiederherstellen", "Restore") : t("Archivieren", "Archive")}
                        >
                          {item.archived ? <ArrowCounterClockwise size={13} /> : <Archive size={13} />}
                        </button>
                        <button
                          type="button"
                          className="qm-card-action danger"
                          onClick={() => void act(() => onDelete(item))}
                          title={t("Löschen", "Delete")}
                        >
                          <Trash size={13} />
                        </button>
                      </div>
                    )}
                  </div>

                  {item.excerpt && <p className="qm-archive-row-text">{item.excerpt}</p>}

                  {item.images.length > 0 && (
                    <div className="qm-card-images">
                      {item.images.slice(0, 4).map((img, i) => (
                        <img key={`${img.src}-${i}`} src={img.src} alt={img.alt || ""} loading="lazy" />
                      ))}
                    </div>
                  )}

                  {item.tags.length > 0 && (
                    <div className="qm-card-tags">
                      {item.tags.map((tg) => (
                        <span key={tg} className="qm-tag-pill">
                          #{tg}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              ))}
              {hasMore && (
                <button
                  type="button"
                  className="qm-load-more"
                  onClick={() => setLimit((n) => n + 30)}
                >
                  {t("Mehr laden", "Load more")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
