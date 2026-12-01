"use client";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { createPortal } from "react-dom";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import {
  Archive,
  ArrowRight,
  ArrowSquareOut,
  Check,
  CheckCircle,
  Cloud,
  DotsThree,
  FilePlus,
  Image as ImageIcon,
  MagnifyingGlass,
  NotePencil,
  PaperPlaneTilt,
  PushPin,
  Sparkle,
  Stack,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import { Select } from "../select";
import { safeCollisionPadding } from "../safe-area";
import { localeTag } from "@/lib/i18n";
import type { HomeState } from "@/lib/home-layout";
import type { HomeWidget, WidgetConfig } from "@/lib/home-layout-schema";
import type { QuickMemoImage, QuickMemoItem, QuickMemoListPayload } from "@/lib/quick-memos";
import type { HomeEnv } from "./widgets";
import { QuickMemoDrawer } from "./quick-memo-drawer";
import { QuickMemoArchiveModal } from "./quick-memo-archive-modal";
import { DrivePickerModal } from "../drive/drive-picker-modal";

type PendingUploadImage = {
  tempId: string;
  url?: string;
  previewUrl: string;
  alt: string;
  uploading: boolean;
};

const INLINE_TAG_SPLIT = /(^|[\s(（\[【])(#[\p{L}\p{N}_\-/]{1,24})(?=$|[\s,，.。;；!！?？:：)）\]】])/gu;

function renderHighlightedExcerpt(text: string) {
  const parts: Array<string | { key: string; lead: string; tag: string }> = [];
  let lastIdx = 0;
  let seq = 0;
  for (const m of text.matchAll(INLINE_TAG_SPLIT)) {
    const start = m.index ?? 0;
    const lead = m[1] || "";
    const tag = m[2] || "";
    if (start > lastIdx) parts.push(text.slice(lastIdx, start));
    parts.push({ key: `t-${seq++}`, lead, tag });
    lastIdx = start + m[0].length;
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  return parts.map((p, idx) =>
    typeof p === "string" ? (
      <Fragment key={idx}>{p}</Fragment>
    ) : (
      <Fragment key={p.key}>
        {p.lead}
        <span className="qm-inline-tag">{p.tag}</span>
      </Fragment>
    ),
  );
}

function formatMemoTime(iso: string, nowMs: number | null, tag: string, t: (de: string, en: string) => string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const now = nowMs ? new Date(nowMs) : new Date();
  const diffSec = Math.floor((now.getTime() - d.getTime()) / 1000);
  if (diffSec >= -30 && diffSec < 60) return t("Gerade eben", "Just now");
  if (diffSec >= 60 && diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    return t("vor {0} Min.", "{0}m ago").replace("{0}", String(mins));
  }
  const timeStr = new Intl.DateTimeFormat(tag, { hour: "2-digit", minute: "2-digit" }).format(d);
  const sameDay =
    d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return timeStr;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `${t("Gestern", "Yesterday")} ${timeStr}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(tag, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
  }).format(d);
}

export function QuickMemosWidget({
  widget,
  config,
  env,
}: {
  widget: HomeWidget;
  config: WidgetConfig<"quickMemos">;
  env: HomeEnv;
}) {
  const t = useT();
  const pageId = config.pageId;
  const peekMode = config.peekMode || "side";
  const maxCards = config.maxCards ?? 6;
  const tag = localeTag(env.locale);

  const [data, setData] = useState<QuickMemoListPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);

  // Filters
  const [activeTag, setActiveTag] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Composer state
  const [draft, setDraft] = useState("");
  const [pinOnCreate, setPinOnCreate] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [pendingImages, setPendingImages] = useState<PendingUploadImage[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Overlays
  const [openMemo, setOpenMemo] = useState<QuickMemoItem | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [drivePickerOpen, setDrivePickerOpen] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<QuickMemoImage | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  const databases = useMemo(() => env.pages.filter((p) => p.kind === "database" && !p.deleted_at), [env.pages]);

  // Discover daily TODO database ID from Home layout OR API payload
  const dailyTodoPageId = useMemo(() => {
    const homeWidget = env.boot.home?.layout.widgets.find((w) => w.kind === "dailyTodos" && w.config.pageId);
    if (homeWidget && homeWidget.kind === "dailyTodos" && homeWidget.config.pageId) return homeWidget.config.pageId;
    return data?.dailyTodoDatabaseId ?? null;
  }, [env.boot.home?.layout.widgets, data?.dailyTodoDatabaseId]);

  const loadMemos = useCallback(
    async (pid: string, filterTag: string, q: string, limit: number) => {
      const seq = ++reqSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({
          pageId: pid,
          archived: "0",
          limit: String(limit),
        });
        if (filterTag) qs.set("tag", filterTag);
        if (q.trim()) qs.set("q", q.trim());
        const res = await api<QuickMemoListPayload>(`/api/quick-memos/list?${qs.toString()}`);
        if (seq !== reqSeqRef.current) return;
        setData(res);
      } catch (e) {
        if (seq !== reqSeqRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq === reqSeqRef.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!pageId) {
      setData(null);
      return;
    }
    const timer = setTimeout(() => {
      void loadMemos(pageId, activeTag, searchQuery, maxCards);
    }, searchQuery ? 180 : 0);
    return () => clearTimeout(timer);
  }, [pageId, activeTag, searchQuery, maxCards, loadMemos]);

  // Auto-grow composer textarea smoothly up to 200px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(200, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  // Close lightbox on Escape
  useEffect(() => {
    if (!lightboxImg) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setLightboxImg(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxImg]);

  const reloadCurrent = useCallback(async () => {
    if (!pageId) return;
    await loadMemos(pageId, activeTag, searchQuery, maxCards);
  }, [pageId, activeTag, searchQuery, maxCards, loadMemos]);

  const startFresh = async () => {
    setSetupBusy(true);
    try {
      const res = await api<{ databaseId: string; home: HomeState }>("/api/quick-memos/setup", {
        workspaceId: env.boot.workspace.id,
        title: t("Schnellnotizen", "Quick Memos"),
      });
      env.onHome(res.home);
      env.notify(t("Schnellnotizen sind bereit.", "Quick Memos is ready."));
    } catch (e) {
      env.notifyError(e);
    } finally {
      setSetupBusy(false);
    }
  };

  const bindExisting = async (dbId: string) => {
    if (!dbId) return;
    setSetupBusy(true);
    try {
      const home = await api<HomeState>("/api/quick-memos/bind-home", {
        workspaceId: env.boot.workspace.id,
        pageId: dbId,
      });
      env.onHome(home);
    } catch (e) {
      env.notifyError(e);
    } finally {
      setSetupBusy(false);
    }
  };

  const updateInlineConfig = (patch: Partial<Pick<WidgetConfig<"quickMemos">, "peekMode" | "maxCards">>) => {
    env.saveConfig(widget.id, patch);
  };

  // ---- Image upload (paste, drag-drop, or picker) ----
  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (!pageId) return;
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (!imageFiles.length) return;
      for (const file of imageFiles) {
        const tempId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const previewUrl = URL.createObjectURL(file);
        const alt = file.name && file.name !== "image.png" ? file.name : "";
        setPendingImages((prev) => [...prev, { tempId, previewUrl, alt, uploading: true }]);
        try {
          const form = new FormData();
          form.set("pageId", pageId);
          form.set("file", file, file.name || `memo-${Date.now()}.png`);
          const res = await fetch("/api/upload", { method: "POST", body: form });
          const payload = (await res.json()) as { url?: string; error?: string };
          if (!res.ok || !payload.url) {
            throw new Error(payload.error || t("Bild-Upload fehlgeschlagen.", "Image upload failed."));
          }
          setPendingImages((prev) =>
            prev.map((img) => (img.tempId === tempId ? { ...img, url: payload.url, uploading: false } : img)),
          );
        } catch (e) {
          setPendingImages((prev) => prev.filter((img) => img.tempId !== tempId));
          URL.revokeObjectURL(previewUrl);
          env.notifyError(e);
        }
      }
    },
    [pageId, env, t],
  );

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      void uploadFiles(files);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith("image/"));
    if (files.length) void uploadFiles(files);
  };

  const removePendingImage = (tempId: string) => {
    setPendingImages((prev) => {
      const target = prev.find((i) => i.tempId === tempId);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((i) => i.tempId !== tempId);
    });
  };

  const hasUploading = pendingImages.some((i) => i.uploading);
  const canSubmit = !submitting && !hasUploading && (draft.trim().length > 0 || pendingImages.some((i) => !!i.url));

  const submitMemo = async () => {
    if (!pageId || !canSubmit) return;
    setSubmitting(true);
    try {
      const images = pendingImages
        .filter((i): i is PendingUploadImage & { url: string } => !!i.url)
        .map((i) => ({ url: i.url, alt: i.alt }));
      await api<{ memo: QuickMemoItem }>("/api/quick-memos/create", {
        pageId,
        text: draft.trim(),
        images,
        pinned: pinOnCreate,
      });
      for (const img of pendingImages) URL.revokeObjectURL(img.previewUrl);
      setDraft("");
      setPendingImages([]);
      setPinOnCreate(false);
      await reloadCurrent();
      textareaRef.current?.focus();
    } catch (e) {
      env.notifyError(e);
    } finally {
      setSubmitting(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitMemo();
    }
  };

  const insertTagIntoDraft = (tg: string) => {
    setDraft((prev) => {
      const token = `#${tg}`;
      if (prev.includes(token)) return prev;
      if (!prev.trim()) return `${token} `;
      return prev.endsWith(" ") || prev.endsWith("\n") ? `${prev}${token} ` : `${prev} ${token} `;
    });
    textareaRef.current?.focus();
  };

  // ---- Card actions ----
  const handleTogglePin = useCallback(
    async (memo: QuickMemoItem) => {
      if (!pageId) return;
      try {
        const res = await api<{ memo: QuickMemoItem }>("/api/quick-memos/update", {
          pageId,
          rowId: memo.id,
          pinned: !memo.pinned,
        });
        setOpenMemo((cur) => (cur?.id === memo.id ? res.memo : cur));
        await reloadCurrent();
      } catch (e) {
        env.notifyError(e);
      }
    },
    [pageId, reloadCurrent, env],
  );

  const handleToggleArchive = useCallback(
    async (memo: QuickMemoItem) => {
      if (!pageId) return;
      try {
        await api<{ memo: QuickMemoItem }>("/api/quick-memos/update", {
          pageId,
          rowId: memo.id,
          archived: !memo.archived,
        });
        env.notify(memo.archived ? t("Notiz wiederhergestellt.", "Memo restored.") : t("Notiz archiviert.", "Memo archived."));
        await reloadCurrent();
      } catch (e) {
        env.notifyError(e);
      }
    },
    [pageId, reloadCurrent, env, t],
  );

  const handleDelete = useCallback(
    async (memo: QuickMemoItem) => {
      if (!pageId) return;
      try {
        await api("/api/quick-memos/delete", { pageId, rowId: memo.id });
        setOpenMemo((cur) => (cur?.id === memo.id ? null : cur));
        env.notify(t("Notiz gelöscht.", "Memo deleted."));
        await reloadCurrent();
      } catch (e) {
        env.notifyError(e);
      }
    },
    [pageId, reloadCurrent, env, t],
  );

  const handleConvertToTodo = useCallback(
    async (memo: QuickMemoItem) => {
      if (!pageId) return;
      try {
        const res = await api<{
          dailyPageId: string;
          todoRowId: string;
          date: string;
          taskText: string;
          memo: QuickMemoItem;
        }>("/api/quick-memos/to-todo", {
          pageId,
          rowId: memo.id,
          ...(dailyTodoPageId ? { dailyPageId: dailyTodoPageId } : {}),
          date: env.today,
        });
        setOpenMemo((cur) => (cur?.id === memo.id ? res.memo : cur));
        // Notify the Daily TODO Calendar right above to refresh immediately!
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("flowplan:daily-todos-changed", { detail: { pageId: res.dailyPageId } }));
        }
        env.notify(t("Zu heutigen Aufgaben hinzugefügt.", "Added to today's TODOs."));
        await reloadCurrent();
      } catch (e) {
        env.notifyError(e);
      }
    },
    [pageId, dailyTodoPageId, env, reloadCurrent, t],
  );

  const handlePromoteToPage = useCallback(
    async (memo: QuickMemoItem) => {
      if (!pageId) return;
      try {
        const res = await api<{ newPageId: string; title: string }>("/api/quick-memos/promote", {
          pageId,
          rowId: memo.id,
        });
        setOpenMemo(null);
        env.notify(t("Als neue Seite gespeichert.", "Promoted to a standalone page."));
        env.openPage(res.newPageId);
      } catch (e) {
        env.notifyError(e);
      }
    },
    [pageId, env, t],
  );

  const handleDrawerSynced = useCallback((updated: QuickMemoItem) => {
    setOpenMemo((cur) => (cur?.id === updated.id ? updated : cur));
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        memos: prev.memos.map((m) => (m.id === updated.id ? updated : m)),
      };
    });
  }, []);

  const heading = config.title?.trim() || data?.database.title || t("Schnellnotizen", "Quick Memos");

  // ---- Unconfigured: serene Paper & Ink onboarding card ----
  if (!pageId) {
    return (
      <section className="qm-shell qm-setup" aria-label={heading}>
        <div className="qm-setup-inner">
          <div className="qm-setup-head">
            <span className="qm-setup-badge" aria-hidden>
              <NotePencil size={20} weight="duotone" />
            </span>
            <div>
              <p className="qm-setup-eyebrow">{t("Schnellnotizen", "Quick Memos")}</p>
              <h2>{t("Gedanken sofort festhalten – ganz ohne Ordner", "Capture ideas & snippets with zero friction")}</h2>
            </div>
          </div>
          <p className="qm-setup-desc">
            {t(
              "Schreibe spontane Ideen mit #Schlagwörtern, füge Screenshots direkt per ⌘V ein und verwandle Notizen mit einem Klick in heutige Aufgaben oder vollwertige Seiten.",
              "Jot down fleeting thoughts with #tags, paste screenshots via ⌘V, and turn any memo into today's TODO or a full page in one click.",
            )}
          </p>
          <div className="qm-setup-actions">
            {env.canCreate && (
              <button
                type="button"
                className="button primary"
                disabled={setupBusy || env.editing}
                onClick={() => void startFresh()}
              >
                <Sparkle size={16} weight="fill" aria-hidden />
                {setupBusy ? t("Wird erstellt …", "Setting up …") : t("Schnellnotizen starten", "Start Quick Memos")}
              </button>
            )}
            {databases.length > 0 && !env.editing && (
              <div className="qm-setup-picker">
                <Select
                  aria-label={t("Bestehende Datenbank verknüpfen", "Connect an existing database")}
                  value=""
                  onChange={(e) => void bindExisting(e.target.value)}
                >
                  <option value="">{t("Bestehende Datenbank wählen …", "Choose existing database …")}</option>
                  {databases.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title || t("Ohne Titel", "Untitled")}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        </div>
      </section>
    );
  }

  const editable = data?.database.editable ?? env.canCreate;
  const memos = data?.memos ?? [];
  const tags = data?.tags ?? [];
  const activeCount = data?.counts.active ?? 0;

  return (
    <section className="qm-shell" aria-label={heading}>
      {/* Calm editorial header */}
      <header className="qm-header">
        <div className="qm-header-left">
          <h2 className="qm-title">{heading}</h2>
          {activeCount > 0 && (
            <span className="qm-count-pill">
              {t("{0} Notizen", "{0} memos").replace("{0}", String(activeCount))}
            </span>
          )}
        </div>

        <div className="qm-header-right">
          {searchOpen ? (
            <div className="qm-inline-search">
              <MagnifyingGlass size={14} aria-hidden />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setSearchQuery("");
                    setSearchOpen(false);
                  }
                }}
                placeholder={t("Notizen suchen …", "Search memos …")}
                aria-label={t("Notizen suchen …", "Search memos …")}
              />
              <button
                type="button"
                className="qm-search-clear"
                onClick={() => {
                  setSearchQuery("");
                  setSearchOpen(false);
                }}
                aria-label={t("Suche schließen", "Close search")}
              >
                <X size={12} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="qm-icon-btn"
              disabled={env.editing}
              onClick={() => {
                setSearchOpen(true);
                requestAnimationFrame(() => searchInputRef.current?.focus());
              }}
              aria-label={t("Notizen suchen", "Search memos")}
              title={t("Notizen suchen", "Search memos")}
            >
              <MagnifyingGlass size={15} />
            </button>
          )}

          <button
            type="button"
            className="qm-ghost-btn"
            disabled={env.editing}
            onClick={() => setArchiveOpen(true)}
          >
            <Stack size={14} aria-hidden />
            <span>{t("Alle Notizen", "All memos")}</span>
          </button>

          {!env.editing && (
            <Dropdown.Root>
              <Dropdown.Trigger asChild>
                <button
                  type="button"
                  className="qm-icon-btn"
                  aria-label={t("Optionen", "Options")}
                  title={t("Optionen", "Options")}
                >
                  <DotsThree size={18} weight="bold" />
                </button>
              </Dropdown.Trigger>
              <Dropdown.Portal>
                <Dropdown.Content className="menu qm-menu" align="end" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                  <Dropdown.Label className="menu-label">{t("Karten auf Startseite", "Cards on Home")}</Dropdown.Label>
                  {[6, 9, 12].map((n) => (
                    <Dropdown.Item key={n} className="menu-item" onSelect={() => updateInlineConfig({ maxCards: n })}>
                      <span className="qm-menu-check">{maxCards === n ? <Check size={13} /> : null}</span>
                      <span>{t("{0} Karten", "{0} cards").replace("{0}", String(n))}</span>
                    </Dropdown.Item>
                  ))}
                  <Dropdown.Separator className="menu-sep" />
                  <Dropdown.Label className="menu-label">{t("Öffnen als", "Open memo as")}</Dropdown.Label>
                  <Dropdown.Item className="menu-item" onSelect={() => updateInlineConfig({ peekMode: "side" })}>
                    <span className="qm-menu-check">{peekMode === "side" ? <Check size={13} /> : null}</span>
                    <span>{t("Seitliche Vorschau", "Side peek")}</span>
                  </Dropdown.Item>
                  <Dropdown.Item className="menu-item" onSelect={() => updateInlineConfig({ peekMode: "center" })}>
                    <span className="qm-menu-check">{peekMode === "center" ? <Check size={13} /> : null}</span>
                    <span>{t("Zentriertes Fenster", "Center peek")}</span>
                  </Dropdown.Item>
                  <Dropdown.Separator className="menu-sep" />
                  <Dropdown.Item className="menu-item" onSelect={() => env.openPage(pageId)}>
                    <ArrowSquareOut size={14} />
                    <span>{t("Datenbank öffnen", "Open full database")}</span>
                  </Dropdown.Item>
                </Dropdown.Content>
              </Dropdown.Portal>
            </Dropdown.Root>
          )}
        </div>
      </header>

      {/* Auto-extracted #tag filter strip */}
      {tags.length > 0 && (
        <div className="qm-filter-strip" role="tablist" aria-label={t("Nach Schlagwort filtern", "Filter by tag")}>
          <button
            type="button"
            className={`qm-filter-pill${!activeTag ? " active" : ""}`}
            onClick={() => setActiveTag("")}
          >
            {t("Alle", "All")}
          </button>
          {tags.slice(0, 10).map((tg) => (
            <button
              key={tg.tag}
              type="button"
              className={`qm-filter-pill${activeTag === tg.tag ? " active" : ""}`}
              onClick={() => setActiveTag((cur) => (cur === tg.tag ? "" : tg.tag))}
            >
              #{tg.tag}
              <span>{tg.count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Zero-friction flomo-style composer */}
      {editable && !env.editing && (
        <div
          className={`qm-composer${composerFocused || draft || pendingImages.length ? " is-active" : ""}${dragOver ? " is-dragover" : ""}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer?.types || []).includes("Files")) {
              e.preventDefault();
              setDragOver(true);
            }
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <textarea
            ref={textareaRef}
            className="qm-composer-input"
            rows={1}
            value={draft}
            disabled={submitting}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            onPaste={handlePaste}
            placeholder={t(
              "Einen Gedanken festhalten … #Schlagwort, Markdown oder Bild per ⌘V einfügen",
              "Jot down a quick thought … use #tag, Markdown, or paste images with ⌘V",
            )}
            aria-label={t("Neue Schnellnotiz", "New quick memo")}
          />

          {pendingImages.length > 0 && (
            <div className="qm-composer-images">
              {pendingImages.map((img) => (
                <div key={img.tempId} className={`qm-composer-thumb${img.uploading ? " is-uploading" : ""}`}>
                  <img src={img.previewUrl} alt={img.alt} />
                  {img.uploading && <span className="qm-thumb-spinner" aria-hidden />}
                  <button
                    type="button"
                    className="qm-thumb-remove"
                    onClick={() => removePendingImage(img.tempId)}
                    aria-label={t("Bild entfernen", "Remove image")}
                  >
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="qm-composer-bar">
            <div className="qm-composer-tools">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = "";
                  if (files.length) void uploadFiles(files);
                }}
              />
              <button
                type="button"
                className="qm-composer-tool"
                onClick={() => fileInputRef.current?.click()}
                title={t("Bild anhängen (oder ⌘V einfügen)", "Attach image (or paste with ⌘V)")}
              >
                <ImageIcon size={15} />
              </button>
              <button
                type="button"
                className="qm-composer-tool"
                onClick={() => setDrivePickerOpen(true)}
                title={t("Drive-Datei verknüpfen", "Link Drive file")}
              >
                <Cloud size={15} />
              </button>
              <button
                type="button"
                className={`qm-composer-tool${pinOnCreate ? " active" : ""}`}
                onClick={() => setPinOnCreate((v) => !v)}
                title={t("Direkt anheften", "Pin this memo")}
              >
                <PushPin size={14} weight={pinOnCreate ? "fill" : "regular"} />
              </button>
              {tags.slice(0, 4).map((tg) => (
                <button
                  key={tg.tag}
                  type="button"
                  className="qm-quick-tag"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertTagIntoDraft(tg.tag)}
                >
                  #{tg.tag}
                </button>
              ))}
            </div>

            <div className="qm-composer-submit-wrap">
              <span className="qm-composer-hint">⌘↵</span>
              <button
                type="button"
                className="qm-submit-btn"
                disabled={!canSubmit}
                onClick={() => void submitMemo()}
              >
                <PaperPlaneTilt size={13} weight="fill" aria-hidden />
                <span>{submitting ? t("Speichert …", "Saving …") : t("Merken", "Save")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Error banner */}
      {error ? (
        <div className="qm-error">
          <span>{error}</span>
          <button type="button" className="button compact" onClick={() => void reloadCurrent()}>
            {t("Erneut versuchen", "Try again")}
          </button>
        </div>
      ) : loading && !data ? (
        <div className="qm-grid is-loading">
          {Array.from({ length: 3 }).map((_, idx) => (
            <div key={idx} className="qm-card qm-card-skeleton" />
          ))}
        </div>
      ) : !memos.length ? (
        <div className="qm-empty">
          {searchQuery || activeTag ? (
            <>
              <p className="muted">{t("Keine passenden Schnellnotizen.", "No matching quick memos.")}</p>
              <button
                type="button"
                className="qm-ghost-btn"
                onClick={() => {
                  setSearchQuery("");
                  setActiveTag("");
                }}
              >
                {t("Filter zurücksetzen", "Clear filters")}
              </button>
            </>
          ) : (
            <p className="muted">
              {t(
                "Noch keine Notizen – schreib oben direkt deinen ersten Gedanken rein.",
                "No memos yet — capture your first thought above.",
              )}
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="qm-grid">
            {memos.map((memo) => (
              <article
                key={memo.id}
                className={`qm-card${memo.pinned ? " is-pinned" : ""}`}
                onClick={() => {
                  if (!env.editing) setOpenMemo(memo);
                }}
              >
                <div className="qm-card-top">
                  <div className="qm-card-meta">
                    {memo.pinned && (
                      <span className="qm-pin-mark" title={t("Angeheftet", "Pinned")}>
                        <PushPin size={12} weight="fill" aria-hidden />
                      </span>
                    )}
                    <time dateTime={memo.createdAt}>{formatMemoTime(memo.createdAt, env.clock, tag, t)}</time>
                    {memo.todoDate && (
                      <span className="qm-todo-pill" title={memo.todoDate}>
                        <CheckCircle size={11} weight="fill" aria-hidden />
                        {t("Aufgabe", "TODO")}
                      </span>
                    )}
                  </div>

                  {editable && !env.editing && (
                    <div
                      className="qm-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className={`qm-card-action${memo.pinned ? " active" : ""}`}
                        onClick={() => void handleTogglePin(memo)}
                        aria-label={memo.pinned ? t("Lösen", "Unpin") : t("Anheften", "Pin")}
                        title={memo.pinned ? t("Lösen", "Unpin") : t("Anheften", "Pin")}
                      >
                        <PushPin size={13} weight={memo.pinned ? "fill" : "regular"} />
                      </button>
                      {dailyTodoPageId && (
                        <button
                          type="button"
                          className="qm-card-action"
                          onClick={() => void handleConvertToTodo(memo)}
                          aria-label={t("Zu heutigen Aufgaben hinzufügen", "Send to today's TODO")}
                          title={t("Zu heutigen Aufgaben hinzufügen", "Send to today's TODO")}
                        >
                          <CheckCircle size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="qm-card-action"
                        onClick={() => void handlePromoteToPage(memo)}
                        aria-label={t("In eigene Seite umwandeln", "Promote to standalone page")}
                        title={t("In eigene Seite umwandeln", "Promote to standalone page")}
                      >
                        <FilePlus size={13} />
                      </button>
                      <button
                        type="button"
                        className="qm-card-action"
                        onClick={() => void handleToggleArchive(memo)}
                        aria-label={t("Archivieren", "Archive")}
                        title={t("Archivieren", "Archive")}
                      >
                        <Archive size={13} />
                      </button>
                      <button
                        type="button"
                        className="qm-card-action danger"
                        onClick={() => void handleDelete(memo)}
                        aria-label={t("Löschen", "Delete")}
                        title={t("Löschen", "Delete")}
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  )}
                </div>

                {memo.excerpt && (
                  <p className="qm-card-text">{renderHighlightedExcerpt(memo.excerpt)}</p>
                )}

                {memo.images.length > 0 && (
                  <div
                    className={`qm-card-images count-${Math.min(3, memo.images.length)}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {memo.images.slice(0, 3).map((img, idx) => (
                      <button
                        key={`${img.src}-${idx}`}
                        type="button"
                        className="qm-card-img-btn"
                        onClick={() => setLightboxImg(img)}
                        aria-label={t("Bild ansehen", "View image")}
                      >
                        <img src={img.src} alt={img.alt || ""} loading="lazy" />
                        {idx === 2 && memo.imageCount > 3 && (
                          <span className="qm-card-img-more">+{memo.imageCount - 3}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                {memo.driveRefs && memo.driveRefs.length > 0 && (
                  <div className="qm-card-drive-refs" onClick={(e) => e.stopPropagation()}>
                    {memo.driveRefs.map((ref) => (
                      <a key={ref.id} href={ref.href} className="drive-ref-pill">
                        <Cloud size={12} weight="duotone" aria-hidden />
                        <span>{ref.name}</span>
                      </a>
                    ))}
                  </div>
                )}

                {memo.tags.length > 0 && (
                  <div className="qm-card-tags" onClick={(e) => e.stopPropagation()}>
                    {memo.tags.slice(0, 4).map((tg) => (
                      <button
                        key={tg}
                        type="button"
                        className={`qm-tag-pill${activeTag === tg ? " active" : ""}`}
                        onClick={() => setActiveTag((cur) => (cur === tg ? "" : tg))}
                      >
                        #{tg}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>

          {data?.hasMore && (
            <div className="qm-footer">
              <button type="button" className="qm-footer-more" onClick={() => setArchiveOpen(true)}>
                <span>
                  {t("Alle {0} Notizen ansehen", "View all {0} memos").replace("{0}", String(activeCount))}
                </span>
                <ArrowRight size={13} aria-hidden />
              </button>
            </div>
          )}
        </>
      )}

      {/* Rich-text Peek Drawer */}
      <QuickMemoDrawer
        open={!!openMemo}
        databaseId={pageId}
        memo={openMemo}
        peekMode={peekMode}
        editable={editable}
        hasDailyTodo={!!dailyTodoPageId}
        userId={env.boot.user.id}
        pages={env.pages}
        members={env.boot.members}
        onClose={() => {
          setOpenMemo(null);
          void reloadCurrent();
        }}
        onTogglePeekMode={() => updateInlineConfig({ peekMode: peekMode === "side" ? "center" : "side" })}
        onTogglePin={handleTogglePin}
        onToggleArchive={handleToggleArchive}
        onConvertToTodo={handleConvertToTodo}
        onPromoteToPage={handlePromoteToPage}
        onDelete={handleDelete}
        onOpenFullPage={(rowId) => env.openPage(pageId, { pageId, rowId })}
        onSynced={handleDrawerSynced}
        notifyError={env.notifyError}
      />

      {/* Full History & Archive Modal */}
      <QuickMemoArchiveModal
        open={archiveOpen}
        databaseId={pageId}
        editable={editable}
        hasDailyTodo={!!dailyTodoPageId}
        initialTags={tags}
        onClose={() => {
          setArchiveOpen(false);
          void reloadCurrent();
        }}
        onOpenMemo={(memo) => {
          setArchiveOpen(false);
          setOpenMemo(memo);
        }}
        onTogglePin={handleTogglePin}
        onToggleArchive={handleToggleArchive}
        onConvertToTodo={handleConvertToTodo}
        onPromoteToPage={handlePromoteToPage}
        onDelete={handleDelete}
        notifyError={env.notifyError}
      />

      {/* Drive File Picker for Quick Memo reference linking */}
      <DrivePickerModal
        open={drivePickerOpen}
        workspaceId={env.boot.workspace.id}
        onClose={() => setDrivePickerOpen(false)}
        onPick={(item) => {
          setDrivePickerOpen(false);
          const md = `[${item.name}](${item.referenceUrl})`;
          setDraft((prev) => (!prev.trim() ? `${md} ` : prev.endsWith(" ") || prev.endsWith("\n") ? `${prev}${md} ` : `${prev} ${md} `));
          textareaRef.current?.focus();
        }}
      />

      {/* Image Lightbox */}
      {lightboxImg &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="qm-lightbox" role="dialog" aria-modal="true" onClick={() => setLightboxImg(null)}>
            <button
              type="button"
              className="qm-lightbox-close"
              onClick={() => setLightboxImg(null)}
              aria-label={t("Schließen", "Close")}
            >
              <X size={18} />
            </button>
            <img src={lightboxImg.src} alt={lightboxImg.alt || ""} onClick={(e) => e.stopPropagation()} />
          </div>,
          document.body,
        )}
    </section>
  );
}
