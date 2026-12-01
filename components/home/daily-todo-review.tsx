"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  Circle,
  Copy,
  ListChecks,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { RecordSkeleton } from "../skeleton";
import { localeTag } from "@/lib/i18n";
import { categoryColorVars, type DailyCategory } from "@/lib/daily-categories";
import type { DailyReviewDay, DailyReviewItem, DailyReviewPayload } from "@/lib/daily-todos";

type RangePreset = "week" | "last7" | "month" | "last30" | "custom";

function shiftIsoDay(date: string, delta: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}

function shiftMonthStr(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function weekBoundsContaining(date: string): { from: string; to: string } {
  const d = new Date(`${date}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const mon = new Date(d.getTime() - dow * 86_400_000);
  const sun = new Date(mon.getTime() + 6 * 86_400_000);
  return { from: mon.toISOString().slice(0, 10), to: sun.toISOString().slice(0, 10) };
}

function enumerateDates(from: string, to: string): string[] {
  const res: string[] = [];
  let cursor = from;
  for (let i = 0; i < 62 && cursor <= to; i++) {
    res.push(cursor);
    cursor = shiftIsoDay(cursor, 1);
  }
  return res;
}

function formatDayHeading(date: string, today: string, tag: string) {
  const d = new Date(`${date}T12:00:00Z`);
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  const label = new Intl.DateTimeFormat(tag, {
    ...(sameYear ? {} : { year: "numeric" }),
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(d);
  const weekday = new Intl.DateTimeFormat(tag, { weekday: "long", timeZone: "UTC" }).format(d);
  return { label, weekday };
}

function formatRangeTitle(from: string, to: string, preset: RangePreset, tag: string): string {
  if (preset === "month" && from.slice(0, 7) === to.slice(0, 7)) {
    const [y, m] = from.split("-").map(Number);
    return new Intl.DateTimeFormat(tag, { year: "numeric", month: "long", timeZone: "UTC" }).format(
      new Date(Date.UTC(y, m - 1, 15)),
    );
  }
  const fmt = new Intl.DateTimeFormat(tag, { month: "short", day: "numeric", timeZone: "UTC" });
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const startLabel = sameYear
    ? fmt.format(new Date(`${from}T12:00:00Z`))
    : `${from.slice(0, 4)}/${fmt.format(new Date(`${from}T12:00:00Z`))}`;
  return `${startLabel} – ${fmt.format(new Date(`${to}T12:00:00Z`))}`;
}

function MiniRing({ pct }: { pct: number }) {
  const size = 32;
  const stroke = 2.6;
  const r = (size - stroke * 2) / 2;
  const c = 2 * Math.PI * r;
  const ratio = Math.max(0, Math.min(1, pct / 100));
  const half = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="daily-review-ring">
      <circle cx={half} cy={half} r={r} className="daily-ring-track" strokeWidth={stroke} fill="none" />
      {ratio > 0 && (
        <circle
          cx={half}
          cy={half}
          r={r}
          className="daily-ring-fill"
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.max(ratio, 0.08))}
          transform={`rotate(-90 ${half} ${half})`}
        />
      )}
    </svg>
  );
}

export function DailyTodoReviewModal({
  databaseId,
  today,
  initialMonth,
  initialPreset,
  initialCategory,
  categories,
  onOpenDate,
  onClose,
  notify,
}: {
  databaseId: string;
  today: string;
  initialMonth: string;
  initialPreset?: RangePreset;
  initialCategory: string | null;
  categories: DailyCategory[];
  onOpenDate: (date: string) => void;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const t = useT();
  const tag = localeTag(useLocale());

  // Smart default preset: if viewing a past month (or clicked monthly stat), show that month;
  // on days 1-3 of the current month, default to last 7 days so recent accomplishments show immediately.
  const defaultPreset: RangePreset = useMemo(() => {
    if (initialPreset) return initialPreset;
    if (initialMonth !== today.slice(0, 7)) return "month";
    const dayOfMonth = Number(today.slice(8, 10));
    return dayOfMonth <= 3 ? "last7" : "month";
  }, [initialPreset, initialMonth, today]);

  const [preset, setPreset] = useState<RangePreset>(defaultPreset);
  const [anchorMonth, setAnchorMonth] = useState(initialMonth);
  const [anchorWeekDate, setAnchorWeekDate] = useState(today);
  const [customFrom, setCustomFrom] = useState(() => shiftIsoDay(today, -13));
  const [customTo, setCustomTo] = useState(today);
  const [activeCategory, setActiveCategory] = useState<string | null>(initialCategory);
  const [showOpen, setShowOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [copied, setCopied] = useState(false);

  const range = useMemo(() => {
    if (preset === "week") return weekBoundsContaining(anchorWeekDate);
    if (preset === "last7") return { from: shiftIsoDay(today, -6), to: today };
    if (preset === "month") return monthBounds(anchorMonth);
    if (preset === "last30") return { from: shiftIsoDay(today, -29), to: today };
    const f = customFrom <= customTo ? customFrom : customTo;
    const to = customFrom <= customTo ? customTo : customFrom;
    return { from: f, to };
  }, [preset, anchorWeekDate, anchorMonth, today, customFrom, customTo]);

  const [data, setData] = useState<DailyReviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);

  const loadReview = useCallback(async (from: string, to: string) => {
    setLoading(true);
    setError("");
    try {
      const res = await api<DailyReviewPayload>(
        `/api/daily-todos/review?pageId=${encodeURIComponent(databaseId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      );
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [databaseId]);

  useEffect(() => {
    void loadReview(range.from, range.to);
  }, [range.from, range.to, loadReview]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const catMap = useMemo(() => {
    const m = new Map<string, DailyCategory>();
    for (const c of categories) m.set(c.id, c);
    return m;
  }, [categories]);

  const query = search.trim().toLowerCase();

  const matchesItem = useCallback(
    (item: DailyReviewItem) => {
      if (activeCategory !== null) {
        if (activeCategory === "__none__" ? item.category !== "" : item.category !== activeCategory) {
          return false;
        }
      }
      if (query) {
        const hay = `${item.path.join(" ")} ${item.text}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    },
    [activeCategory, query],
  );

  // Compute filtered days & live metrics for the chosen category + keyword.
  const filtered = useMemo(() => {
    if (!data) return null;
    const days: (DailyReviewDay & { visibleDone: DailyReviewItem[]; visibleOpen: DailyReviewItem[] })[] = [];
    let totalDone = 0;
    let totalTasks = 0;
    let activeDays = 0;
    let daysWithDone = 0;
    let rateSum = 0;
    let rateCount = 0;
    const byDateMap = new Map<string, { done: number; total: number }>();

    for (const d of data.days) {
      const visibleDone = d.completedItems.filter(matchesItem);
      const visibleOpen = d.openItems.filter(matchesItem);
      const dayDone = visibleDone.length;
      const dayTotal = visibleDone.length + visibleOpen.length;
      if (dayTotal === 0) continue;

      activeDays++;
      totalDone += dayDone;
      totalTasks += dayTotal;
      if (dayDone > 0) daysWithDone++;
      if (dayTotal > 0) {
        rateSum += dayDone / dayTotal;
        rateCount++;
      }
      byDateMap.set(d.date, { done: dayDone, total: dayTotal });

      if (dayDone > 0 || showOpen) {
        days.push({ ...d, visibleDone, visibleOpen });
      }
    }

    // Build category breakdown over the full range (unfiltered by activeCategory, filtered by query)
    const catTotals: Record<string, { done: number; total: number }> = {};
    let hasCategorized = false;
    for (const d of data.days) {
      for (const item of [...d.completedItems, ...d.openItems]) {
        if (query && !`${item.path.join(" ")} ${item.text}`.toLowerCase().includes(query)) continue;
        if (item.category) hasCategorized = true;
        const b = (catTotals[item.category] ??= { done: 0, total: 0 });
        b.total++;
        if (item.checked) b.done++;
      }
    }

    // Build daily sparkline bars (up to 35 days for crisp bars; cap at 62)
    const spanDates = enumerateDates(range.from, range.to);
    let maxDone = 1;
    const series = spanDates.map((iso) => {
      const stats = byDateMap.get(iso) ?? { done: 0, total: 0 };
      if (stats.done > maxDone) maxDone = stats.done;
      return { date: iso, done: stats.done, total: stats.total };
    });

    return {
      days,
      activeDays,
      daysWithDone,
      totalDone,
      totalTasks,
      avgDone: activeDays > 0 ? Math.round((totalDone / activeDays) * 10) / 10 : 0,
      avgRate: rateCount > 0 ? Math.round((rateSum / rateCount) * 100) : 0,
      catTotals,
      hasCategorized,
      series,
      maxDone,
    };
  }, [data, matchesItem, showOpen, query, range.from, range.to]);

  const handleCopyMarkdown = async () => {
    if (!filtered) return;
    const catLabel =
      activeCategory === null
        ? ""
        : activeCategory === "__none__"
          ? ` · ${t("Sonstiges", "Other")}`
          : ` · ${catMap.get(activeCategory)?.name || activeCategory}`;
    const lines: string[] = [
      `## ${t("Abschluss-Rückblick", "Completion review")} (${range.from} ~ ${range.to}${catLabel})`,
      `- ${t("Erledigt", "Completed")}: **${filtered.totalDone}** · ${t("Aktive Tage", "Active days")}: **${filtered.activeDays}** · ${t("Ø pro Tag", "Avg/day")}: **${filtered.avgDone}**`,
      "",
    ];

    for (const day of filtered.days) {
      const info = formatDayHeading(day.date, today, tag);
      lines.push(`### ${day.date} ${info.weekday} (${day.visibleDone.length}/${day.visibleDone.length + day.visibleOpen.length})`);
      for (const item of day.visibleDone) {
        const prefix = item.path.length ? `${item.path.join(" › ")} › ` : "";
        const cName = item.category ? catMap.get(item.category)?.name : "";
        const tagText = cName && activeCategory === null ? `[${cName}] ` : "";
        lines.push(`- [x] ${tagText}${prefix}${item.text}`);
      }
      if (showOpen && day.visibleOpen.length) {
        for (const item of day.visibleOpen) {
          const prefix = item.path.length ? `${item.path.join(" › ")} › ` : "";
          const cName = item.category ? catMap.get(item.category)?.name : "";
          const tagText = cName && activeCategory === null ? `[${cName}] ` : "";
          lines.push(`- [ ] ${tagText}${prefix}${item.text}`);
        }
      }
      lines.push("");
    }

    try {
      await navigator.clipboard.writeText(lines.join("\n").trim());
      setCopied(true);
      notify(t("Rückblick als Markdown kopiert.", "Review summary copied as Markdown."));
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify(t("Kopieren fehlgeschlagen.", "Could not copy to clipboard."));
    }
  };

  const scrollToDay = (date: string) => {
    const el = bodyRef.current?.querySelector(`[data-review-day="${date}"]`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const canStepRange = preset === "week" || preset === "month";
  const stepRange = (delta: number) => {
    if (preset === "month") setAnchorMonth((m) => shiftMonthStr(m, delta));
    else if (preset === "week") setAnchorWeekDate((d) => shiftIsoDay(d, delta * 7));
  };

  const rangeTitle = formatRangeTitle(range.from, range.to, preset, tag);

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="daily-drawer-backdrop mode-center"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="daily-review-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("Abschluss-Rückblick", "Completion review")}
      >
        {/* Top bar */}
        <header className="daily-review-head">
          <div className="daily-review-title-group">
            <span className="daily-review-icon" aria-hidden>
              <ListChecks size={18} />
            </span>
            <div>
              <h2>{t("Abschluss-Rückblick", "Completion review")}</h2>
              <p className="muted">{rangeTitle}</p>
            </div>
          </div>

          <div className="daily-review-head-actions">
            <button
              type="button"
              className="button compact"
              disabled={!filtered || filtered.days.length === 0}
              onClick={() => void handleCopyMarkdown()}
            >
              {copied ? <Check size={14} weight="bold" aria-hidden /> : <Copy size={14} aria-hidden />}
              <span>{copied ? t("Kopiert", "Copied") : t("Als Markdown kopieren", "Copy Markdown")}</span>
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={t("Schließen", "Close")}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        {/* Range selector + Category filter */}
        <div className="daily-review-controls">
          <div className="daily-review-range-row">
            <div className="daily-review-presets" role="tablist" aria-label={t("Zeitraum", "Date range")}>
              {(
                [
                  ["week", t("Diese Woche", "This week")],
                  ["last7", t("Letzte 7 Tage", "Last 7 days")],
                  ["month", t("Monat", "Month")],
                  ["last30", t("Letzte 30 Tage", "Last 30 days")],
                  ["custom", t("Benutzerdefiniert", "Custom")],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={preset === key}
                  className={`daily-review-preset${preset === key ? " is-active" : ""}`}
                  onClick={() => setPreset(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {canStepRange && (
              <div className="daily-cal-nav">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("Zurück", "Previous")}
                  onClick={() => stepRange(-1)}
                >
                  <CaretLeft size={14} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("Weiter", "Next")}
                  onClick={() => stepRange(1)}
                >
                  <CaretRight size={14} />
                </button>
              </div>
            )}

            {preset === "custom" && (
              <div className="daily-review-custom-dates">
                <input
                  type="date"
                  value={customFrom}
                  max={customTo}
                  aria-label={t("Von", "From")}
                  onChange={(e) => e.target.value && setCustomFrom(e.target.value)}
                />
                <span className="muted">–</span>
                <input
                  type="date"
                  value={customTo}
                  min={customFrom}
                  aria-label={t("Bis", "To")}
                  onChange={(e) => e.target.value && setCustomTo(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="daily-review-filter-row">
            <div className="daily-cat-strip daily-review-cats">
              <button
                type="button"
                className={`daily-cat-pill${activeCategory === null ? " is-active" : ""}`}
                onClick={() => setActiveCategory(null)}
              >
                <span>{t("Alle", "All")}</span>
              </button>
              {categories.map((cat) => {
                const vars = categoryColorVars(cat.color);
                const doneCount = filtered?.catTotals[cat.id]?.done ?? 0;
                const isActive = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    className={`daily-cat-pill${isActive ? " is-active" : ""}`}
                    style={{ "--cat-fg": vars.fg, "--cat-bg": vars.bg } as React.CSSProperties}
                    onClick={() => setActiveCategory(isActive ? null : cat.id)}
                  >
                    <span className="daily-cat-dot" aria-hidden />
                    <span>{cat.name}</span>
                    {doneCount > 0 && <small>{doneCount}</small>}
                  </button>
                );
              })}
              {filtered?.hasCategorized && (filtered.catTotals[""]?.total ?? 0) > 0 && (
                <button
                  type="button"
                  className={`daily-cat-pill${activeCategory === "__none__" ? " is-active" : ""}`}
                  onClick={() => setActiveCategory(activeCategory === "__none__" ? null : "__none__")}
                >
                  <span>{t("Sonstiges", "Other")}</span>
                  {(filtered.catTotals[""]?.done ?? 0) > 0 && <small>{filtered.catTotals[""].done}</small>}
                </button>
              )}
            </div>

            <div className="daily-review-search-wrap">
              <div className="daily-review-search">
                <MagnifyingGlass size={13} aria-hidden />
                <input
                  type="search"
                  value={search}
                  aria-label={t("Aufgaben durchsuchen …", "Filter keywords …")}
                  placeholder={t("Aufgaben durchsuchen …", "Filter keywords …")}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={`daily-filter-btn${showOpen ? " is-active" : ""}`}
                aria-pressed={showOpen}
                onClick={() => setShowOpen((v) => !v)}
              >
                {showOpen ? t("Offene sichtbar", "Showing open") : t("Auch offene zeigen", "Include open")}
              </button>
            </div>
          </div>
        </div>

        {/* Scrollable Review Body */}
        <div className="daily-review-body" ref={bodyRef}>
          {error ? (
            <div className="daily-cal-error" role="alert">
              <p>{error}</p>
            </div>
          ) : loading && !filtered ? (
            <div className="daily-drawer-loading">
              <RecordSkeleton properties={false} />
            </div>
          ) : filtered ? (
            <>
              {/* Calm 4-metric overview strip */}
              <div className="daily-review-metrics">
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Erledigte Aufgaben", "Completed tasks")}</span>
                  <div className="daily-review-kpi-val is-ok">
                    <strong>{filtered.totalDone}</strong>
                    <small>{t("Aufgaben", "items")}</small>
                  </div>
                </div>
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Ø pro aktivem Tag", "Avg per active day")}</span>
                  <div className="daily-review-kpi-val">
                    <strong>{filtered.avgDone}</strong>
                    <small>{t("/ Tag", "/ day")}</small>
                  </div>
                </div>
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Aktive Tage", "Active days")}</span>
                  <div className="daily-review-kpi-val">
                    <strong>{filtered.activeDays}</strong>
                    <small>
                      {t("{0} mit Abschluss", "{0} with completions").replace("{0}", String(filtered.daysWithDone))}
                    </small>
                  </div>
                </div>
                <div className="daily-review-kpi is-ring">
                  <div>
                    <span className="daily-review-kpi-label">{t("Tages-Abschlussquote", "Avg daily rate")}</span>
                    <div className="daily-review-kpi-val">
                      <strong>{filtered.avgRate}%</strong>
                    </div>
                  </div>
                  <MiniRing pct={filtered.avgRate} />
                </div>
              </div>

              {/* Minimal daily completion sparkline chart */}
              {filtered.series.length > 1 && filtered.series.length <= 45 && (
                <div className="daily-review-chart-card">
                  <div className="daily-review-chart-head">
                    <span>{t("Tägliche Abschlüsse", "Daily completions")}</span>
                    <span className="muted">
                      {t("Balken anklicken zum Springen", "Click any bar to jump to that day")}
                    </span>
                  </div>
                  <div className="daily-review-bars" role="list">
                    {filtered.series.map((pt) => {
                      const pct = pt.done > 0 ? Math.max(12, Math.round((pt.done / filtered.maxDone) * 100)) : 0;
                      const allDone = pt.total > 0 && pt.done === pt.total;
                      const dayNum = Number(pt.date.slice(8, 10));
                      const showLabel =
                        filtered.series.length <= 14 || dayNum === 1 || dayNum % 5 === 0 || pt.date === range.to;
                      return (
                        <button
                          key={pt.date}
                          type="button"
                          role="listitem"
                          className={`daily-review-bar-col${pt.done > 0 ? " has-done" : ""}${allDone ? " is-complete" : ""}`}
                          title={`${pt.date} · ${t("Erledigt", "Done")} ${pt.done}/${pt.total}`}
                          onClick={() => pt.total > 0 && scrollToDay(pt.date)}
                        >
                          <span className="daily-review-bar-track">
                            {pct > 0 ? (
                              <span className="daily-review-bar-fill" style={{ height: `${pct}%` }} />
                            ) : pt.total > 0 ? (
                              <span className="daily-review-bar-dot" />
                            ) : null}
                          </span>
                          <span className="daily-review-bar-day">{showLabel ? dayNum : ""}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Category distribution bar (only when categorized completions exist) */}
              {filtered.hasCategorized && activeCategory === null && filtered.totalDone > 0 && (
                <div className="daily-review-cat-breakdown">
                  <div className="daily-review-cat-bar">
                    {[...categories, { id: "", name: t("Sonstiges", "Other"), color: "gray" as const }].map((cat) => {
                      const done = filtered.catTotals[cat.id]?.done ?? 0;
                      if (!done) return null;
                      const vars = categoryColorVars(cat.color);
                      const pct = (done / filtered.totalDone) * 100;
                      return (
                        <span
                          key={cat.id || "__none__"}
                          className="daily-review-cat-seg"
                          style={{ width: `${pct}%`, background: vars.fg }}
                          title={`${cat.name}: ${done} (${Math.round(pct)}%)`}
                        />
                      );
                    })}
                  </div>
                  <div className="daily-review-cat-legend">
                    {[...categories, { id: "", name: t("Sonstiges", "Other"), color: "gray" as const }].map((cat) => {
                      const done = filtered.catTotals[cat.id]?.done ?? 0;
                      if (!done) return null;
                      const vars = categoryColorVars(cat.color);
                      return (
                        <span key={cat.id || "__none__"} className="daily-review-cat-legend-item">
                          <span className="daily-cat-dot" style={{ background: vars.fg }} aria-hidden />
                          <span>{cat.name}</span>
                          <strong>{done}</strong>
                          <small>{Math.round((done / filtered.totalDone) * 100)}%</small>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Reverse-chronological daily accomplishments log */}
              {filtered.days.length === 0 ? (
                <div className="daily-review-empty">
                  <CheckCircle size={28} aria-hidden />
                  <h3>{t("Keine erledigten Aufgaben in diesem Zeitraum", "No completed TODOs in this range")}</h3>
                  <p className="muted">
                    {t(
                      "Wähle einen anderen Zeitraum oder schalte „Auch offene zeigen“ ein.",
                      "Try another date range or toggle “Include open” to inspect remaining tasks.",
                    )}
                  </p>
                </div>
              ) : (
                <div className="daily-review-timeline">
                  {filtered.days.map((day) => {
                    const info = formatDayHeading(day.date, today, tag);
                    const dayTotal = day.visibleDone.length + day.visibleOpen.length;
                    const dayAllDone = dayTotal > 0 && day.visibleDone.length === dayTotal;
                    return (
                      <article key={day.date} data-review-day={day.date} className="daily-review-day">
                        <header className="daily-review-day-head">
                          <div className="daily-review-day-title">
                            <h3>{info.label}</h3>
                            <span className="muted">{info.weekday}</span>
                            <span className={`daily-review-day-badge${dayAllDone ? " is-done" : ""}`}>
                              {t("Erledigt {0}", "{0} done").replace("{0}", String(day.visibleDone.length))}
                              <small> / {dayTotal}</small>
                            </span>
                          </div>
                          <button
                            type="button"
                            className="daily-review-open-day"
                            onClick={() => {
                              onClose();
                              onOpenDate(day.date);
                            }}
                          >
                            <span>{t("Tag öffnen", "Open day")}</span>
                            <ArrowSquareOut size={13} aria-hidden />
                          </button>
                        </header>

                        {day.visibleDone.length > 0 && (
                          <ul className="daily-review-list">
                            {day.visibleDone.map((item, idx) => {
                              const cat = item.category ? catMap.get(item.category) : null;
                              const catVars = cat ? categoryColorVars(cat.color) : null;
                              return (
                                <li key={`${day.date}-d-${idx}`} className="daily-review-item is-done">
                                  <CheckCircle size={15} weight="fill" className="daily-review-item-check" aria-hidden />
                                  <div className="daily-review-item-content">
                                    {(item.path.length > 0 || (cat && activeCategory === null)) && (
                                      <div className="daily-review-item-meta">
                                        {cat && activeCategory === null && catVars && (
                                          <span
                                            className="daily-review-cat-chip"
                                            style={{ "--cat-fg": catVars.fg, "--cat-bg": catVars.bg } as React.CSSProperties}
                                          >
                                            <span className="daily-cat-dot" aria-hidden />
                                            {cat.name}
                                          </span>
                                        )}
                                        {item.path.length > 0 && (
                                          <span className="daily-review-item-path">{item.path.join(" › ")}</span>
                                        )}
                                      </div>
                                    )}
                                    <span className="daily-review-item-text">{item.text}</span>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        )}

                        {showOpen && day.visibleOpen.length > 0 && (
                          <div className="daily-review-open-section">
                            <div className="daily-review-open-label">
                              {t("Noch offen ({0})", "Still open ({0})").replace("{0}", String(day.visibleOpen.length))}
                            </div>
                            <ul className="daily-review-list">
                              {day.visibleOpen.map((item, idx) => (
                                <li key={`${day.date}-o-${idx}`} className="daily-review-item is-open">
                                  <Circle size={14} className="daily-review-item-open-icon" aria-hidden />
                                  <div className="daily-review-item-content">
                                    {item.path.length > 0 && (
                                      <div className="daily-review-item-meta">
                                        <span className="daily-review-item-path">{item.path.join(" › ")}</span>
                                      </div>
                                    )}
                                    <span className="daily-review-item-text">{item.text}</span>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
