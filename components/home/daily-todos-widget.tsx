"use client";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CalendarCheck,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  DotsThree,
  Fire,
  ImageSquare,
  ListChecks,
  Plus,
  Sparkle,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import { Select } from "../select";
import { safeCollisionPadding } from "../safe-area";
import { localeTag } from "@/lib/i18n";
import { categoryColorVars, resolveDailyCategories, type DailyCategory } from "@/lib/daily-categories";
import type { HomeState } from "@/lib/home-layout";
import type { HomeWidget, WidgetConfig } from "@/lib/home-layout-schema";
import type { DailyDayRecord, DailyMonthPayload, DailyRolloverResult } from "@/lib/daily-todos";
import { DailyTodoDrawer } from "./daily-todo-drawer";
import { DailyTodoReviewModal } from "./daily-todo-review";
import type { HomeEnv } from "./widgets";

type CellInfo = {
  date: string;
  inMonth: boolean;
  isWeekend: boolean;
  dayNum: number;
};

function utcDate(date: string) {
  return new Date(`${date}T12:00:00Z`);
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * Computes the effective working day given a local rollover hour (0..6).
 * E.g. with dayStartHour=4, at 01:30 AM on Dec 2 the working day is still Dec 1.
 */
function effectiveLocalDay(clock: number | null, fallbackToday: string, dayStartHour: number): string {
  if (!dayStartHour || clock === null) return fallbackToday;
  const shifted = new Date(clock - dayStartHour * 3_600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${shifted.getFullYear()}-${pad(shifted.getMonth() + 1)}-${pad(shifted.getDate())}`;
}

function buildMonthCells(month: string, weekStart: "monday" | "sunday", showWeekends: boolean): CellInfo[] {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const startDow = weekStart === "sunday" ? first.getUTCDay() : (first.getUTCDay() + 6) % 7;
  const cursor = new Date(Date.UTC(y, m - 1, 1 - startDow));
  const cells: CellInfo[] = [];

  for (let week = 0; week < 6; week++) {
    const row: CellInfo[] = [];
    for (let i = 0; i < 7; i++) {
      const iso = cursor.toISOString().slice(0, 10);
      const dow = cursor.getUTCDay();
      const isWeekend = dow === 0 || dow === 6;
      if (showWeekends || !isWeekend) {
        row.push({
          date: iso,
          inMonth: iso.startsWith(`${month}-`),
          isWeekend,
          dayNum: cursor.getUTCDate(),
        });
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    cells.push(...row);
    if (cursor.getTime() > last.getTime()) break;
  }
  return cells;
}

function weekdayHeaders(weekStart: "monday" | "sunday", showWeekends: boolean, tag: string): string[] {
  const base = weekStart === "sunday" ? Date.UTC(2023, 11, 31) : Date.UTC(2024, 0, 1);
  const fmt = new Intl.DateTimeFormat(tag, { weekday: "short", timeZone: "UTC" });
  const labels: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(base + i * 86_400_000);
    const dow = d.getUTCDay();
    if (!showWeekends && (dow === 0 || dow === 6)) continue;
    labels.push(fmt.format(d));
  }
  return labels;
}

function formatMonthTitle(month: string, tag: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Intl.DateTimeFormat(tag, {
    year: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, 15)));
}

function formatMonthDayShort(date: string, tag: string): string {
  return new Intl.DateTimeFormat(tag, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(utcDate(date));
}

function heatLevel(done: number, total: number): "none" | "open" | "1" | "2" | "3" | "4" | "done" {
  if (total <= 0) return "none";
  if (done === total) return "done";
  if (done === 0) return "open";
  if (done >= 18) return "4";
  if (done >= 10) return "3";
  if (done >= 4) return "2";
  return "1";
}

function CellRing({
  done,
  total,
  size = 22,
  accentColor,
}: {
  done: number;
  total: number;
  size?: number;
  accentColor?: string;
}) {
  const stroke = size >= 22 ? 2.2 : 2;
  const r = (size - stroke * 2) / 2;
  const c = 2 * Math.PI * r;
  const allDone = total > 0 && done === total;
  const rawRatio = total > 0 ? Math.min(1, done / total) : 0;
  // Keep a crisp minimum visible arc whenever at least 1 task is done
  const visualRatio = allDone ? 1 : done > 0 ? Math.max(rawRatio, 0.14) : 0;
  const half = size / 2;

  return (
    <svg
      className={`daily-cell-ring${allDone ? " is-done" : done > 0 ? " is-active" : " is-open"}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden
    >
      <circle cx={half} cy={half} r={r} className="daily-ring-track" strokeWidth={stroke} fill="none" />
      {visualRatio > 0 && (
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
          strokeDashoffset={c * (1 - visualRatio)}
          transform={`rotate(-90 ${half} ${half})`}
        />
      )}
      {allDone ? (
        <path
          d={`M ${half - 3.2} ${half + 0.2} L ${half - 0.8} ${half + 2.6} L ${half + 3.6} ${half - 2.2}`}
          className="daily-ring-check"
          fill="none"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : done === 0 && total > 0 ? (
        <circle cx={half} cy={half} r={2} className="daily-ring-dot" />
      ) : null}
    </svg>
  );
}

const DAY_START_HOURS = [0, 2, 4, 6] as const;

export function DailyTodosWidget({
  widget,
  config,
  env,
}: {
  widget: HomeWidget;
  config: WidgetConfig<"dailyTodos">;
  env: HomeEnv;
}) {
  const t = useT();
  const dayStartHour = config.dayStartHour ?? 0;
  const today = useMemo(
    () => effectiveLocalDay(env.clock, env.today, dayStartHour),
    [env.clock, env.today, dayStartHour],
  );
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [data, setData] = useState<DailyMonthPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [reviewState, setReviewState] = useState<{ open: boolean; preset?: "month" | "last7" }>({ open: false });
  const [calendarCategory, setCalendarCategory] = useState<string | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [bindChoice, setBindChoice] = useState("");

  const pageId = config.pageId;
  const weekStart = config.weekStart ?? "monday";
  const showWeekends = config.showWeekends !== false;
  const peekMode = config.peekMode ?? "side";
  const autoRollover = config.autoRollover !== false;

  const loadMonth = useCallback(async (targetPageId: string, targetMonth: string) => {
    setLoading(true);
    setError("");
    try {
      const payload = await api<DailyMonthPayload>(
        `/api/daily-todos/month?pageId=${encodeURIComponent(targetPageId)}&month=${encodeURIComponent(targetMonth)}&today=${encodeURIComponent(today)}`,
      );
      setData(payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [today]);

  useEffect(() => {
    if (!pageId) {
      setData(null);
      return;
    }
    void loadMonth(pageId, month);
  }, [pageId, month, loadMonth]);

  // Refresh live when another Home widget (e.g. Quick Memos "Send to today's TODO") modifies this database.
  useEffect(() => {
    if (!pageId || typeof window === "undefined") return;
    const onChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ pageId?: string }>).detail;
      if (!detail?.pageId || detail.pageId === pageId) {
        void loadMonth(pageId, month);
      }
    };
    window.addEventListener("flowplan:daily-todos-changed", onChanged);
    return () => window.removeEventListener("flowplan:daily-todos-changed", onChanged);
  }, [pageId, month, loadMonth]);

  // Server-side lazy rollover: runs at most once per (pageId, effectiveToday) when today has no entry yet.
  // Track mount lifetime & latest callbacks in refs so unrelated parent re-renders (e.g. clock ticks
  // or fresh `env` objects) never cancel the post-rollover calendar reload.
  const rolledKey = useRef("");
  const mountedRef = useRef(true);
  const notifyRef = useRef(env.notify);
  notifyRef.current = env.notify;
  const monthRef = useRef(month);
  monthRef.current = month;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const canRollToday =
    !!pageId &&
    autoRollover &&
    !!data?.database.editable &&
    !data.summary.todayRowId &&
    !!data.latestPriorDay;

  useEffect(() => {
    if (!canRollToday || !pageId) return;
    const key = `${pageId}:${today}`;
    if (rolledKey.current === key) return;
    rolledKey.current = key;

    void api<DailyRolloverResult>("/api/daily-todos/roll", { pageId, date: today })
      .then((res) => {
        if (!mountedRef.current) return;
        if (res.rolled) {
          notifyRef.current(
            t("{0} offene Aufgaben vom {1} automatisch übernommen.", "Auto-carried {0} open TODOs from {1}.")
              .replace("{0}", String(res.openCount))
              .replace("{1}", res.fromDate),
          );
          void loadMonth(pageId, monthRef.current);
        } else if (res.reason === "exists" && res.rowId) {
          // Another tab/device just created today's record concurrently; refresh to display it.
          void loadMonth(pageId, monthRef.current);
        }
      })
      .catch(() => {
        // Allow retry on next load if the network request failed transiently.
        if (rolledKey.current === key) rolledKey.current = "";
      });
  }, [canRollToday, pageId, today, loadMonth, t]);

  const recordsByDate = useMemo(() => {
    const map = new Map<string, DailyDayRecord[]>();
    for (const entry of data?.entries ?? []) {
      const list = map.get(entry.date);
      if (list) list.push(entry);
      else map.set(entry.date, [entry]);
    }
    return map;
  }, [data?.entries]);

  const tag = localeTag(env.locale);
  const cells = useMemo(() => buildMonthCells(month, weekStart, showWeekends), [month, weekStart, showWeekends]);
  const weekdays = useMemo(() => weekdayHeaders(weekStart, showWeekends, tag), [weekStart, showWeekends, tag]);
  const databases = useMemo(() => env.pages.filter((p) => p.kind === "database" && !p.deleted_at), [env.pages]);
  const rowCount = Math.max(4, Math.ceil(cells.length / (showWeekends ? 7 : 5)));

  const openDate = (date: string) => {
    if (env.editing) return;
    setSelectedDate(date);
    const targetMonth = date.slice(0, 7);
    if (targetMonth !== month) setMonth(targetMonth);
  };

  const handleQuickSetup = async () => {
    if (setupBusy) return;
    setSetupBusy(true);
    try {
      const res = await api<{ databaseId: string; home?: HomeState | null }>("/api/daily-todos/setup", {
        workspaceId: env.boot.workspace.id,
        bindHome: true,
      });
      if (res.home) env.onHome(res.home);
      env.notify(t("Täglicher Aufgaben-Kalender eingerichtet.", "Daily TODO calendar is ready."));
    } catch (e) {
      env.notifyError(e);
    } finally {
      setSetupBusy(false);
    }
  };

  const handleBindExisting = async (targetId: string) => {
    if (!targetId || setupBusy) return;
    setSetupBusy(true);
    try {
      const home = await api<HomeState>("/api/daily-todos/bind-home", {
        workspaceId: env.boot.workspace.id,
        pageId: targetId,
      });
      env.onHome(home);
    } catch (e) {
      env.notifyError(e);
    } finally {
      setSetupBusy(false);
    }
  };

  const toggleSetting = (
    patch: Partial<Pick<WidgetConfig<"dailyTodos">, "weekStart" | "showWeekends" | "peekMode" | "autoRollover" | "dayStartHour">>,
  ) => {
    env.saveConfig(widget.id, patch);
  };

  const refreshCurrent = useCallback(async () => {
    if (pageId) await loadMonth(pageId, month);
  }, [pageId, month, loadMonth]);

  const isCurrentMonth = month === today.slice(0, 7);
  const summary = data?.summary;
  const heading = config.title?.trim() || data?.database.title || t("Tägliche Aufgaben", "Daily TODOs");

  // ---- Unconfigured: serene editorial onboarding card ----
  if (!pageId) {
    return (
      <div className="daily-cal-shell is-onboarding">
        <div className="daily-onboard">
          <div className="daily-onboard-art" aria-hidden>
            <div className="daily-onboard-grid">
              <span className="daily-onboard-cell" />
              <span className="daily-onboard-cell is-done"><i /></span>
              <span className="daily-onboard-cell is-done"><i /></span>
              <span className="daily-onboard-cell is-today"><i /><b /></span>
              <span className="daily-onboard-cell" />
              <span className="daily-onboard-cell is-progress"><i /></span>
              <span className="daily-onboard-cell" />
            </div>
          </div>

          <div className="daily-onboard-copy">
            <span className="daily-onboard-eyebrow">
              <CalendarCheck size={14} aria-hidden />
              {t("Täglicher Aufgaben-Kalender", "Daily TODO calendar")}
            </span>
            <h2 id={`home-widget-${widget.id}`}>
              {t("Deine täglichen Aufgaben – klar geordnet im Kalender", "Organize your daily TODOs on a calm calendar")}
            </h2>
            <p>
              {t(
                "Klicke auf einen Tag, um seine Checkliste seitlich zu öffnen. Offene Aufgaben wandern beim Start in den neuen Tag automatisch weiter – jeder vergangene Tag behält seinen eigenen Verlauf.",
                "Click any day to open its checklist in a calm peek drawer. Unfinished items carry forward automatically when a new day starts, while every past day keeps its own history.",
              )}
            </p>
            <div className="daily-onboard-actions">
              <button
                type="button"
                className="button primary"
                disabled={setupBusy || !env.canCreate}
                onClick={() => void handleQuickSetup()}
              >
                <Sparkle size={15} aria-hidden />
                {setupBusy ? t("Wird erstellt …", "Setting up …") : t("Tägliche Aufgaben starten", "Start daily TODOs")}
              </button>
            </div>
            {databases.length > 0 && (
              <div className="daily-onboard-bind">
                <span>{t("Oder bestehende Datenbank verbinden:", "Or connect an existing database:")}</span>
                <Select
                  aria-label={t("Datenbank verbinden", "Connect database")}
                  value={bindChoice}
                  onChange={(e) => {
                    const next = e.target.value;
                    setBindChoice(next);
                    if (next) void handleBindExisting(next);
                  }}
                >
                  <option value="">{t("Datenbank wählen …", "Choose database …")}</option>
                  {databases.map((db) => (
                    <option key={db.id} value={db.id}>
                      {db.title || t("Ohne Titel", "Untitled")}
                    </option>
                  ))}
                </Select>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // ---- Configured: ultra-minimalist geometric Paper & Ink Calendar ----
  const categories = useMemo(
    () => resolveDailyCategories(data?.database.categories, env.locale),
    [data?.database.categories, env.locale],
  );
  const activeCatObj = useMemo(
    () => (calendarCategory ? categories.find((c) => c.id === calendarCategory) ?? null : null),
    [calendarCategory, categories],
  );
  const activeCatVars = activeCatObj ? categoryColorVars(activeCatObj.color) : null;

  const displaySummary = useMemo(() => {
    if (!summary) return null;
    if (!calendarCategory) return summary;
    const monthActiveSet = new Set<string>();
    let monthDoneTasks = 0;
    let monthTotalTasks = 0;
    let todayTotal = 0;
    let todayDone = 0;
    for (const r of data?.entries ?? []) {
      const bucket = r.byCategory?.[calendarCategory];
      if (!bucket || bucket.total <= 0) continue;
      if (r.date.startsWith(`${month}-`)) {
        monthActiveSet.add(r.date);
        monthTotalTasks += bucket.total;
        monthDoneTasks += bucket.done;
      }
      if (r.date === today) {
        todayTotal += bucket.total;
        todayDone += bucket.done;
      }
    }
    return {
      ...summary,
      monthActiveDays: monthActiveSet.size,
      monthDoneTasks,
      monthTotalTasks,
      todayTotal,
      todayDone,
    };
  }, [summary, calendarCategory, data?.entries, month, today]);

  const handleCategoriesSaved = useCallback((next: DailyCategory[]) => {
    setData((prev) => (prev ? { ...prev, database: { ...prev.database, categories: next } } : prev));
    setCalendarCategory((cur) => (cur && !next.some((c) => c.id === cur) ? null : cur));
  }, []);

  return (
    <div
      className={`daily-cal-shell${loading && !data ? " is-loading" : ""}`}
      style={
        activeCatVars
          ? ({ "--cal-accent": activeCatVars.fg } as React.CSSProperties)
          : undefined
      }
    >
      <header className="daily-cal-head">
        <div className="daily-cal-head-left">
          <div className="daily-cal-title-block">
            <h2 id={`home-widget-${widget.id}`} className="daily-cal-month-title">
              {formatMonthTitle(month, tag)}
            </h2>
            <span className="daily-cal-subtitle">{heading}</span>
          </div>

          <div className="daily-cal-nav" role="group" aria-label={t("Monatsnavigation", "Month navigation")}>
            <button
              type="button"
              className="icon-button"
              aria-label={t("Vorheriger Monat", "Previous month")}
              onClick={() => setMonth((m) => shiftMonth(m, -1))}
            >
              <CaretLeft size={15} />
            </button>
            <button
              type="button"
              className={`daily-pill-btn${!isCurrentMonth ? " is-accent" : ""}`}
              onClick={() => {
                if (isCurrentMonth) openDate(today);
                else setMonth(today.slice(0, 7));
              }}
            >
              {t("Heute", "Today")}
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label={t("Nächster Monat", "Next month")}
              onClick={() => setMonth((m) => shiftMonth(m, 1))}
            >
              <CaretRight size={15} />
            </button>
          </div>

          <Dropdown.Root modal={false}>
            <Dropdown.Trigger
              className={`daily-cal-cat-trigger${activeCatObj ? " is-filtered" : ""}`}
              style={
                activeCatVars
                  ? ({ "--cat-fg": activeCatVars.fg, "--cat-bg": activeCatVars.bg } as React.CSSProperties)
                  : undefined
              }
              aria-label={t("Nach Kategorie filtern", "Filter by category")}
            >
              {activeCatObj && <span className="daily-cat-dot" aria-hidden />}
              <span>{activeCatObj ? activeCatObj.name : t("Alle", "All")}</span>
              <CaretDown size={11} aria-hidden />
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content className="dropdown" align="start" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                <Dropdown.Item className="dropdown-item" onSelect={() => setCalendarCategory(null)}>
                  <span className="daily-cat-dot is-muted" aria-hidden />
                  {t("Alle Kategorien", "All categories")}
                  {!calendarCategory && <Check size={13} className="daily-menu-check" />}
                </Dropdown.Item>
                <Dropdown.Separator className="dropdown-separator" />
                {categories.map((cat) => {
                  const cv = categoryColorVars(cat.color);
                  return (
                    <Dropdown.Item key={cat.id} className="dropdown-item" onSelect={() => setCalendarCategory(cat.id)}>
                      <span className="daily-cat-dot" style={{ background: cv.fg }} aria-hidden />
                      {cat.name}
                      {calendarCategory === cat.id && <Check size={13} className="daily-menu-check" />}
                    </Dropdown.Item>
                  );
                })}
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </div>

        {displaySummary && (
          <div className="daily-cal-rhythm" aria-label={t("Fortschritt", "Progress")}>
            <button
              type="button"
              className="daily-rhythm-pill"
              onClick={() => openDate(today)}
            >
              <CellRing
                done={displaySummary.todayDone}
                total={displaySummary.todayTotal}
                size={17}
                accentColor={activeCatVars?.fg}
              />
              <span>
                {displaySummary.todayTotal > 0
                  ? displaySummary.todayDone === displaySummary.todayTotal
                    ? t("Heute erledigt", "Today done")
                    : `${t("Heute", "Today")} ${displaySummary.todayDone}/${displaySummary.todayTotal}`
                  : t("Heute offen", "Plan today")}
              </span>
            </button>
            <span className="daily-rhythm-sep" aria-hidden>·</span>
            <span className="daily-rhythm-stat">
              {displaySummary.monthActiveDays} {t("Tage diesen Monat", "active days")}
            </span>
            {displaySummary.monthDoneTasks > 0 && (
              <>
                <span className="daily-rhythm-sep" aria-hidden>·</span>
                <button
                  type="button"
                  className="daily-rhythm-done"
                  title={t("Abschluss-Rückblick für diesen Monat öffnen", "Open completion review for this month")}
                  onClick={() => setReviewState({ open: true, preset: "month" })}
                >
                  <Check size={12} weight="bold" aria-hidden />
                  {displaySummary.monthDoneTasks}
                </button>
              </>
            )}
            {!calendarCategory && displaySummary.streak >= 2 && (
              <>
                <span className="daily-rhythm-sep" aria-hidden>·</span>
                <span className="daily-rhythm-streak">
                  <Fire size={13} weight="fill" aria-hidden />
                  {displaySummary.streak}
                </span>
              </>
            )}
          </div>
        )}

        <div className="daily-cal-actions">
          <button
            type="button"
            className="button compact"
            onClick={() => setReviewState({ open: true })}
          >
            <ListChecks size={14} aria-hidden />
            <span>{t("Rückblick", "Review")}</span>
          </button>

          <button
            type="button"
            className="button primary compact"
            onClick={() => openDate(today)}
          >
            <CalendarCheck size={14} aria-hidden />
            <span>{t("Heute öffnen", "Today's TODO")}</span>
          </button>

          <Dropdown.Root modal={false}>
            <Dropdown.Trigger
              className="icon-button"
              aria-label={t("Kalenderoptionen", "Calendar options")}
            >
              <DotsThree size={18} weight="bold" />
            </Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content className="dropdown" align="end" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                <Dropdown.CheckboxItem
                  className="dropdown-item"
                  checked={autoRollover}
                  onCheckedChange={(v) => toggleSetting({ autoRollover: v === true })}
                >
                  <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                  {t("Offene Aufgaben automatisch weiterführen", "Auto carry-over unfinished TODOs")}
                </Dropdown.CheckboxItem>
                <Dropdown.Sub>
                  <Dropdown.SubTrigger className="dropdown-item">
                    {t("Neuer Tag ab", "New day starts at")} {String(dayStartHour).padStart(2, "0")}:00
                  </Dropdown.SubTrigger>
                  <Dropdown.Portal>
                    <Dropdown.SubContent className="dropdown" sideOffset={6} collisionPadding={safeCollisionPadding()}>
                      {DAY_START_HOURS.map((h) => (
                        <Dropdown.CheckboxItem
                          key={h}
                          className="dropdown-item"
                          checked={dayStartHour === h}
                          onCheckedChange={() => toggleSetting({ dayStartHour: h })}
                        >
                          <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                          {`${String(h).padStart(2, "0")}:00`}
                        </Dropdown.CheckboxItem>
                      ))}
                    </Dropdown.SubContent>
                  </Dropdown.Portal>
                </Dropdown.Sub>
                <Dropdown.Separator className="dropdown-separator" />
                <Dropdown.CheckboxItem
                  className="dropdown-item"
                  checked={showWeekends}
                  onCheckedChange={(v) => toggleSetting({ showWeekends: v === true })}
                >
                  <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                  {t("Wochenenden anzeigen", "Show weekends")}
                </Dropdown.CheckboxItem>
                <Dropdown.CheckboxItem
                  className="dropdown-item"
                  checked={weekStart === "monday"}
                  onCheckedChange={(v) => toggleSetting({ weekStart: v === true ? "monday" : "sunday" })}
                >
                  <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                  {t("Woche am Montag beginnen", "Start week on Monday")}
                </Dropdown.CheckboxItem>
                <Dropdown.CheckboxItem
                  className="dropdown-item"
                  checked={peekMode === "side"}
                  onCheckedChange={() => toggleSetting({ peekMode: peekMode === "side" ? "center" : "side" })}
                >
                  <Dropdown.ItemIndicator><Check size={14} /></Dropdown.ItemIndicator>
                  {t("Seitliche Vorschau", "Open in side peek")}
                </Dropdown.CheckboxItem>
                <Dropdown.Separator className="dropdown-separator" />
                <Dropdown.Item className="dropdown-item" onSelect={() => env.openPage(pageId)}>
                  <ArrowSquareOut size={14} />
                  {t("Datenbank öffnen", "Open full database")}
                </Dropdown.Item>
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
        </div>
      </header>

      {error ? (
        <div className="daily-cal-error" role="alert">
          <p>{error}</p>
          <button type="button" className="button compact" onClick={() => void refreshCurrent()}>
            {t("Erneut versuchen", "Try again")}
          </button>
        </div>
      ) : (
        <div className="daily-cal-grid-wrap">
          <div
            className={`daily-cal-weekdays${showWeekends ? "" : " is-weekdays-only"}`}
            role="row"
          >
            {weekdays.map((label, idx) => {
              const weekendCol = showWeekends && ((weekStart === "monday" && idx >= 5) || (weekStart === "sunday" && (idx === 0 || idx === 6)));
              return (
                <div key={label} className={`daily-cal-weekday${weekendCol ? " is-weekend" : ""}`} role="columnheader">
                  {label}
                </div>
              );
            })}
          </div>

          <div
            className={`daily-cal-grid${showWeekends ? "" : " is-weekdays-only"}${rowCount >= 6 ? " is-six-rows" : ""}`}
            role="grid"
            aria-label={formatMonthTitle(month, tag)}
          >
            {cells.map((cell) => {
              const dayRecords = recordsByDate.get(cell.date) ?? [];
              const total = calendarCategory
                ? dayRecords.reduce((sum, r) => sum + (r.byCategory?.[calendarCategory]?.total ?? 0), 0)
                : dayRecords.reduce((sum, r) => sum + r.total, 0);
              const done = calendarCategory
                ? dayRecords.reduce((sum, r) => sum + (r.byCategory?.[calendarCategory]?.done ?? 0), 0)
                : dayRecords.reduce((sum, r) => sum + r.done, 0);
              const hasImages = !calendarCategory && dayRecords.some((r) => r.hasImages);
              const hasContent = calendarCategory ? total > 0 : dayRecords.some((r) => r.hasContent);
              const isToday = cell.date === today;
              const isSelected = cell.date === selectedDate;
              const allDone = total > 0 && done === total;
              const heat = heatLevel(done, total);

              const tooltip =
                total > 0
                  ? `${cell.date} · ${done}/${total}`
                  : hasContent
                    ? `${cell.date}`
                    : undefined;

              return (
                <button
                  key={cell.date}
                  type="button"
                  data-daily-date={cell.date}
                  data-heat={cell.inMonth ? heat : "none"}
                  title={tooltip}
                  aria-label={tooltip || cell.date}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={isSelected}
                  className={[
                    "daily-cal-cell",
                    !cell.inMonth && "is-outside",
                    cell.isWeekend && "is-weekend",
                    isToday && "is-today",
                    isSelected && "is-selected",
                    hasContent && "has-content",
                    allDone && "is-complete",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => openDate(cell.date)}
                >
                  <div className="daily-cal-cell-top">
                    <span className="daily-cal-daynum">
                      {!cell.inMonth && cell.dayNum === 1 ? formatMonthDayShort(cell.date, tag) : cell.dayNum}
                    </span>

                    <div className="daily-cal-cell-extras">
                      {dayRecords.length > 1 && (
                        <span className="daily-cal-multi">·{dayRecords.length}</span>
                      )}
                      {hasImages && (
                        <ImageSquare size={11} className="daily-cal-img-mark" aria-hidden />
                      )}
                      {!hasContent && (
                        <span className="daily-cal-add-hint" aria-hidden>
                          <Plus size={12} />
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Pure geometric meter: zero text walls inside the calendar grid */}
                  <div className="daily-cal-cell-visual">
                    {total > 0 ? (
                      <div className={`daily-cal-meter${allDone ? " is-done" : done > 0 ? " is-progress" : " is-open"}`}>
                        <CellRing done={done} total={total} size={22} accentColor={activeCatVars?.fg} />
                        <span className="daily-cal-meter-num">
                          {allDone ? (
                            <strong>{done}</strong>
                          ) : done > 0 ? (
                            <>
                              <strong>{done}</strong>
                              <small>/{total}</small>
                            </>
                          ) : (
                            <small>{total}</small>
                          )}
                        </span>
                      </div>
                    ) : hasContent ? (
                      <span className="daily-cal-note-dot" aria-hidden />
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Things-3 × Linear × Workflowy Peek Drawer (opens ONLY on click!) */}
      {selectedDate && data && (
        <DailyTodoDrawer
          date={selectedDate}
          today={today}
          databaseId={data.database.id}
          titleFieldId={data.database.titleFieldId}
          editable={data.database.editable}
          hasTemplate={data.database.hasTemplate}
          templateName={data.database.templateName}
          categories={categories}
          initialCategory={calendarCategory}
          records={recordsByDate.get(selectedDate) ?? []}
          latestPriorDay={data.latestPriorDay}
          peekMode={peekMode}
          userId={env.boot.user.id}
          pages={env.pages}
          members={env.boot.members}
          onSelectDate={(nextDate) => openDate(nextDate)}
          onTogglePeekMode={() => toggleSetting({ peekMode: peekMode === "side" ? "center" : "side" })}
          onOpenFullPage={(rowId) => env.openPage(data.database.id, { pageId: data.database.id, rowId })}
          onCategoriesSaved={handleCategoriesSaved}
          onMutated={refreshCurrent}
          onClose={() => setSelectedDate(null)}
          notify={env.notify}
          notifyError={env.notifyError}
        />
      )}

      {/* Periodic Accomplishments Review Modal */}
      {reviewState.open && data && (
        <DailyTodoReviewModal
          databaseId={data.database.id}
          today={today}
          initialMonth={month}
          initialPreset={reviewState.preset}
          initialCategory={calendarCategory}
          categories={categories}
          onOpenDate={(d) => openDate(d)}
          onClose={() => setReviewState({ open: false })}
          notify={env.notify}
        />
      )}
    </div>
  );
}
