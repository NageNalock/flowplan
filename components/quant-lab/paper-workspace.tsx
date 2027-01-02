"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowSquareOut,
  CalendarBlank,
  CaretDown,
  CaretUp,
  ChartBar,
  ChartLine,
  CheckCircle,
  Clock,
  Info,
  Key,
  List,
  MagnifyingGlass,
  Pulse,
  ShieldCheck,
  SquaresFour,
  Stack,
  Warning,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { api } from "../ui";
import type {
  PaperCurvesBatchResponse,
  PaperLoginResponse,
  PaperMonitorRequestRow,
  PaperMonitorResponse,
  PaperOverviewResponse,
  PaperStrategyCard,
  PaperStrategyDetailResponse,
  QuantLabPaperTab,
} from "@/lib/quant-lab-shared";
import {
  PAPER_CHART_COLORS,
  PaperEquityChart,
  PaperMonitorBarChart,
  PaperOrRuler,
  PaperOverlayChart,
  PaperSparkline,
  fmtBeijingTime,
  fmtElapsedSec,
  fmtPaperMs,
  fmtPaperPct,
  fmtPaperUsd,
  fmtPaperUsdCompact,
  paperPnlClass,
  parseOptionSymbolFriendly,
  type OverlayPaperChartMode,
  type SinglePaperChartMode,
} from "./paper-charts";

type FilterGroup = "all" | "5k" | "1k" | "new" | "open";
type SortKey = "default" | "return_pct" | "daily_pnl" | "equity" | "max_dd";

interface MonitorFilters {
  window: string;
  kind: string;
  outcome: string;
  source: string;
  page: string;
}

function runStatePillClass(runState: string, hasError: boolean): string {
  if (hasError) return "ql-pill ql-pill-red";
  if (runState === "running" || runState === "replaying") return "ql-pill ql-pill-green";
  if (runState === "waiting_for_open" || runState === "starting" || runState === "scheduled") return "ql-pill ql-pill-accent";
  return "ql-pill ql-pill-neutral";
}

function loginDotClass(tone: "good" | "warn" | "info" | "neutral" | undefined): string {
  if (tone === "good") return "ql-dot ql-dot-green";
  if (tone === "warn") return "ql-dot ql-dot-amber";
  if (tone === "info") return "ql-dot ql-dot-accent";
  return "ql-dot";
}

const PRESET_CORE_NEW = ["V7832", "V7218", "V7210", "V7116", "V7115"];
const PRESET_LEGACY = ["V921", "V2482", "V6120431", "V5902", "V7051"];

export function PaperWorkspace({
  workspaceId,
  paperTab,
  selectedStrategy,
  autoRefresh,
  refreshNonce,
  onSelectPaperTab,
  onSelectStrategy,
  onOverviewMeta,
  notify,
  notifyError,
}: {
  workspaceId: string;
  paperTab: QuantLabPaperTab;
  selectedStrategy: string | null;
  autoRefresh: boolean;
  refreshNonce: number;
  onSelectPaperTab: (tab: QuantLabPaperTab) => void;
  onSelectStrategy: (strategyId: string | null) => void;
  onOverviewMeta?: (meta: { strategyCount: number; lastUpdatedAt: number | null; loading: boolean }) => void;
  notify: (msg: string) => void;
  notifyError: (msg: string) => void;
}) {
  // Overview data (drives global header bar + desk list + strategy count)
  const [overview, setOverview] = useState<PaperOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  // Desk overview filters
  const [group, setGroup] = useState<FilterGroup>("all");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("default");
  const [sortAsc, setSortAsc] = useState(false);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");

  // Single strategy detail state
  const [detail, setDetail] = useState<PaperStrategyDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [singleChartMode, setSingleChartMode] = useState<SinglePaperChartMode>("equity");
  const [historyTab, setHistoryTab] = useState<"fills" | "sessions" | "backfill">("fills");
  const [dayScope, setDayScope] = useState<"all" | "today">("all");
  const [sideFilter, setSideFilter] = useState<"ALL" | "CALL" | "PUT">("ALL");
  const [basisFilter, setBasisFilter] = useState<"all" | "live" | "replay">("all");
  const [fillQuery, setFillQuery] = useState("");
  const [fillPage, setFillPage] = useState(1);
  const [auditOpen, setAuditOpen] = useState(false);

  // Multi-strategy comparison state
  const [compareIds, setCompareIds] = useState<string[]>(PRESET_CORE_NEW);
  const [compareMode, setCompareMode] = useState<OverlayPaperChartMode>("return");
  const [curvesData, setCurvesData] = useState<PaperCurvesBatchResponse | null>(null);
  const [curvesLoading, setCurvesLoading] = useState(false);

  // Monitor + Lightweight Login state
  const [monitorFilters, setMonitorFilters] = useState<MonitorFilters>({
    window: "1h",
    kind: "all",
    outcome: "all",
    source: "all",
    page: "1",
  });
  const [monitorData, setMonitorData] = useState<PaperMonitorResponse | null>(null);
  const [monitorLoading, setMonitorLoading] = useState(false);
  const [monitorError, setMonitorError] = useState<string | null>(null);
  const [selectedReq, setSelectedReq] = useState<PaperMonitorRequestRow | null>(null);

  const [loginData, setLoginData] = useState<PaperLoginResponse | null>(null);
  const [loginBusyAction, setLoginBusyAction] = useState<string | null>(null);

  const onOverviewMetaRef = useRef(onOverviewMeta);
  onOverviewMetaRef.current = onOverviewMeta;
  const strategyCountRef = useRef(0);

  // ---------- Data Loaders ----------
  const fetchOverview = useCallback(
    async (silent = false) => {
      if (!silent) setOverviewLoading(true);
      onOverviewMetaRef.current?.({
        strategyCount: strategyCountRef.current,
        lastUpdatedAt: null,
        loading: true,
      });
      try {
        const res = await api<PaperOverviewResponse>(
          `/api/quant-lab/paper/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        strategyCountRef.current = res.strategies.length;
        setOverview(res);
        setOverviewError(null);
        onOverviewMetaRef.current?.({
          strategyCount: res.strategies.length,
          lastUpdatedAt: Date.now(),
          loading: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "加载模拟盘总览失败";
        setOverviewError(msg);
        onOverviewMetaRef.current?.({
          strategyCount: strategyCountRef.current,
          lastUpdatedAt: null,
          loading: false,
        });
      } finally {
        setOverviewLoading(false);
      }
    },
    [workspaceId],
  );

  const fetchDetail = useCallback(
    async (sid: string, silent = false) => {
      if (!silent) setDetailLoading(true);
      try {
        const res = await api<PaperStrategyDetailResponse>(
          `/api/quant-lab/paper/strategy?workspaceId=${encodeURIComponent(workspaceId)}&strategy=${encodeURIComponent(sid)}`,
        );
        setDetail(res);
        setDetailError(null);
      } catch (err) {
        setDetailError(err instanceof Error ? err.message : `加载策略 ${sid} 详情失败`);
      } finally {
        setDetailLoading(false);
      }
    },
    [workspaceId],
  );

  const fetchCurves = useCallback(
    async (ids: string[], silent = false) => {
      if (!ids.length) {
        setCurvesData({ paper_only: true, curves: [] });
        return;
      }
      if (!silent) setCurvesLoading(true);
      try {
        const res = await api<PaperCurvesBatchResponse>(
          `/api/quant-lab/paper/curves?workspaceId=${encodeURIComponent(workspaceId)}&ids=${encodeURIComponent(ids.join(","))}`,
        );
        setCurvesData(res);
      } catch (err) {
        if (!silent) notifyError(err instanceof Error ? err.message : "加载多策略曲线失败");
      } finally {
        setCurvesLoading(false);
      }
    },
    [workspaceId, notifyError],
  );

  const fetchMonitorAndLogin = useCallback(
    async (silent = false) => {
      if (!silent) setMonitorLoading(true);
      try {
        const qs = new URLSearchParams({
          workspaceId,
          window: monitorFilters.window,
          kind: monitorFilters.kind,
          outcome: monitorFilters.outcome,
          source: monitorFilters.source,
          page: monitorFilters.page,
        });
        const [monRes, loginRes] = await Promise.all([
          api<PaperMonitorResponse>(`/api/quant-lab/paper/monitor?${qs.toString()}`),
          api<PaperLoginResponse>(`/api/quant-lab/paper/login?workspaceId=${encodeURIComponent(workspaceId)}`),
        ]);
        setMonitorData(monRes);
        setLoginData(loginRes);
        setMonitorError(null);
      } catch (err) {
        setMonitorError(err instanceof Error ? err.message : "加载监控与登录状态失败");
      } finally {
        setMonitorLoading(false);
      }
    },
    [workspaceId, monitorFilters],
  );

  // Initial & refreshNonce triggers
  useEffect(() => {
    void fetchOverview(refreshNonce > 0);
  }, [fetchOverview, refreshNonce]);

  useEffect(() => {
    if (paperTab === "desk" && selectedStrategy) {
      void fetchDetail(selectedStrategy, false);
    }
  }, [paperTab, selectedStrategy, fetchDetail, refreshNonce]);

  useEffect(() => {
    if (paperTab === "compare") {
      const validIds = overview
        ? compareIds.filter((id) => overview.strategies.some((s) => s.id === id))
        : compareIds;
      const target = validIds.length > 0 ? validIds : (overview?.strategies.slice(0, 5).map((s) => s.id) ?? []);
      if (target.length > 0) void fetchCurves(target, refreshNonce > 0);
    }
  }, [paperTab, compareIds, overview?.strategies.length, fetchCurves, refreshNonce]);

  useEffect(() => {
    if (paperTab === "monitor") {
      void fetchMonitorAndLogin(refreshNonce > 0);
    }
  }, [paperTab, fetchMonitorAndLogin, refreshNonce]);

  // 10s Auto-Refresh Polling (pauses cleanly when tab hidden or paused)
  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetchOverview(true);
      if (paperTab === "desk" && selectedStrategy) void fetchDetail(selectedStrategy, true);
      if (paperTab === "monitor") void fetchMonitorAndLogin(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, paperTab, selectedStrategy, fetchOverview, fetchDetail, fetchMonitorAndLogin]);

  // Lightweight Login Action Handler
  const handleLoginAction = async (action: "login" | "check" | "cancel", label: string) => {
    setLoginBusyAction(action);
    try {
      await api(`/api/quant-lab/paper/login-action?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
        body: JSON.stringify({ workspaceId, action }),
      });
      notify(`已向模拟盘发送指令：${label}`);
      await Promise.all([fetchMonitorAndLogin(true), fetchOverview(true)]);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : `${label}失败`);
    } finally {
      setLoginBusyAction(null);
    }
  };

  // ---------- Computed Views ----------
  const strategies = overview?.strategies ?? [];

  const counts = useMemo(
    () => ({
      all: strategies.length,
      "5k": strategies.filter((s) => s.group === "5k").length,
      "1k": strategies.filter((s) => s.group === "1k").length,
      new: strategies.filter((s) => s.is_new).length,
      open: strategies.filter((s) => s.positions_count > 0).length,
    }),
    [strategies],
  );

  const filteredStrategies = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = strategies.filter((s) => {
      if (group === "5k" && s.group !== "5k") return false;
      if (group === "1k" && s.group !== "1k") return false;
      if (group === "new" && !s.is_new) return false;
      if (group === "open" && s.positions_count === 0) return false;
      if (!q) return true;
      return (
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
    if (sortKey !== "default") {
      list = [...list].sort((a, b) => {
        const val = (s: PaperStrategyCard) => {
          if (sortKey === "return_pct") return s.financial.cumulative_return_pct ?? -99999;
          if (sortKey === "daily_pnl") return s.financial.daily_pnl ?? -99999;
          if (sortKey === "equity") return s.financial.equity ?? -99999;
          if (sortKey === "max_dd") return s.max_drawdown_pct ?? 99999;
          return 0;
        };
        const diff = val(a) - val(b);
        return sortAsc ? diff : -diff;
      });
    }
    return list;
  }, [strategies, group, search, sortKey, sortAsc]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortAsc((p) => !p);
    else {
      setSortKey(key);
      setSortAsc(key === "max_dd");
    }
  };

  // Top 5k performer summary
  const best5k = useMemo(() => {
    const list = strategies.filter((s) => s.group === "5k" && s.financial.cumulative_return_pct !== null);
    if (!list.length) return null;
    return [...list].sort((a, b) => (b.financial.cumulative_return_pct ?? -999) - (a.financial.cumulative_return_pct ?? -999))[0];
  }, [strategies]);

  // Filtered fills in Strategy Detail
  const latestDay = detail?.sessions[0]?.date_ny ?? null;
  const filteredFills = useMemo(() => {
    const fills = detail?.fills ?? [];
    const q = fillQuery.trim().toLowerCase();
    return fills.filter((f) => {
      if (dayScope === "today" && latestDay && f.date_ny !== latestDay) return false;
      if (sideFilter !== "ALL" && f.side !== sideFilter) return false;
      if (basisFilter === "live" && f.is_historical) return false;
      if (basisFilter === "replay" && !f.is_historical) return false;
      if (!q) return true;
      return (
        (f.symbol || "").toLowerCase().includes(q) ||
        (f.date_ny || "").includes(q) ||
        f.direction.includes(q)
      );
    });
  }, [detail?.fills, dayScope, latestDay, sideFilter, basisFilter, fillQuery]);

  const pageSize = 20;
  const totalFillPages = Math.max(1, Math.ceil(filteredFills.length / pageSize));
  const safeFillPage = Math.min(fillPage, totalFillPages);
  const visibleFills = filteredFills.slice((safeFillPage - 1) * pageSize, safeFillPage * pageSize);

  const g = overview?.global;
  const mon1h = g?.monitor_1h;
  const upcoming = g?.calendar.upcoming_events ?? [];

  const handleOpenStrategy = (sid: string) => {
    setFillPage(1);
    setHistoryTab("fills");
    setAuditOpen(false);
    onSelectStrategy(sid);
  };

  return (
    <div>
      {/* Sub-Tabs for Forward Paper Trading */}
      <div className="ql-tabs" role="tablist" aria-label="实时模拟盘视图">
        <button
          type="button"
          className={`ql-tab ${paperTab === "desk" ? "active" : ""}`}
          onClick={() => onSelectPaperTab("desk")}
        >
          <List size={15} />
          策略盯盘
          <span className="ql-tab-count">{strategies.length}</span>
        </button>
        <button
          type="button"
          className={`ql-tab ${paperTab === "compare" ? "active" : ""}`}
          onClick={() => onSelectPaperTab("compare")}
        >
          <ChartLine size={15} />
          多策略曲线对比
        </button>
        <button
          type="button"
          className={`ql-tab ${paperTab === "monitor" ? "active" : ""}`}
          onClick={() => onSelectPaperTab("monitor")}
        >
          <Pulse size={15} />
          连接与监控
          {(g?.error_count ?? 0) > 0 && <span className="ql-tab-count is-warn">{g?.error_count}</span>}
        </button>
      </div>

      {/* Slim Global Status Bar */}
      {g && (
        <div className="ql-p-global-bar">
          <div className="ql-p-global-group">
            <span className="ql-p-global-item">
              <CalendarBlank size={13} />
              <strong>美东 {g.calendar.date_ny}</strong>
              <span className={`ql-pill ${g.calendar.is_trading_day ? (g.calendar.skip_half_day ? "ql-pill-amber" : "ql-pill-green") : "ql-pill-neutral"}`}>
                {g.calendar.arrangement}
              </span>
            </span>
            {g.calendar.next_open_at && (
              <span className="ql-p-global-item ql-muted-text">
                <Clock size={12} />
                下次开盘 {fmtBeijingTime(g.calendar.next_open_at, false)}
              </span>
            )}
            {upcoming.slice(0, 2).map((ev) => (
              <span key={ev.date_ny} className="ql-pill ql-pill-amber" title={`美东 ${ev.date_ny}`}>
                {ev.tags.join("/")} {ev.date_ny.slice(5)} ({ev.days_away === 0 ? "今日" : `${ev.days_away}天后`})
              </span>
            ))}
          </div>

          <div className="ql-p-global-group">
            <button
              type="button"
              className="ql-p-chip-btn"
              onClick={() => onSelectPaperTab("monitor")}
              title={g.login.detail || "点击查看嘉信登录与接口监控"}
            >
              <span className={loginDotClass(g.login.tone)} />
              <span>{g.login.label}</span>
            </button>
            <button
              type="button"
              className="ql-p-chip-btn ql-mono"
              onClick={() => onSelectPaperTab("monitor")}
              title="近 1 小时嘉信接口成功率与 P95 耗时"
            >
              <span>API {mon1h?.success_rate !== null && mon1h?.success_rate !== undefined ? `${mon1h.success_rate}%` : "—"}</span>
              <span style={{ opacity: 0.55 }}>·</span>
              <span>P95 {fmtPaperMs(mon1h?.p95_ms)}</span>
            </button>
            <span className="ql-p-global-item ql-mono">
              持仓 <strong>{g.positions_strategies_count}</strong> · 今日成交 <strong>{g.today_fills_total}</strong>
            </span>
          </div>
        </div>
      )}

      {overviewLoading && !overview ? (
        <div className="ql-card ql-empty">正在连接本地嘉信模拟盘服务…</div>
      ) : overviewError && !overview ? (
        <div className="ql-card ql-empty" style={{ color: "var(--ql-red)" }}>
          无法连接模拟盘服务：{overviewError}
        </div>
      ) : (
        <>
          {/* ==================== SUB-TAB 1: DESK (OVERVIEW OR STRATEGY DETAIL) ==================== */}
          {paperTab === "desk" && !selectedStrategy && overview && (
            <>
              {/* 4 KPI Summary Cards */}
              <div className="ql-grid-4">
                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">模拟策略队列</span>
                    <span className="ql-pill ql-pill-accent">0s 即刻成交</span>
                  </div>
                  <div className="ql-kpi-value">
                    {g?.strategy_count ?? strategies.length}
                    <span className="ql-kpi-unit">个独立账户</span>
                  </div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      运行中 {g?.running_count ?? 0} · 持仓 {g?.positions_strategies_count ?? 0} · 异常 {g?.error_count ?? 0}
                    </span>
                    <span className="ql-kpi-foot-line">
                      $5k 组 {counts["5k"]} 个 · $1k 组 {counts["1k"]} 个
                    </span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">$5k 领跑策略</span>
                    {best5k && (
                      <span className={`ql-pill ${(best5k.financial.cumulative_return_pct ?? 0) >= 0 ? "ql-pill-green" : "ql-pill-red"}`}>
                        {fmtPaperPct(best5k.financial.cumulative_return_pct)}
                      </span>
                    )}
                  </div>
                  <div className="ql-kpi-value">{best5k ? best5k.id : "—"}</div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      {best5k ? `当前权益 ${fmtPaperUsd(best5k.financial.equity)} · 累计 ${fmtPaperUsd(best5k.financial.cumulative_pnl, true)}` : "等待首个交易日"}
                    </span>
                    <span className="ql-kpi-foot-line">
                      累计全盘成交 {g?.total_fills_all ?? 0} 笔 · 今日 {g?.today_fills_total ?? 0} 笔
                    </span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">交易日程与宏观避险</span>
                    <span className="ql-pill ql-pill-neutral">NY {g?.calendar.date_ny}</span>
                  </div>
                  <div className="ql-kpi-value" style={{ fontSize: 17 }}>
                    {g?.calendar.next_open_at ? fmtBeijingTime(g.calendar.next_open_at, false) : g?.calendar.arrangement}
                  </div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      准备窗口 {fmtBeijingTime(g?.calendar.next_prepare_at, false)}（北京）
                    </span>
                    <span className="ql-kpi-foot-line">
                      {upcoming.length > 0
                        ? `下个事件：${upcoming[0].tags.join("+")} ${upcoming[0].date_ny}`
                        : "未来 14 天无 FOMC / CPI / 半日市"}
                    </span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card" style={{ cursor: "pointer" }} onClick={() => onSelectPaperTab("monitor")}>
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">嘉信接口与会话</span>
                    <span className={`ql-pill ${g?.login.tone === "good" ? "ql-pill-green" : g?.login.tone === "warn" ? "ql-pill-amber" : "ql-pill-neutral"}`}>
                      {g?.login.label || "未知"}
                    </span>
                  </div>
                  <div className="ql-kpi-value">
                    {mon1h?.success_rate !== null && mon1h?.success_rate !== undefined ? `${mon1h.success_rate}%` : "待命"}
                    <span className="ql-kpi-unit">P95 {fmtPaperMs(mon1h?.p95_ms)}</span>
                  </div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      1h 请求 {mon1h?.total ?? 0} 次 · 异常 {mon1h?.failed ?? 0} 次
                    </span>
                    <span className="ql-kpi-foot-line">
                      上次校验 {fmtBeijingTime(g?.login.last_verified_at, false)} → 查看监控
                    </span>
                  </div>
                </div>
              </div>

              {/* Filter & View Toolbar */}
              <div className="ql-card">
                <div className="ql-p-toolbar">
                  <div className="ql-p-filter-pills">
                    {(
                      [
                        ["all", `全部 (${counts.all})`],
                        ["5k", `$5k 主力 (${counts["5k"]})`],
                        ["1k", `$1k (${counts["1k"]})`],
                        ["new", `主力新系 (${counts.new})`],
                        ["open", `有持仓 (${counts.open})`],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        className={`ql-btn ql-btn-sm ${group === k ? "ql-btn-primary" : ""}`}
                        onClick={() => setGroup(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="ql-p-toolbar-right">
                    <div className="ql-p-search">
                      <MagnifyingGlass size={13} />
                      <input
                        className="ql-input"
                        placeholder="搜索策略 / 标签…"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                      />
                    </div>

                    <select
                      className="ql-select"
                      style={{ width: 130 }}
                      value={sortKey}
                      onChange={(e) => {
                        const k = e.target.value as SortKey;
                        setSortKey(k);
                        setSortAsc(k === "max_dd");
                      }}
                    >
                      <option value="default">默认排序</option>
                      <option value="return_pct">按累计收益率</option>
                      <option value="daily_pnl">按今日盈亏</option>
                      <option value="equity">按当前权益</option>
                      <option value="max_dd">按最大回撤</option>
                    </select>

                    <div className="ql-segmented" role="group" aria-label="视图切换">
                      <button
                        type="button"
                        className={`ql-seg-btn ${viewMode === "table" ? "active" : ""}`}
                        onClick={() => setViewMode("table")}
                        title="表格横向对比"
                      >
                        <List size={13} />
                      </button>
                      <button
                        type="button"
                        className={`ql-seg-btn ${viewMode === "cards" ? "active" : ""}`}
                        onClick={() => setViewMode("cards")}
                        title="卡片视图"
                      >
                        <SquaresFour size={13} />
                      </button>
                    </div>
                  </div>
                </div>

                {viewMode === "table" ? (
                  <div className="ql-table-wrap">
                    <table className="ql-table">
                      <thead>
                        <tr>
                          <th>策略 & 标签</th>
                          <th>状态</th>
                          <th className="ql-num" style={{ cursor: "pointer" }} onClick={() => toggleSort("equity")}>
                            当前权益
                          </th>
                          <th className="ql-num" style={{ cursor: "pointer" }} onClick={() => toggleSort("daily_pnl")}>
                            今日盈亏
                          </th>
                          <th className="ql-num" style={{ cursor: "pointer" }} onClick={() => toggleSort("return_pct")}>
                            累计盈亏 / 收益
                          </th>
                          <th className="ql-num" style={{ cursor: "pointer" }} onClick={() => toggleSort("max_dd")}>
                            最大回撤
                          </th>
                          <th>近期走势</th>
                          <th className="ql-num">持仓 / 成交</th>
                          <th>预算 / 宏观</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredStrategies.length === 0 ? (
                          <tr>
                            <td colSpan={9} className="ql-empty">
                              没有符合筛选条件的策略。
                            </td>
                          </tr>
                        ) : (
                          filteredStrategies.map((s) => {
                            const f = s.financial;
                            const positive =
                              f.cumulative_pnl === null ? null : f.cumulative_pnl > 0 ? true : f.cumulative_pnl < 0 ? false : null;
                            const isLiveMirror = s.id === "V7832";
                            return (
                              <tr
                                key={s.id}
                                className={isLiveMirror ? "ql-p-live-row" : ""}
                                style={{ cursor: "pointer" }}
                                onClick={() => handleOpenStrategy(s.id)}
                              >
                                <td>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                    <strong className="ql-mono" style={{ fontSize: 13.5 }}>
                                      {s.id}
                                    </strong>
                                    {s.tags.map((t) => (
                                      <span
                                        key={t}
                                        className={`ql-pill ${
                                          t === "实盘同款"
                                            ? "ql-pill-green"
                                            : t === "0s 即刻"
                                              ? "ql-pill-accent"
                                              : "ql-pill-neutral"
                                        }`}
                                      >
                                        {t}
                                      </span>
                                    ))}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: "var(--ql-muted)", marginTop: 2 }}>
                                    {s.description}
                                  </div>
                                </td>
                                <td>
                                  <span className={runStatePillClass(s.run_state, s.has_error)}>{s.run_state_label}</span>
                                  {s.account_pending && s.start_date_ny && (
                                    <div className="ql-mono" style={{ fontSize: 11, color: "var(--ql-muted)", marginTop: 3 }}>
                                      起 {s.start_date_ny}
                                    </div>
                                  )}
                                </td>
                                <td className="ql-num">
                                  <strong>{fmtPaperUsd(f.equity)}</strong>
                                  <div style={{ fontSize: 11, color: "var(--ql-muted)" }}>
                                    本金 {fmtPaperUsdCompact(f.account_initial_cash)}
                                  </div>
                                </td>
                                <td className={`ql-num ${paperPnlClass(f.daily_pnl)}`}>
                                  <strong>{fmtPaperUsd(f.daily_pnl, true)}</strong>
                                  <div style={{ fontSize: 11 }}>{fmtPaperPct(f.daily_return_pct)}</div>
                                </td>
                                <td className={`ql-num ${paperPnlClass(f.cumulative_pnl)}`}>
                                  <strong>{fmtPaperUsd(f.cumulative_pnl, true)}</strong>
                                  <div style={{ fontSize: 11 }}>{fmtPaperPct(f.cumulative_return_pct)}</div>
                                </td>
                                <td className="ql-num" style={{ color: (s.max_drawdown_pct ?? 0) > 0 ? "var(--ql-red)" : "var(--ql-muted)" }}>
                                  {s.max_drawdown_pct ? `−${s.max_drawdown_pct.toFixed(2)}%` : "0.00%"}
                                  <div style={{ fontSize: 11, color: "var(--ql-muted)" }}>
                                    {s.win_days}胜/{s.loss_days}负
                                  </div>
                                </td>
                                <td>
                                  <PaperSparkline points={s.sparkline} positive={positive} />
                                </td>
                                <td className="ql-num">
                                  <div>
                                    {s.positions_count > 0 ? (
                                      <span className="ql-pill ql-pill-green">{s.positions_count} 持仓</span>
                                    ) : (
                                      <span style={{ color: "var(--ql-muted)", fontSize: 12 }}>空仓</span>
                                    )}
                                  </div>
                                  <div style={{ fontSize: 11, color: "var(--ql-muted)", marginTop: 2 }}>
                                    共 {s.total_fills_count} 笔
                                  </div>
                                </td>
                                <td>
                                  <div className="ql-mono" style={{ fontSize: 12 }}>
                                    日预算 {fmtPaperUsdCompact(s.daily_target_budget)}
                                  </div>
                                  <div style={{ fontSize: 11, color: s.macro.skips_today ? "var(--ql-amber)" : "var(--ql-muted)", marginTop: 2 }}>
                                    {s.macro.skips_today
                                      ? `今日跳过: ${s.macro.skips_today_reason}`
                                      : s.macro.skips_fomc && s.macro.skips_cpi
                                        ? "避 FOMC+CPI"
                                        : s.macro.skips_cpi
                                          ? "避 CPI"
                                          : s.macro.skips_fomc
                                            ? "避 FOMC"
                                            : "常规日运行"}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="ql-p-card-grid">
                    {filteredStrategies.map((s) => {
                      const f = s.financial;
                      const positive =
                        f.cumulative_pnl === null ? null : f.cumulative_pnl > 0 ? true : f.cumulative_pnl < 0 ? false : null;
                      return (
                        <div
                          key={s.id}
                          className={`ql-p-strategy-card ${s.id === "V7832" ? "is-live-mirror" : ""}`}
                          onClick={() => handleOpenStrategy(s.id)}
                        >
                          <div className="ql-p-sc-head">
                            <div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <strong className="ql-mono" style={{ fontSize: 15 }}>
                                  {s.id}
                                </strong>
                                <span className={runStatePillClass(s.run_state, s.has_error)}>{s.run_state_label}</span>
                              </div>
                              <div style={{ fontSize: 11.5, color: "var(--ql-muted)", marginTop: 3 }}>{s.description}</div>
                            </div>
                            <PaperSparkline points={s.sparkline} positive={positive} width={72} height={24} />
                          </div>
                          <div className="ql-p-sc-metrics">
                            <div>
                              <span className="ql-metric-tile-label">当前权益</span>
                              <strong className="ql-mono">{fmtPaperUsd(f.equity)}</strong>
                            </div>
                            <div>
                              <span className="ql-metric-tile-label">累计收益</span>
                              <strong className={`ql-mono ${paperPnlClass(f.cumulative_pnl)}`}>
                                {fmtPaperPct(f.cumulative_return_pct)}
                              </strong>
                            </div>
                            <div>
                              <span className="ql-metric-tile-label">今日盈亏</span>
                              <strong className={`ql-mono ${paperPnlClass(f.daily_pnl)}`}>
                                {fmtPaperUsd(f.daily_pnl, true)}
                              </strong>
                            </div>
                          </div>
                          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 10 }}>
                            {s.tags.map((t) => (
                              <span key={t} className={`ql-pill ${t === "实盘同款" ? "ql-pill-green" : t === "0s 即刻" ? "ql-pill-accent" : "ql-pill-neutral"}`}>
                                {t}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== SUB-TAB 1B: STRATEGY DETAIL VIEW (FULL V2 RICHNESS) ==================== */}
          {paperTab === "desk" && selectedStrategy && (
            <div>
              {/* Mobile Quick-Switcher Strip */}
              <div className="ql-p-mobile-strip">
                <button type="button" className="ql-btn ql-btn-sm" onClick={() => onSelectStrategy(null)}>
                  <ArrowLeft size={13} /> 全部
                </button>
                {(detail?.strategies_nav || strategies.map((s) => ({
                  id: s.id,
                  cumulative_return_pct: s.financial.cumulative_return_pct,
                }))).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`ql-btn ql-btn-sm ${item.id === selectedStrategy ? "ql-btn-primary" : ""}`}
                    onClick={() => handleOpenStrategy(item.id)}
                  >
                    <span className="ql-mono">{item.id}</span>
                    <span className="ql-mono" style={{ opacity: 0.85 }}>
                      {fmtPaperPct(item.cumulative_return_pct, 1)}
                    </span>
                  </button>
                ))}
              </div>

              <div className="ql-p-detail-layout">
                {/* Left Sticky Sidebar for 1-Click Switching Across All 14 Strategies */}
                <aside className="ql-p-sidebar" aria-label="策略快速切换">
                  <div className="ql-p-sidebar-head">
                    <button type="button" className="ql-btn ql-btn-sm ql-btn-ghost" onClick={() => onSelectStrategy(null)}>
                      <ArrowLeft size={13} /> 全部策略 ({detail?.strategies_nav.length ?? strategies.length})
                    </button>
                  </div>
                  <div className="ql-p-sidebar-list">
                    {(detail?.strategies_nav ?? []).map((item) => {
                      const active = item.id === selectedStrategy;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={`ql-p-sidebar-item ${active ? "active" : ""}`}
                          onClick={() => handleOpenStrategy(item.id)}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div className="ql-mono" style={{ display: "flex", alignItems: "center", gap: 5, fontWeight: 650, fontSize: 12.5 }}>
                              <span>{item.id}</span>
                              {item.positions_count > 0 && <span className="ql-dot ql-dot-green" title="持仓中" />}
                              {item.has_error && <span className="ql-dot ql-dot-red" title="有异常" />}
                            </div>
                            <div className="ql-p-sidebar-sub">{item.tags.slice(0, 2).join(" · ") || item.run_state_label}</div>
                          </div>
                          <div style={{ textAlign: "right", flexShrink: 0 }}>
                            <div className="ql-mono" style={{ fontSize: 12, fontWeight: 600 }}>
                              {fmtPaperUsd(item.equity, false, 0)}
                            </div>
                            <div className={`ql-mono ${paperPnlClass(item.cumulative_pnl)}`} style={{ fontSize: 11 }}>
                              {fmtPaperPct(item.cumulative_return_pct, 1)}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                {/* Main Strategy Detail Column */}
                <div className="ql-p-detail-main">
                  {detailLoading && !detail ? (
                    <div className="ql-card ql-empty">正在加载策略 {selectedStrategy} 详情…</div>
                  ) : detailError && !detail ? (
                    <div className="ql-card ql-empty" style={{ color: "var(--ql-red)" }}>
                      {detailError}
                    </div>
                  ) : detail ? (
                    <>
                      {/* Strategy Header Card */}
                      <div className="ql-card">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                          <div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                              <h2 className="ql-mono" style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>
                                {detail.strategy_id}
                              </h2>
                              <span className={runStatePillClass(detail.run_state, false)}>{detail.run_state_label}</span>
                              {detail.meta.macro.skips_today ? (
                                <span className="ql-pill ql-pill-amber">
                                  <CalendarBlank size={12} /> 今日自动跳过 · {detail.meta.macro.skips_today_reason}
                                </span>
                              ) : (
                                <span className="ql-pill ql-pill-neutral">
                                  {detail.meta.macro.skips_fomc && detail.meta.macro.skips_cpi
                                    ? "避 FOMC + CPI + 半日市"
                                    : detail.meta.macro.skips_cpi
                                      ? "避 CPI + 半日市"
                                      : detail.meta.macro.skips_fomc
                                        ? "避 FOMC + 半日市"
                                        : "仅避半日市"}
                                </span>
                              )}
                            </div>
                            <p style={{ fontSize: 12.5, color: "var(--ql-secondary)", marginTop: 6 }}>{detail.meta.description}</p>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8 }}>
                              {detail.meta.tags.map((t) => (
                                <span
                                  key={t}
                                  className={`ql-pill ${t === "实盘同款" ? "ql-pill-green" : t === "0s 即刻" ? "ql-pill-accent" : "ql-pill-neutral"}`}
                                >
                                  {t}
                                </span>
                              ))}
                            </div>
                          </div>
                          <div style={{ textAlign: "right", fontSize: 12, color: "var(--ql-muted)" }}>
                            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                              <Clock size={12} /> 心跳（北京）：{fmtBeijingTime(detail.heartbeat_at)}
                            </div>
                            <div className="ql-mono" style={{ marginTop: 4 }}>
                              最近分钟：{fmtBeijingTime(detail.last_bar_end)}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Notices Banner */}
                      {detail.notices.length > 0 && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {detail.notices.map((n, idx) => (
                            <div key={`${n.code}-${idx}`} className={`ql-p-notice is-${n.level}`}>
                              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                                {n.level === "info" ? (
                                  <Info size={15} style={{ marginTop: 2, flexShrink: 0, color: "var(--ql-accent)" }} />
                                ) : (
                                  <Warning
                                    size={15}
                                    style={{
                                      marginTop: 2,
                                      flexShrink: 0,
                                      color: n.level === "error" ? "var(--ql-red)" : "var(--ql-amber)",
                                    }}
                                  />
                                )}
                                <div>
                                  <strong style={{ fontSize: 13 }}>{n.title}</strong>
                                  <div style={{ fontSize: 12.5, color: "var(--ql-secondary)", marginTop: 2 }}>{n.body}</div>
                                </div>
                              </div>
                              {n.action_route === "/login" && (
                                <button type="button" className="ql-btn ql-btn-sm" onClick={() => onSelectPaperTab("monitor")}>
                                  {n.action_label || "查看连接"}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {/* 4 Primary KPI Cards */}
                      <div className="ql-grid-4" style={{ marginBottom: 0 }}>
                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">当前模拟权益</span>
                            <span className="ql-mono" style={{ fontSize: 11, color: "var(--ql-muted)" }}>
                              本金 {fmtPaperUsdCompact(detail.financial.account_initial_cash)}
                            </span>
                          </div>
                          <div className="ql-kpi-value">{fmtPaperUsd(detail.financial.equity)}</div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">可用现金 {fmtPaperUsd(detail.financial.cash)}</span>
                            {detail.financial.valuation_stale && (
                              <span className="ql-kpi-foot-line" style={{ color: "var(--ql-amber)" }}>
                                部分持仓估值过时
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">账户累计盈亏</span>
                            <span className="ql-mono" style={{ fontSize: 11, color: "var(--ql-muted)" }}>
                              回撤 {detail.performance.max_drawdown_pct ? `−${detail.performance.max_drawdown_pct.toFixed(2)}%` : "0.00%"}
                            </span>
                          </div>
                          <div className={`ql-kpi-value ${paperPnlClass(detail.financial.cumulative_pnl)}`}>
                            {fmtPaperUsd(detail.financial.cumulative_pnl, true)}
                          </div>
                          <div className="ql-kpi-foot">
                            <span className={`ql-kpi-foot-line ${paperPnlClass(detail.financial.cumulative_return_pct)}`}>
                              收益率 {fmtPaperPct(detail.financial.cumulative_return_pct)} · 胜 {detail.performance.win_days} / 负 {detail.performance.loss_days} 日
                            </span>
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">本交易日总盈亏</span>
                            <span className="ql-mono" style={{ fontSize: 11, color: "var(--ql-muted)" }}>
                              起始 {fmtPaperUsd(detail.financial.opening_cash)}
                            </span>
                          </div>
                          <div className={`ql-kpi-value ${paperPnlClass(detail.financial.daily_pnl)}`}>
                            {fmtPaperUsd(detail.financial.daily_pnl, true)}
                          </div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">
                              已实现 {fmtPaperUsd(detail.financial.realized_pnl, true)} · {fmtPaperPct(detail.financial.daily_return_pct)}
                            </span>
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">今日目标预算</span>
                            {detail.budget.put_weight_percent !== undefined && (
                              <span className="ql-pill ql-pill-accent">
                                Put {detail.budget.put_weight_percent === null ? "待10:00" : `${detail.budget.put_weight_percent}%`}
                              </span>
                            )}
                          </div>
                          <div className="ql-kpi-value">{fmtPaperUsd(detail.budget.daily_target_budget)}</div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">
                              {detail.budget.put_budget !== null && detail.budget.put_budget !== undefined
                                ? `Put 额度 ${fmtPaperUsd(detail.budget.put_budget)}`
                                : `累计手续费 ${fmtPaperUsd(detail.performance.total_fees)}`}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Interactive Equity & Daily PnL Chart */}
                      <div className="ql-card">
                        <div className="ql-card-title">
                          <div>
                            <span>净值与每日盈亏走势</span>
                            <span style={{ marginLeft: 10, fontSize: 12, fontWeight: 400, color: "var(--ql-muted)" }}>
                              {detail.performance.sessions_count} 个交易日 · 累计 {detail.performance.total_fills} 笔成交 · 费用 {fmtPaperUsd(detail.performance.total_fees)}
                            </span>
                          </div>
                          <div className="ql-segmented">
                            {(
                              [
                                ["equity", "净值 ($)"],
                                ["return", "收益率 (%)"],
                                ["daily", "每日盈亏"],
                              ] as const
                            ).map(([m, lbl]) => (
                              <button
                                key={m}
                                type="button"
                                className={`ql-seg-btn ${singleChartMode === m ? "active" : ""}`}
                                onClick={() => setSingleChartMode(m)}
                              >
                                {lbl}
                              </button>
                            ))}
                          </div>
                        </div>
                        <PaperEquityChart
                          points={detail.equity_curve}
                          principal={detail.financial.account_initial_cash}
                          mode={singleChartMode}
                        />
                      </div>

                      {/* Intraday Market & Positions Split */}
                      <div className="ql-p-split-60-40">
                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span>盘中行情与信号进度</span>
                            {(() => {
                              const covPct =
                                detail.market.expected_minutes && detail.market.expected_minutes > 0
                                  ? Math.min(100, Math.round((detail.market.processed_minutes / detail.market.expected_minutes) * 100))
                                  : detail.market.coverage_complete
                                    ? 100
                                    : 0;
                              return (
                                <span className={`ql-pill ${detail.market.coverage_complete ? "ql-pill-green" : "ql-pill-neutral"}`}>
                                  {detail.market.coverage_complete ? "分钟完整" : `进度 ${covPct}%`}
                                </span>
                              );
                            })()}
                          </div>

                          <PaperOrRuler
                            symbol={detail.market.primary_symbol}
                            orLow={detail.market.or_low}
                            orHigh={detail.market.or_high}
                            vwap={detail.market.vwap}
                            lastClose={detail.market.last_close}
                          />

                          <div style={{ marginTop: 12 }}>
                            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--ql-secondary)", marginBottom: 4 }}>
                              <span>完整分钟覆盖进度</span>
                              <span className="ql-mono">
                                {detail.market.processed_minutes} / {detail.market.expected_minutes ?? "—"} 分钟
                                {detail.market.replayed_minutes > 0 ? `（含回放 ${detail.market.replayed_minutes}）` : ""}
                              </span>
                            </div>
                            <div className="ql-progress-track">
                              <div
                                className="ql-progress-fill"
                                style={{
                                  width: `${
                                    detail.market.expected_minutes && detail.market.expected_minutes > 0
                                      ? Math.min(100, Math.round((detail.market.processed_minutes / detail.market.expected_minutes) * 100))
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>

                          <div className="ql-p-facts" style={{ marginTop: 12 }}>
                            <div className="ql-metric-tile">
                              <div className="ql-metric-tile-label">触发信号数</div>
                              <div className="ql-metric-tile-val">{detail.market.signals_since_start}</div>
                            </div>
                            <div className="ql-metric-tile">
                              <div className="ql-metric-tile-label">历史预热跳过</div>
                              <div className="ql-metric-tile-val">{detail.market.historical_signals_skipped}</div>
                            </div>
                            <div className="ql-metric-tile">
                              <div className="ql-metric-tile-label">执行延迟口径</div>
                              <div className="ql-metric-tile-val" style={{ fontSize: 13 }}>
                                {detail.immediate_fill ? "0s 即刻" : "60s 延迟"}
                              </div>
                            </div>
                          </div>

                          {detail.market.rebound && (
                            <div className="ql-p-notice is-info" style={{ marginTop: 12 }}>
                              <div>
                                <strong style={{ fontSize: 12.5 }}>急跌反弹暂停门控（{detail.market.rebound.state || "待判断"}）</strong>
                                <div style={{ fontSize: 12, color: "var(--ql-secondary)", marginTop: 2 }}>
                                  {detail.market.rebound.date_ny
                                    ? `美东 ${detail.market.rebound.date_ny} · 开盘 ${fmtPaperUsd(Number(detail.market.rebound.open))} · 前高 ${fmtPaperUsd(Number(detail.market.rebound.high))} (${detail.market.rebound.high_day}) · 低点 ${fmtPaperUsd(Number(detail.market.rebound.low))} (${detail.market.rebound.low_day})`
                                    : "等待 30 个交易日历史收盘价与开盘首分钟。"}
                                </div>
                              </div>
                            </div>
                          )}

                          {detail.market.lanes && Object.keys(detail.market.lanes).length > 0 && (
                            <div className="ql-grid-2" style={{ marginTop: 12, marginBottom: 0 }}>
                              {Object.entries(detail.market.lanes).map(([side, lane]) => (
                                <div key={side} className="ql-metric-tile">
                                  <div className="ql-metric-tile-label" style={{ fontWeight: 600 }}>
                                    {(lane.ticker ? `${lane.ticker} ` : "") + side.toUpperCase()} 通道
                                  </div>
                                  <div className="ql-mono" style={{ fontSize: 12.5, marginTop: 4 }}>
                                    信号 {lane.signals} · 通过 {lane.gate_allowed} · 开仓 {lane.entries}
                                  </div>
                                  {lane.last_failure && (
                                    <div style={{ fontSize: 11, color: "var(--ql-muted)", marginTop: 2 }}>
                                      最近过滤：{lane.last_failure}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Current Positions & Open Orders */}
                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span className="ql-card-title-left">
                              <Stack size={15} />
                              <span>当前模拟持仓与挂单</span>
                            </span>
                            <span className={`ql-pill ${detail.positions.length > 0 ? "ql-pill-green" : "ql-pill-neutral"}`}>
                              {detail.positions.length > 0 ? `${detail.positions.length} 个持仓` : "当前空仓"}
                            </span>
                          </div>

                          {detail.positions.length === 0 ? (
                            <div className="ql-empty" style={{ padding: "24px 10px" }}>
                              当前无持仓合约，等待下一交易日或符合规则的新信号。
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                              {detail.positions.map((pos) => {
                                const parsed = parseOptionSymbolFriendly(pos.symbol);
                                const unrl =
                                  pos.entry_price != null && pos.mark != null
                                    ? (pos.mark - pos.entry_price) * pos.quantity * 100
                                    : null;
                                return (
                                  <div key={pos.symbol} className="ql-metric-tile">
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                        <span className={`ql-pill ${parsed.side === "PUT" ? "ql-pill-red" : "ql-pill-green"}`}>
                                          {parsed.side || "OPT"}
                                        </span>
                                        <strong className="ql-mono" style={{ fontSize: 12.5 }}>
                                          {parsed.root} {parsed.expiry} ${parsed.strike}
                                        </strong>
                                      </div>
                                      <strong className="ql-mono">{pos.quantity} 张</strong>
                                    </div>
                                    <div
                                      className="ql-mono"
                                      style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--ql-secondary)", marginTop: 6 }}
                                    >
                                      <span>均价 {fmtPaperUsd(pos.entry_price)}</span>
                                      <span>
                                        估值 {fmtPaperUsd(pos.mark)}
                                        {pos.mark_stale && <span style={{ color: "var(--ql-amber)" }}> (过时)</span>}
                                      </span>
                                      {unrl !== null && <span className={paperPnlClass(unrl)}>{fmtPaperUsd(unrl, true)}</span>}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          <div
                            style={{
                              marginTop: 14,
                              paddingTop: 10,
                              borderTop: "1px solid var(--ql-border)",
                              display: "flex",
                              justifyContent: "space-between",
                              fontSize: 12,
                              color: "var(--ql-secondary)",
                            }}
                          >
                            <span>未完成模拟委托</span>
                            <strong className="ql-mono">{detail.open_orders.length} 笔</strong>
                          </div>
                          {detail.open_orders.length > 0 && (
                            <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                              {detail.open_orders.map((o, i) => (
                                <div key={o.id || i} className="ql-metric-tile ql-mono" style={{ fontSize: 11.5 }}>
                                  {o.symbol} · {o.quantity} 张 · {o.status}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Fills & Daily Sessions History Card */}
                      <div className="ql-card">
                        <div className="ql-p-toolbar" style={{ marginBottom: 10 }}>
                          <div className="ql-segmented">
                            <button
                              type="button"
                              className={`ql-seg-btn ${historyTab === "fills" ? "active" : ""}`}
                              onClick={() => setHistoryTab("fills")}
                            >
                              成交明细 ({detail.fills.length})
                            </button>
                            <button
                              type="button"
                              className={`ql-seg-btn ${historyTab === "sessions" ? "active" : ""}`}
                              onClick={() => setHistoryTab("sessions")}
                            >
                              按日汇总 ({detail.sessions.length})
                            </button>
                            {detail.backfill && (
                              <button
                                type="button"
                                className={`ql-seg-btn ${historyTab === "backfill" ? "active" : ""}`}
                                onClick={() => setHistoryTab("backfill")}
                              >
                                历史补跑 ({detail.backfill.days.length} 日)
                              </button>
                            )}
                          </div>

                          {historyTab === "fills" && (
                            <div className="ql-p-toolbar-right">
                              <div className="ql-segmented">
                                <button
                                  type="button"
                                  className={`ql-seg-btn ${dayScope === "all" ? "active" : ""}`}
                                  onClick={() => {
                                    setDayScope("all");
                                    setFillPage(1);
                                  }}
                                >
                                  全部日
                                </button>
                                <button
                                  type="button"
                                  className={`ql-seg-btn ${dayScope === "today" ? "active" : ""}`}
                                  onClick={() => {
                                    setDayScope("today");
                                    setFillPage(1);
                                  }}
                                >
                                  最新日
                                </button>
                              </div>
                              <div className="ql-segmented">
                                {(["ALL", "CALL", "PUT"] as const).map((s) => (
                                  <button
                                    key={s}
                                    type="button"
                                    className={`ql-seg-btn ${sideFilter === s ? "active" : ""}`}
                                    onClick={() => {
                                      setSideFilter(s);
                                      setFillPage(1);
                                    }}
                                  >
                                    {s === "ALL" ? "全方向" : s}
                                  </button>
                                ))}
                              </div>
                              <select
                                className="ql-select"
                                style={{ width: 120 }}
                                value={basisFilter}
                                onChange={(e) => {
                                  setBasisFilter(e.target.value as "all" | "live" | "replay");
                                  setFillPage(1);
                                }}
                              >
                                <option value="all">全部来源</option>
                                <option value="live">仅实时报价</option>
                                <option value="replay">仅历史近似</option>
                              </select>
                              <div className="ql-p-search">
                                <MagnifyingGlass size={13} />
                                <input
                                  className="ql-input"
                                  placeholder="搜合约 / 日期…"
                                  value={fillQuery}
                                  onChange={(e) => {
                                    setFillQuery(e.target.value);
                                    setFillPage(1);
                                  }}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        {historyTab === "fills" && (
                          <>
                            <div className="ql-table-wrap">
                              <table className="ql-table">
                                <thead>
                                  <tr>
                                    <th>美东日期</th>
                                    <th>北京时间</th>
                                    <th>方向</th>
                                    <th>合约</th>
                                    <th className="ql-num">张数</th>
                                    <th className="ql-num">成交价</th>
                                    <th className="ql-num">费用</th>
                                    <th>价格来源</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {visibleFills.length === 0 ? (
                                    <tr>
                                      <td colSpan={8} className="ql-empty">
                                        当前筛选下暂无模拟成交记录；等待符合规则的新信号。
                                      </td>
                                    </tr>
                                  ) : (
                                    visibleFills.map((f, idx) => (
                                      <tr key={`${f.date_ny}-${f.symbol}-${idx}`}>
                                        <td className="ql-mono">{f.date_ny || "—"}</td>
                                        <td className="ql-mono">{f.displayed_bj}</td>
                                        <td>
                                          <span className={`ql-pill ${f.action === "BUY" ? "ql-pill-green" : "ql-pill-red"}`}>
                                            {f.direction}
                                          </span>
                                        </td>
                                        <td className="ql-mono" style={{ fontSize: 12 }}>
                                          {f.symbol}
                                        </td>
                                        <td className="ql-num">{f.quantity}</td>
                                        <td className="ql-num">{fmtPaperUsd(f.price)}</td>
                                        <td className="ql-num">{fmtPaperUsd(f.fee)}</td>
                                        <td>
                                          <span className={`ql-pill ${f.is_historical ? "ql-pill-amber" : "ql-pill-neutral"}`}>
                                            {f.basis_label}
                                          </span>
                                        </td>
                                      </tr>
                                    ))
                                  )}
                                </tbody>
                              </table>
                            </div>
                            {totalFillPages > 1 && (
                              <div className="ql-p-pager">
                                <button
                                  type="button"
                                  className="ql-btn ql-btn-sm"
                                  disabled={safeFillPage <= 1}
                                  onClick={() => setFillPage((p) => Math.max(1, p - 1))}
                                >
                                  上一页
                                </button>
                                <span className="ql-mono" style={{ fontSize: 12, color: "var(--ql-muted)" }}>
                                  第 {safeFillPage} / {totalFillPages} 页（共 {filteredFills.length} 笔）
                                </span>
                                <button
                                  type="button"
                                  className="ql-btn ql-btn-sm"
                                  disabled={safeFillPage >= totalFillPages}
                                  onClick={() => setFillPage((p) => Math.min(totalFillPages, p + 1))}
                                >
                                  下一页
                                </button>
                              </div>
                            )}
                          </>
                        )}

                        {historyTab === "sessions" && (
                          <div className="ql-table-wrap">
                            <table className="ql-table">
                              <thead>
                                <tr>
                                  <th>美东交易日</th>
                                  <th>状态</th>
                                  <th className="ql-num">日初资金</th>
                                  <th className="ql-num">日终现金</th>
                                  <th className="ql-num">当日已实现盈亏</th>
                                  <th className="ql-num">手续费</th>
                                  <th className="ql-num">成交笔数</th>
                                </tr>
                              </thead>
                              <tbody>
                                {detail.sessions.length === 0 ? (
                                  <tr>
                                    <td colSpan={7} className="ql-empty">
                                      尚无已记录的交易日台账。
                                    </td>
                                  </tr>
                                ) : (
                                  detail.sessions.map((s) => (
                                    <tr key={s.date_ny}>
                                      <td className="ql-mono">
                                        <strong>{s.date_ny}</strong>
                                      </td>
                                      <td>
                                        <span className="ql-pill ql-pill-neutral">{s.run_state_label || s.run_state || "—"}</span>
                                      </td>
                                      <td className="ql-num">{fmtPaperUsd(s.initial_cash)}</td>
                                      <td className="ql-num">{fmtPaperUsd(s.cash)}</td>
                                      <td className={`ql-num ${paperPnlClass(s.realized_pnl)}`}>{fmtPaperUsd(s.realized_pnl, true)}</td>
                                      <td className="ql-num">{fmtPaperUsd(s.fees)}</td>
                                      <td className="ql-num">{s.fills_count}</td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        )}

                        {historyTab === "backfill" && detail.backfill && (
                          <div>
                            <div className="ql-p-notice is-info" style={{ marginBottom: 10 }}>
                              <div>
                                <strong style={{ fontSize: 12.5 }}>
                                  历史补跑区间：{detail.backfill.start_date_ny} → {detail.backfill.end_date_ny}（{detail.backfill.trading_days} 个交易日）
                                </strong>
                                <div style={{ fontSize: 12, color: "var(--ql-secondary)", marginTop: 2 }}>
                                  来源：{detail.backfill.data_source} · 期末现金 {fmtPaperUsd(Number(detail.backfill.ending_cash))} · 净盈亏{" "}
                                  {fmtPaperUsd(Number(detail.backfill.net_pnl), true)} · 共 {detail.backfill.trades} 笔
                                </div>
                              </div>
                            </div>
                            <div className="ql-table-wrap">
                              <table className="ql-table">
                                <thead>
                                  <tr>
                                    <th>美东日期</th>
                                    <th className="ql-num">分钟</th>
                                    <th className="ql-num">Call / Put 信号</th>
                                    <th className="ql-num">成交</th>
                                    <th className="ql-num">已实现盈亏</th>
                                    <th>说明</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {detail.backfill.days.map((d) => (
                                    <tr key={d.date_ny}>
                                      <td className="ql-mono">{d.date_ny}</td>
                                      <td className="ql-num">{d.minutes}</td>
                                      <td className="ql-num">
                                        {d.call_signals} / {d.put_signals}
                                      </td>
                                      <td className="ql-num">{d.trades}</td>
                                      <td className={`ql-num ${paperPnlClass(Number(d.realized_pnl))}`}>
                                        {fmtPaperUsd(Number(d.realized_pnl), true)}
                                      </td>
                                      <td style={{ fontSize: 12, color: "var(--ql-muted)" }}>{d.reason || "—"}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Collapsible Frozen Source & Auto-Schedule Audit Accordion */}
                      <div className="ql-card" style={{ padding: 0, overflow: "hidden" }}>
                        <button
                          type="button"
                          className="ql-p-accordion-btn"
                          onClick={() => setAuditOpen((v) => !v)}
                        >
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 7, fontWeight: 600, fontSize: 13 }}>
                            <ShieldCheck size={15} color="var(--ql-green)" />
                            冻结源码校验与自动模拟安排（只读审计信息）
                          </span>
                          {auditOpen ? <CaretUp size={14} /> : <CaretDown size={14} />}
                        </button>
                        {auditOpen && (
                          <div className="ql-p-accordion-body">
                            <div className="ql-p-kv-row">
                              <span>策略冻结版本</span>
                              <span className="ql-mono">{detail.meta.version || "—"}</span>
                            </div>
                            <div className="ql-p-kv-row">
                              <span>源码 SHA-256</span>
                              <span className="ql-mono" style={{ fontSize: 11.5 }}>{detail.meta.source_sha256 || "—"}</span>
                            </div>
                            <div className="ql-p-kv-row">
                              <span>模拟执行模型</span>
                              <span>
                                {detail.immediate_fill
                                  ? "仅本地模拟（不提交嘉信真实订单）；0s 即刻成交（无 60s 延迟），买 ask+$0.01 / 卖 bid−$0.01，单边费用 $0.8775/张"
                                  : "仅本地模拟；下一分钟延迟成交，买 ask+$0.01 / 卖 bid−$0.01，单边费用 $0.8775/张"}
                              </span>
                            </div>
                            {detail.automation && (
                              <>
                                <div className="ql-p-kv-row">
                                  <span>自动模拟状态</span>
                                  <span>{String(detail.automation.message || "—")}</span>
                                </div>
                                <div className="ql-p-kv-row">
                                  <span>下次准备 / 开盘（北京）</span>
                                  <span className="ql-mono">
                                    {fmtBeijingTime(detail.automation.next_prepare_at as string, false)} /{" "}
                                    {fmtBeijingTime(detail.automation.next_open_at as string, false)}
                                  </span>
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          {/* ==================== SUB-TAB 2: MULTI-STRATEGY CURVE COMPARE ==================== */}
          {paperTab === "compare" && overview && (
            <>
              <div className="ql-card">
                <div className="ql-card-title">
                  <span className="ql-card-title-left">
                    <span>多模拟盘策略叠加对比</span>
                    <span className="ql-pill ql-pill-neutral">已选 {compareIds.length} / 6</span>
                    <span className="ql-pill ql-pill-accent">嘉信实时 0s 模拟口径</span>
                  </span>
                  <div className="ql-card-actions">
                    <div className="ql-segmented">
                      {(
                        [
                          ["return", "收益率 (%)"],
                          ["equity", "净值 ($)"],
                          ["drawdown", "回撤 (%)"],
                        ] as const
                      ).map(([m, lbl]) => (
                        <button
                          key={m}
                          type="button"
                          className={`ql-seg-btn ${compareMode === m ? "active" : ""}`}
                          onClick={() => setCompareMode(m)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Preset Bar + Strategy Multi-Select Chips */}
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                  <span style={{ fontSize: 12, color: "var(--ql-muted)" }}>快捷组合：</span>
                  <button
                    type="button"
                    className="ql-btn ql-btn-sm"
                    onClick={() => setCompareIds(PRESET_CORE_NEW.filter((id) => strategies.some((s) => s.id === id)))}
                  >
                    主力新系 (V7832/V7218/V7210/V7116/V7115)
                  </button>
                  <button
                    type="button"
                    className="ql-btn ql-btn-sm"
                    onClick={() => {
                      const top = [...strategies]
                        .sort((a, b) => (b.financial.cumulative_return_pct ?? -999) - (a.financial.cumulative_return_pct ?? -999))
                        .slice(0, 6)
                        .map((s) => s.id);
                      setCompareIds(top);
                    }}
                  >
                    收益率 Top 6
                  </button>
                  <button
                    type="button"
                    className="ql-btn ql-btn-sm"
                    onClick={() => setCompareIds(PRESET_LEGACY.filter((id) => strategies.some((s) => s.id === id)))}
                  >
                    旧系对照
                  </button>
                </div>

                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
                  {strategies.map((s) => {
                    const idx = compareIds.indexOf(s.id);
                    const selected = idx >= 0;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className={`ql-legend-chip ${selected ? "" : "dimmed"}`}
                        style={{
                          borderColor: selected ? PAPER_CHART_COLORS[idx % PAPER_CHART_COLORS.length] : undefined,
                          opacity: selected ? 1 : 0.7,
                        }}
                        onClick={() => {
                          setCompareIds((prev) =>
                            prev.includes(s.id)
                              ? prev.filter((x) => x !== s.id)
                              : prev.length >= 6
                                ? [...prev.slice(1), s.id]
                                : [...prev, s.id],
                          );
                        }}
                      >
                        <span
                          className="ql-legend-dot"
                          style={{
                            background: selected ? PAPER_CHART_COLORS[idx % PAPER_CHART_COLORS.length] : "var(--ql-border-strong)",
                          }}
                        />
                        <span className="ql-mono">{s.id}</span>
                        <span className={`ql-mono ${paperPnlClass(s.financial.cumulative_return_pct)}`} style={{ fontSize: 11 }}>
                          {fmtPaperPct(s.financial.cumulative_return_pct, 1)}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {curvesLoading && !curvesData ? (
                  <div className="ql-empty">正在加载所选策略净值曲线…</div>
                ) : (
                  <PaperOverlayChart curves={curvesData?.curves ?? []} mode={compareMode} />
                )}

                {curvesData && curvesData.curves.length > 0 && (
                  <div className="ql-mini-table-wrap">
                    <table className="ql-table">
                      <thead>
                        <tr>
                          <th>策略</th>
                          <th className="ql-num">初始本金</th>
                          <th className="ql-num">当前权益</th>
                          <th className="ql-num">累计盈亏</th>
                          <th className="ql-num">累计收益率</th>
                          <th className="ql-num">今日盈亏</th>
                          <th className="ql-num">最大回撤</th>
                          <th className="ql-num">交易日 / 胜负 / 成交</th>
                        </tr>
                      </thead>
                      <tbody>
                        {curvesData.curves.map((c, idx) => (
                          <tr
                            key={c.id}
                            style={{ cursor: "pointer" }}
                            onClick={() => {
                              onSelectPaperTab("desk");
                              handleOpenStrategy(c.id);
                            }}
                          >
                            <td>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                                <span className="ql-legend-dot" style={{ background: PAPER_CHART_COLORS[idx % PAPER_CHART_COLORS.length] }} />
                                <strong className="ql-mono">{c.id}</strong>
                              </span>
                            </td>
                            <td className="ql-num">{fmtPaperUsdCompact(c.initial_cash)}</td>
                            <td className="ql-num">
                              <strong>{fmtPaperUsd(c.equity)}</strong>
                            </td>
                            <td className={`ql-num ${paperPnlClass(c.cumulative_pnl)}`}>{fmtPaperUsd(c.cumulative_pnl, true)}</td>
                            <td className={`ql-num ${paperPnlClass(c.cumulative_return_pct)}`}>{fmtPaperPct(c.cumulative_return_pct)}</td>
                            <td className={`ql-num ${paperPnlClass(c.daily_pnl)}`}>{fmtPaperUsd(c.daily_pnl, true)}</td>
                            <td className="ql-num" style={{ color: (c.max_drawdown_pct ?? 0) > 0 ? "var(--ql-red)" : "var(--ql-muted)" }}>
                              {c.max_drawdown_pct ? `−${c.max_drawdown_pct.toFixed(2)}%` : "0.00%"}
                            </td>
                            <td className="ql-num">
                              {c.sessions_count} 日 · {c.win_days}胜/{c.loss_days}负 · {c.total_fills} 笔
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== SUB-TAB 3: CONNECTION & MONITOR (LIGHTWEIGHT LOGIN + FULL V2 MONITOR) ==================== */}
          {paperTab === "monitor" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              {/* Section A: Lightweight Schwab Session & Login Card */}
              <div className="ql-card">
                <div className="ql-card-title">
                  <span className="ql-card-title-left">
                    <Key size={15} />
                    <span>嘉信会话与自动登录（轻量控制）</span>
                  </span>
                  {loginData?.public_login_url && (
                    <a
                      className="ql-btn ql-btn-sm"
                      href={loginData.public_login_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ArrowSquareOut size={13} />
                      打开 1126 验证浏览器 / 完整设置
                    </a>
                  )}
                </div>

                {loginData ? (
                  (() => {
                    const snap = (loginData.snapshot || {}) as Record<string, unknown>;
                    const win = (snap.window || {}) as Record<string, unknown>;
                    const saved = Boolean(snap.saved);
                    const enabled = Boolean(snap.enabled);
                    const paused = Boolean(snap.paused);
                    const browserRunning = Boolean(snap.server_browser_running);
                    const lastVerified = snap.last_verified_at as string | null | undefined;
                    const message = String(snap.message || "等待状态更新");
                    return (
                      <>
                        <div className="ql-grid-4" style={{ marginBottom: 12 }}>
                          <div className="ql-metric-tile">
                            <div className="ql-metric-tile-label">服务器加密凭据</div>
                            <div className={`ql-metric-tile-val ${saved ? "ql-pos" : ""}`} style={{ fontSize: 15 }}>
                              {saved ? "已加密保存" : "尚未保存"}
                            </div>
                          </div>
                          <div className="ql-metric-tile">
                            <div className="ql-metric-tile-label">验证浏览器</div>
                            <div className="ql-metric-tile-val" style={{ fontSize: 15 }}>
                              {browserRunning ? "运行中" : "待命"}
                            </div>
                          </div>
                          <div className="ql-metric-tile">
                            <div className="ql-metric-tile-label">最近校验（北京）</div>
                            <div className="ql-metric-tile-val" style={{ fontSize: 14 }}>
                              {fmtBeijingTime(lastVerified)}
                            </div>
                          </div>
                          <div className="ql-metric-tile">
                            <div className="ql-metric-tile-label">自动续期窗口</div>
                            <div className="ql-metric-tile-val" style={{ fontSize: 14, color: paused ? "var(--ql-amber)" : enabled ? "var(--ql-green)" : undefined }}>
                              {!enabled ? "未开启" : paused ? "已暂停（需处理）" : "已开启"}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                          <div style={{ fontSize: 12.5, color: "var(--ql-secondary)" }}>
                            <strong>{message}</strong>
                            <span style={{ marginLeft: 10, color: "var(--ql-muted)" }}>
                              下次连接窗口（北京）：{fmtBeijingTime(win.next_start_at as string, false)}
                            </span>
                          </div>
                          {loginData.can_trigger && (
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                              <button
                                type="button"
                                className="ql-btn ql-btn-sm ql-btn-primary"
                                disabled={loginBusyAction !== null}
                                onClick={() => void handleLoginAction("login", "使用已保存账号登录")}
                              >
                                触发自动登录
                              </button>
                              <button
                                type="button"
                                className="ql-btn ql-btn-sm"
                                disabled={loginBusyAction !== null}
                                onClick={() => void handleLoginAction("check", "立即检查会话")}
                              >
                                立即检查会话
                              </button>
                              <button
                                type="button"
                                className="ql-btn ql-btn-sm ql-btn-danger"
                                disabled={loginBusyAction !== null}
                                onClick={() => void handleLoginAction("cancel", "取消当前登录任务")}
                              >
                                <XCircle size={13} /> 取消任务
                              </button>
                            </div>
                          )}
                        </div>
                      </>
                    );
                  })()
                ) : (
                  <div className="ql-empty" style={{ padding: 14 }}>
                    正在读取嘉信登录状态…
                  </div>
                )}
              </div>

              {/* Section B: Full V2 Interface Monitor */}
              {monitorLoading && !monitorData ? (
                <div className="ql-card ql-empty">正在加载接口稳定性监控数据…</div>
              ) : monitorError && !monitorData ? (
                <div className="ql-card ql-empty" style={{ color: "var(--ql-red)" }}>
                  {monitorError}
                </div>
              ) : monitorData ? (
                (() => {
                  const sum = monitorData.summary;
                  const total = sum.total ?? 0;
                  const completed = total - (sum.pending ?? 0);
                  const successRate = completed > 0 ? `${((100 * (sum.success ?? 0)) / completed).toFixed(1)}%` : "—";
                  const rt = monitorData.runtime;
                  const running =
                    rt.active &&
                    rt.process_alive &&
                    rt.heartbeat_age_seconds !== null &&
                    rt.heartbeat_age_seconds !== undefined &&
                    rt.heartbeat_age_seconds <= 45;
                  const scopes = monitorData.session?.payload?.scopes || {};
                  const kindsMap = monitorData.labels?.kinds || {};
                  const outcomesMap = monitorData.labels?.outcomes || {};
                  const errorsMap = monitorData.labels?.errors || {};
                  const sourcesMap = monitorData.labels?.sources || {};
                  const updateFilter = (key: keyof MonitorFilters, val: string) =>
                    setMonitorFilters((prev) => ({ ...prev, [key]: val, ...(key !== "page" ? { page: "1" } : {}) }));

                  return (
                    <>
                      {/* Filter Toolbar */}
                      <div className="ql-card" style={{ padding: "12px 16px" }}>
                        <div className="ql-p-toolbar" style={{ marginBottom: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <div className="ql-segmented">
                              {(
                                [
                                  ["15m", "15 分钟"],
                                  ["1h", "1 小时"],
                                  ["6h", "6 小时"],
                                  ["24h", "24 小时"],
                                  ["7d", "7 天"],
                                ] as const
                              ).map(([k, lbl]) => (
                                <button
                                  key={k}
                                  type="button"
                                  className={`ql-seg-btn ${monitorFilters.window === k ? "active" : ""}`}
                                  onClick={() => updateFilter("window", k)}
                                >
                                  {lbl}
                                </button>
                              ))}
                            </div>
                            <select className="ql-select" style={{ width: 130 }} value={monitorFilters.kind} onChange={(e) => updateFilter("kind", e.target.value)}>
                              <option value="all">所有请求类型</option>
                              {Object.entries(kindsMap).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                            <select className="ql-select" style={{ width: 115 }} value={monitorFilters.outcome} onChange={(e) => updateFilter("outcome", e.target.value)}>
                              <option value="all">所有结果</option>
                              <option value="failed">仅异常</option>
                              {Object.entries(outcomesMap).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                            <select className="ql-select" style={{ width: 115 }} value={monitorFilters.source} onChange={(e) => updateFilter("source", e.target.value)}>
                              <option value="all">所有来源</option>
                              {Object.entries(sourcesMap).map(([k, v]) => (
                                <option key={k} value={k}>
                                  {v}
                                </option>
                              ))}
                            </select>
                          </div>
                          <span className="ql-mono" style={{ fontSize: 11.5, color: "var(--ql-muted)" }}>
                            滚动保留 {monitorData.retention_days} 天 · 观测于 {fmtBeijingTime(monitorData.at)}
                          </span>
                        </div>
                      </div>

                      {/* 4 Monitor KPIs */}
                      <div className="ql-grid-4" style={{ marginBottom: 0 }}>
                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">HTTP 请求总数</span>
                            <ChartBar size={14} color="var(--ql-accent)" />
                          </div>
                          <div className="ql-kpi-value">{total.toLocaleString("en-US")}</div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">{sum.operations ?? 0} 个调用批次（含授权与心跳）</span>
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">请求成功率</span>
                            {(sum.failed ?? 0) > 0 ? <Warning size={14} color="var(--ql-amber)" /> : <CheckCircle size={14} color="var(--ql-green)" />}
                          </div>
                          <div className={`ql-kpi-value ${(sum.failed ?? 0) > 0 ? "" : "ql-pos"}`}>{successRate}</div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">
                              异常 {sum.failed ?? 0} 次 · 进行中 {sum.pending ?? 0} 次
                            </span>
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">P95 请求耗时</span>
                            <Clock size={14} color="var(--ql-muted)" />
                          </div>
                          <div className="ql-kpi-value">{fmtPaperMs(sum.p95_ms)}</div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">
                              P50 {fmtPaperMs(sum.p50_ms)} · 最慢 {fmtPaperMs(sum.max_ms)}
                            </span>
                          </div>
                        </div>

                        <div className="ql-card ql-kpi-card">
                          <div className="ql-kpi-head">
                            <span className="ql-kpi-label">重试 / 限流 (429)</span>
                            <span className={`ql-pill ${running ? "ql-pill-green" : "ql-pill-neutral"}`}>
                              {running ? "主进程在线" : rt.state}
                            </span>
                          </div>
                          <div className="ql-kpi-value">
                            {sum.retries ?? 0} / {sum.rate_limited ?? 0}
                          </div>
                          <div className="ql-kpi-foot">
                            <span className="ql-kpi-foot-line">
                              最近分钟 {fmtBeijingTime(rt.bar_at, false)}（{rt.minute_samples ?? 0} 根）
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 2 SVG Bar Charts */}
                      <div className="ql-grid-2" style={{ marginBottom: 0 }}>
                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span>请求量趋势</span>
                            <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ql-muted)" }}>绿正常 / 红异常叠加</span>
                          </div>
                          <PaperMonitorBarChart
                            trend={monitorData.trend}
                            trendStart={monitorData.trend_start}
                            bucketSeconds={monitorData.trend_bucket_seconds}
                            metric="total"
                            now={monitorData.at}
                          />
                        </div>
                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span>平均响应耗时</span>
                            <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ql-muted)" }}>HTTP 全程耗时</span>
                          </div>
                          <PaperMonitorBarChart
                            trend={monitorData.trend}
                            trendStart={monitorData.trend_start}
                            bucketSeconds={monitorData.trend_bucket_seconds}
                            metric="mean_ms"
                            now={monitorData.at}
                          />
                        </div>
                      </div>

                      {/* Breakdown + Token Scopes */}
                      <div className="ql-p-split-60-40">
                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span>接口类型汇总</span>
                          </div>
                          <div className="ql-table-wrap">
                            <table className="ql-table">
                              <thead>
                                <tr>
                                  <th>请求类型</th>
                                  <th className="ql-num">次数</th>
                                  <th className="ql-num">异常</th>
                                  <th className="ql-num">平均</th>
                                  <th className="ql-num">P95</th>
                                  <th className="ql-num">最慢</th>
                                </tr>
                              </thead>
                              <tbody>
                                {monitorData.breakdown.length === 0 ? (
                                  <tr>
                                    <td colSpan={6} className="ql-empty">
                                      当前时间窗口暂无接口记录。
                                    </td>
                                  </tr>
                                ) : (
                                  monitorData.breakdown.map((row) => (
                                    <tr key={row.kind}>
                                      <td>{kindsMap[row.kind] || row.kind}</td>
                                      <td className="ql-num">{row.total}</td>
                                      <td className={`ql-num ${row.failed > 0 ? "ql-neg" : ""}`}>{row.failed}</td>
                                      <td className="ql-num">{fmtPaperMs(row.mean_ms)}</td>
                                      <td className="ql-num">{fmtPaperMs(row.p95_ms)}</td>
                                      <td className="ql-num" style={{ color: "var(--ql-muted)" }}>
                                        {fmtPaperMs(row.max_ms)}
                                      </td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="ql-card">
                          <div className="ql-card-title">
                            <span>嘉信 Token 授权缓存</span>
                            <span className={`ql-pill ${monitorData.session?.payload?.login_validated ? "ql-pill-green" : "ql-pill-neutral"}`}>
                              {monitorData.session?.payload?.login_validated ? "已校验" : "待校验"}
                            </span>
                          </div>
                          {Object.keys(scopes).length === 0 ? (
                            <div className="ql-empty" style={{ padding: 20 }}>
                              暂无 Token 缓存记录（休市或尚未同步会话）。
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                              {Object.entries(scopes).map(([name, sc]) => {
                                const rem = sc.expires_at - monitorData.at;
                                return (
                                  <div key={name} className="ql-metric-tile">
                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                      <strong className="ql-mono" style={{ fontSize: 12 }}>
                                        {name}
                                      </strong>
                                      <span className={`ql-pill ${rem > 300 ? "ql-pill-green" : rem > 0 ? "ql-pill-amber" : "ql-pill-red"}`}>
                                        {rem > 0 ? `余 ${fmtElapsedSec(rem)}` : "已过期"}
                                      </span>
                                    </div>
                                    <div style={{ fontSize: 11.5, color: "var(--ql-muted)", marginTop: 4 }}>
                                      刷新令牌：{sc.refresh_available ? "可用" : "无"}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Paginated Recent Requests Table */}
                      <div className="ql-card">
                        <div className="ql-card-title">
                          <span>逐次请求明细</span>
                          <span className="ql-mono" style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ql-muted)" }}>
                            第 {monitorData.page} / {Math.max(1, monitorData.pages)} 页（点击任意行查看详情）
                          </span>
                        </div>
                        <div className="ql-table-wrap">
                          <table className="ql-table">
                            <thead>
                              <tr>
                                <th>北京时间</th>
                                <th>类型</th>
                                <th>结果</th>
                                <th className="ql-num">状态码</th>
                                <th className="ql-num">耗时</th>
                                <th>来源</th>
                                <th>路由 / 用途</th>
                              </tr>
                            </thead>
                            <tbody>
                              {monitorData.requests.length === 0 ? (
                                <tr>
                                  <td colSpan={7} className="ql-empty">
                                    当前筛选条件下暂无请求记录。
                                  </td>
                                </tr>
                              ) : (
                                monitorData.requests.map((r) => (
                                  <tr
                                    key={r.id}
                                    style={{ cursor: "pointer" }}
                                    className={selectedReq?.id === r.id ? "selected" : ""}
                                    onClick={() => setSelectedReq(selectedReq?.id === r.id ? null : r)}
                                  >
                                    <td className="ql-mono" style={{ fontSize: 11.5 }}>
                                      {fmtBeijingTime(r.started)}
                                    </td>
                                    <td>{kindsMap[r.kind] || r.kind}</td>
                                    <td>
                                      <span className={`ql-pill ${r.outcome === "success" ? "ql-pill-green" : r.outcome === "pending" ? "ql-pill-neutral" : "ql-pill-red"}`}>
                                        {outcomesMap[r.outcome] || r.outcome}
                                      </span>
                                    </td>
                                    <td className="ql-num">{r.status ?? "—"}</td>
                                    <td className="ql-num">{fmtPaperMs(r.duration_ms)}</td>
                                    <td style={{ fontSize: 12, color: "var(--ql-muted)" }}>{sourcesMap[r.source] || r.source}</td>
                                    <td className="ql-mono" style={{ fontSize: 11.5, maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {r.route || r.purpose}
                                    </td>
                                  </tr>
                                ))
                              )}
                            </tbody>
                          </table>
                        </div>

                        {selectedReq && (
                          <div className="ql-p-req-detail">
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                              <strong className="ql-mono" style={{ fontSize: 12.5 }}>
                                {selectedReq.method} {selectedReq.route}
                              </strong>
                              <button type="button" className="ql-btn ql-btn-sm ql-btn-ghost" onClick={() => setSelectedReq(null)}>
                                <X size={13} /> 收起
                              </button>
                            </div>
                            <div className="ql-p-facts">
                              <div className="ql-metric-tile">
                                <div className="ql-metric-tile-label">用途</div>
                                <div style={{ fontSize: 12 }}>{selectedReq.purpose || "—"}</div>
                              </div>
                              <div className="ql-metric-tile">
                                <div className="ql-metric-tile-label">错误分类</div>
                                <div style={{ fontSize: 12 }}>{errorsMap[selectedReq.error] || selectedReq.error || "无"}</div>
                              </div>
                              <div className="ql-metric-tile">
                                <div className="ql-metric-tile-label">重试 / 体积</div>
                                <div className="ql-mono" style={{ fontSize: 12 }}>
                                  第 {selectedReq.attempt} 次 · {selectedReq.bytes ?? 0} B
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                        {monitorData.pages > 1 && (
                          <div className="ql-p-pager">
                            <button
                              type="button"
                              className="ql-btn ql-btn-sm"
                              disabled={monitorData.page <= 1}
                              onClick={() => updateFilter("page", String(Math.max(1, monitorData.page - 1)))}
                            >
                              上一页
                            </button>
                            <span className="ql-mono" style={{ fontSize: 12, color: "var(--ql-muted)" }}>
                              第 {monitorData.page} / {monitorData.pages} 页
                            </span>
                            <button
                              type="button"
                              className="ql-btn ql-btn-sm"
                              disabled={monitorData.page >= monitorData.pages}
                              onClick={() => updateFilter("page", String(Math.min(monitorData.pages, monitorData.page + 1)))}
                            >
                              下一页
                            </button>
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()
              ) : null}
            </div>
          )}
        </>
      )}
    </div>
  );
}
