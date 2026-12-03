"use client";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CalendarBlank,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  Circle,
  Copy,
  FolderSimple,
  ListChecks,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { useLocale, useT } from "../i18n";
import { api } from "../ui";
import { RecordSkeleton } from "../skeleton";
import { localeTag } from "@/lib/i18n";
import { categoryColorVars, type DailyCategory } from "@/lib/daily-categories";
import type {
  DailyProjectNode,
  DailyReviewDay,
  DailyReviewItem,
  DailyReviewPayload,
  DailyReviewProject,
} from "@/lib/daily-todos";

type RangePreset = "week" | "last7" | "month" | "last30" | "custom";
type ReviewViewMode = "timeline" | "projects";
type ProjectStatusFilter = "all" | "active" | "completed";
type ProjectSortBy = "recent" | "duration" | "open";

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

function shortDate(iso: string, today: string): string {
  if (!iso || iso.length < 10) return iso;
  const sameYear = iso.slice(0, 4) === today.slice(0, 4);
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  return sameYear ? `${m}/${d}` : `${iso.slice(2, 4)}/${m}/${d}`;
}

function dayPositionRatio(date: string, from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  const x = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(x) || b <= a) return 0.5;
  return Math.max(0, Math.min(1, (x - a) / (b - a)));
}

function durationTone(days: number): "fast" | "mid" | "long" {
  if (days <= 1) return "fast";
  if (days <= 4) return "mid";
  return "long";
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

function projectContainsQuery(project: DailyReviewProject, query: string): boolean {
  if (!query) return true;
  if (project.title.toLowerCase().includes(query)) return true;
  const walk = (nodes: DailyProjectNode[]): boolean => {
    for (const n of nodes) {
      if (n.text.toLowerCase().includes(query)) return true;
      if (n.children.length > 0 && walk(n.children)) return true;
    }
    return false;
  };
  return walk(project.children);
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

  const defaultPreset: RangePreset = useMemo(() => {
    if (initialPreset) return initialPreset;
    if (initialMonth !== today.slice(0, 7)) return "month";
    const dayOfMonth = Number(today.slice(8, 10));
    return dayOfMonth <= 3 ? "last7" : "month";
  }, [initialPreset, initialMonth, today]);

  const [viewMode, setViewMode] = useState<ReviewViewMode>("timeline");
  const [preset, setPreset] = useState<RangePreset>(defaultPreset);
  const [anchorMonth, setAnchorMonth] = useState(initialMonth);
  const [anchorWeekDate, setAnchorWeekDate] = useState(today);
  const [customFrom, setCustomFrom] = useState(() => shiftIsoDay(today, -13));
  const [customTo, setCustomTo] = useState(today);
  const [activeCategory, setActiveCategory] = useState<string | null>(initialCategory);
  const [showOpen, setShowOpen] = useState(false);
  const [projectStatus, setProjectStatus] = useState<ProjectStatusFilter>("all");
  const [projectSort, setProjectSort] = useState<ProjectSortBy>("recent");
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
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

  const formatDuration = useCallback(
    (days: number) =>
      days <= 1
        ? t("Gleicher Tag", "Same day")
        : t("{0} Tage", "{0}d").replace("{0}", String(days)),
    [t],
  );

  const loadReview = useCallback(
    async (from: string, to: string) => {
      setLoading(true);
      setError("");
      try {
        const res = await api<DailyReviewPayload>(
          `/api/daily-todos/review?pageId=${encodeURIComponent(databaseId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&today=${encodeURIComponent(today)}`,
        );
        setData(res);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [databaseId, today],
  );

  useEffect(() => {
    void loadReview(range.from, range.to);
  }, [range.from, range.to, loadReview]);

  // Auto-expand the first few projects when new review data loads
  useEffect(() => {
    if (!data?.projects) return;
    const initial: Record<string, boolean> = {};
    const multi = data.projects.filter((p) => p.isProject);
    const autoCount = multi.length <= 4 ? multi.length : 2;
    for (let i = 0; i < autoCount; i++) {
      initial[multi[i].id] = true;
    }
    setExpandedProjects(initial);
  }, [data]);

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

  // Timeline view aggregations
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

  // Projects view aggregations (deduplicated cross-day projects + standalone tasks)
  const filteredProjects = useMemo(() => {
    if (!data?.projects) return null;

    const catCounts: Record<string, { count: number; done: number }> = {};
    let hasCategorized = false;

    const matched: DailyReviewProject[] = [];
    for (const p of data.projects) {
      if (!projectContainsQuery(p, query)) continue;
      if (p.category) hasCategorized = true;
      const cb = (catCounts[p.category] ??= { count: 0, done: 0 });
      cb.count++;
      cb.done += p.leafDone;

      if (activeCategory !== null) {
        if (activeCategory === "__none__" ? p.category !== "" : p.category !== activeCategory) continue;
      }
      if (projectStatus !== "all" && p.status !== projectStatus) continue;
      matched.push(p);
    }

    const sortList = (list: DailyReviewProject[]) => {
      const copy = [...list];
      copy.sort((a, b) => {
        if (projectSort === "duration") {
          if (b.durationDays !== a.durationDays) return b.durationDays - a.durationDays;
          return b.lastActiveDate.localeCompare(a.lastActiveDate);
        }
        if (projectSort === "open") {
          const openA = a.leafTotal - a.leafDone;
          const openB = b.leafTotal - b.leafDone;
          if (openB !== openA) return openB - openA;
          return b.durationDays - a.durationDays;
        }
        const byDate = b.lastActiveDate.localeCompare(a.lastActiveDate);
        if (byDate !== 0) return byDate;
        if (a.status !== b.status) return a.status === "active" ? -1 : 1;
        return b.durationDays - a.durationDays;
      });
      return copy;
    };

    const multiProjects = sortList(matched.filter((p) => p.isProject));
    const standaloneItems = sortList(matched.filter((p) => !p.isProject));

    let uniqueDoneLeaves = 0;
    let uniqueTotalLeaves = 0;
    let completedProjectCount = 0;
    let completedStandaloneCount = 0;
    const completedDurations: number[] = [];
    let longest: { id: string; title: string; durationDays: number; isProject: boolean } | null = null;

    for (const p of matched) {
      uniqueDoneLeaves += p.leafDone;
      uniqueTotalLeaves += p.leafTotal;
      if (p.isProject && p.status === "completed") completedProjectCount++;
      if (!p.isProject && p.status === "completed") completedStandaloneCount++;
      if (p.status === "completed") completedDurations.push(p.durationDays);
      if (!longest || p.durationDays > longest.durationDays) {
        longest = { id: p.id, title: p.title, durationDays: p.durationDays, isProject: p.isProject };
      }
    }

    let medianDurationDays: number | null = null;
    if (completedDurations.length > 0) {
      completedDurations.sort((a, b) => a - b);
      const mid = Math.floor(completedDurations.length / 2);
      medianDurationDays =
        completedDurations.length % 2 === 1
          ? completedDurations[mid]
          : Math.round(((completedDurations[mid - 1] + completedDurations[mid]) / 2) * 10) / 10;
    }

    return {
      multiProjects,
      standaloneItems,
      totalMatched: matched.length,
      completedProjectCount,
      completedStandaloneCount,
      uniqueDoneLeaves,
      uniqueTotalLeaves,
      medianDurationDays,
      longest,
      catCounts,
      hasCategorized,
    };
  }, [data, query, activeCategory, projectStatus, projectSort]);

  const handleCopyMarkdown = async () => {
    const catLabel =
      activeCategory === null
        ? ""
        : activeCategory === "__none__"
          ? ` · ${t("Sonstiges", "Other")}`
          : ` · ${catMap.get(activeCategory)?.name || activeCategory}`;

    const lines: string[] = [];

    if (viewMode === "projects" && filteredProjects) {
      const medianText =
        filteredProjects.medianDurationDays === null
          ? "—"
          : formatDuration(Math.round(filteredProjects.medianDurationDays));
      lines.push(
        `## ${t("Projekt-Rückblick", "Project review")} (${range.from} ~ ${range.to}${catLabel})`,
        `- ${t("Projekte", "Projects")}: **${filteredProjects.multiProjects.length}** (${filteredProjects.completedProjectCount} ${t("abgeschlossen", "done")}) · ${t("Erledigte Aufgaben", "Completed tasks")}: **${filteredProjects.uniqueDoneLeaves}/${filteredProjects.uniqueTotalLeaves}** · ${t("Median-Dauer", "Median duration")}: **${medianText}**`,
        "",
      );

      const renderNodeMd = (node: DailyProjectNode, depth: number) => {
        const indent = "  ".repeat(depth);
        if (node.isLeaf) {
          const box = node.checked ? "[x]" : "[ ]";
          const dur = formatDuration(node.durationDays);
          const meta = node.checked
            ? `${shortDate(node.completedDate || node.lastSeenDate, today)} ${t("erledigt", "done")} · ${dur}`
            : `${t("seit", "since")} ${shortDate(node.originDate, today)} · ${dur}`;
          lines.push(`${indent}- ${box} ${node.text}（${meta}）`);
        } else {
          lines.push(`${indent}- **${node.text}** (${node.subDone}/${node.subTotal})`);
          for (const ch of node.children) renderNodeMd(ch, depth + 1);
        }
      };

      for (const proj of filteredProjects.multiProjects) {
        const cName = proj.category ? catMap.get(proj.category)?.name : "";
        const tagText = cName && activeCategory === null ? `[${cName}] ` : "";
        const span =
          proj.status === "completed"
            ? `${shortDate(proj.startDate, today)} → ${shortDate(proj.endDate, today)}，${formatDuration(proj.durationDays)}`
            : `${t("seit", "since")} ${shortDate(proj.startDate, today)}，${formatDuration(proj.durationDays)}`;
        const scope = proj.addedAfterStart > 0 ? ` · +${proj.addedAfterStart} ${t("aufgeteilt", "added")}` : "";
        lines.push(`### ${tagText}${proj.title}（${span} · ${proj.leafDone}/${proj.leafTotal}${scope}）`);
        for (const ch of proj.children) renderNodeMd(ch, 0);
        lines.push("");
      }

      if (filteredProjects.standaloneItems.length > 0) {
        lines.push(`### ${t("Einzelaufgaben", "Standalone tasks")}`);
        for (const item of filteredProjects.standaloneItems) {
          const box = item.status === "completed" ? "[x]" : "[ ]";
          const cName = item.category ? catMap.get(item.category)?.name : "";
          const tagText = cName && activeCategory === null ? `[${cName}] ` : "";
          const dur = formatDuration(item.durationDays);
          const meta =
            item.status === "completed"
              ? `${shortDate(item.endDate, today)} · ${dur}`
              : `${t("seit", "since")} ${shortDate(item.startDate, today)} · ${dur}`;
          lines.push(`- ${box} ${tagText}${item.title}（${meta}）`);
        }
        lines.push("");
      }
    } else if (filtered) {
      lines.push(
        `## ${t("Abschluss-Rückblick", "Completion review")} (${range.from} ~ ${range.to}${catLabel})`,
        `- ${t("Erledigt", "Completed")}: **${filtered.totalDone}** · ${t("Aktive Tage", "Active days")}: **${filtered.activeDays}** · ${t("Ø pro Tag", "Avg/day")}: **${filtered.avgDone}**`,
        "",
      );

      for (const day of filtered.days) {
        const info = formatDayHeading(day.date, today, tag);
        lines.push(`### ${day.date} ${info.weekday} (${day.visibleDone.length}/${day.visibleDone.length + day.visibleOpen.length})`);
        for (const item of day.visibleDone) {
          const prefix = item.path.length ? `${item.path.join(" › ")} › ` : "";
          const cName = item.category ? catMap.get(item.category)?.name : "";
          const tagText = cName && activeCategory === null ? `[${cName}] ` : "";
          const durText = item.durationDays > 1 ? ` (${formatDuration(item.durationDays)})` : "";
          lines.push(`- [x] ${tagText}${prefix}${item.text}${durText}`);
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
    }

    if (!lines.length) return;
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

  const focusProject = (projectId: string) => {
    setExpandedProjects((prev) => ({ ...prev, [projectId]: true }));
    requestAnimationFrame(() => {
      const el = bodyRef.current?.querySelector(`[data-review-project="${projectId}"]`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const jumpToDate = (iso: string) => {
    onClose();
    onOpenDate(iso);
  };

  const canStepRange = preset === "week" || preset === "month";
  const stepRange = (delta: number) => {
    if (preset === "month") setAnchorMonth((m) => shiftMonthStr(m, delta));
    else if (preset === "week") setAnchorWeekDate((d) => shiftIsoDay(d, delta * 7));
  };

  const rangeTitle = formatRangeTitle(range.from, range.to, preset, tag);
  const canCopy =
    viewMode === "projects"
      ? !!filteredProjects && filteredProjects.totalMatched > 0
      : !!filtered && filtered.days.length > 0;

  const renderProjectTree = (nodes: DailyProjectNode[], depth = 0) => (
    <ul className={`daily-proj-tree${depth > 0 ? " is-nested" : ""}`}>
      {nodes.map((node) => {
        if (!node.isLeaf) {
          const allSubDone = node.subTotal > 0 && node.subDone === node.subTotal;
          return (
            <li key={node.id} className={`daily-proj-stage${allSubDone ? " is-done" : ""}`}>
              <div className="daily-proj-stage-head">
                <span className="daily-proj-stage-bullet" aria-hidden />
                <span className="daily-proj-stage-title">{node.text}</span>
                <span className={`daily-proj-stage-pill${allSubDone ? " is-done" : ""}`}>
                  {allSubDone ? `✓ ${node.subDone}/${node.subTotal}` : `${node.subDone}/${node.subTotal}`}
                </span>
                {node.completedDate && (
                  <span
                    className={`daily-dur-pill is-${durationTone(node.durationDays)}`}
                    title={`${node.originDate} → ${node.completedDate} · ${formatDuration(node.durationDays)}`}
                  >
                    {formatDuration(node.durationDays)}
                  </span>
                )}
              </div>
              {node.children.length > 0 && renderProjectTree(node.children, depth + 1)}
            </li>
          );
        }

        const tone = durationTone(node.durationDays);
        const leafTooltip = node.checked
          ? `${node.originDate} → ${node.completedDate} · ${formatDuration(node.durationDays)} (${t("aktiv {0} Tage", "{0} active days").replace("{0}", String(node.activeDays))})`
          : `${t("Erstellt am {0}", "Started {0}").replace("{0}", node.originDate)} · ${formatDuration(node.durationDays)}`;
        return (
          <li key={node.id} className={`daily-proj-leaf${node.checked ? " is-done" : " is-open"}`}>
            {node.checked ? (
              <CheckCircle size={14} weight="fill" className="daily-review-item-check" aria-hidden />
            ) : (
              <Circle size={13} className="daily-review-item-open-icon" aria-hidden />
            )}
            <span className="daily-proj-leaf-text">{node.text}</span>
            <div className="daily-proj-leaf-right">
              {node.addedAfterStart && (
                <span
                  className="daily-proj-added-tag"
                  title={t("Am {0} neu aufgeteilt", "Added on {0}").replace("{0}", node.originDate)}
                >
                  +{shortDate(node.originDate, today)}
                </span>
              )}
              <button
                type="button"
                className="daily-proj-date-btn"
                title={t("Tag öffnen", "Open day")}
                onClick={() => jumpToDate(node.completedDate || node.lastSeenDate)}
              >
                {node.checked
                  ? shortDate(node.completedDate || node.lastSeenDate, today)
                  : `${t("seit", "since")} ${shortDate(node.originDate, today)}`}
              </button>
              <span className={`daily-dur-pill is-${tone}${!node.checked ? " is-active" : ""}`} title={leafTooltip}>
                {formatDuration(node.durationDays)}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );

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
            <div className="daily-review-view-switch" role="tablist" aria-label={t("Ansicht wechseln", "Switch view")}>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "timeline"}
                className={`daily-review-view-btn${viewMode === "timeline" ? " is-active" : ""}`}
                onClick={() => setViewMode("timeline")}
              >
                <CalendarBlank size={13} aria-hidden />
                <span>{t("Nach Zeit", "By day")}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === "projects"}
                className={`daily-review-view-btn${viewMode === "projects" ? " is-active" : ""}`}
                onClick={() => setViewMode("projects")}
              >
                <FolderSimple size={13} aria-hidden />
                <span>{t("Nach Projekt", "By project")}</span>
              </button>
            </div>
            <button
              type="button"
              className="button compact"
              disabled={!canCopy}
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

            {viewMode === "projects" && (
              <div className="daily-proj-controls-right">
                <div className="daily-review-presets is-compact" role="tablist" aria-label={t("Projektstatus", "Project status")}>
                  {(
                    [
                      ["all", t("Alle", "All")],
                      ["active", t("Laufend", "In progress")],
                      ["completed", t("Abgeschlossen", "Completed")],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={projectStatus === key}
                      className={`daily-review-preset${projectStatus === key ? " is-active" : ""}`}
                      onClick={() => setProjectStatus(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <select
                  className="daily-proj-sort-select"
                  value={projectSort}
                  aria-label={t("Sortieren", "Sort by")}
                  onChange={(e) => setProjectSort(e.target.value as ProjectSortBy)}
                >
                  <option value="recent">{t("Zuletzt aktiv", "Recently active")}</option>
                  <option value="duration">{t("Längste Dauer", "Longest duration")}</option>
                  <option value="open">{t("Meiste offene", "Most remaining")}</option>
                </select>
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
                const badgeCount =
                  viewMode === "projects"
                    ? filteredProjects?.catCounts[cat.id]?.count ?? 0
                    : filtered?.catTotals[cat.id]?.done ?? 0;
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
                    {badgeCount > 0 && <small>{badgeCount}</small>}
                  </button>
                );
              })}
              {((viewMode === "projects" && filteredProjects?.hasCategorized && (filteredProjects.catCounts[""]?.count ?? 0) > 0) ||
                (viewMode === "timeline" && filtered?.hasCategorized && (filtered.catTotals[""]?.total ?? 0) > 0)) && (
                <button
                  type="button"
                  className={`daily-cat-pill${activeCategory === "__none__" ? " is-active" : ""}`}
                  onClick={() => setActiveCategory(activeCategory === "__none__" ? null : "__none__")}
                >
                  <span>{t("Sonstiges", "Other")}</span>
                  {viewMode === "projects"
                    ? (filteredProjects?.catCounts[""]?.count ?? 0) > 0 && <small>{filteredProjects!.catCounts[""].count}</small>
                    : (filtered?.catTotals[""]?.done ?? 0) > 0 && <small>{filtered!.catTotals[""].done}</small>}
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
              {viewMode === "timeline" && (
                <button
                  type="button"
                  className={`daily-filter-btn${showOpen ? " is-active" : ""}`}
                  aria-pressed={showOpen}
                  onClick={() => setShowOpen((v) => !v)}
                >
                  {showOpen ? t("Offene sichtbar", "Showing open") : t("Auch offene zeigen", "Include open")}
                </button>
              )}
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
          ) : viewMode === "projects" && filteredProjects ? (
            <>
              {/* Project-dimension 4-KPI strip */}
              <div className="daily-review-metrics">
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Aktive Projekte", "Projects")}</span>
                  <div className="daily-review-kpi-val">
                    <strong>{filteredProjects.multiProjects.length}</strong>
                    <small>
                      {t("{0} abgeschlossen", "{0} completed").replace(
                        "{0}",
                        String(filteredProjects.completedProjectCount),
                      )}
                    </small>
                  </div>
                </div>
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Erledigte Aufgaben", "Completed tasks")}</span>
                  <div className="daily-review-kpi-val is-ok">
                    <strong>{filteredProjects.uniqueDoneLeaves}</strong>
                    <small>/ {filteredProjects.uniqueTotalLeaves}</small>
                  </div>
                </div>
                <div className="daily-review-kpi">
                  <span className="daily-review-kpi-label">{t("Median-Dauer", "Median duration")}</span>
                  <div className="daily-review-kpi-val">
                    <strong>
                      {filteredProjects.medianDurationDays === null
                        ? "—"
                        : formatDuration(Math.round(filteredProjects.medianDurationDays))}
                    </strong>
                  </div>
                </div>
                <button
                  type="button"
                  className={`daily-review-kpi is-clickable${!filteredProjects.longest ? " is-static" : ""}`}
                  disabled={!filteredProjects.longest}
                  onClick={() => filteredProjects.longest && focusProject(filteredProjects.longest.id)}
                  title={filteredProjects.longest?.title}
                >
                  <span className="daily-review-kpi-label">{t("Längste Laufzeit", "Longest span")}</span>
                  <div className="daily-review-kpi-val">
                    <strong>
                      {filteredProjects.longest ? formatDuration(filteredProjects.longest.durationDays) : "—"}
                    </strong>
                    {filteredProjects.longest && (
                      <small className="daily-review-kpi-clip">{filteredProjects.longest.title}</small>
                    )}
                  </div>
                </button>
              </div>

              {filteredProjects.totalMatched === 0 ? (
                <div className="daily-review-empty">
                  <FolderSimple size={28} aria-hidden />
                  <h3>{t("Keine Projekte in diesem Zeitraum", "No projects in this range")}</h3>
                  <p className="muted">
                    {t(
                      "Wähle einen anderen Zeitraum oder setze die Filter zurück.",
                      "Try another date range or reset the status and category filters.",
                    )}
                  </p>
                </div>
              ) : (
                <div className="daily-proj-list">
                  {filteredProjects.multiProjects.map((proj) => {
                    const cat = proj.category ? catMap.get(proj.category) : null;
                    const catVars = cat ? categoryColorVars(cat.color) : null;
                    const pct = proj.leafTotal > 0 ? Math.round((proj.leafDone / proj.leafTotal) * 100) : 0;
                    const isOpen = !!query || !!expandedProjects[proj.id];
                    const tone = durationTone(proj.durationDays);
                    const isStalled = proj.status === "active" && proj.stalledDays >= 4;

                    // Compute Mini Lifespan Bar geometry across [range.from, range.to]
                    const barStartDate = proj.startedBeforeRange ? range.from : proj.startDate;
                    const barEndDate = proj.endDate > range.to ? range.to : proj.endDate;
                    const leftPct = dayPositionRatio(barStartDate, range.from, range.to) * 100;
                    const rightPct = dayPositionRatio(barEndDate, range.from, range.to) * 100;
                    const widthPct = Math.max(3, rightPct - leftPct);
                    const rangePoints = proj.dailyActivity.filter((pt) => pt.date >= range.from && pt.date <= range.to);

                    const spanLabel =
                      proj.status === "completed"
                        ? proj.durationDays <= 1
                          ? `${shortDate(proj.endDate, today)} · ${formatDuration(1)}`
                          : `${shortDate(proj.startDate, today)} → ${shortDate(proj.endDate, today)} · ${formatDuration(proj.durationDays)}`
                        : `${t("seit", "since")} ${shortDate(proj.startDate, today)} · ${formatDuration(proj.durationDays)}`;

                    const spanTooltip = `${proj.startDate} → ${proj.endDate} · ${formatDuration(proj.durationDays)} (${t("aktiv {0} Tage", "{0} active days").replace("{0}", String(proj.activeDays))})`;

                    return (
                      <article
                        key={proj.id}
                        data-review-project={proj.id}
                        className={`daily-proj-card${proj.status === "completed" ? " is-done" : ""}${isOpen ? " is-expanded" : ""}`}
                      >
                        <div className="daily-proj-head">
                          <button
                            type="button"
                            className="daily-proj-toggle"
                            aria-expanded={isOpen}
                            onClick={() =>
                              setExpandedProjects((prev) => ({ ...prev, [proj.id]: !isOpen }))
                            }
                          >
                            <CaretDown size={13} className={`daily-proj-caret${isOpen ? "" : " is-collapsed"}`} aria-hidden />
                            {cat && catVars && (
                              <span
                                className="daily-cat-dot"
                                style={{ background: catVars.fg }}
                                title={cat.name}
                                aria-hidden
                              />
                            )}
                            <h3 className="daily-proj-title">{proj.title}</h3>
                            <span
                              className={`daily-proj-status${proj.status === "completed" ? " is-done" : isStalled ? " is-stalled" : " is-active"}`}
                            >
                              {proj.status === "completed"
                                ? t("Abgeschlossen", "Completed")
                                : isStalled
                                  ? t("Stockt {0}T", "Stalled {0}d").replace("{0}", String(proj.stalledDays))
                                  : t("Laufend", "In progress")}
                            </span>
                          </button>

                          <div className="daily-proj-summary">
                            <div className="daily-proj-progress" title={`${proj.leafDone}/${proj.leafTotal} (${pct}%)`}>
                              <span className="daily-proj-progress-track">
                                <span
                                  className={`daily-proj-progress-fill${proj.status === "completed" ? " is-done" : ""}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </span>
                              <span className="daily-proj-progress-text">
                                <strong>{proj.leafDone}</strong>/{proj.leafTotal}
                              </span>
                            </div>

                            {proj.addedAfterStart > 0 && (
                              <span
                                className="daily-proj-scope-chip"
                                title={t(
                                  "Startumfang: {0}, später aufgeteilt: +{1}",
                                  "Initial scope: {0}, decomposed later: +{1}",
                                )
                                  .replace("{0}", String(proj.initialLeafCount))
                                  .replace("{1}", String(proj.addedAfterStart))}
                              >
                                +{proj.addedAfterStart} {t("aufgeteilt", "added")}
                              </span>
                            )}

                            <span className={`daily-dur-pill is-${tone}`} title={spanTooltip}>
                              {spanLabel}
                            </span>
                          </div>
                        </div>

                        {/* Mini Lifespan Rhythm Bar */}
                        {range.from < range.to && (
                          <div className="daily-proj-lifespan" aria-hidden={rangePoints.length === 0}>
                            <div className="daily-proj-lifespan-rail">
                              <span
                                className={`daily-proj-lifespan-span${proj.status === "completed" ? " is-done" : ""}${proj.startedBeforeRange ? " is-from-before" : ""}`}
                                style={{ left: `${leftPct}%`, width: `${Math.min(100 - leftPct, widthPct)}%` }}
                              />
                              {rangePoints.map((pt) => {
                                const posPct = dayPositionRatio(pt.date, range.from, range.to) * 100;
                                const hasDone = pt.doneDelta > 0;
                                const hasAdded = pt.addedDelta > 0;
                                const parts = [pt.date];
                                if (hasDone) parts.push(t("Erledigt +{0}", "Done +{0}").replace("{0}", String(pt.doneDelta)));
                                if (hasAdded) parts.push(t("Aufgeteilt +{0}", "Added +{0}").replace("{0}", String(pt.addedDelta)));
                                parts.push(`${pt.doneTotal}/${pt.leafTotal}`);
                                return (
                                  <button
                                    key={pt.date}
                                    type="button"
                                    className={`daily-proj-pulse-dot${hasDone ? " is-done" : hasAdded ? " is-added" : ""}`}
                                    style={{ left: `${posPct}%` }}
                                    title={parts.join(" · ")}
                                    onClick={() => jumpToDate(pt.date)}
                                  />
                                );
                              })}
                            </div>
                            <span className="daily-proj-lifespan-edge">{shortDate(range.from, today)}</span>
                            <span className="daily-proj-lifespan-edge is-end">{shortDate(range.to, today)}</span>
                          </div>
                        )}

                        {/* Expanded Merged Cross-day Subtree */}
                        {isOpen && proj.children.length > 0 && (
                          <div className="daily-proj-body">
                            {renderProjectTree(proj.children, 0)}
                          </div>
                        )}
                      </article>
                    );
                  })}

                  {/* Standalone single-leaf tasks grouped cleanly */}
                  {filteredProjects.standaloneItems.length > 0 && (
                    <article className="daily-proj-card is-standalone">
                      <div className="daily-proj-standalone-head">
                        <h3>{t("Einzelaufgaben", "Standalone tasks")}</h3>
                        <span className="daily-review-day-badge">
                          {filteredProjects.completedStandaloneCount}
                          <small> / {filteredProjects.standaloneItems.length}</small>
                        </span>
                      </div>
                      <ul className="daily-proj-tree">
                        {filteredProjects.standaloneItems.map((item) => {
                          const cat = item.category ? catMap.get(item.category) : null;
                          const catVars = cat ? categoryColorVars(cat.color) : null;
                          const isDone = item.status === "completed";
                          const tone = durationTone(item.durationDays);
                          const tip = isDone
                            ? `${item.startDate} → ${item.endDate} · ${formatDuration(item.durationDays)}`
                            : `${t("Erstellt am {0}", "Started {0}").replace("{0}", item.startDate)} · ${formatDuration(item.durationDays)}`;
                          return (
                            <li
                              key={item.id}
                              data-review-project={item.id}
                              className={`daily-proj-leaf${isDone ? " is-done" : " is-open"}`}
                            >
                              {isDone ? (
                                <CheckCircle size={14} weight="fill" className="daily-review-item-check" aria-hidden />
                              ) : (
                                <Circle size={13} className="daily-review-item-open-icon" aria-hidden />
                              )}
                              {cat && activeCategory === null && catVars && (
                                <span
                                  className="daily-review-cat-chip"
                                  style={{ "--cat-fg": catVars.fg, "--cat-bg": catVars.bg } as React.CSSProperties}
                                >
                                  <span className="daily-cat-dot" aria-hidden />
                                  {cat.name}
                                </span>
                              )}
                              <span className="daily-proj-leaf-text">{item.title}</span>
                              <div className="daily-proj-leaf-right">
                                <button
                                  type="button"
                                  className="daily-proj-date-btn"
                                  title={t("Tag öffnen", "Open day")}
                                  onClick={() => jumpToDate(isDone ? item.endDate : item.lastActiveDate)}
                                >
                                  {isDone
                                    ? shortDate(item.endDate, today)
                                    : `${t("seit", "since")} ${shortDate(item.startDate, today)}`}
                                </button>
                                <span className={`daily-dur-pill is-${tone}${!isDone ? " is-active" : ""}`} title={tip}>
                                  {formatDuration(item.durationDays)}
                                </span>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </article>
                  )}
                </div>
              )}
            </>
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

              {/* Category distribution bar */}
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
                            onClick={() => jumpToDate(day.date)}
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
                              const durDays = item.durationDays || 1;
                              const durTip =
                                durDays <= 1
                                  ? `${day.date} · ${formatDuration(1)}`
                                  : `${item.originDate} → ${day.date} · ${formatDuration(durDays)} (${t("aktiv {0} Tage", "{0} active days").replace("{0}", String(item.activeDays || 1))})`;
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
                                  <span className={`daily-dur-pill is-${durationTone(durDays)}`} title={durTip}>
                                    {formatDuration(durDays)}
                                  </span>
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
                              {day.visibleOpen.map((item, idx) => {
                                const durDays = item.durationDays || 1;
                                const openTip = `${t("Erstellt am {0}", "Started {0}").replace("{0}", item.originDate || day.date)} · ${formatDuration(durDays)}`;
                                return (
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
                                    {durDays > 1 && (
                                      <span className={`daily-dur-pill is-${durationTone(durDays)} is-active`} title={openTip}>
                                        {formatDuration(durDays)}
                                      </span>
                                    )}
                                  </li>
                                );
                              })}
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
