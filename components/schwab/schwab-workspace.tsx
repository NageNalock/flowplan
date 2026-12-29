"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowSquareOut,
  Bell,
  CheckCircle,
  Clock,
  CurrencyDollar,
  EnvelopeSimple,
  Flame,
  GearSix,
  Lightning,
  ListBullets,
  PauseCircle,
  PlayCircle,
  Pulse,
  ShieldCheck,
  ShieldWarning,
  SlidersHorizontal,
  TrendUp,
  Warning,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { api } from "../ui";
import {
  formatFunnelStepDetail,
  formatPutGateLabel,
  isPutDisabledByWeight,
  type SchwabEventsResponse,
  type SchwabMode,
  type SchwabOrdersResponse,
  type SchwabOverview,
  type SchwabPlace,
  type SchwabReviewsResponse,
  type SchwabTab,
} from "@/lib/schwab-shared";

function fmtUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtSignedUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

function fmtCountdown(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec <= 0) return "00:00:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtTtl(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec <= 0) return "已过期";
  if (sec < 60) return `${Math.round(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function fmtTimeShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(5, 19).replace("T", " ");
  }
}

function fmtClockOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 19);
  }
}

function phaseLabel(phase: string | undefined): string {
  switch (phase) {
    case "PRE_MARKET":
      return "盘前准备";
    case "OPENING_RANGE":
      return "开盘区间构建 (09:30–10:00 ET)";
    case "ENTRY_WINDOW":
      return "信号监测窗口 (10:00–12:00 ET)";
    case "HOLDING":
      return "持仓监控中 (50% 止损守护)";
    case "CLOSING":
      return "15:40 ET 强平执行中";
    case "AFTERNOON_WATCH":
      return "午后休整（今日入场窗口已过）";
    case "AFTER_HOURS":
      return "盘后归档";
    case "CLOSED":
      return "美股休市";
    default:
      return phase || "未知状态";
  }
}

function modeBadgeMeta(mode: SchwabMode | undefined): { label: string; sub: string; cls: string } {
  if (mode === "LIVE") {
    return { label: "实盘运行中 · LIVE", sub: "允许策略自动发单", cls: "is-live" };
  }
  if (mode === "HALTED") {
    return { label: "安全熔断 · HALTED", sub: "已阻断全部新单，需人工核对复位", cls: "is-halted" };
  }
  return { label: "观察暂停中 · PAUSED", sub: "仅影子决策与止损守护，不发新开仓单", cls: "is-paused" };
}

function formatOccFriendly(symbol: string | null | undefined): string {
  if (!symbol) return "—";
  const m = symbol.match(/^([A-Z]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (!m) return symbol;
  const [, root, yy, mm, dd, right, strikeRaw] = m;
  const strike = (Number(strikeRaw) / 1000).toFixed(strikeRaw.endsWith("000") ? 0 : 2);
  return `${root} ${mm}/${dd}/${yy} $${strike} ${right === "C" ? "Call" : "Put"}`;
}

type ModalKind = null | "arm" | "flatten" | "close_pos" | "reset_halt";

export function SchwabWorkspace({
  workspaceId,
  canEdit,
  initialPlace,
  onNavigateHash,
  notify,
  notifyError,
}: {
  workspaceId: string;
  canEdit: boolean;
  initialPlace?: SchwabPlace | null;
  onNavigateHash?: (place: SchwabPlace) => void;
  notify: (msg: string) => void;
  notifyError: (err: unknown) => void;
}) {
  const [tab, setTab] = useState<SchwabTab>(initialPlace?.tab || "desk");
  const [overview, setOverview] = useState<SchwabOverview | null>(null);
  const [ordersData, setOrdersData] = useState<SchwabOrdersResponse | null>(null);
  const [reviewsData, setReviewsData] = useState<SchwabReviewsResponse | null>(null);
  const [eventsData, setEventsData] = useState<SchwabEventsResponse | null>(null);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number>(0);

  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [modal, setModal] = useState<ModalKind>(null);
  const [flattenInput, setFlattenInput] = useState("");
  const [closeImmediateMarket, setCloseImmediateMarket] = useState(false);
  const [forceResetReconcile, setForceResetReconcile] = useState(false);

  const [eventLevelFilter, setEventLevelFilter] = useState<string>("ALL");
  const [curveMode, setCurveMode] = useState<"daily" | "intraday">("daily");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Editable risk settings form
  const [riskForm, setRiskForm] = useState({
    entry_limit_slippage: "0.02",
    max_option_spread: "0.20",
    entry_order_timeout_sec: "15",
    max_daily_loss_pct: "15.0",
    exit_time_et: "15:40",
    alerts_enabled: true,
    alert_email: "",
  });
  const riskDirtyRef = useRef(false);

  useEffect(() => {
    if (!initialPlace) return;
    setTab(initialPlace.tab || "desk");
  }, [initialPlace]);

  const switchTab = useCallback(
    (next: SchwabTab) => {
      setTab(next);
      onNavigateHash?.(next === "desk" ? {} : { tab: next });
    },
    [onNavigateHash],
  );

  const fetchOverview = useCallback(
    async (silent = false) => {
      if (!workspaceId) return;
      if (!silent) setSyncing(true);
      try {
        const data = await api<SchwabOverview>(
          `/api/schwab/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        setOverview(data);
        setLoadError(null);
        setLastFetchedAt(Date.now());
        if (!riskDirtyRef.current && data?.control?.risk) {
          const r = data.control.risk;
          setRiskForm({
            entry_limit_slippage: String(r.entry_limit_slippage ?? "0.02"),
            max_option_spread: String(r.max_option_spread ?? "0.20"),
            entry_order_timeout_sec: String(r.entry_order_timeout_sec ?? 15),
            max_daily_loss_pct: String(r.max_daily_loss_pct ?? "15.0"),
            exit_time_et: String(r.exit_time_et ?? "15:40"),
            alerts_enabled: Boolean(r.alerts_enabled),
            alert_email: String(r.alert_email ?? ""),
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
      } finally {
        setLoading(false);
        setSyncing(false);
      }
    },
    [workspaceId],
  );

  const fetchTabData = useCallback(
    async (activeTab: SchwabTab) => {
      if (!workspaceId) return;
      try {
        if (activeTab === "orders") {
          const d = await api<SchwabOrdersResponse>(
            `/api/schwab/orders?workspaceId=${encodeURIComponent(workspaceId)}&limit=100`,
          );
          setOrdersData(d);
        } else if (activeTab === "reviews") {
          const d = await api<SchwabReviewsResponse>(
            `/api/schwab/reviews?workspaceId=${encodeURIComponent(workspaceId)}&limit=90`,
          );
          setReviewsData(d);
        } else if (activeTab === "system") {
          const lvl = eventLevelFilter !== "ALL" ? `&level=${encodeURIComponent(eventLevelFilter)}` : "";
          const d = await api<SchwabEventsResponse>(
            `/api/schwab/events?workspaceId=${encodeURIComponent(workspaceId)}&limit=120${lvl}`,
          );
          setEventsData(d);
        }
      } catch {
        // Non-fatal: overview error banner covers offline state.
      }
    },
    [workspaceId, eventLevelFilter],
  );

  useEffect(() => {
    void fetchOverview(false);
  }, [fetchOverview]);

  useEffect(() => {
    void fetchTabData(tab);
  }, [tab, fetchTabData]);

  // Adaptive visibility-aware auto-refresh
  const fastRefresh = Boolean(overview?.position || overview?.control?.mode === "LIVE");
  useEffect(() => {
    const intervalMs = fastRefresh ? 3500 : 8000;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void fetchOverview(true);
      if (tab !== "desk") void fetchTabData(tab);
    }, intervalMs);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void fetchOverview(true);
        if (tab !== "desk") void fetchTabData(tab);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [fastRefresh, tab, fetchOverview, fetchTabData]);

  // Live 1-second local tick for smooth 15:40 countdown display
  const [tickNow, setTickNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setTickNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const liveSecondsToExit = useMemo(() => {
    if (!overview?.market?.exit_at_iso) return null;
    const diff = Math.floor((Date.parse(overview.market.exit_at_iso) - tickNow) / 1000);
    return Math.max(0, diff);
  }, [overview?.market?.exit_at_iso, tickNow]);

  const runAction = useCallback(
    async (
      endpoint: string,
      payload: Record<string, unknown>,
      successMsg: string,
      busyKey: string,
    ) => {
      setActionBusy(busyKey);
      try {
        const res = await api<{ overview?: SchwabOverview; ok?: boolean }>(endpoint, {
          workspaceId,
          ...payload,
        });
        if (res?.overview) {
          setOverview(res.overview);
          setLastFetchedAt(Date.now());
        } else {
          await fetchOverview(true);
        }
        if (tab !== "desk") await fetchTabData(tab);
        notify(successMsg);
        return res;
      } catch (err) {
        notifyError(err);
        return null;
      } finally {
        setActionBusy(null);
      }
    },
    [workspaceId, tab, fetchOverview, fetchTabData, notify, notifyError],
  );

  const handlePause = () =>
    void runAction("/api/schwab/pause", { reason: "flowplan_one_click_pause" }, "已切换至 PAUSED（停止新开仓，止损与 15:40 强平守护仍有效）", "pause");

  const handleArmConfirm = async () => {
    const res = await runAction("/api/schwab/arm", { reason: "flowplan_confirmed_arm" }, "实盘已解锁运行（LIVE · V7218 全比例）", "arm");
    if (res) setModal(null);
  };

  const handleFlattenConfirm = async () => {
    if (flattenInput.trim().toUpperCase() !== "FLATTEN") return;
    const res = await runAction(
      "/api/schwab/emergency-flatten",
      { confirm: "FLATTEN", reason: "flowplan_emergency_flatten" },
      "已执行紧急撤单全平并锁入安全熔断（HALTED）",
      "flatten",
    );
    if (res) {
      setModal(null);
      setFlattenInput("");
    }
  };

  const handleClosePositionConfirm = async () => {
    const res = await runAction(
      "/api/schwab/close-position",
      { reason: "flowplan_manual_close", immediate_market: closeImmediateMarket },
      "已触发平仓指令，请查看成交回执",
      "close_pos",
    );
    if (res) setModal(null);
  };

  const handleResetHaltConfirm = async () => {
    const res = await runAction(
      "/api/schwab/reset-halt",
      { reason: "flowplan_reset_halt", force_reconcile: forceResetReconcile },
      "已解除熔断并安全复位至 PAUSED 观察模式",
      "reset_halt",
    );
    if (res) {
      setModal(null);
      setForceResetReconcile(false);
    }
  };

  const handleRefreshBroker = () =>
    void runAction("/api/schwab/refresh-broker", {}, "已同步嘉信最新余额、持仓与对账状态", "refresh");

  const handleTriggerLogin = () =>
    void runAction("/api/schwab/trigger-login", { action: "login" }, "已向服务器发送嘉信自动登录指令，请稍候片刻刷新", "login");

  const handleTestAlert = () =>
    void runAction("/api/schwab/test-alert", {}, "测试告警邮件请求已发送，请检查收件箱", "test_alert");

  const handleSaveRisk = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await runAction(
      "/api/schwab/risk",
      {
        entry_limit_slippage: riskForm.entry_limit_slippage,
        max_option_spread: riskForm.max_option_spread,
        entry_order_timeout_sec: Number(riskForm.entry_order_timeout_sec),
        max_daily_loss_pct: riskForm.max_daily_loss_pct,
        exit_time_et: riskForm.exit_time_et,
        alerts_enabled: riskForm.alerts_enabled,
        alert_email: riskForm.alert_email,
      },
      "风控与邮件告警参数已保存",
      "risk",
    );
    if (res) riskDirtyRef.current = false;
  };

  const mode = overview?.control?.mode;
  const badge = modeBadgeMeta(mode);
  const acct = overview?.account;
  const mkt = overview?.market;
  const strat = overview?.strategy;
  const pos = overview?.position;
  const rec = overview?.reconcile;
  const paper = overview?.paper_comparison;
  const scopes = overview?.session_health?.scopes;
  const putDisabled = isPutDisabledByWeight(strat);

  const equityDelta =
    acct?.equity !== null && acct?.equity !== undefined && acct?.opening_equity
      ? acct.equity - acct.opening_equity
      : null;

  // Compute SPY Opening Range visual marker position (0..100%)
  const orRuler = useMemo(() => {
    if (!strat?.or_high || !strat?.or_low || strat.or_high <= strat.or_low) return null;
    const width = strat.or_high - strat.or_low;
    const minPx = strat.or_low - width * 0.45;
    const maxPx = strat.or_high + width * 0.45;
    const span = maxPx - minPx;
    const pct = (px: number) => Math.max(0, Math.min(100, ((px - minPx) / span) * 100));
    return {
      lowPct: pct(strat.or_low),
      highPct: pct(strat.or_high),
      vwapPct: strat.vwap ? pct(strat.vwap) : null,
      spotPct: mkt?.spy_price ? pct(mkt.spy_price) : null,
    };
  }, [strat?.or_high, strat?.or_low, strat?.vwap, mkt?.spy_price]);

  // Compute SVG Equity Curve points
  const chartPoints = useMemo(() => {
    if (!reviewsData) return [];
    if (curveMode === "intraday") {
      return (reviewsData.intraday_equity || []).map((pt) => ({
        label: fmtClockOnly(pt.ts),
        shortLabel: fmtClockOnly(pt.ts).slice(0, 5),
        equity: pt.equity,
        openingEquity: null as number | null,
        realizedPnl: pt.unrealized_pnl,
        tradesCount: null as number | null,
        sub: pt.position_symbol ? `持仓 ${pt.position_qty}× · 浮盈 ${fmtSignedUsd(pt.unrealized_pnl)}` : "空仓",
      }));
    }
    const sessionByDay = new Map((reviewsData.sessions || []).map((s) => [s.day, s]));
    const rawCurve = reviewsData.equity_curve || [];
    const tradingOnly = rawCurve.filter((pt) => {
      const s = sessionByDay.get(pt.day);
      if (!s) return true;
      return s.status !== "closed" && s.skip_reason !== "market_closed";
    });
    const source = tradingOnly.length >= 2 ? tradingOnly : rawCurve;
    return source.map((pt) => {
      const s = sessionByDay.get(pt.day);
      const openEq = s?.opening_equity ?? null;
      const skipTag = s?.skip_reason === "half_day_skip" ? " · 半日市跳过" : s?.skip_reason === "market_closed" ? " · 休市" : "";
      return {
        label: pt.day,
        shortLabel: pt.day.length >= 10 ? pt.day.slice(5) : pt.day,
        equity: pt.equity,
        openingEquity: openEq,
        realizedPnl: pt.realized_pnl,
        tradesCount: pt.trades_count,
        sub: `日盈亏 ${fmtSignedUsd(pt.realized_pnl)} · ${pt.trades_count} 笔${skipTag}`,
      };
    });
  }, [reviewsData, curveMode]);

  if (loading && !overview) {
    return (
      <div className="schwab-shell">
        <div className="schwab-empty">
          <Pulse size={34} className="schwab-spin-slow" />
          <h2>正在连接嘉信实盘控制引擎…</h2>
          <p>读取 V7218 策略状态、嘉信账户净值与对账快照</p>
        </div>
      </div>
    );
  }

  if (!overview && loadError) {
    return (
      <div className="schwab-shell">
        <div className="schwab-empty">
          <ShieldWarning size={36} className="schwab-text-danger" />
          <h2>嘉信实盘服务暂不可达</h2>
          <p>{loadError}</p>
          <button type="button" className="schwab-btn schwab-btn-primary" onClick={() => void fetchOverview(false)}>
            <ArrowClockwise size={15} /> 重新连接
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`schwab-shell mode-${(mode || "PAUSED").toLowerCase()}`}>
      {/* ── Sticky Safety Command Header ─────────────────────────── */}
      <header className="schwab-header">
        <div className="schwab-header-left">
          <div className="schwab-title-row">
            <span className="schwab-brand-icon">
              <Lightning size={18} weight="fill" />
            </span>
            <h1>嘉信期权实盘 · {overview?.strategy_id || "V7218"}</h1>
            <span className={`schwab-mode-pill ${badge.cls}`}>
              <span className="schwab-mode-dot" />
              {badge.label}
            </span>
            {mkt?.early_close && <span className="schwab-tag is-warn">提前收盘半日（跳过新开仓）</span>}
            {mkt?.skip_macro && <span className="schwab-tag is-warn">CPI 宏观日（跳过新开仓）</span>}
          </div>
          <div className="schwab-subline">
            <span className="schwab-mono">账户 {acct?.account_masked || "***599"}</span>
            <span className="schwab-sep">·</span>
            <span>{phaseLabel(mkt?.phase)}</span>
            <span className="schwab-sep">·</span>
            <span className="schwab-mono" title="强制平仓倒计时（15:40 ET）">
              <Clock size={12} style={{ verticalAlign: "-1px", marginRight: 3 }} />
              强平倒计时 {fmtCountdown(liveSecondsToExit ?? mkt?.seconds_to_exit)}
            </span>
            <span className="schwab-sep">·</span>
            <span className="schwab-mono">
              Trade 令牌 {fmtTtl(scopes?.trade?.cached_ttl_seconds)}
            </span>
            <span className="schwab-sep">·</span>
            <span className={`schwab-sync ${syncing ? "is-syncing" : ""}`}>
              <span className="schwab-sync-dot" />
              {syncing ? "同步中…" : lastFetchedAt ? `更新于 ${fmtClockOnly(new Date(lastFetchedAt).toISOString())}` : "待同步"}
            </span>
          </div>
        </div>

        <div className="schwab-header-actions">
          {canEdit && mode === "LIVE" && (
            <button
              type="button"
              className="schwab-btn schwab-btn-pause"
              disabled={actionBusy !== null}
              onClick={handlePause}
              title="立即停止新开仓；若已有持仓，50% 止损与 15:40 强平守护仍保持运行"
            >
              <PauseCircle size={16} weight="fill" />
              {actionBusy === "pause" ? "暂停中…" : "一键暂停"}
            </button>
          )}
          {canEdit && mode === "PAUSED" && (
            <button
              type="button"
              className="schwab-btn schwab-btn-arm"
              disabled={actionBusy !== null || !overview?.can_arm}
              onClick={() => setModal("arm")}
              title={overview?.can_arm ? "解锁实盘策略自动发单" : (overview?.arm_blockers || []).join("；")}
            >
              <PlayCircle size={16} weight="fill" />
              开启实盘 (LIVE)
            </button>
          )}
          {canEdit && mode === "HALTED" && (
            <button
              type="button"
              className="schwab-btn schwab-btn-warn"
              disabled={actionBusy !== null}
              onClick={() => setModal("reset_halt")}
            >
              <ShieldCheck size={16} weight="fill" />
              解除熔断 → PAUSED
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="schwab-btn schwab-btn-danger"
              disabled={actionBusy !== null}
              onClick={() => {
                setFlattenInput("");
                setModal("flatten");
              }}
              title="最高优先级风控：撤销全部挂单 + 市价平清全部持仓 + 锁入 HALTED"
            >
              <Flame size={15} weight="fill" />
              紧急全平
            </button>
          )}
          <button
            type="button"
            className="schwab-btn schwab-btn-ghost"
            disabled={actionBusy !== null}
            onClick={handleRefreshBroker}
            title="立即向嘉信刷新余额、持仓与对账"
          >
            <ArrowClockwise size={15} className={actionBusy === "refresh" ? "schwab-spin" : ""} />
            刷新
          </button>
        </div>
      </header>

      {/* ── Safety Mode Callout Banners ──────────────────────────── */}
      {loadError && (
        <div className="schwab-banner is-error">
          <WarningCircle size={16} weight="fill" />
          <span>上次同步异常：{loadError}</span>
        </div>
      )}
      {mode === "HALTED" && (
        <div className="schwab-banner is-halted">
          <ShieldWarning size={18} weight="fill" />
          <div className="schwab-banner-body">
            <strong>系统处于安全熔断（HALTED）状态</strong>
            <span>原因：{overview?.control?.halt_reason || "未知熔断原因"} · 触发时间：{fmtTimeShort(overview?.control?.halted_at)}</span>
          </div>
        </div>
      )}
      {mode === "PAUSED" && (
        <div className="schwab-banner is-paused">
          <PauseCircle size={17} weight="fill" />
          <div className="schwab-banner-body">
            <strong>观察暂停模式（PAUSED）</strong>
            <span>
              策略 V7218 正在实时计算开盘区间、过滤条件与影子下单数量，<strong>不会向嘉信发送任何新开仓委托</strong>。
              {pos ? " 当前持仓的 50% 止损监控与 15:40 ET 强平仍持续守护中。" : " 确认无误后可点击右上角「开启实盘 (LIVE)」。"}
            </span>
          </div>
        </div>
      )}

      {/* ── Hero KPI Strip ───────────────────────────────────────── */}
      <section className="schwab-kpi-grid">
        <div className="schwab-kpi-card">
          <div className="schwab-kpi-label">
            <CurrencyDollar size={14} /> 嘉信账户净值
          </div>
          <div className="schwab-kpi-value schwab-mono">{fmtUsd(acct?.equity)}</div>
          <div className="schwab-kpi-sub schwab-mono">
            现金 {fmtUsd(acct?.cash)} · 已交割 {fmtUsd(acct?.settled_cash)}
            {equityDelta !== null && equityDelta !== 0 ? (
              <span className={equityDelta >= 0 ? "schwab-up" : "schwab-down"}>
                {" "}({fmtSignedUsd(equityDelta)})
              </span>
            ) : null}
          </div>
        </div>

        <div className="schwab-kpi-card">
          <div className="schwab-kpi-label">
            <TrendUp size={14} /> 今日实盘盈亏
          </div>
          <div
            className={`schwab-kpi-value schwab-mono ${
              (overview?.today?.total_pnl || 0) > 0
                ? "schwab-up"
                : (overview?.today?.total_pnl || 0) < 0
                  ? "schwab-down"
                  : ""
            }`}
          >
            {fmtSignedUsd(overview?.today?.total_pnl || 0)}
          </div>
          <div className="schwab-kpi-sub schwab-mono">
            已实现 {fmtSignedUsd(overview?.today?.realized_pnl || 0)} · 浮盈 {fmtSignedUsd(overview?.today?.unrealized_pnl || 0)} · 费用 {fmtUsd(overview?.today?.fees || 0)}
          </div>
        </div>

        <div className="schwab-kpi-card">
          <div className="schwab-kpi-label">
            <Lightning size={14} /> 期权可用购买力
          </div>
          <div className="schwab-kpi-value schwab-mono">{fmtUsd(acct?.long_option_bp)}</div>
          <div className="schwab-kpi-sub schwab-mono">
            日内保证金 BP {fmtUsd(acct?.intraday_bp)} · DayTrades {acct?.day_trade_count ?? 0}
          </div>
        </div>

        <div className="schwab-kpi-card">
          <div className="schwab-kpi-label">
            <SlidersHorizontal size={14} /> V7218 全比例日预算
          </div>
          <div className="schwab-kpi-value schwab-mono">{fmtUsd(strat?.daily_budget, 0)}</div>
          <div className="schwab-kpi-sub schwab-mono">
            {putDisabled ? (
              <>Put 已停用 (档位 {strat?.weight_step} &lt; 10)</>
            ) : (
              <>Put {fmtUsd(strat?.put_budget, 0)}</>
            )}{" "}
            · 1张保底上限 {fmtUsd(strat?.floor_budget, 0)} · 波动 {strat?.vol_mult?.toFixed(2) ?? "1.00"}×
          </div>
        </div>

        <div className="schwab-kpi-card">
          <div className="schwab-kpi-label">
            <ShieldCheck size={14} /> 券商对账与守护
          </div>
          <div className={`schwab-kpi-value ${rec?.matches === false ? "schwab-down" : rec?.matches === true ? "schwab-up" : ""}`}>
            {rec?.matches === true ? "对账一致 ✓" : rec?.matches === false ? "持仓偏差 ✕" : "待首次对账"}
          </div>
          <div className="schwab-kpi-sub schwab-mono">
            在途单 {rec?.open_orders_count ?? 0} · 券商持仓 {acct?.broker_positions_count ?? 0} · 50% 止损守护
          </div>
        </div>
      </section>

      {/* ── Navigation Tabs ──────────────────────────────────────── */}
      <nav className="schwab-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "desk"} className={tab === "desk" ? "is-active" : ""} onClick={() => switchTab("desk")}>
          <Pulse size={15} /> 实时交易台
        </button>
        <button type="button" role="tab" aria-selected={tab === "orders"} className={tab === "orders" ? "is-active" : ""} onClick={() => switchTab("orders")}>
          <ListBullets size={15} /> 委托与滑点审计
          {(rec?.open_orders_count || 0) > 0 && <span className="schwab-tab-badge">{rec?.open_orders_count}</span>}
        </button>
        <button type="button" role="tab" aria-selected={tab === "reviews"} className={tab === "reviews" ? "is-active" : ""} onClick={() => switchTab("reviews")}>
          <TrendUp size={15} /> 每日复盘与净值
        </button>
        <button type="button" role="tab" aria-selected={tab === "system"} className={tab === "system" ? "is-active" : ""} onClick={() => switchTab("system")}>
          <GearSix size={15} /> 会话、风控与日志
        </button>
      </nav>

      {/* ── TAB 1: LIVE DESK ─────────────────────────────────────── */}
      {tab === "desk" && (
        <div className="schwab-desk-layout">
          {/* Active Position or Flat SPY Ruler Banner */}
          <section className="schwab-card schwab-position-card">
            {pos ? (
              <div className="schwab-pos-active">
                <div className="schwab-pos-top">
                  <div>
                    <div className="schwab-pos-eyebrow">
                      <span className={`schwab-side-badge ${pos.right === "P" ? "is-put" : "is-call"}`}>
                        {pos.right === "P" ? "PUT" : "CALL"}
                      </span>
                      <strong>{formatOccFriendly(pos.symbol)}</strong>
                      <span className="schwab-mono schwab-muted">{pos.symbol}</span>
                      {pos.active_exit && (
                        <span className="schwab-tag is-danger">
                          正在执行平仓 Stage {pos.active_exit.stage} ({pos.active_exit.reason})
                        </span>
                      )}
                    </div>
                    <div className="schwab-pos-meta schwab-mono">
                      持仓 <strong>{pos.qty} 张</strong> · 入场均价 <strong>{fmtUsd(pos.entry_price)}</strong> · 实时 Bid{" "}
                      <strong>{fmtUsd(pos.bid)}</strong> / Ask {fmtUsd(pos.ask)} · 入场于 {fmtClockOnly(pos.entry_time)}
                    </div>
                  </div>
                  <div className="schwab-pos-pnl-col">
                    <div className={`schwab-pos-pnl schwab-mono ${pos.unrealized_pnl >= 0 ? "schwab-up" : "schwab-down"}`}>
                      {fmtSignedUsd(pos.unrealized_pnl)}
                    </div>
                    <div className={`schwab-pos-pct schwab-mono ${pos.unrealized_pct >= 0 ? "schwab-up" : "schwab-down"}`}>
                      {fmtPct(pos.unrealized_pct)}
                    </div>
                  </div>
                </div>

                {/* Visual 50% Stop-Loss Thermometer */}
                <div className="schwab-stop-gauge">
                  <div className="schwab-stop-labels schwab-mono">
                    <span className="schwab-down">50% 止损线 {fmtUsd(pos.stop_price)}</span>
                    <span>
                      距止损缓冲{" "}
                      <strong>
                        {pos.distance_to_stop_pct !== null ? `${pos.distance_to_stop_pct.toFixed(1)}%` : "—"}
                      </strong>
                    </span>
                    <span>入场成本 {fmtUsd(pos.entry_price)}</span>
                    <span className="schwab-up">+100% 翻倍 {fmtUsd(pos.entry_price * 2)}</span>
                  </div>
                  <div className="schwab-gauge-track">
                    <div className="schwab-gauge-danger-zone" style={{ width: "33.3%" }} />
                    <div className="schwab-gauge-entry-mark" style={{ left: "33.3%" }} title="入场价 (0%)" />
                    {(() => {
                      const pct = Math.max(-50, Math.min(100, pos.unrealized_pct));
                      const left = ((pct + 50) / 150) * 100;
                      return (
                        <div
                          className={`schwab-gauge-marker ${pct < -30 ? "is-danger" : pct >= 0 ? "is-up" : "is-warn"}`}
                          style={{ left: `${left}%` }}
                          title={`当前浮盈 ${fmtPct(pos.unrealized_pct)}`}
                        />
                      );
                    })()}
                  </div>
                </div>

                {canEdit && (
                  <div className="schwab-pos-actions">
                    <button
                      type="button"
                      className="schwab-btn schwab-btn-warn"
                      disabled={actionBusy !== null}
                      onClick={() => {
                        setCloseImmediateMarket(false);
                        setModal("close_pos");
                      }}
                    >
                      手动平仓（分级限价 / 市价）
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="schwab-flat-bar">
                <div className="schwab-flat-left">
                  <CheckCircle size={20} className="schwab-up" weight="fill" />
                  <div>
                    <strong>当前空仓 · 资金 100% 安全驻留</strong>
                    <div className="schwab-muted">
                      SPY 现价{" "}
                      <span className="schwab-mono">
                        {mkt?.spy_price ? fmtUsd(mkt.spy_price) : "等待盘中分钟线"}
                        {mkt?.spy_change_pct !== null && mkt?.spy_change_pct !== undefined
                          ? ` (${fmtPct(mkt.spy_change_pct)})`
                          : ""}
                      </span>{" "}
                      · 已处理分钟线 <span className="schwab-mono">{mkt?.processed_bars ?? 0}</span> 根 · 昨收{" "}
                      <span className="schwab-mono">{fmtUsd(mkt?.spy_prev_close)}</span>
                    </div>
                  </div>
                </div>
                {orRuler && (
                  <div className="schwab-or-ruler">
                    <div className="schwab-or-labels schwab-mono">
                      <span>OR Low {fmtUsd(strat?.or_low)}</span>
                      <span>VWAP {fmtUsd(strat?.vwap)}</span>
                      <span>OR High {fmtUsd(strat?.or_high)}</span>
                    </div>
                    <div className="schwab-or-track">
                      <div
                        className="schwab-or-band"
                        style={{ left: `${orRuler.lowPct}%`, width: `${Math.max(2, orRuler.highPct - orRuler.lowPct)}%` }}
                      />
                      {orRuler.vwapPct !== null && (
                        <div className="schwab-or-vwap" style={{ left: `${orRuler.vwapPct}%` }} title={`VWAP ${fmtUsd(strat?.vwap)}`} />
                      )}
                      {orRuler.spotPct !== null && (
                        <div className="schwab-or-spot" style={{ left: `${orRuler.spotPct}%` }} title={`SPY ${fmtUsd(mkt?.spy_price)}`} />
                      )}
                    </div>
                    <div className="schwab-or-legend">
                      <span className="schwab-or-legend-item">
                        <i className="schwab-or-swatch is-spot" aria-hidden="true" />
                        现价
                      </span>
                      <span className="schwab-or-legend-item">
                        <i className="schwab-or-swatch is-vwap" aria-hidden="true" />
                        VWAP
                      </span>
                      <span className="schwab-or-legend-item">
                        <i className="schwab-or-swatch is-band" aria-hidden="true" />
                        开盘区间
                      </span>
                      <span className="schwab-or-legend-dir">
                        {putDisabled && strat?.above_sma20
                          ? "仅看 Call ↑"
                          : putDisabled && !strat?.above_sma20
                            ? "双边停用"
                            : !strat?.above_sma20
                              ? "仅看 Put ↓"
                              : "双向监测"}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 2-Column Core Workspace */}
          <div className="schwab-grid-2">
            {/* Left: 7-Stage V7218 Decision Funnel + Shadow Decision Preview */}
            <section className="schwab-card">
              <div className="schwab-card-head">
                <h2>V7218 实时决策漏斗</h2>
                <span className="schwab-mono schwab-muted">SHA {overview?.strategy_sha256}</span>
              </div>

              <ol className="schwab-funnel">
                {(strat?.funnel_steps || []).map((step, idx) => (
                  <li key={step.id} className={`schwab-funnel-item is-${step.status}`}>
                    <div className="schwab-funnel-index schwab-mono">{idx + 1}</div>
                    <div className="schwab-funnel-body">
                      <div className="schwab-funnel-row">
                        <span className="schwab-funnel-label">{step.label}</span>
                        <span className={`schwab-step-pill is-${step.status}`}>{step.status.toUpperCase()}</span>
                      </div>
                      <div className="schwab-funnel-detail">{formatFunnelStepDetail(step, strat)}</div>
                    </div>
                  </li>
                ))}
              </ol>

              {/* Highlighted Shadow Decision Card when signal evaluated */}
              {strat?.shadow_decision && (
                <div className="schwab-shadow-box">
                  <div className="schwab-shadow-head">
                    <strong>影子决策快照（{strat.shadow_decision.mode_at_eval || mode}）</strong>
                    <span className="schwab-mono schwab-muted">{fmtTimeShort(strat.shadow_decision.at)}</span>
                  </div>
                  <div className="schwab-shadow-grid schwab-mono">
                    <div><span>合约</span><strong>{formatOccFriendly(strat.shadow_decision.symbol)}</strong></div>
                    <div><span>报价 Bid/Ask</span><strong>{fmtUsd(strat.shadow_decision.bid)} / {fmtUsd(strat.shadow_decision.ask)}</strong></div>
                    <div><span>估算 IV</span><strong>{strat.shadow_decision.iv_est !== null && strat.shadow_decision.iv_est !== undefined ? `${(strat.shadow_decision.iv_est * 100).toFixed(1)}%` : "—"}</strong></div>
                    <div>
                      <span>拟买张数</span>
                      <strong>
                        {strat.shadow_decision.qty ?? 0} 张
                        {strat.shadow_decision.used_floor ? " (1张保底)" : ""}
                      </strong>
                    </div>
                    <div><span>限价单申报价</span><strong>{fmtUsd(strat.shadow_decision.limit_price)}</strong></div>
                    <div><span>评估结果</span><strong>{strat.shadow_decision.reason}</strong></div>
                  </div>
                </div>
              )}
            </section>

            {/* Right Column: Dual-Track Paper Comparison + Auth/Session Health */}
            <div className="schwab-col-stack">
              {/* Dual-Track Live vs Paper V7218 Mirror */}
              <section className="schwab-card">
                <div className="schwab-card-head">
                  <h2>实盘 vs V7218 模拟盘镜像对照</h2>
                  <span className={`schwab-tag ${paper?.available ? "is-ok" : "is-muted"}`}>
                    {paper?.available ? "镜像在线" : "镜像未接入"}
                  </span>
                </div>
                <div className="schwab-compare-grid">
                  <div className="schwab-compare-col">
                    <div className="schwab-compare-title">嘉信实盘 (Live)</div>
                    <dl className="schwab-kv schwab-mono">
                      <div><dt>账户净值</dt><dd>{fmtUsd(acct?.equity)}</dd></div>
                      <div><dt>今日盈亏</dt><dd>{fmtSignedUsd(overview?.today?.total_pnl || 0)}</dd></div>
                      <div><dt>当前持仓</dt><dd>{pos ? `${pos.qty}× ${pos.right}` : "空仓"}</dd></div>
                      <div>
                        <dt>Put 权重</dt>
                        <dd className={putDisabled ? "schwab-muted" : ""}>{formatPutGateLabel(strat)}</dd>
                      </div>
                      <div><dt>波动系数</dt><dd>{strat?.vol_mult?.toFixed(3) ?? "—"}</dd></div>
                    </dl>
                  </div>
                  <div className="schwab-compare-col">
                    <div className="schwab-compare-title">模拟盘镜像 (Paper V7218)</div>
                    {paper?.available ? (
                      <dl className="schwab-kv schwab-mono">
                        <div><dt>模拟净值</dt><dd>{fmtUsd(paper.equity)}</dd></div>
                        <div><dt>今日盈亏</dt><dd>{fmtSignedUsd((paper.realized_pnl || 0) + (paper.unrealized_pnl || 0))}</dd></div>
                        <div><dt>模拟持仓</dt><dd>{paper.position ? "持仓中" : "空仓"}</dd></div>
                        <div><dt>Put 权重</dt><dd>{paper.put_weight_percent !== null && paper.put_weight_percent !== undefined ? `${paper.put_weight_percent}%` : "待锁定"}</dd></div>
                        <div><dt>最近状态</dt><dd>{paper.last_failure || paper.state || "正常"}</dd></div>
                      </dl>
                    ) : (
                      <p className="schwab-muted" style={{ margin: "12px 0 4px" }}>
                        模拟盘 V7218 镜像将在部署完成后自动同步显示实时滑点与成交价差对照。
                      </p>
                    )}
                  </div>
                </div>
              </section>

              {/* Session & Token Health Card */}
              <section className="schwab-card">
                <div className="schwab-card-head">
                  <h2>嘉信会话与令牌健康度</h2>
                  <span className={`schwab-tag ${acct?.connected ? "is-ok" : "is-danger"}`}>
                    {acct?.connected ? "已连通" : "未连通"}
                  </span>
                </div>
                <div className="schwab-token-list">
                  {(["read", "inquiry", "trade"] as const).map((role) => {
                    const info = scopes?.[role];
                    const ttl = info?.cached_ttl_seconds ?? 0;
                    const maxTtl = role === "read" ? 1800 : 600;
                    const pct = Math.max(0, Math.min(100, (ttl / maxTtl) * 100));
                    return (
                      <div key={role} className="schwab-token-row">
                        <div className="schwab-token-meta schwab-mono">
                          <span>{role.toUpperCase()} 令牌</span>
                          <span>{fmtTtl(ttl)}</span>
                        </div>
                        <div className="schwab-token-bar">
                          <div className={`schwab-token-fill ${ttl > 120 ? "is-ok" : ttl > 0 ? "is-warn" : "is-danger"}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="schwab-session-footer">
                  <span className="schwab-muted">
                    自动登录器：{overview?.login_status?.state || "未知"}
                    {overview?.login_status?.message ? ` · ${overview.login_status.message}` : ""}
                  </span>
                  <div className="schwab-inline-btns">
                    {canEdit && (
                      <button type="button" className="schwab-btn schwab-btn-xs" disabled={actionBusy !== null} onClick={handleTriggerLogin}>
                        刷新登录
                      </button>
                    )}
                    <a className="schwab-btn schwab-btn-xs" href="https://43.155.134.182:1126/login" target="_blank" rel="noreferrer">
                      2FA 登录页 <ArrowSquareOut size={12} />
                    </a>
                  </div>
                </div>
              </section>

              {/* Strategy Parameter Summary Card */}
              <section className="schwab-card">
                <div className="schwab-card-head">
                  <h2>V7218 冻结规则摘要</h2>
                  <span className="schwab-tag is-muted">全策略比例</span>
                </div>
                <div className="schwab-rule-chips">
                  <span>Call: SMA20 过滤 + IV ≤ 15% + 30m 回踩</span>
                  <span>Put: 2根5m跌破 + 75%权重底 + 无IV上限</span>
                  <span>保底: 买不起1张时放宽至 min(10%, $500√E/5k)</span>
                  <span>风控: 50% 止损 + 15:40 ET 三级递增平仓</span>
                  <span>过滤: 跳过 CPI 宏观日与提前收盘半日</span>
                  <span>嘉信 0DTE 护栏: 平仓前实时核对实际持仓，识别券商风控提前强平，绝不重复卖空</span>
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: ORDERS & SLIPPAGE AUDIT ───────────────────────── */}
      {tab === "orders" && (
        <div className="schwab-col-stack">
          {ordersData?.broker_open_orders && ordersData.broker_open_orders.length > 0 && (
            <section className="schwab-card">
              <div className="schwab-card-head">
                <h2>券商当前在途委托</h2>
                <span className="schwab-tag is-warn">{ordersData.broker_open_orders.length} 笔活动</span>
              </div>
              <div className="schwab-table-wrap">
                <table className="schwab-table schwab-mono">
                  <thead>
                    <tr>
                      <th>Order ID</th>
                      <th>合约</th>
                      <th>状态</th>
                      <th>数量</th>
                      <th>已成交</th>
                      <th>剩余</th>
                      <th>成交均价</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ordersData.broker_open_orders.map((o) => (
                      <tr key={o.order_id}>
                        <td>{o.order_id}</td>
                        <td>{o.display_symbol || formatOccFriendly(o.symbol)}</td>
                        <td><span className="schwab-tag is-warn">{o.status}</span></td>
                        <td>{o.quantity}</td>
                        <td>{o.filled_quantity}</td>
                        <td>{o.remaining_quantity}</td>
                        <td>{o.average_fill_price ? `$${o.average_fill_price}` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="schwab-card">
            <div className="schwab-card-head">
              <h2>实盘委托与滑点审计账本</h2>
              <span className="schwab-muted schwab-mono">共 {ordersData?.orders?.length ?? 0} 条记录</span>
            </div>
            {!ordersData?.orders?.length ? (
              <div className="schwab-empty-inline">暂无实盘委托记录。</div>
            ) : (
              <div className="schwab-table-wrap">
                <table className="schwab-table schwab-mono">
                  <thead>
                    <tr>
                      <th>时间</th>
                      <th>Order ID</th>
                      <th>合约</th>
                      <th>方向 / 阶段</th>
                      <th>报价 Bid/Ask</th>
                      <th>限价</th>
                      <th>成交</th>
                      <th>成交均价</th>
                      <th>滑点/股</th>
                      <th>实付费用</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ordersData.orders.map((o) => (
                      <tr key={o.id}>
                        <td>{fmtTimeShort(o.created_at)}</td>
                        <td>{o.broker_order_id || "—"}</td>
                        <td>{formatOccFriendly(o.symbol)}</td>
                        <td>
                          <span className={`schwab-side-badge ${o.instruction === "BUY_TO_OPEN" ? "is-call" : "is-put"}`}>
                            {o.instruction === "BUY_TO_OPEN" ? "BTO" : "STC"}
                          </span>{" "}
                          <span className="schwab-muted">{o.stage || o.order_type}</span>
                        </td>
                        <td>{fmtUsd(o.quote_bid)} / {fmtUsd(o.quote_ask)}</td>
                        <td>{o.order_type === "MARKET" ? "MARKET" : fmtUsd(o.limit_price)}</td>
                        <td>{o.filled_qty}/{o.requested_qty}</td>
                        <td>{fmtUsd(o.avg_fill_price)}</td>
                        <td className={(o.slippage_per_share || 0) > 0.02 ? "schwab-down" : ""}>
                          {o.slippage_per_share !== null ? `${o.slippage_per_share >= 0 ? "+" : ""}${o.slippage_per_share.toFixed(3)}` : "—"}
                        </td>
                        <td>{fmtUsd(o.fees)}</td>
                        <td>
                          <span className={`schwab-tag ${o.status === "FILLED" ? "is-ok" : o.status === "CANCELED" ? "is-muted" : "is-warn"}`}>
                            {o.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 3: DAILY REVIEWS & EQUITY CURVE ──────────────────── */}
      {tab === "reviews" && (
        <div className="schwab-col-stack">
          {/* Cumulative Performance Strip */}
          <section className="schwab-stats-bar schwab-mono">
            <div><span>累计实盘净盈亏</span><strong className={(reviewsData?.summary?.net_pnl || 0) >= 0 ? "schwab-up" : "schwab-down"}>{fmtSignedUsd(reviewsData?.summary?.net_pnl || 0)}</strong></div>
            <div><span>完结交易 / 胜率</span><strong>{reviewsData?.summary?.total_trades ?? 0} 笔 · {reviewsData?.summary?.win_rate !== null && reviewsData?.summary?.win_rate !== undefined ? `${reviewsData.summary.win_rate.toFixed(1)}%` : "—"}</strong></div>
            <div><span>实盘最大回撤</span><strong>{(reviewsData?.summary?.max_drawdown_pct ?? 0).toFixed(2)}%</strong></div>
            <div><span>累计实付手续费</span><strong>{fmtUsd(reviewsData?.summary?.total_fees || 0)}</strong></div>
            <div><span>平均入/出场滑点</span><strong>{reviewsData?.summary?.avg_entry_slippage !== null && reviewsData?.summary?.avg_entry_slippage !== undefined ? `${reviewsData.summary.avg_entry_slippage >= 0 ? "+" : ""}$${reviewsData.summary.avg_entry_slippage.toFixed(3)}` : "—"} / {reviewsData?.summary?.avg_exit_slippage !== null && reviewsData?.summary?.avg_exit_slippage !== undefined ? `${reviewsData.summary.avg_exit_slippage >= 0 ? "+" : ""}$${reviewsData.summary.avg_exit_slippage.toFixed(3)}` : "—"}</strong></div>
          </section>

          {/* Interactive SVG Equity Curve */}
          <section className="schwab-card">
            <div className="schwab-card-head">
              <h2>净值走势曲线</h2>
              <div className="schwab-seg">
                <button type="button" className={curveMode === "daily" ? "is-active" : ""} onClick={() => { setCurveMode("daily"); setHoverIdx(null); }}>
                  按交易日
                </button>
                <button type="button" className={curveMode === "intraday" ? "is-active" : ""} onClick={() => { setCurveMode("intraday"); setHoverIdx(null); }}>
                  今日盘中快照
                </button>
              </div>
            </div>
            {chartPoints.length < 2 ? (
              <div className="schwab-empty-inline">
                {chartPoints.length === 1
                  ? `已采集首个净值节点：${chartPoints[0].label} · ${fmtUsd(chartPoints[0].equity)}（累计 2 个及以上节点后自动绘制走势图）`
                  : "暂无净值快照数据。"}
              </div>
            ) : (
              <div className="schwab-chart-box">
                {(() => {
                  const W = 760;
                  const H = 220;
                  const PAD_L = 56;
                  const PAD_R = 24;
                  const PAD_T = 18;
                  const PAD_B = 30;
                  const plotW = W - PAD_L - PAD_R;
                  const plotH = H - PAD_T - PAD_B;
                  const vals = chartPoints.map((p) => p.equity);
                  const minV = Math.min(...vals);
                  const maxV = Math.max(...vals);
                  const span = Math.max(1, maxV - minV);
                  const lo = minV - span * 0.1;
                  const hi = maxV + span * 0.1;
                  const xOf = (i: number) => PAD_L + (i / (chartPoints.length - 1)) * plotW;
                  const yOf = (v: number) => PAD_T + plotH - ((v - lo) / (hi - lo)) * plotH;
                  const pathD = chartPoints.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.equity).toFixed(1)}`).join(" ");
                  const areaD = `${pathD} L${xOf(chartPoints.length - 1).toFixed(1)},${PAD_T + plotH} L${xOf(0).toFixed(1)},${PAD_T + plotH} Z`;
                  const activeIndex = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartPoints.length ? hoverIdx : chartPoints.length - 1;
                  const activePt = chartPoints[activeIndex];
                  const firstEq = chartPoints[0]?.equity ?? activePt.equity;
                  const cumDelta = activePt.equity - firstEq;
                  const labelStride = Math.max(1, Math.ceil(chartPoints.length / 8));
                  const handlePointerMove = (e: React.MouseEvent<SVGSVGElement>) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (!rect.width) return;
                    const svgX = ((e.clientX - rect.left) / rect.width) * W;
                    const ratio = Math.max(0, Math.min(1, (svgX - PAD_L) / Math.max(1, plotW)));
                    const nearest = Math.round(ratio * (chartPoints.length - 1));
                    if (nearest !== hoverIdx) setHoverIdx(nearest);
                  };
                  const tipLeftPct = (xOf(activeIndex) / W) * 100;
                  const tipFlipLeft = activeIndex > chartPoints.length / 2;
                  return (
                    <>
                      <div className="schwab-chart-readout schwab-mono">
                        <span>{activePt.label}</span>
                        <strong>{fmtUsd(activePt.equity)}</strong>
                        <span className="schwab-muted">{activePt.sub}</span>
                        <span className="schwab-muted">
                          共 {chartPoints.length} 个{curveMode === "daily" ? "交易日" : "快照"}（{chartPoints[0].shortLabel} → {chartPoints[chartPoints.length - 1].shortLabel}）
                        </span>
                      </div>
                      <div className="schwab-svg-stage">
                        <svg
                          viewBox={`0 0 ${W} ${H}`}
                          className="schwab-svg-chart"
                          onMouseMove={handlePointerMove}
                          onMouseLeave={() => setHoverIdx(null)}
                        >
                          <defs>
                            <linearGradient id="schwabEqGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="var(--blue)" stopOpacity="0.22" />
                              <stop offset="100%" stopColor="var(--blue)" stopOpacity="0.01" />
                            </linearGradient>
                          </defs>
                          <line x1={PAD_L} y1={PAD_T} x2={W - PAD_R} y2={PAD_T} stroke="var(--border)" strokeDasharray="3 3" />
                          <line x1={PAD_L} y1={PAD_T + plotH / 2} x2={W - PAD_R} y2={PAD_T + plotH / 2} stroke="var(--border)" strokeDasharray="2 3" opacity="0.6" />
                          <line x1={PAD_L} y1={PAD_T + plotH} x2={W - PAD_R} y2={PAD_T + plotH} stroke="var(--border)" />
                          <text x={PAD_L - 8} y={PAD_T + 4} textAnchor="end" className="schwab-svg-axis">{fmtUsd(hi, 0)}</text>
                          <text x={PAD_L - 8} y={PAD_T + plotH / 2 + 4} textAnchor="end" className="schwab-svg-axis">{fmtUsd((hi + lo) / 2, 0)}</text>
                          <text x={PAD_L - 8} y={PAD_T + plotH} textAnchor="end" className="schwab-svg-axis">{fmtUsd(lo, 0)}</text>
                          <path d={areaD} fill="url(#schwabEqGrad)" />
                          <path d={pathD} fill="none" stroke="var(--blue)" strokeWidth="2.2" />
                          <line
                            x1={xOf(activeIndex)}
                            y1={PAD_T}
                            x2={xOf(activeIndex)}
                            y2={PAD_T + plotH}
                            stroke="var(--muted)"
                            strokeWidth="1"
                            strokeDasharray="2 2"
                            opacity="0.7"
                          />
                          {chartPoints.map((p, i) => {
                            const isAct = i === activeIndex;
                            const showLabel = i === 0 || i === chartPoints.length - 1 || i % labelStride === 0;
                            return (
                              <g key={i}>
                                <circle
                                  cx={xOf(i)}
                                  cy={yOf(p.equity)}
                                  r={isAct ? 5 : chartPoints.length <= 30 ? 3 : 0}
                                  fill={isAct ? "var(--blue)" : "var(--bg)"}
                                  stroke="var(--blue)"
                                  strokeWidth="2"
                                />
                                {showLabel && (
                                  <text
                                    x={xOf(i)}
                                    y={H - 8}
                                    textAnchor="middle"
                                    className={`schwab-svg-axis ${isAct ? "is-active" : ""}`}
                                  >
                                    {p.shortLabel}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                        </svg>
                        {hoverIdx !== null && (
                          <div
                            className={`schwab-chart-tooltip schwab-mono ${tipFlipLeft ? "is-left" : ""}`}
                            style={{ left: `${tipLeftPct}%` }}
                          >
                            <div className="schwab-tooltip-title">{activePt.label}</div>
                            <div className="schwab-tooltip-row">
                              <span>净值</span>
                              <strong>{fmtUsd(activePt.equity)}</strong>
                            </div>
                            {activePt.openingEquity !== null && (
                              <div className="schwab-tooltip-row">
                                <span>开盘→收盘</span>
                                <span>{fmtUsd(activePt.openingEquity)} → {fmtUsd(activePt.equity)}</span>
                              </div>
                            )}
                            <div className="schwab-tooltip-row">
                              <span>{curveMode === "daily" ? "日盈亏" : "浮盈"}</span>
                              <span className={activePt.realizedPnl > 0 ? "schwab-up" : activePt.realizedPnl < 0 ? "schwab-down" : ""}>
                                {fmtSignedUsd(activePt.realizedPnl)}
                              </span>
                            </div>
                            {curveMode === "daily" && (
                              <div className="schwab-tooltip-row">
                                <span>区间变动</span>
                                <span className={cumDelta > 0 ? "schwab-up" : cumDelta < 0 ? "schwab-down" : ""}>
                                  {fmtSignedUsd(cumDelta)}
                                </span>
                              </div>
                            )}
                            <div className="schwab-tooltip-sub">{activePt.sub}</div>
                          </div>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </section>

          {/* Daily Sessions Table */}
          <section className="schwab-card">
            <div className="schwab-card-head">
              <h2>每日复盘归档</h2>
              <span className="schwab-muted schwab-mono">{reviewsData?.sessions?.length ?? 0} 个交易日</span>
            </div>
            {!reviewsData?.sessions?.length ? (
              <div className="schwab-empty-inline">暂无历史交易日归档。</div>
            ) : (
              <div className="schwab-table-wrap">
                <table className="schwab-table schwab-mono">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>模式</th>
                      <th>开盘 → 收盘净值</th>
                      <th>实盘盈亏</th>
                      <th>费用</th>
                      <th>交易数</th>
                      <th>波动系数</th>
                      <th>开盘区间</th>
                      <th>备注/过滤</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviewsData.sessions.map((s) => (
                      <tr key={s.day}>
                        <td>{s.day}</td>
                        <td><span className={`schwab-tag ${s.mode_summary === "LIVE" ? "is-ok" : "is-muted"}`}>{s.mode_summary}</span></td>
                        <td>{fmtUsd(s.opening_equity)} → {fmtUsd(s.closing_equity)}</td>
                        <td className={s.realized_pnl > 0 ? "schwab-up" : s.realized_pnl < 0 ? "schwab-down" : ""}>{fmtSignedUsd(s.realized_pnl)}</td>
                        <td>{fmtUsd(s.fees)}</td>
                        <td>{s.trades_count}</td>
                        <td>{s.vol_mult !== null ? `${s.vol_mult.toFixed(2)}×` : "—"}</td>
                        <td>{s.or_low && s.or_high ? `${s.or_low.toFixed(2)}–${s.or_high.toFixed(2)}` : "—"}</td>
                        <td className="schwab-muted">{s.skip_reason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Closed Trades Table */}
          <section className="schwab-card">
            <div className="schwab-card-head">
              <h2>实盘成交回合记录</h2>
              <span className="schwab-muted schwab-mono">{reviewsData?.trades?.length ?? 0} 笔</span>
            </div>
            {!reviewsData?.trades?.length ? (
              <div className="schwab-empty-inline">暂无已成交回合记录。</div>
            ) : (
              <div className="schwab-table-wrap">
                <table className="schwab-table schwab-mono">
                  <thead>
                    <tr>
                      <th>日期</th>
                      <th>合约</th>
                      <th>张数</th>
                      <th>开仓均价</th>
                      <th>平仓均价</th>
                      <th>平仓原因</th>
                      <th>净盈亏</th>
                      <th>收益率</th>
                      <th>总费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviewsData.trades.map((tr) => (
                      <tr key={tr.id}>
                        <td>{tr.day}</td>
                        <td>{formatOccFriendly(tr.symbol)}</td>
                        <td>{tr.qty}</td>
                        <td>{fmtUsd(tr.entry_price)}</td>
                        <td>{fmtUsd(tr.exit_price)}</td>
                        <td>{tr.exit_reason || tr.status}</td>
                        <td className={(tr.net_pnl || 0) >= 0 ? "schwab-up" : "schwab-down"}>{fmtSignedUsd(tr.net_pnl)}</td>
                        <td className={(tr.return_pct || 0) >= 0 ? "schwab-up" : "schwab-down"}>{fmtPct(tr.return_pct)}</td>
                        <td>{fmtUsd(tr.fees)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* ── TAB 4: SYSTEM, RISK & STRUCTURED AUDIT EVENTS ────────── */}
      {tab === "system" && (
        <div className="schwab-grid-2">
          <div className="schwab-col-stack">
            {/* Risk & Alerts Form */}
            <section className="schwab-card">
              <div className="schwab-card-head">
                <h2>实盘风控参数与邮件告警</h2>
                <span className={`schwab-tag ${overview?.alerts_configured ? "is-ok" : "is-warn"}`}>
                  {overview?.alerts_configured ? "Resend SMTP 已就绪" : "SMTP 未配置"}
                </span>
              </div>
              <form className="schwab-form" onSubmit={handleSaveRisk}>
                <div className="schwab-form-grid">
                  <label>
                    <span>入场限价滑点缓冲 ($/股)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      max="0.25"
                      value={riskForm.entry_limit_slippage}
                      disabled={!canEdit}
                      onChange={(e) => {
                        riskDirtyRef.current = true;
                        setRiskForm((f) => ({ ...f, entry_limit_slippage: e.target.value }));
                      }}
                    />
                  </label>
                  <label>
                    <span>允许最大买卖价差 ($/股)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.02"
                      max="1.00"
                      value={riskForm.max_option_spread}
                      disabled={!canEdit}
                      onChange={(e) => {
                        riskDirtyRef.current = true;
                        setRiskForm((f) => ({ ...f, max_option_spread: e.target.value }));
                      }}
                    />
                  </label>
                  <label>
                    <span>入场挂单超时撤单 (秒)</span>
                    <input
                      type="number"
                      step="1"
                      min="5"
                      max="60"
                      value={riskForm.entry_order_timeout_sec}
                      disabled={!canEdit}
                      onChange={(e) => {
                        riskDirtyRef.current = true;
                        setRiskForm((f) => ({ ...f, entry_order_timeout_sec: e.target.value }));
                      }}
                    />
                  </label>
                  <label>
                    <span>当日最大亏损熔断 (%)</span>
                    <input
                      type="number"
                      step="0.5"
                      min="3"
                      max="40"
                      value={riskForm.max_daily_loss_pct}
                      disabled={!canEdit}
                      onChange={(e) => {
                        riskDirtyRef.current = true;
                        setRiskForm((f) => ({ ...f, max_daily_loss_pct: e.target.value }));
                      }}
                    />
                  </label>
                  <label>
                    <span>尾盘自动强平时间 (美东 ET, 14:30–15:45)</span>
                    <input
                      type="text"
                      placeholder="15:40"
                      value={riskForm.exit_time_et}
                      disabled={!canEdit}
                      onChange={(e) => {
                        riskDirtyRef.current = true;
                        setRiskForm((f) => ({ ...f, exit_time_et: e.target.value }));
                      }}
                    />
                  </label>
                </div>
                <p className="schwab-muted" style={{ margin: 0 }}>
                  嘉信客服 2026-10-30 规则提醒：价内 0DTE 期权资金不足行权时，嘉信可能未经通知提前强平，也可能不平而到期自动行权（需在 16:00 前主动平仓；若极端卖不出，需美东 17:00 前致电 +1-415-667-8400 提交 DNE 不行权）。
                </p>

                <label className="schwab-form-full">
                  <span>告警收件邮箱（Resend）</span>
                  <input
                    type="email"
                    placeholder="you@example.com"
                    value={riskForm.alert_email}
                    disabled={!canEdit}
                    onChange={(e) => {
                      riskDirtyRef.current = true;
                      setRiskForm((f) => ({ ...f, alert_email: e.target.value }));
                    }}
                  />
                </label>

                <label className="schwab-checkbox">
                  <input
                    type="checkbox"
                    checked={riskForm.alerts_enabled}
                    disabled={!canEdit}
                    onChange={(e) => {
                      riskDirtyRef.current = true;
                      setRiskForm((f) => ({ ...f, alerts_enabled: e.target.checked }));
                    }}
                  />
                  <span>启用关键事件邮件告警（开平仓成交、对账熔断、登录失效、15:48 未平清紧急告警）</span>
                </label>

                {canEdit && (
                  <div className="schwab-form-actions">
                    <button type="submit" className="schwab-btn schwab-btn-primary" disabled={actionBusy !== null}>
                      {actionBusy === "risk" ? "保存中…" : "保存参数"}
                    </button>
                    <button type="button" className="schwab-btn schwab-btn-ghost" disabled={actionBusy !== null} onClick={handleTestAlert}>
                      <EnvelopeSimple size={15} /> {actionBusy === "test_alert" ? "发送中…" : "发送测试邮件"}
                    </button>
                  </div>
                )}
              </form>
            </section>

            {/* Reconcile & Diagnostics Card */}
            <section className="schwab-card">
              <div className="schwab-card-head">
                <h2>系统健康与对账诊断</h2>
                <button type="button" className="schwab-btn schwab-btn-xs" disabled={actionBusy !== null} onClick={handleRefreshBroker}>
                  立即对账
                </button>
              </div>
              <dl className="schwab-kv schwab-mono">
                <div><dt>策略版本</dt><dd>{overview?.strategy_id} ({overview?.strategy_sha256})</dd></div>
                <div><dt>上次操作人</dt><dd>{overview?.control?.updated_by || "system"}</dd></div>
                <div><dt>模式变更时间</dt><dd>{fmtTimeShort(overview?.control?.mode_updated_at)}</dd></div>
                <div><dt>模式变更原因</dt><dd>{overview?.control?.mode_reason}</dd></div>
                <div><dt>时钟偏差</dt><dd>{overview?.session_health?.server_clock_skew_seconds ?? overview?.session_health?.server_clock_offset_seconds ?? 0}s</dd></div>
                <div><dt>未明提交</dt><dd>{rec?.unresolved_submissions?.length ?? 0}</dd></div>
              </dl>
            </section>
          </div>

          {/* Right: Structured Real-Time Audit Events */}
          <section className="schwab-card">
            <div className="schwab-card-head">
              <h2>实时审计事件流</h2>
              <div className="schwab-seg">
                {(["ALL", "INFO", "WARNING", "ERROR", "CRITICAL"] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={eventLevelFilter === lvl ? "is-active" : ""}
                    onClick={() => setEventLevelFilter(lvl)}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
            <div className="schwab-event-feed">
              {!eventsData?.events?.length ? (
                <div className="schwab-empty-inline">当前筛选下暂无事件记录。</div>
              ) : (
                eventsData.events.map((ev) => (
                  <div key={ev.id} className={`schwab-event-row level-${ev.level.toLowerCase()}`}>
                    <div className="schwab-event-head schwab-mono">
                      <span className={`schwab-lvl-badge level-${ev.level.toLowerCase()}`}>{ev.level}</span>
                      <span className="schwab-event-cat">{ev.category}/{ev.code}</span>
                      <span className="schwab-muted">{fmtTimeShort(ev.ts)}</span>
                    </div>
                    <div className="schwab-event-msg">{ev.message}</div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* ── CONFIRMATION MODALS ──────────────────────────────────── */}
      {modal === "arm" && (
        <div className="schwab-modal-backdrop" onClick={() => setModal(null)}>
          <div className="schwab-modal" onClick={(e) => e.stopPropagation()}>
            <div className="schwab-modal-head">
              <h3><PlayCircle size={20} weight="fill" className="schwab-up" /> 确认开启实盘交易 (LIVE)</h3>
              <button type="button" className="schwab-icon-btn" onClick={() => setModal(null)}><X size={16} /></button>
            </div>
            <div className="schwab-modal-body">
              <p>解锁后，<strong>V7218（全策略比例，无金丝雀上限）</strong>在触发真实盘中信号时将自动向您的嘉信账户提交真金白银限价买单。</p>
              <dl className="schwab-kv schwab-mono schwab-modal-summary">
                <div><dt>嘉信账户</dt><dd>{acct?.account_masked} · 净值 {fmtUsd(acct?.equity)}</dd></div>
                <div><dt>今日基础 / 保底预算</dt><dd>{fmtUsd(strat?.daily_budget, 0)} / {fmtUsd(strat?.floor_budget, 0)}</dd></div>
                <div><dt>止损与收盘强平</dt><dd>-50% 自动止损 · 15:40 ET 三级强平</dd></div>
                <div><dt>当前券商对账</dt><dd>{rec?.matches ? "一致 ✓" : "未通过"}</dd></div>
              </dl>
              <p className="schwab-muted">开启后您随时可通过顶部「一键暂停」立即冻结新开仓，或使用「紧急全平」强制市价平仓。</p>
            </div>
            <div className="schwab-modal-actions">
              <button type="button" className="schwab-btn schwab-btn-ghost" onClick={() => setModal(null)}>取消</button>
              <button type="button" className="schwab-btn schwab-btn-arm" disabled={actionBusy !== null} onClick={() => void handleArmConfirm()}>
                {actionBusy === "arm" ? "解锁中…" : "确认开启实盘 (LIVE)"}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === "flatten" && (
        <div className="schwab-modal-backdrop" onClick={() => setModal(null)}>
          <div className="schwab-modal is-danger" onClick={(e) => e.stopPropagation()}>
            <div className="schwab-modal-head">
              <h3><Flame size={20} weight="fill" className="schwab-down" /> 紧急全平并安全熔断</h3>
              <button type="button" className="schwab-icon-btn" onClick={() => setModal(null)}><X size={16} /></button>
            </div>
            <div className="schwab-modal-body">
              <p>此操作将<strong>立即执行</strong>：</p>
              <ul className="schwab-modal-list">
                <li>立刻锁入 <strong>HALTED</strong> 安全熔断，禁止任何自动下单；</li>
                <li>撤销嘉信账户内所有未成交在途挂单；</li>
                <li>以 <strong>MARKET 市价单</strong> 平清全部期权持仓。</li>
              </ul>
              <label className="schwab-form-full" style={{ marginTop: 10 }}>
                <span>请输入 <code>FLATTEN</code> 以确认执行：</span>
                <input
                  type="text"
                  autoFocus
                  placeholder="FLATTEN"
                  value={flattenInput}
                  onChange={(e) => setFlattenInput(e.target.value)}
                />
              </label>
            </div>
            <div className="schwab-modal-actions">
              <button type="button" className="schwab-btn schwab-btn-ghost" onClick={() => setModal(null)}>取消</button>
              <button
                type="button"
                className="schwab-btn schwab-btn-danger-solid"
                disabled={actionBusy !== null || flattenInput.trim().toUpperCase() !== "FLATTEN"}
                onClick={() => void handleFlattenConfirm()}
              >
                {actionBusy === "flatten" ? "执行全平中…" : "立即全平并熔断"}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === "close_pos" && pos && (
        <div className="schwab-modal-backdrop" onClick={() => setModal(null)}>
          <div className="schwab-modal" onClick={(e) => e.stopPropagation()}>
            <div className="schwab-modal-head">
              <h3><Warning size={20} weight="fill" className="schwab-warn-text" /> 手动平仓确认</h3>
              <button type="button" className="schwab-icon-btn" onClick={() => setModal(null)}><X size={16} /></button>
            </div>
            <div className="schwab-modal-body">
              <dl className="schwab-kv schwab-mono schwab-modal-summary">
                <div><dt>合约</dt><dd>{formatOccFriendly(pos.symbol)}</dd></div>
                <div><dt>持仓张数</dt><dd>{pos.qty} 张</dd></div>
                <div><dt>当前 Bid / Ask</dt><dd>{fmtUsd(pos.bid)} / {fmtUsd(pos.ask)}</dd></div>
                <div><dt>当前浮盈</dt><dd>{fmtSignedUsd(pos.unrealized_pnl)} ({fmtPct(pos.unrealized_pct)})</dd></div>
              </dl>
              <label className="schwab-checkbox" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={closeImmediateMarket}
                  onChange={(e) => setCloseImmediateMarket(e.target.checked)}
                />
                <span>跳过限价挂单，直接使用 MARKET 市价卖出（流动性充足时最快成交）</span>
              </label>
            </div>
            <div className="schwab-modal-actions">
              <button type="button" className="schwab-btn schwab-btn-ghost" onClick={() => setModal(null)}>取消</button>
              <button type="button" className="schwab-btn schwab-btn-warn" disabled={actionBusy !== null} onClick={() => void handleClosePositionConfirm()}>
                {actionBusy === "close_pos" ? "平仓中…" : closeImmediateMarket ? "立即市价平仓" : "分级限价平仓"}
              </button>
            </div>
          </div>
        </div>
      )}

      {modal === "reset_halt" && (
        <div className="schwab-modal-backdrop" onClick={() => setModal(null)}>
          <div className="schwab-modal" onClick={(e) => e.stopPropagation()}>
            <div className="schwab-modal-head">
              <h3><ShieldCheck size={20} weight="fill" /> 解除熔断并复位至 PAUSED</h3>
              <button type="button" className="schwab-icon-btn" onClick={() => setModal(null)}><X size={16} /></button>
            </div>
            <div className="schwab-modal-body">
              <p>熔断原因：<strong>{overview?.control?.halt_reason || "—"}</strong></p>
              <p>系统将先重新向嘉信核对持仓与未完结委托，确认一致后复位至 <strong>PAUSED（观察暂停）</strong>，不会直接开始自动发单。</p>
              <label className="schwab-checkbox" style={{ marginTop: 10 }}>
                <input
                  type="checkbox"
                  checked={forceResetReconcile}
                  onChange={(e) => setForceResetReconcile(e.target.checked)}
                />
                <span>我已在嘉信网页人工核实持仓，允许强制解除熔断（仅当对账无法自动消除时勾选）</span>
              </label>
            </div>
            <div className="schwab-modal-actions">
              <button type="button" className="schwab-btn schwab-btn-ghost" onClick={() => setModal(null)}>取消</button>
              <button type="button" className="schwab-btn schwab-btn-primary" disabled={actionBusy !== null} onClick={() => void handleResetHaltConfirm()}>
                {actionBusy === "reset_halt" ? "复位中…" : "确认复位至 PAUSED"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
