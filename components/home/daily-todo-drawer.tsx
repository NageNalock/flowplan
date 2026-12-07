"use client";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditorView } from "@tiptap/pm/view";
import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowSquareOut,
  ArrowsInLineVertical,
  ArrowsOutLineVertical,
  BookmarkSimple,
  CalendarBlank,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  CornersOut,
  DotsThree,
  Eye,
  EyeSlash,
  Plus,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  TextAa,
  Trash,
  X,
} from "@phosphor-icons/react";
import { ViewBoundary, loadView } from "@/components/view-fallback";
import { useLocale, useStatusLabel, useT } from "../i18n";
import { api } from "../ui";
import { RecordSkeleton } from "../skeleton";
import { safeCollisionPadding } from "../safe-area";
import { appCache, recordCachePolicy, rowKey } from "@/lib/swr-cache";
import { localeTag } from "@/lib/i18n";
import {
  DAILY_CATEGORY_COLORS,
  categoryColorVars,
  makeCategoryId,
  parseCategoryTagPrefix,
  type DailyCategory,
  type DailyCategoryColor,
} from "@/lib/daily-categories";
import {
  addSubtaskAt,
  collapseAllTasks,
  expandAllTasks,
  insertTopLevelTask,
  setTaskCategoryAndGroup,
  setZoomPos,
  zoomOutOneLevel,
  type DailyOutlineCategoryTarget,
  type DailyOutlineConfig,
  type DailyOutlineSnapshot,
} from "@/lib/daily-outline";
import type { SaveStatus } from "@/lib/save-status";
import type { Page, User } from "@/lib/types";
import type { DailyDayRecord, DailyPriorHint } from "@/lib/daily-todos";

const DocumentEditor = dynamic(() => loadView(() => import("../editor")), { ssr: false });

type RowDocumentData = {
  html: string;
  state: string;
  generation: string;
  snapshots: { id: string; created_at: string }[];
};

function countTasksInHtml(html: string): { total: number; done: number } {
  if (!html) return { total: 0, done: 0 };
  const parser = typeof DOMParser !== "undefined" ? new DOMParser() : null;
  if (!parser) {
    const done = (html.match(/data-checked="true"/g) || []).length;
    const open = (html.match(/data-checked="false"/g) || []).length;
    return { total: done + open, done };
  }
  const doc = parser.parseFromString(html, "text/html");
  let total = 0;
  let done = 0;
  for (const li of doc.querySelectorAll('li[data-type="taskItem"]')) {
    const clone = li.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("ul, ol").forEach((n) => n.remove());
    if (!clone.textContent?.trim()) continue;
    total++;
    if (li.getAttribute("data-checked") === "true" || li.getAttribute("data-status") === "cancelled") {
      done++;
    }
  }
  return { total, done };
}

function shiftDate(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function formatDrawerDate(date: string, today: string, tag: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  const hero = new Intl.DateTimeFormat(tag, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
  const weekday = new Intl.DateTimeFormat(tag, {
    weekday: "long",
    timeZone: "UTC",
  }).format(d);
  const full = new Intl.DateTimeFormat(tag, {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
  return { hero, weekday, full };
}

function isGenericDayTitle(title: string | undefined, date: string): boolean {
  const clean = (title || "").trim();
  if (!clean) return true;
  if (clean === date) return true;
  if (/^每日(?:\s*\(\d+\))?$/.test(clean)) return true;
  if (/^\d{1,2}[/.-]\d{1,2}\s*(?:今日待办|星期[一二三四五六日天]|周[一二三四五六日天])?$/.test(clean)) return true;
  return false;
}

function HeaderProgressRing({ done, total, accentColor }: { done: number; total: number; accentColor?: string }) {
  const size = 32;
  const stroke = 2.5;
  const r = (size - stroke * 2) / 2;
  const c = 2 * Math.PI * r;
  const allDone = total > 0 && done === total;
  const ratio = total > 0 ? Math.min(1, done / total) : 0;
  const visual = allDone ? 1 : done > 0 ? Math.max(ratio, 0.1) : 0;
  const half = size / 2;

  return (
    <div className={`daily-drawer-ring-wrap${allDone ? " is-done" : ""}`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle cx={half} cy={half} r={r} className="daily-ring-track" strokeWidth={stroke} fill="none" />
        {visual > 0 && (
          <circle
            cx={half}
            cy={half}
            r={r}
            className="daily-ring-fill"
            style={!allDone && accentColor ? { stroke: accentColor } : undefined}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - visual)}
            transform={`rotate(-90 ${half} ${half})`}
          />
        )}
        {allDone && (
          <path
            d={`M ${half - 4.5} ${half + 0.3} L ${half - 1.2} ${half + 3.6} L ${half + 5} ${half - 3.2}`}
            className="daily-ring-check"
            fill="none"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
      <div className="daily-drawer-ring-text">
        <strong>{done}</strong>
        <span>/ {total}</span>
      </div>
    </div>
  );
}

export function DailyTodoDrawer({
  date,
  today,
  databaseId,
  titleFieldId,
  editable,
  hasTemplate,
  templateName,
  categories,
  initialCategory,
  records,
  latestPriorDay,
  peekMode,
  userId,
  pages,
  members,
  onSelectDate,
  onTogglePeekMode,
  onOpenFullPage,
  onCategoriesSaved,
  onMutated,
  onClose,
  notify,
  notifyError,
}: {
  date: string;
  today: string;
  databaseId: string;
  titleFieldId: string;
  editable: boolean;
  hasTemplate: boolean;
  templateName: string | null;
  categories: DailyCategory[];
  initialCategory: string | null;
  records: DailyDayRecord[];
  latestPriorDay: DailyPriorHint | null;
  peekMode: "side" | "center";
  userId: string;
  pages: Page[];
  members: User[];
  onSelectDate: (date: string) => void;
  onTogglePeekMode: () => void;
  onOpenFullPage: (rowId: string) => void;
  onCategoriesSaved: (next: DailyCategory[]) => void;
  onMutated: () => Promise<void> | void;
  onClose: () => void;
  notify: (message: string) => void;
  notifyError: (error: unknown) => void;
}) {
  const t = useT();
  const tag = localeTag(useLocale());
  const statusLabel = useStatusLabel();

  const [activeRowId, setActiveRowId] = useState<string | null>(records[0]?.id ?? null);
  const activeRecord = useMemo(
    () => records.find((r) => r.id === activeRowId) ?? records[0] ?? null,
    [records, activeRowId],
  );
  const currentRowId = activeRecord?.id ?? null;

  useEffect(() => {
    setActiveRowId((prev) => {
      if (prev && records.some((r) => r.id === prev)) return prev;
      return records[0]?.id ?? null;
    });
  }, [date, records]);

  const [docData, setDocData] = useState<RowDocumentData | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const [showToolbar, setShowToolbar] = useState(false);
  // Default: expanded (show all); user can one-click hide completed items.
  const [hideCompleted, setHideCompleted] = useState(false);
  // Active category filter inside the drawer: null = all, "__none__" = uncategorized, or category.id.
  const [activeCategory, setActiveCategory] = useState<string | null>(initialCategory);
  // Target category for quick-add when viewing "All" (synced to activeCategory when filtered).
  const [quickCategory, setQuickCategory] = useState<string | null>(
    initialCategory && initialCategory !== "__none__" ? initialCategory : null,
  );
  const [quickText, setQuickText] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [customTitle, setCustomTitle] = useState("");
  const [editingTitle, setEditingTitle] = useState(false);
  const [liveCounts, setLiveCounts] = useState<{ total: number; done: number }>({
    total: activeRecord?.total ?? 0,
    done: activeRecord?.done ?? 0,
  });
  const [outlineSnap, setOutlineSnap] = useState<DailyOutlineSnapshot | null>(null);
  const [catPickerTarget, setCatPickerTarget] = useState<DailyOutlineCategoryTarget | null>(null);
  const [managingCategories, setManagingCategories] = useState(false);
  const [draftCategories, setDraftCategories] = useState<DailyCategory[]>(categories);
  const [newCatName, setNewCatName] = useState("");
  const [newCatColor, setNewCatColor] = useState<DailyCategoryColor>("indigo");
  const [savingCategories, setSavingCategories] = useState(false);

  const dirtyRef = useRef(false);
  const quickInputRef = useRef<HTMLInputElement>(null);
  const editorViewRef = useRef<EditorView | null>(null);

  useEffect(() => {
    setDraftCategories(categories);
  }, [categories]);

  // Keep quickCategory synced when user picks or clears a category filter pill.
  useEffect(() => {
    setQuickCategory(activeCategory && activeCategory !== "__none__" ? activeCategory : null);
  }, [activeCategory]);

  // Reset transient zoom / popovers when switching days or records.
  useEffect(() => {
    setCatPickerTarget(null);
    setOutlineSnap(null);
  }, [date, currentRowId]);

  useEffect(() => {
    const raw = activeRecord?.title || "";
    setCustomTitle(isGenericDayTitle(raw, date) ? "" : raw);
    setEditingTitle(false);
    setLiveCounts({ total: activeRecord?.total ?? 0, done: activeRecord?.done ?? 0 });
  }, [date, activeRecord?.id, activeRecord?.title, activeRecord?.total, activeRecord?.done]);

  const loadRowDoc = useCallback(
    async (rowId: string, silent = false) => {
      if (!silent) {
        const cached = appCache().get<RowDocumentData>(rowKey(databaseId, rowId))?.value ?? null;
        setDocData(cached);
        setLoadingDoc(!cached);
      }
      try {
        const next = await api<RowDocumentData>(
          `/api/pages/${databaseId}/rows/${rowId}`,
          undefined,
          { "X-Flowplan-Visit": "1" },
        );
        const cache = appCache();
        cache.set(rowKey(databaseId, rowId), next, { policy: recordCachePolicy(cache, databaseId) });
        setDocData(next);
        setLiveCounts(countTasksInHtml(next.html));
      } catch (e) {
        notifyError(e);
      } finally {
        setLoadingDoc(false);
      }
    },
    [databaseId, notifyError],
  );

  useEffect(() => {
    if (!currentRowId) {
      setDocData(null);
      setLoadingDoc(false);
      return;
    }
    void loadRowDoc(currentRowId);
  }, [currentRowId, loadRowDoc]);

  const handleClose = useCallback(() => {
    if (dirtyRef.current) {
      dirtyRef.current = false;
      void onMutated();
    }
    onClose();
  }, [onClose, onMutated]);

  // Escape closes popovers -> zooms out one level -> closes drawer; Cmd/Ctrl + [ / ] flips days.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector('[role="menu"], [role="listbox"], .dropdown, .slash-menu')) return;
        if (catPickerTarget) {
          e.preventDefault();
          setCatPickerTarget(null);
          return;
        }
        if (managingCategories) {
          e.preventDefault();
          setManagingCategories(false);
          return;
        }
        if (outlineSnap?.zoomPos !== null && outlineSnap?.zoomPos !== undefined && editorViewRef.current) {
          e.preventDefault();
          zoomOutOneLevel(editorViewRef.current);
          return;
        }
        e.preventDefault();
        handleClose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        if (e.key === "[") {
          e.preventDefault();
          onSelectDate(shiftDate(date, -1));
        } else if (e.key === "]") {
          e.preventDefault();
          onSelectDate(shiftDate(date, 1));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [handleClose, onSelectDate, date, catPickerTarget, managingCategories, outlineSnap?.zoomPos]);

  // Dismiss floating task category picker on outside click.
  useEffect(() => {
    if (!catPickerTarget) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".daily-cat-popover")) return;
      setCatPickerTarget(null);
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [catPickerTarget]);

  const handleHtmlChange = useCallback((html: string) => {
    dirtyRef.current = true;
    setLiveCounts(countTasksInHtml(html));
  }, []);

  const prevStatus = useRef<SaveStatus>("saved");
  useEffect(() => {
    if (prevStatus.current !== "saved" && status === "saved" && dirtyRef.current) {
      dirtyRef.current = false;
      void onMutated();
    }
    prevStatus.current = status;
  }, [status, onMutated]);

  const dateInfo = formatDrawerDate(date, today, tag);
  const isToday = date === today;
  const canCarryPrior = editable && !!latestPriorDay && latestPriorDay.date < date && latestPriorDay.openCount > 0;
  const categoryOrder = useMemo(() => categories.map((c) => c.id), [categories]);

  const handleEditorView = useCallback((view: EditorView | null) => {
    editorViewRef.current = view;
  }, []);

  const outlineLabels = useMemo(
    () => ({
      uncategorized: t("Sonstiges", "Other"),
      addSubtask: t("Unteraufgabe hinzufügen", "Add subtask"),
      zoomIn: t("Fokussieren", "Zoom in"),
      setCategory: t("Kategorie wählen", "Set category"),
      fold: t("Einklappen", "Collapse"),
      unfold: t("Ausklappen", "Expand"),
      addInCategory: t("Zu „{0}“ hinzufügen", "Add to {0}"),
    }),
    [t],
  );

  const dailyOutlineConfig = useMemo<DailyOutlineConfig | null>(() => {
    if (!currentRowId) return null;
    return {
      rowId: currentRowId,
      dayDate: date,
      rootLabel: dateInfo.hero,
      categories,
      activeCategory,
      hideCompleted,
      editable,
      labels: outlineLabels,
      onStateChange: setOutlineSnap,
      onRequestCategoryMenu: setCatPickerTarget,
    };
  }, [currentRowId, date, dateInfo.hero, categories, activeCategory, hideCompleted, editable, outlineLabels]);

  const saveCustomTitle = async () => {
    setEditingTitle(false);
    if (!editable || !currentRowId) return;
    const nextValue = customTitle.trim() || date;
    if (nextValue === (activeRecord?.title || "")) return;
    try {
      await api("/api/command", {
        action: "row.update",
        pageId: databaseId,
        rowId: currentRowId,
        cells: { [titleFieldId]: nextValue },
      });
      await onMutated();
    } catch (e) {
      notifyError(e);
    }
  };

  const createDay = async (mode: "blank" | "template" | "carry") => {
    if (!editable || busyAction) return;
    setBusyAction(mode);
    try {
      const created = await api<{ rowId: string; carriedFrom?: string | null }>("/api/daily-todos/day", {
        pageId: databaseId,
        date,
        mode,
        title: date,
        ...(mode === "carry" && latestPriorDay && latestPriorDay.date < date ? { fromRowId: latestPriorDay.rowId } : {}),
      });
      await onMutated();
      setActiveRowId(created.rowId);
      await loadRowDoc(created.rowId);
      if (mode === "carry" && created.carriedFrom) {
        notify(
          t("Offene Aufgaben vom {0} übernommen.", "Carried over open TODOs from {0}.").replace("{0}", created.carriedFrom),
        );
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyAction(null);
    }
  };

  const handleQuickAdd = async () => {
    const raw = quickText.trim();
    if (!raw || !editable || busyAction) return;

    // 1. If zoomed into a parent task inside a live editor, insert directly as a child subtask (0ms!).
    if (outlineSnap?.zoomPos !== null && outlineSnap?.zoomPos !== undefined && editorViewRef.current) {
      const ok = addSubtaskAt(editorViewRef.current, outlineSnap.zoomPos, raw, false);
      if (ok) {
        dirtyRef.current = true;
        setQuickText("");
        quickInputRef.current?.focus();
        return;
      }
    }

    // Parse optional leading `#工作 ` / `#生活 ` tag from quick-add input.
    const parsed = parseCategoryTagPrefix(raw, categories);
    const cleanText = parsed.cleanText;
    const targetCategory =
      parsed.categoryId ??
      (activeCategory && activeCategory !== "__none__" ? activeCategory : quickCategory);

    // 2. If the day record is already open in the live editor, insert directly into the category group (0ms + Undo!).
    if (currentRowId && editorViewRef.current) {
      const ok = insertTopLevelTask(editorViewRef.current, cleanText, targetCategory, categoryOrder, false);
      if (ok) {
        dirtyRef.current = true;
        setQuickText("");
        if (parsed.categoryId && activeCategory && activeCategory !== parsed.categoryId) {
          setActiveCategory(parsed.categoryId);
        }
        quickInputRef.current?.focus();
        return;
      }
    }

    // 3. Fallback (day does not exist yet): create row & append on server.
    setBusyAction("add");
    try {
      const res = await api<{ rowId: string; summary: { total: number; done: number } }>("/api/daily-todos/quick-add", {
        pageId: databaseId,
        ...(currentRowId ? { rowId: currentRowId } : { date }),
        text: cleanText,
        ...(targetCategory ? { category: targetCategory } : {}),
      });
      setQuickText("");
      setLiveCounts({ total: res.summary.total, done: res.summary.done });
      await onMutated();
      setActiveRowId(res.rowId);
      await loadRowDoc(res.rowId, true);
      quickInputRef.current?.focus();
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyAction(null);
    }
  };

  const handleCarryOverIntoExisting = async () => {
    if (!editable || !currentRowId || busyAction) return;
    setBusyAction("carry");
    try {
      const res = await api<{ added: number; fromDate: string | null }>("/api/daily-todos/carry-over", {
        pageId: databaseId,
        rowId: currentRowId,
        date,
        ...(latestPriorDay && latestPriorDay.date < date ? { fromRowId: latestPriorDay.rowId } : {}),
      });
      if (!res.added) {
        notify(t("Alle offenen Aufgaben sind bereits in diesem Tag enthalten.", "All open TODOs are already in this day."));
      } else {
        notify(
          t("{0} offene Aufgaben vom {1} übernommen.", "Carried over {0} open TODOs from {1}.")
            .replace("{0}", String(res.added))
            .replace("{1}", res.fromDate || ""),
        );
        await loadRowDoc(currentRowId, true);
        await onMutated();
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyTemplate = async () => {
    if (!editable || !currentRowId || busyAction) return;
    setBusyAction("apply-template");
    try {
      await api("/api/daily-todos/apply-template", { pageId: databaseId, rowId: currentRowId });
      await loadRowDoc(currentRowId, true);
      await onMutated();
      notify(t("Tagesvorlage angewendet.", "Daily template applied."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveTemplate = async () => {
    if (!editable || !currentRowId || busyAction) return;
    setBusyAction("save-template");
    try {
      await api("/api/daily-todos/template", { pageId: databaseId, rowId: currentRowId });
      await onMutated();
      notify(t("Als tägliche Vorlage gespeichert (alle Häkchen zurückgesetzt).", "Saved as daily template (all checkboxes unchecked)."));
    } catch (e) {
      notifyError(e);
    } finally {
      setBusyAction(null);
    }
  };

  const persistCategories = async (next: DailyCategory[]) => {
    if (!editable || !next.length || savingCategories) return;
    setSavingCategories(true);
    try {
      const res = await api<{ ok: boolean; categories: DailyCategory[] }>("/api/daily-todos/categories", {
        pageId: databaseId,
        categories: next,
      });
      onCategoriesSaved(res.categories);
      if (activeCategory && activeCategory !== "__none__" && !res.categories.some((c) => c.id === activeCategory)) {
        setActiveCategory(null);
      }
      if (quickCategory && !res.categories.some((c) => c.id === quickCategory)) {
        setQuickCategory(null);
      }
    } catch (e) {
      notifyError(e);
    } finally {
      setSavingCategories(false);
    }
  };

  const handleAddCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    const id = makeCategoryId(trimmed, new Set(draftCategories.map((c) => c.id)));
    const next = [...draftCategories, { id, name: trimmed, color: newCatColor }];
    setDraftCategories(next);
    setNewCatName("");
    await persistCategories(next);
  };

  const handleDeleteCategory = async (catId: string) => {
    if (draftCategories.length <= 1) return;
    const next = draftCategories.filter((c) => c.id !== catId);
    setDraftCategories(next);
    await persistCategories(next);
  };

  const handleUpdateCategory = async (catId: string, patch: Partial<Pick<DailyCategory, "name" | "color">>) => {
    const next = draftCategories.map((c) => (c.id === catId ? { ...c, ...patch } : c));
    setDraftCategories(next);
    if (next.every((c) => c.name.trim().length > 0)) {
      await persistCategories(next);
    }
  };

  const isZoomed = outlineSnap?.zoomPos !== null && outlineSnap?.zoomPos !== undefined;
  const effectiveCounts = useMemo(() => {
    if (isZoomed && outlineSnap?.zoomCounts) return outlineSnap.zoomCounts;
    if (activeCategory !== null && outlineSnap) {
      const key = activeCategory === "__none__" ? "" : activeCategory;
      return outlineSnap.categoryCounts[key] ?? { total: 0, done: 0 };
    }
    return outlineSnap?.totalCounts ?? liveCounts;
  }, [isZoomed, outlineSnap, activeCategory, liveCounts]);

  const activeCategoryObj = useMemo(
    () => (activeCategory && activeCategory !== "__none__" ? categories.find((c) => c.id === activeCategory) ?? null : null),
    [activeCategory, categories],
  );
  const quickCategoryObj = useMemo(
    () => (quickCategory ? categories.find((c) => c.id === quickCategory) ?? null : null),
    [quickCategory, categories],
  );

  const ringAccent = activeCategoryObj ? categoryColorVars(activeCategoryObj.color).fg : undefined;
  const allDone = effectiveCounts.total > 0 && effectiveCounts.done === effectiveCounts.total;
  const uncategorizedCount = outlineSnap?.categoryCounts[""]?.total ?? 0;
  const showUncategorizedPill = !!outlineSnap?.hasAnyCategorized && uncategorizedCount > 0;
  const isFilteredEmpty =
    !isZoomed && currentRowId && !loadingDoc && docData && activeCategory !== null && effectiveCounts.total === 0;

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`daily-drawer-backdrop mode-${peekMode}`}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <aside
        className={`daily-drawer-panel mode-${peekMode}`}
        role="dialog"
        aria-modal="true"
        aria-label={`${dateInfo.full} ${dateInfo.weekday}`}
      >
        {/* Minimalist single-row chrome */}
        <div className="daily-drawer-topbar">
          <div className="daily-drawer-nav">
            <button
              type="button"
              className="icon-button"
              aria-label={t("Vorheriger Tag", "Previous day")}
              title={`${t("Vorheriger Tag", "Previous day")} (⌘[)`}
              onClick={() => onSelectDate(shiftDate(date, -1))}
            >
              <CaretLeft size={15} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={t("Nächster Tag", "Next day")}
              title={`${t("Nächster Tag", "Next day")} (⌘])`}
              onClick={() => onSelectDate(shiftDate(date, 1))}
            >
              <CaretRight size={15} />
            </button>
            {!isToday && (
              <button
                type="button"
                className="daily-pill-btn"
                onClick={() => onSelectDate(today)}
              >
                {t("Heute", "Today")}
              </button>
            )}
            {currentRowId && status !== "saved" && (
              <span className="daily-drawer-save-status" role="status">
                {statusLabel(status)}
              </span>
            )}
          </div>

          <div className="daily-drawer-controls">
            {currentRowId && outlineSnap?.hasCollapsible && (
              <button
                type="button"
                className={`daily-filter-btn${outlineSnap.allCollapsed ? " is-active" : ""}`}
                aria-pressed={outlineSnap.allCollapsed}
                title={
                  outlineSnap.allCollapsed
                    ? t("Alle Zweige ausklappen", "Expand all branches")
                    : t("Alle Zweige einklappen", "Collapse all branches")
                }
                onClick={() => {
                  if (!editorViewRef.current) return;
                  if (outlineSnap.allCollapsed) expandAllTasks(editorViewRef.current);
                  else collapseAllTasks(editorViewRef.current);
                }}
              >
                {outlineSnap.allCollapsed ? (
                  <ArrowsOutLineVertical size={14} aria-hidden />
                ) : (
                  <ArrowsInLineVertical size={14} aria-hidden />
                )}
                <span>
                  {outlineSnap.allCollapsed
                    ? t("Alle ausklappen", "Expand all")
                    : t("Alle einklappen", "Collapse all")}
                </span>
              </button>
            )}

            {currentRowId && effectiveCounts.done > 0 && (
              <button
                type="button"
                className={`daily-filter-btn${hideCompleted ? " is-active" : ""}`}
                aria-pressed={hideCompleted}
                onClick={() => setHideCompleted((v) => !v)}
              >
                {hideCompleted ? <EyeSlash size={14} aria-hidden /> : <CheckCircle size={14} aria-hidden />}
                <span>
                  {hideCompleted
                    ? `${t("Ausgeblendet", "Hidden")} ${effectiveCounts.done}`
                    : t("Erledigte ausblenden", "Hide completed")}
                </span>
              </button>
            )}

            {currentRowId && (outlineSnap?.hasCollapsible || effectiveCounts.done > 0) && (
              <span className="daily-topbar-sep" aria-hidden />
            )}

            <button
              type="button"
              className="icon-button"
              aria-label={peekMode === "side" ? t("Zentriert öffnen", "Switch to center view") : t("Als Seitenleiste öffnen", "Switch to side peek")}
              title={peekMode === "side" ? t("Zentriert öffnen", "Switch to center view") : t("Als Seitenleiste öffnen", "Switch to side peek")}
              onClick={onTogglePeekMode}
            >
              {peekMode === "side" ? <CornersOut size={15} /> : <SidebarSimple size={15} />}
            </button>

            {currentRowId && (
              <Dropdown.Root modal={false}>
                <Dropdown.Trigger
                  className="icon-button"
                  aria-label={t("Weitere Optionen", "More options")}
                >
                  <DotsThree size={17} weight="bold" />
                </Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content className="dropdown" align="end" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                    {outlineSnap?.hasCollapsible && (
                      <Dropdown.Item
                        className="dropdown-item"
                        onSelect={() => {
                          if (!editorViewRef.current) return;
                          if (outlineSnap.allCollapsed) expandAllTasks(editorViewRef.current);
                          else collapseAllTasks(editorViewRef.current);
                        }}
                      >
                        {outlineSnap.allCollapsed ? <ArrowsOutLineVertical size={14} /> : <ArrowsInLineVertical size={14} />}
                        {outlineSnap.allCollapsed
                          ? t("Alle Zweige ausklappen", "Expand all branches")
                          : t("Alle Zweige einklappen", "Collapse all branches")}
                      </Dropdown.Item>
                    )}
                    {editable && (
                      <Dropdown.CheckboxItem
                        className="dropdown-item"
                        checked={showToolbar}
                        onCheckedChange={(v) => setShowToolbar(v === true)}
                      >
                        <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                        <TextAa size={14} />
                        {t("Formatierungsleiste anzeigen", "Show formatting toolbar")}
                      </Dropdown.CheckboxItem>
                    )}
                    {editable && (
                      <Dropdown.Item className="dropdown-item" onSelect={() => setManagingCategories(true)}>
                        <SlidersHorizontal size={14} />
                        {t("Kategorien verwalten", "Manage categories")}
                      </Dropdown.Item>
                    )}
                    {canCarryPrior && (
                      <Dropdown.Item className="dropdown-item" onSelect={() => void handleCarryOverIntoExisting()}>
                        <ArrowCounterClockwise size={14} />
                        {t("Offene Aufgaben übernehmen", "Carry over open TODOs")}
                      </Dropdown.Item>
                    )}
                    {editable && hasTemplate && (
                      <Dropdown.Item className="dropdown-item" onSelect={() => void handleApplyTemplate()}>
                        <Sparkle size={14} />
                        {t("Tagesvorlage einfügen", "Insert daily template")}
                      </Dropdown.Item>
                    )}
                    {editable && liveCounts.total > 0 && (
                      <Dropdown.Item className="dropdown-item" onSelect={() => void handleSaveTemplate()}>
                        <BookmarkSimple size={14} />
                        {t("Als Tagesvorlage speichern", "Save as daily template")}
                      </Dropdown.Item>
                    )}
                    {editable && (
                      <Dropdown.Item className="dropdown-item" onSelect={() => setEditingTitle(true)}>
                        <CalendarBlank size={14} />
                        {t("Tagestitel bearbeiten", "Add day subtitle")}
                      </Dropdown.Item>
                    )}
                    <Dropdown.Separator className="dropdown-separator" />
                    <Dropdown.Item
                      className="dropdown-item"
                      onSelect={() => {
                        handleClose();
                        onOpenFullPage(currentRowId);
                      }}
                    >
                      <ArrowSquareOut size={14} />
                      {t("Als ganze Seite öffnen", "Open as full page")}
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
            )}

            <button
              type="button"
              className="icon-button"
              aria-label={t("Schließen", "Close")}
              title={t("Schließen", "Close")}
              onClick={handleClose}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Compact, calm editorial date header + category pills or zoom breadcrumbs */}
        <header className="daily-drawer-header">
          <div className="daily-drawer-head-row">
            <div className="daily-drawer-date-group">
              <div className="daily-drawer-hero-line">
                <h2 className="daily-drawer-hero-date">{dateInfo.hero}</h2>
                <span className="daily-drawer-weekday">{dateInfo.weekday}</span>
                {isToday && <span className="daily-today-chip">{t("Heute", "Today")}</span>}
              </div>

              {currentRowId && (editingTitle || customTitle) && (
                editingTitle ? (
                  <input
                    type="text"
                    autoFocus
                    className="daily-drawer-subtitle-input"
                    value={customTitle}
                    placeholder={t("Optionaler Untertitel für diesen Tag …", "Optional subtitle for this day …")}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    onBlur={() => void saveCustomTitle()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setEditingTitle(false);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="daily-drawer-subtitle-btn"
                    onClick={() => editable && setEditingTitle(true)}
                  >
                    {customTitle}
                  </button>
                )
              )}
            </div>

            {effectiveCounts.total > 0 && (
              <HeaderProgressRing done={effectiveCounts.done} total={effectiveCounts.total} accentColor={ringAccent} />
            )}
          </div>

          {/* Workflowy-style Zoom Breadcrumbs when focused into a nested task */}
          {isZoomed && outlineSnap && (
            <nav className="daily-zoom-bar" aria-label={t("Aufgabenpfad", "Task focus path")}>
              <button
                type="button"
                className="daily-zoom-back"
                title={`${t("Ebene zurück", "Back one level")} (Esc)`}
                onClick={() => editorViewRef.current && zoomOutOneLevel(editorViewRef.current)}
              >
                <ArrowLeft size={13} aria-hidden />
              </button>
              <div className="daily-zoom-crumbs">
                {outlineSnap.breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === outlineSnap.breadcrumbs.length - 1;
                  return (
                    <span key={`${crumb.pos ?? "root"}-${idx}`} className="daily-zoom-crumb-wrap">
                      {idx > 0 && <CaretRight size={11} className="daily-zoom-sep" aria-hidden />}
                      {isLast ? (
                        <span className="daily-zoom-crumb is-current">{crumb.label}</span>
                      ) : (
                        <button
                          type="button"
                          className="daily-zoom-crumb"
                          onClick={() => editorViewRef.current && setZoomPos(editorViewRef.current, crumb.pos)}
                        >
                          {crumb.label}
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            </nav>
          )}

          {/* Category Filter Strip (hidden while zoomed into a specific branch) */}
          {!isZoomed && (
            <div className="daily-cat-strip" role="tablist" aria-label={t("Kategorien filtern", "Filter categories")}>
              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === null}
                className={`daily-cat-pill is-all${activeCategory === null ? " is-active" : ""}`}
                onClick={() => setActiveCategory(null)}
              >
                <span>{t("Alle", "All")}</span>
                {(outlineSnap?.totalCounts.total ?? liveCounts.total) > 0 && (
                  <small>{outlineSnap?.totalCounts.total ?? liveCounts.total}</small>
                )}
              </button>

              {categories.map((cat) => {
                const vars = categoryColorVars(cat.color);
                const count = outlineSnap?.categoryCounts[cat.id]?.total ?? activeRecord?.byCategory?.[cat.id]?.total ?? 0;
                const isActive = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`daily-cat-pill${isActive ? " is-active" : ""}${count === 0 ? " is-empty" : ""}`}
                    style={{ "--cat-fg": vars.fg, "--cat-bg": vars.bg } as React.CSSProperties}
                    onClick={() => setActiveCategory(isActive ? null : cat.id)}
                  >
                    <span className="daily-cat-dot" aria-hidden />
                    <span>{cat.name}</span>
                    {count > 0 && <small>{count}</small>}
                  </button>
                );
              })}

              {showUncategorizedPill && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === "__none__"}
                  className={`daily-cat-pill${activeCategory === "__none__" ? " is-active" : ""}`}
                  onClick={() => setActiveCategory(activeCategory === "__none__" ? null : "__none__")}
                >
                  <span>{t("Sonstiges", "Other")}</span>
                  <small>{uncategorizedCount}</small>
                </button>
              )}

              {editable && (
                <button
                  type="button"
                  className={`daily-cat-manage-btn${managingCategories ? " is-active" : ""}`}
                  title={t("Kategorien verwalten", "Manage categories")}
                  aria-label={t("Kategorien verwalten", "Manage categories")}
                  onClick={() => setManagingCategories((v) => !v)}
                >
                  <SlidersHorizontal size={12} aria-hidden />
                </button>
              )}
            </div>
          )}

          {/* Inline Category Manager panel */}
          {managingCategories && editable && (
            <div className="daily-cat-manager" role="region" aria-label={t("Kategorien verwalten", "Manage categories")}>
              <div className="daily-cat-manager-head">
                <strong>{t("Kategorien verwalten", "Manage categories")}</strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("Schließen", "Close")}
                  onClick={() => setManagingCategories(false)}
                >
                  <X size={13} />
                </button>
              </div>
              <div className="daily-cat-manager-list">
                {draftCategories.map((cat) => {
                  const vars = categoryColorVars(cat.color);
                  return (
                    <div key={cat.id} className="daily-cat-manager-row">
                      <div className="daily-cat-color-swatches" role="radiogroup" aria-label={cat.name}>
                        {DAILY_CATEGORY_COLORS.map((col) => {
                          const cv = categoryColorVars(col);
                          return (
                            <button
                              key={col}
                              type="button"
                              className={`daily-cat-swatch${cat.color === col ? " is-selected" : ""}`}
                              style={{ background: cv.fg }}
                              aria-label={col}
                              aria-checked={cat.color === col}
                              role="radio"
                              onClick={() => void handleUpdateCategory(cat.id, { color: col })}
                            />
                          );
                        })}
                      </div>
                      <input
                        type="text"
                        className="daily-cat-name-input"
                        value={cat.name}
                        maxLength={32}
                        style={{ "--cat-fg": vars.fg } as React.CSSProperties}
                        onChange={(e) => {
                          const v = e.target.value;
                          setDraftCategories((prev) => prev.map((c) => (c.id === cat.id ? { ...c, name: v } : c)));
                        }}
                        onBlur={() => void handleUpdateCategory(cat.id, { name: cat.name.trim() || cat.id })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                        }}
                      />
                      <button
                        type="button"
                        className="icon-button"
                        disabled={draftCategories.length <= 1 || savingCategories}
                        title={t("Kategorie entfernen", "Remove category")}
                        aria-label={t("Kategorie entfernen", "Remove category")}
                        onClick={() => void handleDeleteCategory(cat.id)}
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
              <form
                className="daily-cat-manager-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAddCategory();
                }}
              >
                <div className="daily-cat-color-swatches">
                  {DAILY_CATEGORY_COLORS.map((col) => {
                    const cv = categoryColorVars(col);
                    return (
                      <button
                        key={col}
                        type="button"
                        className={`daily-cat-swatch${newCatColor === col ? " is-selected" : ""}`}
                        style={{ background: cv.fg }}
                        aria-label={col}
                        onClick={() => setNewCatColor(col)}
                      />
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={newCatName}
                  maxLength={32}
                  placeholder={t("Neue Kategorie …", "New category …")}
                  onChange={(e) => setNewCatName(e.target.value)}
                />
                <button
                  type="submit"
                  className="button primary compact"
                  disabled={!newCatName.trim() || savingCategories}
                >
                  <Plus size={13} />
                  {t("Hinzufügen", "Add")}
                </button>
              </form>
            </div>
          )}

          {records.length > 1 && (
            <div className="daily-drawer-tabs" role="tablist" aria-label={t("Einträge dieses Tages", "Records on this day")}>
              {records.map((rec, idx) => (
                <button
                  key={rec.id}
                  type="button"
                  role="tab"
                  aria-selected={rec.id === currentRowId}
                  className={`daily-drawer-tab${rec.id === currentRowId ? " is-active" : ""}`}
                  onClick={() => setActiveRowId(rec.id)}
                >
                  <span>{rec.title || `${t("Eintrag", "Entry")} ${idx + 1}`}</span>
                  {rec.total > 0 && <small>{rec.done}/{rec.total}</small>}
                </button>
              ))}
            </div>
          )}
        </header>

        {/* Scrollable Things-3 × Linear × Workflowy Outliner Canvas */}
        <div className="daily-drawer-body">
          {editable && (
            <form
              className="daily-quick-add"
              onSubmit={(e) => {
                e.preventDefault();
                void handleQuickAdd();
              }}
            >
              {!isZoomed ? (
                <Dropdown.Root modal={false}>
                  <Dropdown.Trigger
                    className={`daily-quick-cat-btn${quickCategoryObj ? " has-cat" : ""}`}
                    style={
                      quickCategoryObj
                        ? ({
                            "--cat-fg": categoryColorVars(quickCategoryObj.color).fg,
                            "--cat-bg": categoryColorVars(quickCategoryObj.color).bg,
                          } as React.CSSProperties)
                        : undefined
                    }
                    title={t("Kategorie für neue Aufgabe wählen", "Choose category for new TODO")}
                  >
                    {quickCategoryObj ? (
                      <>
                        <span className="daily-cat-dot" aria-hidden />
                        <span>{quickCategoryObj.name}</span>
                      </>
                    ) : (
                      <Plus size={15} className="daily-quick-add-icon" aria-hidden />
                    )}
                  </Dropdown.Trigger>
                  <Dropdown.Portal>
                    <Dropdown.Content className="dropdown" align="start" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                      <Dropdown.Item className="dropdown-item" onSelect={() => setQuickCategory(null)}>
                        <span className="daily-cat-dot is-muted" aria-hidden />
                        {t("Ohne Kategorie", "No category")}
                        {!quickCategory && <Check size={13} className="daily-menu-check" />}
                      </Dropdown.Item>
                      <Dropdown.Separator className="dropdown-separator" />
                      {categories.map((cat) => {
                        const vars = categoryColorVars(cat.color);
                        return (
                          <Dropdown.Item key={cat.id} className="dropdown-item" onSelect={() => setQuickCategory(cat.id)}>
                            <span className="daily-cat-dot" style={{ background: vars.fg }} aria-hidden />
                            {cat.name}
                            {quickCategory === cat.id && <Check size={13} className="daily-menu-check" />}
                          </Dropdown.Item>
                        );
                      })}
                    </Dropdown.Content>
                  </Dropdown.Portal>
                </Dropdown.Root>
              ) : (
                <Plus size={15} className="daily-quick-add-icon" aria-hidden />
              )}

              <input
                ref={quickInputRef}
                type="text"
                value={quickText}
                disabled={busyAction === "add"}
                placeholder={
                  isZoomed && outlineSnap?.zoomTitle
                    ? t("Unteraufgabe zu „{0}“ hinzufügen …", "Add subtask to “{0}” …").replace("{0}", outlineSnap.zoomTitle)
                    : quickCategoryObj
                      ? t("Aufgabe zu „{0}“ hinzufügen …", "Add TODO to “{0}” …").replace("{0}", quickCategoryObj.name)
                      : t("Aufgabe hinzufügen (z. B. #Arbeit …) und Enter drücken …", "Add a TODO (e.g. #Work …) and press Enter …")
                }
                aria-label={t("Neue Aufgabe für diesen Tag", "New TODO for this day")}
                onChange={(e) => setQuickText(e.target.value)}
              />
              {quickText.trim() && (
                <button type="submit" className="daily-quick-add-submit" disabled={busyAction === "add"}>
                  <Check size={13} weight="bold" />
                </button>
              )}
            </form>
          )}

          {currentRowId ? (
            loadingDoc || !docData ? (
              <div className="daily-drawer-loading">
                <RecordSkeleton properties={false} />
              </div>
            ) : (
              <>
                {hideCompleted && allDone && (
                  <div className="daily-all-done-banner">
                    <CheckCircle size={22} weight="fill" aria-hidden />
                    <div>
                      <strong>{t("Alles für heute erledigt", "Everything done for this day")}</strong>
                      <p className="muted">
                        {t("{0} abgeschlossene Aufgaben sind ausgeblendet.", "{0} completed items are hidden.").replace("{0}", String(effectiveCounts.done))}
                      </p>
                    </div>
                  </div>
                )}

                {isFilteredEmpty && (
                  <div className="daily-cat-empty-hint">
                    <p className="muted">
                      {activeCategoryObj
                        ? t("Noch keine Aufgaben in „{0}“ an diesem Tag.", "No TODOs in “{0}” on this day yet.").replace("{0}", activeCategoryObj.name)
                        : t("Keine unklassifizierten Aufgaben an diesem Tag.", "No uncategorized TODOs on this day.")}
                    </p>
                  </div>
                )}

                <div
                  className={`daily-drawer-editor${showToolbar ? " with-toolbar" : ""}${hideCompleted ? " is-hide-completed" : ""}${isZoomed ? " is-zoomed" : ""}`}
                >
                  <ViewBoundary key={`${currentRowId}-${docData.generation}`}>
                    <DocumentEditor
                      key={`${currentRowId}-${docData.generation}`}
                      pageId={databaseId}
                      rowId={currentRowId}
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
                      dailyOutline={dailyOutlineConfig}
                      onEditorView={handleEditorView}
                    />
                  </ViewBoundary>
                </div>

                {hideCompleted && effectiveCounts.done > 0 && (
                  <button
                    type="button"
                    className="daily-hidden-footer"
                    onClick={() => setHideCompleted(false)}
                  >
                    <Eye size={14} aria-hidden />
                    <span>
                      {t("{0} erledigte Aufgaben ausgeblendet · Anzeigen", "{0} completed items hidden · Show all").replace("{0}", String(effectiveCounts.done))}
                    </span>
                  </button>
                )}
              </>
            )
          ) : (
            <div className="daily-drawer-empty">
              <span className="daily-drawer-empty-icon" aria-hidden>
                <CalendarBlank size={26} />
              </span>
              <h3>{t("Noch keine Aufgaben für diesen Tag", "No TODOs for this day yet")}</h3>
              <p className="muted">
                {t(
                  "Schreibe oben direkt los, übernimm offene Aufgaben vom letzten Tag oder starte mit deiner Tagesvorlage.",
                  "Start typing above, carry over open tasks from your last active day, or start from your daily template.",
                )}
              </p>
              {editable && (
                <div className="daily-drawer-starters">
                  {canCarryPrior && (
                    <button
                      type="button"
                      className="daily-starter-card is-primary"
                      disabled={!!busyAction}
                      onClick={() => void createDay("carry")}
                    >
                      <ArrowCounterClockwise size={17} aria-hidden />
                      <span>
                        <strong>{t("Offene Aufgaben weiterführen", "Carry over open TODOs")}</strong>
                        <small>
                          {latestPriorDay!.date} · {latestPriorDay!.openCount} {t("offen", "open")}
                        </small>
                      </span>
                    </button>
                  )}
                  {hasTemplate && (
                    <button
                      type="button"
                      className="daily-starter-card"
                      disabled={!!busyAction}
                      onClick={() => void createDay("template")}
                    >
                      <Sparkle size={17} aria-hidden />
                      <span>
                        <strong>{t("Mit Tagesvorlage starten", "Start from daily template")}</strong>
                        <small>{templateName || t("Gespeicherte Standardliste", "Saved default checklist")}</small>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="daily-starter-card"
                    disabled={!!busyAction}
                    onClick={() => void createDay("blank")}
                  >
                    <Plus size={17} aria-hidden />
                    <span>
                      <strong>{t("Leere Checkliste erstellen", "Start blank checklist")}</strong>
                      <small>{t("Frei planen und abhaken", "Plan and check off freely")}</small>
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </aside>

      {/* Floating Task Category Picker Popover */}
      {catPickerTarget && editable && (
        <div
          className="daily-cat-popover"
          role="menu"
          aria-label={t("Kategorie wählen", "Set category")}
          style={{
            top: Math.min(catPickerTarget.anchor.bottom + 6, window.innerHeight - 230),
            left: Math.max(12, Math.min(catPickerTarget.anchor.right - 168, window.innerWidth - 184)),
          }}
        >
          {categories.map((cat) => {
            const vars = categoryColorVars(cat.color);
            const active = catPickerTarget.currentCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="menuitem"
                className={`daily-cat-popover-item${active ? " is-active" : ""}`}
                onClick={() => {
                  if (editorViewRef.current) {
                    setTaskCategoryAndGroup(editorViewRef.current, catPickerTarget.pos, cat.id, categoryOrder);
                    dirtyRef.current = true;
                  }
                  setCatPickerTarget(null);
                }}
              >
                <span className="daily-cat-dot" style={{ background: vars.fg }} aria-hidden />
                <span className="daily-cat-popover-name">{cat.name}</span>
                {active && <Check size={13} aria-hidden />}
              </button>
            );
          })}
          <div className="daily-cat-popover-sep" />
          <button
            type="button"
            role="menuitem"
            className={`daily-cat-popover-item${!catPickerTarget.currentCategory ? " is-active" : ""}`}
            onClick={() => {
              if (editorViewRef.current) {
                setTaskCategoryAndGroup(editorViewRef.current, catPickerTarget.pos, null, categoryOrder);
                dirtyRef.current = true;
              }
              setCatPickerTarget(null);
            }}
          >
            <span className="daily-cat-dot is-muted" aria-hidden />
            <span className="daily-cat-popover-name">{t("Ohne Kategorie", "No category")}</span>
            {!catPickerTarget.currentCategory && <Check size={13} aria-hidden />}
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}
