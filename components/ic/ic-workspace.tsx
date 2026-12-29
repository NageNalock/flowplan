"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  ArrowSquareOut,
  Bell,
  BellSlash,
  BookOpenText,
  CaretDown,
  CaretRight,
  ChartLineUp,
  Check,
  CheckCircle,
  DownloadSimple,
  EnvelopeSimple,
  Eye,
  EyeSlash,
  Flame,
  GearSix,
  Lightning,
  LockSimple,
  LockSimpleOpen,
  MagnifyingGlass,
  Newspaper,
  PencilSimple,
  Plus,
  Pulse,
  ShieldWarning,
  SlidersHorizontal,
  Trash,
  TrendUp,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import { AgentMarkdown } from "../agents/agent-markdown";
import { IcPerformanceView } from "./ic-performance-view";
import { IcReviewsView } from "./ic-reviews-view";
import {
  PulseTradeModal,
  presetFromActionOrder,
  presetFromWatch,
  type TradeModalPreset,
} from "../home/pulse-trade-modal";
import {
  isAShareEtfSymbol,
  PULSE_ALERT_SEVERITIES,
  PULSE_EMAIL_MODES,
  type PulseActionOrder,
  type PulseAlertSeverity,
  type PulseEmailMode,
  type PulseIntradayReevalStatus,
  type PulseNewsHit,
  type PulseNewsSearchResponse,
  type PulseNewsStatsResponse,
  type PulseOverviewPayload,
  type PulsePortfolioPosition,
  type PulsePortfolioSnapshot,
  type PulsePortfolioWatch,
  type PulsePortfolioWatchKind,
  type PulseSectorHeatItem,
  type PulseStockInspectionResponse,
  type PulseSymbolLookupResponse,
  type PulseSymbolProfile,
  type PulseTrackDetailPayload,
  type PulseTrackSummary,
  type PulseWatchTimingConfig,
} from "@/lib/pulse-shared";
import type { IcPlace, IcTab } from "@/lib/ic-shared";

const CANONICAL_SECTORS = [
  { sector: "电力电网", repEtf: "159611" },
  { sector: "科技芯片", repEtf: "588200" },
  { sector: "红利周期", repEtf: "512400" },
  { sector: "高端制造", repEtf: "515030" },
  { sector: "航运能源", repEtf: "561360" },
  { sector: "大金融", repEtf: "512070" },
  { sector: "内需消费", repEtf: "159928" },
  { sector: "医药医疗", repEtf: "512010" },
] as const;

const SOURCE_LABELS: Record<string, string> = {
  cls_telegraph: "财联社",
  eastmoney_fast: "东财快讯",
  sina_live: "新浪7×24",
  cninfo_ann: "巨潮公告",
  eastmoney_ann: "个股公告",
};

function fmtMoney(v: number): string {
  if (!Number.isFinite(v)) return "¥0";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  return `${sign}¥${abs.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSignedMoney(v: number): string {
  if (!Number.isFinite(v)) return "¥0";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}¥${Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number): string {
  if (!Number.isFinite(v)) return "0.00%";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function fmtPx(v: number | null | undefined, symbol: string, vehicle = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return "—";
  return v.toFixed(isAShareEtfSymbol(symbol, vehicle) ? 3 : 2);
}

function fmtRelTime(tsMs: number, nowMs: number): string {
  if (!tsMs) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const m = Math.floor(diffSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

function fmtDateTime(tsMs: number): string {
  if (!tsMs) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(tsMs));
  } catch {
    return new Date(tsMs).toISOString().slice(5, 16).replace("T", " ");
  }
}

function fmtClockTime(tsMs: number): string {
  if (!tsMs) return "";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(tsMs));
  } catch {
    return new Date(tsMs).toISOString().slice(11, 16);
  }
}

function shanghaiDateKey(tsMs = Date.now()): string {
  if (!tsMs) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(tsMs));
    const y = parts.find((p) => p.type === "year")?.value || "";
    const m = parts.find((p) => p.type === "month")?.value || "";
    const d = parts.find((p) => p.type === "day")?.value || "";
    return y && m && d ? `${y}-${m}-${d}` : "";
  } catch {
    return new Date(tsMs + 8 * 3600_000).toISOString().slice(0, 10);
  }
}

function isAShareTradingHours(tsMs = Date.now()): boolean {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Shanghai",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(tsMs));
    const wd = parts.find((p) => p.type === "weekday")?.value || "";
    if (wd === "Sat" || wd === "Sun") return false;
    const h = Number(parts.find((p) => p.type === "hour")?.value || 0);
    const m = Number(parts.find((p) => p.type === "minute")?.value || 0);
    const mins = h * 60 + m;
    return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 10;
  } catch {
    return false;
  }
}

function isSellWatchKind(kind: string): boolean {
  return kind === "sell_timing" || kind === "stop_loss" || kind === "take_profit";
}

function isClosedWatchStatus(status: string): boolean {
  return status === "executed" || status === "expired";
}

function watchStatusOrder(status: string): number {
  switch (status) {
    case "triggered":
      return 0;
    case "watching":
      return 1;
    case "ignored_today":
      return 2;
    case "paused":
      return 3;
    case "executed":
      return 4;
    case "expired":
      return 5;
    default:
      return 6;
  }
}

function splitWatchNote(w: PulsePortfolioWatch): { summary: string; detail: string } {
  const rawReason = (w.reason || "").trim();
  const cfgNote = (w.timingConfig?.note || "").trim();
  const pipeIdx = rawReason.indexOf("｜");
  if (pipeIdx > 0) {
    const head = rawReason.slice(0, pipeIdx).trim();
    const tail = rawReason.slice(pipeIdx + 1).trim();
    return { summary: cfgNote || head, detail: tail };
  }
  if (cfgNote && rawReason && rawReason !== cfgNote) {
    return { summary: cfgNote, detail: rawReason };
  }
  return { summary: cfgNote || rawReason, detail: "" };
}

function signalToneClass(signal: string): string {
  if (signal.includes("主攻")) return "is-attack";
  if (signal.includes("关注")) return "is-watch";
  if (signal.includes("规避")) return "is-avoid";
  return "is-neutral";
}

function orderActionTone(o: PulseActionOrder): string {
  if (o.side === "rotate" || o.action.includes("换仓")) return "is-rotate";
  if (o.side === "sell" || o.action.includes("止损") || o.action.includes("卖") || o.action.includes("减")) return "is-sell";
  if (o.side === "buy" || o.action.includes("买")) return "is-buy";
  return "is-hold";
}

function formatTimingSummary(
  cfg: PulseWatchTimingConfig | null | undefined,
  symbol: string,
  vehicle = "",
  fallbackLow?: number | null,
  fallbackHigh?: number | null,
  fallbackKind?: string,
): string {
  const kind = cfg?.watchKind || fallbackKind || "";
  if (kind === "none") return "";
  const parts: string[] = [];
  const lo = cfg?.triggerLow ?? fallbackLow ?? null;
  const hi = cfg?.triggerHigh ?? fallbackHigh ?? null;
  if (lo && hi) {
    parts.push(`${fmtPx(lo, symbol, vehicle)}–${fmtPx(hi, symbol, vehicle)}`);
  } else if (lo) {
    parts.push(kind === "sell_timing" ? `≥${fmtPx(lo, symbol, vehicle)}` : `≥${fmtPx(lo, symbol, vehicle)}`);
  } else if (hi) {
    parts.push(`≤${fmtPx(hi, symbol, vehicle)}`);
  }
  const cp = cfg?.confirmPct ?? 0;
  switch (cfg?.confirmMode) {
    case "reversal":
      if (kind === "sell_timing") {
        parts.push(cp > 0 ? `冲高回落 ${cp}% 卖` : "冲高回落卖");
      } else {
        parts.push(cp > 0 ? `回踩拐头 +${cp}% 买` : "回踩拐头买");
      }
      break;
    case "vwap_hold":
      parts.push(kind === "sell_timing" ? "破分时均价卖" : "站稳分时均价买");
      break;
    case "breakout":
      parts.push("突破确认买");
      break;
    case "touch":
      parts.push("触价触发");
      break;
  }
  if (cfg?.requireVwap === "above" && cfg.confirmMode !== "vwap_hold") {
    parts.push("需站上均价");
  } else if (cfg?.requireVwap === "below" && cfg.confirmMode !== "vwap_hold") {
    parts.push("需低于均价");
  }
  if (cfg?.maxGapUpPct && cfg.maxGapUpPct > 0) {
    parts.push(`高开≥+${cfg.maxGapUpPct}%放弃`);
  }
  if (cfg?.notBeforeTime) {
    parts.push(`${cfg.notBeforeTime} 后生效`);
  }
  if (cfg?.fallbackTime) {
    parts.push(`${cfg.fallbackTime} 兜底`);
  }
  if (cfg?.sellRatioPct && cfg.sellRatioPct > 0 && cfg.sellRatioPct < 100 && kind === "sell_timing") {
    parts.push(`卖${cfg.sellRatioPct}%`);
  }
  return parts.join(" · ");
}

function csvEscape(v: string | number | null | undefined): string {
  const s = v === null || v === undefined ? "" : String(v);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

type InitHoldingRow = {
  symbol: string;
  name: string;
  sector: string;
  quantity: string;
  avgCost: string;
  stopLoss: string;
  takeProfit: string;
};

export function IcWorkspace({
  workspaceId,
  canEdit,
  initialPlace,
  onNavigateHash,
  notify,
  notifyError,
}: {
  workspaceId: string;
  canEdit: boolean;
  initialPlace?: IcPlace | null;
  onNavigateHash?: (place: IcPlace) => void;
  notify: (msg: string) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const [overview, setOverview] = useState<PulseOverviewPayload | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PulseTrackDetailPayload | null>(null);
  // Only non-null when the user explicitly selects an older historical run in Briefings tab;
  // null always tracks the newest run from the server so refreshes never stay stuck on stale data.
  const [pinnedRunId, setPinnedRunId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<PulsePortfolioSnapshot | null>(null);
  const [tab, setTab] = useState<IcTab>(initialPlace?.tab || "desk");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Watchlist & Action Orders view states (calm by default: closed history collapsed)
  const [showWatchHistory, setShowWatchHistory] = useState(false);
  const [watchFilter, setWatchFilter] = useState<"all" | "sell" | "buy">("all");
  const [expandedWatchIds, setExpandedWatchIds] = useState<Record<string, boolean>>({});
  const [showCompletedOrders, setShowCompletedOrders] = useState(false);

  const syncInFlightRef = useRef(false);
  const lastSyncRef = useRef(0);
  const selectedTrackIdRef = useRef<string | null>(null);
  const pinnedRunIdRef = useRef<string | null>(null);
  const tabRef = useRef<IcTab>(tab);
  selectedTrackIdRef.current = selectedTrackId;
  pinnedRunIdRef.current = pinnedRunId;
  tabRef.current = tab;

  // Trade modal
  const [tradeModalOpen, setTradeModalOpen] = useState(false);
  const [tradePreset, setTradePreset] = useState<TradeModalPreset | null>(null);

  // Instant symbol inspection
  const [inspectInput, setInspectInput] = useState(initialPlace?.symbol || "");
  const [inspectDays, setInspectDays] = useState<number>(90);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [inspection, setInspection] = useState<PulseStockInspectionResponse | null>(null);

  // Inline position editing
  const [editingSym, setEditingSym] = useState<string | null>(null);
  const [editStop, setEditStop] = useState("");
  const [editTake, setEditTake] = useState("");
  const [editTrailing, setEditTrailing] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editCalQty, setEditCalQty] = useState("");
  const [editCalCost, setEditCalCost] = useState("");

  // Add watch form
  const [showAddWatch, setShowAddWatch] = useState(false);
  const [wSymbol, setWSymbol] = useState("");
  const [wName, setWName] = useState("");
  const [wSector, setWSector] = useState("");
  const [wKind, setWKind] = useState<PulsePortfolioWatchKind>("buy_dip");
  const [wBuyLow, setWBuyLow] = useState("");
  const [wBuyHigh, setWBuyHigh] = useState("");
  const [wStopLoss, setWStopLoss] = useState("");
  const [wTakeProfit, setWTakeProfit] = useState("");
  const [wMaxGap, setWMaxGap] = useState("");
  const [wReason, setWReason] = useState("");
  const [reevalStatus, setReevalStatus] = useState<PulseIntradayReevalStatus | null>(null);

  // Permanent News Memory search
  const [newsQuery, setNewsQuery] = useState("");
  const [newsSector, setNewsSector] = useState("");
  const [newsSymbol, setNewsSymbol] = useState("");
  const [newsDays, setNewsDays] = useState<number>(90);
  const [newsOnlyRisk, setNewsOnlyRisk] = useState(false);
  const [newsSort, setNewsSort] = useState<"relevance" | "recent">("relevance");
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsRes, setNewsRes] = useState<PulseNewsSearchResponse | null>(null);
  const [newsStats, setNewsStats] = useState<PulseNewsStatsResponse | null>(null);

  // Settings tab: Account risk/fees
  const [cfgReserve, setCfgReserve] = useState("0");
  const [cfgMaxPos, setCfgMaxPos] = useState("70");
  const [cfgMaxSingle, setCfgMaxSingle] = useState("25");
  const [cfgMaxSector, setCfgMaxSector] = useState("35");
  const [cfgCommBps, setCfgCommBps] = useState("2.5");
  const [cfgMinComm, setCfgMinComm] = useState("5");
  const [cfgEtfWaive, setCfgEtfWaive] = useState(true);
  const [cfgMinHoldDays, setCfgMinHoldDays] = useState("3");
  const [cfgTrailingAct, setCfgTrailingAct] = useState("8");
  const [cfgTrailingDd, setCfgTrailingDd] = useState("5");

  // Settings tab: Email
  const [emailEnabled, setEmailEnabled] = useState(false);
  const [emailRecipients, setEmailRecipients] = useState("");
  const [emailMode, setEmailMode] = useState<PulseEmailMode>("every_change");
  const [emailMinSeverity, setEmailMinSeverity] = useState<PulseAlertSeverity>("action");
  const [emailIncludeReport, setEmailIncludeReport] = useState(true);

  // Settings tab: Batch init
  const [initCash, setInitCash] = useState("");
  const [showInitAdvanced, setShowInitAdvanced] = useState(false);
  const [initDirty, setInitDirty] = useState(false);
  const [initRows, setInitRows] = useState<InitHoldingRow[]>([
    { symbol: "", name: "", sector: "", quantity: "", avgCost: "", stopLoss: "", takeProfit: "" },
  ]);
  const [profileCache, setProfileCache] = useState<Record<string, PulseSymbolProfile>>({});
  const [lookupPending, setLookupPending] = useState<Record<string, boolean>>({});

  const portfolioTracks = useMemo(() => {
    const list = overview?.tracks || [];
    const enabled = list.filter((tr) => tr.portfolioEnabled);
    return enabled.length > 0 ? enabled : list;
  }, [overview]);

  const activeTrack: PulseTrackSummary | null = useMemo(() => {
    if (!overview) return null;
    if (selectedTrackId) {
      const found = overview.tracks.find((tr) => tr.id === selectedTrackId);
      if (found) return found;
    }
    if (initialPlace?.track) {
      const bySlug = overview.tracks.find((tr) => tr.slug === initialPlace.track);
      if (bySlug) return bySlug;
    }
    return overview.tracks.find((tr) => tr.portfolioEnabled) || overview.tracks[0] || null;
  }, [overview, selectedTrackId, initialPlace?.track]);

  const loadTrackData = useCallback(
    async (trackId: string, runId?: string | null) => {
      const qs = new URLSearchParams({ workspaceId, trackId });
      if (runId) qs.set("runId", runId);
      const [det, port] = await Promise.all([
        api<PulseTrackDetailPayload>(`/api/pulse/track?${qs.toString()}`),
        api<PulsePortfolioSnapshot>(
          `/api/pulse/portfolio?workspaceId=${encodeURIComponent(workspaceId)}&trackId=${encodeURIComponent(trackId)}`,
        ).catch(() => null),
      ]);
      const ts = Date.now();
      setDetail(det);
      setSnapshot(port);
      setNowMs(ts);
      setLastSyncedAt(ts);
      lastSyncRef.current = ts;
    },
    [workspaceId],
  );

  const loadAll = useCallback(
    async (opts?: { silent?: boolean; forceLatest?: boolean; includeQuotes?: boolean; notifyOnDone?: boolean }) => {
      if (syncInFlightRef.current) return;
      syncInFlightRef.current = true;
      const silent = Boolean(opts?.silent);
      if (!silent) setLoading(true);
      else setRefreshing(true);
      try {
        let quotesUpdated: number | null = null;
        if (opts?.includeQuotes && canEdit) {
          try {
            const qRes = await api<{ available: boolean; updated?: number }>("/api/pulse/portfolio/refresh-quotes", {
              workspaceId,
            });
            if (qRes.available) quotesUpdated = qRes.updated ?? 0;
          } catch {
            // Quote refresh is best-effort; never block desk reload when off-hours or disconnected.
          }
        }
        const ov = await api<PulseOverviewPayload>(`/api/pulse/overview?workspaceId=${encodeURIComponent(workspaceId)}`);
        setOverview(ov);
        const curTrackId = selectedTrackIdRef.current;
        const target =
          (curTrackId && ov.tracks.find((tr) => tr.id === curTrackId)) ||
          (initialPlace?.track && ov.tracks.find((tr) => tr.slug === initialPlace.track)) ||
          ov.tracks.find((tr) => tr.portfolioEnabled) ||
          ov.tracks[0] ||
          null;
        if (target) {
          setSelectedTrackId(target.id);
          if (opts?.forceLatest) setPinnedRunId(null);
          const effectiveRunId = opts?.forceLatest || tabRef.current !== "briefings" ? null : pinnedRunIdRef.current;
          await loadTrackData(target.id, effectiveRunId);
        } else {
          const ts = Date.now();
          setDetail(null);
          setSnapshot(null);
          setLastSyncedAt(ts);
          lastSyncRef.current = ts;
        }
        if ((tabRef.current === "reviews" || tabRef.current === "performance") && (opts?.forceLatest || silent)) {
          setRefreshNonce((n) => n + 1);
        }
        if (opts?.notifyOnDone) {
          if (quotesUpdated !== null && quotesUpdated > 0) {
            notify(
              t("Daten & {0} Live-Kurse aktualisiert.", "Synced latest data & {0} live quote(s).").replace(
                "{0}",
                String(quotesUpdated),
              ),
            );
          } else {
            notify(t("Strategie & Depot aktualisiert.", "Synced latest strategy & portfolio."));
          }
        }
      } catch (err) {
        if (!silent || opts?.notifyOnDone) notifyError(err);
      } finally {
        syncInFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [workspaceId, canEdit, initialPlace?.track, loadTrackData, notify, notifyError, t],
  );

  useEffect(() => {
    void loadAll({ forceLatest: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  useEffect(() => {
    if (!initialPlace) return;
    setTab(initialPlace.tab || "desk");
  }, [initialPlace]);

  // Auto-refresh silently when returning to this window/tab (fixes stale data after Desktop tray reopen)
  // and gently poll while visible so relative timestamps & desk state stay fresh without Cmd+R.
  useEffect(() => {
    const maybeSilentRefresh = (minAgeMs: number) => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSyncRef.current < minAgeMs) return;
      void loadAll({ silent: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeSilentRefresh(15_000);
    };
    const onFocus = () => maybeSilentRefresh(15_000);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    const tick = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (document.visibilityState !== "visible") return;
      const pollMs = isAShareTradingHours(now) ? 60_000 : 180_000;
      if (now - lastSyncRef.current >= pollMs) {
        void loadAll({ silent: true });
      }
    }, 30_000);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(tick);
    };
  }, [loadAll]);

  // Sync settings form fields when snapshot or track detail updates
  useEffect(() => {
    if (snapshot?.account) {
      const a = snapshot.account;
      setCfgReserve(String(a.cashReserve ?? 0));
      setCfgMaxPos(String(a.maxPositionPct ?? 70));
      setCfgMaxSingle(String(a.maxSinglePct ?? 25));
      setCfgMaxSector(String(a.maxSectorPct ?? 35));
      setCfgCommBps(String(Math.round((a.commissionRate ?? 0.00025) * 10000 * 100) / 100));
      setCfgMinComm(String(a.minCommission ?? 5));
      setCfgEtfWaive(Boolean(a.etfWaiveMinFee));
      setCfgMinHoldDays(String(a.rotationMinHoldDays ?? 3));
      setCfgTrailingAct(String(a.trailingActivatePct ?? 8));
      setCfgTrailingDd(String(a.trailingDrawdownPct ?? 5));
      setInitCash(String(a.cashBalance ?? 0));
    }
  }, [snapshot?.account]);

  // Pre-fill existing holdings into batch import form unless the user is actively editing it
  useEffect(() => {
    if (initDirty || !snapshot) return;
    if (snapshot.positions.length > 0) {
      setInitRows(
        snapshot.positions.map((p) => ({
          symbol: p.symbol,
          name: p.name || "",
          sector: p.sector || "",
          quantity: String(p.totalQty),
          avgCost: String(p.avgCost),
          stopLoss: p.stopLoss ? String(p.stopLoss) : "",
          takeProfit: p.takeProfit ? String(p.takeProfit) : "",
        })),
      );
    }
  }, [snapshot, initDirty]);

  // Fast 6-digit symbol metadata & live price auto-lookup (cached in state)
  const lookupSymbols = useCallback(
    async (rawCodes: string[]) => {
      const syms = [
        ...new Set(
          rawCodes
            .map((c) => c.trim().replace(/^(SH|SZ|BJ)/i, "").replace(/\.(SH|SZ|BJ)$/i, ""))
            .filter((c) => /^\d{6}$/.test(c)),
        ),
      ].filter((c) => !profileCache[c] && !lookupPending[c]);
      if (syms.length === 0) return;
      setLookupPending((prev) => {
        const next = { ...prev };
        for (const s of syms) next[s] = true;
        return next;
      });
      try {
        const res = await api<PulseSymbolLookupResponse>(
          `/api/pulse/portfolio/lookup?workspaceId=${encodeURIComponent(workspaceId)}&symbols=${encodeURIComponent(syms.join(","))}`,
        );
        if (res.available && res.items.length > 0) {
          setProfileCache((prev) => {
            const next = { ...prev };
            for (const item of res.items) next[item.symbol] = item;
            return next;
          });
        }
      } catch {
        // Silent fallback: backend will still auto-enrich on submit
      } finally {
        setLookupPending((prev) => {
          const next = { ...prev };
          for (const s of syms) delete next[s];
          return next;
        });
      }
    },
    [workspaceId, profileCache, lookupPending],
  );

  // Auto-lookup 6-digit codes typed in Batch Import rows
  useEffect(() => {
    const codes = initRows
      .map((r) => r.symbol.trim().replace(/^(SH|SZ|BJ)/i, ""))
      .filter((c) => /^\d{6}$/.test(c) && !profileCache[c] && !lookupPending[c]);
    if (codes.length === 0) return;
    const timer = window.setTimeout(() => {
      void lookupSymbols(codes);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [initRows, profileCache, lookupPending, lookupSymbols]);

  // Auto-lookup 6-digit code typed in Add Watch form
  useEffect(() => {
    const clean = wSymbol.trim().replace(/^(SH|SZ|BJ)/i, "");
    if (!/^\d{6}$/.test(clean)) return;
    const cached = profileCache[clean];
    if (cached) {
      if (!wName.trim() && cached.name) setWName(cached.name);
      if (!wSector.trim() && cached.sector) setWSector(cached.sector);
      return;
    }
    const timer = window.setTimeout(() => {
      void lookupSymbols([clean]);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [wSymbol, wName, wSector, profileCache, lookupSymbols]);

  useEffect(() => {
    if (detail?.track?.email) {
      const e = detail.track.email;
      setEmailEnabled(Boolean(e.enabled));
      setEmailRecipients((e.recipients || []).join(", "));
      setEmailMode(e.mode || "every_change");
      setEmailMinSeverity(e.minSeverity || "action");
      setEmailIncludeReport(Boolean(e.includeReport));
    }
  }, [detail?.track?.id, detail?.track?.email]);

  const switchTab = (next: IcTab) => {
    setTab(next);
    onNavigateHash?.({ track: activeTrack?.slug, tab: next });
    if (next === "desk" && pinnedRunId && activeTrack) {
      setPinnedRunId(null);
      void loadTrackData(activeTrack.id, null);
    }
  };

  const handleSelectTrack = async (trackId: string) => {
    setSelectedTrackId(trackId);
    setPinnedRunId(null);
    const tr = overview?.tracks.find((x) => x.id === trackId);
    onNavigateHash?.({ track: tr?.slug, tab });
    setBusyKey("track:switch");
    try {
      await loadTrackData(trackId, null);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  // Instant symbol inspection
  const runInspect = useCallback(
    async (rawSym: string, days = inspectDays) => {
      const clean = rawSym.trim().replace(/^(SH|SZ|BJ)/i, "");
      if (!/^\d{6}$/.test(clean)) {
        notify(t("Bitte gültigen 6-stelligen Code eingeben.", "Please enter a valid 6-digit A-share code."));
        return;
      }
      setInspectInput(clean);
      setInspectDays(days);
      setInspectLoading(true);
      try {
        const res = await api<PulseStockInspectionResponse>(
          `/api/pulse/portfolio/inspect?workspaceId=${encodeURIComponent(workspaceId)}&symbol=${encodeURIComponent(clean)}&days=${days}`,
        );
        setInspection(res);
      } catch (err) {
        notifyError(err);
      } finally {
        setInspectLoading(false);
      }
    },
    [workspaceId, inspectDays, notify, notifyError, t],
  );

  // Auto-inspect if hash passed ?symbol=600406
  useEffect(() => {
    if (initialPlace?.symbol && /^\d{6}$/.test(initialPlace.symbol)) {
      void runInspect(initialPlace.symbol, 90);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPlace?.symbol]);

  // Unified refresh: syncs latest strategy run, portfolio snapshot, live quotes (best-effort), and current sub-view
  const handleManualRefresh = () => {
    void loadAll({ silent: true, forceLatest: true, includeQuotes: canEdit, notifyOnDone: true });
  };

  // Permanent News search
  const runNewsSearch = useCallback(
    async (overrides?: {
      q?: string;
      sector?: string;
      symbol?: string;
      days?: number;
      risk?: boolean;
      sort?: "relevance" | "recent";
    }) => {
      const q = overrides?.q !== undefined ? overrides.q : newsQuery;
      const sector = overrides?.sector !== undefined ? overrides.sector : newsSector;
      const symbol = overrides?.symbol !== undefined ? overrides.symbol : newsSymbol;
      const days = overrides?.days !== undefined ? overrides.days : newsDays;
      const risk = overrides?.risk !== undefined ? overrides.risk : newsOnlyRisk;
      const sort = overrides?.sort !== undefined ? overrides.sort : newsSort;

      setNewsLoading(true);
      try {
        const params = new URLSearchParams({ workspaceId, days: String(days), sort, limit: "25" });
        if (q.trim()) params.set("q", q.trim());
        if (sector.trim()) params.set("sector", sector.trim());
        if (symbol.trim()) params.set("symbol", symbol.trim());
        if (risk) params.set("risk", "1");
        const res = await api<PulseNewsSearchResponse>(`/api/pulse/portfolio/news?${params.toString()}`);
        setNewsRes(res);
      } catch (err) {
        notifyError(err);
      } finally {
        setNewsLoading(false);
      }
    },
    [workspaceId, newsQuery, newsSector, newsSymbol, newsDays, newsOnlyRisk, newsSort, notifyError],
  );

  // Auto-load News DB stats & initial headlines when entering the News tab
  useEffect(() => {
    if (tab !== "news") return;
    let alive = true;
    void (async () => {
      try {
        const st = await api<PulseNewsStatsResponse>(
          `/api/pulse/portfolio/news-stats?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        if (alive) setNewsStats(st);
      } catch {}
    })();
    if (!newsRes) {
      void runNewsSearch();
    }
    return () => {
      alive = false;
    };
  }, [tab, workspaceId, newsRes, runNewsSearch]);

  // 8-Sector Rotation Radar merging AI sectorHeat + real portfolio sectorWeights
  const sectorRadar = useMemo(() => {
    const heatMap = new Map<string, PulseSectorHeatItem>();
    for (const h of detail?.sectorHeat || activeTrack?.sectorHeat || []) {
      heatMap.set(h.sector, h);
    }
    const weightMap = new Map<string, { weightPct: number; marketValue: number }>();
    for (const sw of snapshot?.summary.sectorWeights || []) {
      weightMap.set(sw.sector, { weightPct: sw.weightPct, marketValue: sw.marketValue });
    }
    const maxSec = snapshot?.account.maxSectorPct ?? 35;
    return CANONICAL_SECTORS.map((base) => {
      const heat = heatMap.get(base.sector);
      const wt = weightMap.get(base.sector);
      const weightPct = wt?.weightPct ?? 0;
      return {
        sector: base.sector,
        repEtf: heat?.representativeEtf || base.repEtf,
        signal: heat?.signal || "中性",
        driver: heat?.driver || "",
        weightPct,
        marketValue: wt?.marketValue ?? 0,
        overweight: weightPct > maxSec,
        maxSec,
      };
    });
  }, [detail?.sectorHeat, activeTrack?.sectorHeat, snapshot]);

  const executedTodaySet = useMemo(() => new Set(snapshot?.executedSignalKeysToday || []), [snapshot?.executedSignalKeysToday]);

  // Position helpers
  const startEditPos = (p: PulsePortfolioPosition) => {
    setEditingSym(p.symbol);
    setEditStop(p.stopLoss ? String(p.stopLoss) : "");
    setEditTake(p.takeProfit ? String(p.takeProfit) : "");
    setEditTrailing(p.trailingStopPct ? String(p.trailingStopPct) : "");
    setEditNotes(p.notes || "");
    setEditCalQty("");
    setEditCalCost("");
  };

  const handleSavePos = async (symbol: string) => {
    if (!activeTrack) return;
    setBusyKey(`pos:save:${symbol}`);
    try {
      const body: Record<string, unknown> = {
        workspaceId,
        trackId: activeTrack.id,
        symbol,
        stopLoss: editStop.trim() ? Number(editStop) : null,
        takeProfit: editTake.trim() ? Number(editTake) : null,
        trailingStopPct: editTrailing.trim() ? Number(editTrailing) : null,
        notes: editNotes.trim(),
      };
      if (editCalQty.trim() !== "") body.calibrateQty = Number(editCalQty);
      if (editCalCost.trim() !== "") body.calibrateAvgCost = Number(editCalCost);
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/positions/update", body);
      setSnapshot(next);
      setEditingSym(null);
      notify(t("Position & Regeln aktualisiert.", "Position & watch rules saved."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePosFlag = async (p: PulsePortfolioPosition, field: "watchEnabled" | "locked") => {
    if (!activeTrack) return;
    setBusyKey(`pos:${p.symbol}:${field}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/positions/update", {
        workspaceId,
        trackId: activeTrack.id,
        symbol: p.symbol,
        [field]: !p[field],
      });
      setSnapshot(next);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddWatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTrack || !wSymbol.trim()) return;
    setBusyKey("watch:add");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/upsert", {
        workspaceId,
        trackId: activeTrack.id,
        watches: [
          {
            symbol: wSymbol.trim(),
            name: wName.trim() || undefined,
            sector: wSector.trim() || undefined,
            kind: wKind,
            source: "manual",
            buyLow: wBuyLow.trim() ? Number(wBuyLow) : null,
            buyHigh: wBuyHigh.trim() ? Number(wBuyHigh) : null,
            maxGapUpPct: wMaxGap.trim() ? Number(wMaxGap) : 0,
            stopLoss: wStopLoss.trim() ? Number(wStopLoss) : null,
            takeProfit: wTakeProfit.trim() ? Number(wTakeProfit) : null,
            timingConfig: {
              watchKind: wKind,
              triggerLow: wBuyLow.trim() ? Number(wBuyLow) : null,
              triggerHigh: wBuyHigh.trim() ? Number(wBuyHigh) : null,
              confirmMode: "touch",
              requireVwap: "none",
              maxGapUpPct: wMaxGap.trim() ? Number(wMaxGap) : null,
              note: wReason.trim(),
            },
            reason: wReason.trim(),
          },
        ],
      });
      setSnapshot(next);
      setShowAddWatch(false);
      setWSymbol("");
      setWName("");
      setWSector("");
      setWBuyLow("");
      setWBuyHigh("");
      setWStopLoss("");
      setWTakeProfit("");
      setWReason("");
      notify(t("Beobachtungsregel hinzugefügt.", "Watchlist rule added."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddInspectionToWatch = async () => {
    if (!activeTrack || !inspection?.available || !inspection.symbol) return;
    setBusyKey("inspect:watch");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/upsert", {
        workspaceId,
        trackId: activeTrack.id,
        watches: [
          {
            symbol: inspection.symbol,
            name: inspection.name || inspection.symbol,
            sector: inspection.sector || "",
            kind: "buy_dip",
            source: "manual",
            buyLow: null,
            buyHigh: inspection.report?.valuation?.lastPrice || inspection.report?.close || null,
            maxGapUpPct: 0,
            stopLoss: null,
            reason: `即查加入（250D分位 ${(inspection.report?.pricePos250Pct ?? 0).toFixed(0)}%）`,
          },
        ],
      });
      setSnapshot(next);
      notify(t("Zur Watchlist hinzugefügt.", "Added to watchlist."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleWatchAction = async (
    w: PulsePortfolioWatch,
    action: "ignore_today" | "resume" | "pause" | "delete",
  ) => {
    if (!activeTrack) return;
    setBusyKey(`watch:${w.id}:${action}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/action", {
        workspaceId,
        trackId: activeTrack.id,
        watchId: w.id,
        action,
      });
      setSnapshot(next);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearWatchHistory = async () => {
    const count = (snapshot?.watches || []).filter((w) => isClosedWatchStatus(w.status)).length;
    if (!activeTrack || count === 0) return;
    if (
      !window.confirm(
        t(
          "Alle {0} abgeschlossenen/abgelaufenen Regeln aus dem Verlauf entfernen? Aktive Regeln bleiben unverändert.",
          "Clear all {0} executed/expired history rules? Active watches will not be affected.",
        ).replace("{0}", String(count)),
      )
    ) {
      return;
    }
    setBusyKey("watch:clear_history");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/action", {
        workspaceId,
        trackId: activeTrack.id,
        action: "clear_history",
      });
      setSnapshot(next);
      setShowWatchHistory(false);
      notify(t("Verlauf bereinigt.", "Watchlist history cleared."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleAckAlert = async (alertKey: string) => {
    if (!activeTrack) return;
    setBusyKey(`alert:${alertKey}`);
    try {
      await api("/api/pulse/alert", {
        workspaceId,
        trackId: activeTrack.id,
        alertKey,
        action: "ack",
      });
      await loadTrackData(activeTrack.id, tab === "briefings" ? pinnedRunId : null);
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUndoTrade = async (tradeId: string) => {
    if (!activeTrack) return;
    setBusyKey(`trade:del:${tradeId}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/trades/delete", {
        workspaceId,
        trackId: activeTrack.id,
        tradeId,
      });
      setSnapshot(next);
      notify(t("Trade undone & portfolio recomputed.", "Trade undone & portfolio recomputed."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportTradesCSV = () => {
    const trades = snapshot?.recentTrades || [];
    if (trades.length === 0) return;
    const header = ["日期", "方向", "代码", "名称", "板块", "数量", "成交价", "手续费", "金额", "备注"];
    const lines = [
      header.map(csvEscape).join(","),
      ...trades.map((tr) =>
        [
          tr.tradeDate,
          tr.side,
          tr.symbol,
          tr.name,
          tr.sector,
          tr.quantity,
          tr.price,
          tr.fee,
          tr.amount,
          tr.notes,
        ]
          .map(csvEscape)
          .join(","),
      ),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ic-trades-${activeTrack?.slug || "portfolio"}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveAccountCfg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTrack) return;
    setBusyKey("acc:cfg");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/account", {
        workspaceId,
        trackId: activeTrack.id,
        cashReserve: Number(cfgReserve) || 0,
        maxPositionPct: Number(cfgMaxPos) || 70,
        maxSinglePct: Number(cfgMaxSingle) || 25,
        maxSectorPct: Number(cfgMaxSector) || 35,
        commissionRate: (Number(cfgCommBps) || 2.5) / 10000,
        minCommission: Number(cfgMinComm) || 5,
        etfWaiveMinFee: cfgEtfWaive,
        rotationMinHoldDays: Number(cfgMinHoldDays) || 3,
        trailingActivatePct: Number(cfgTrailingAct) || 8,
        trailingDrawdownPct: Number(cfgTrailingDd) || 5,
      });
      setSnapshot(next);
      notify(t("Account & risk settings saved.", "Account & risk settings saved."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTrack) return;
    const recipients = emailRecipients
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    setBusyKey("email:save");
    try {
      await api("/api/pulse/track/update", {
        workspaceId,
        trackId: activeTrack.id,
        email: {
          enabled: emailEnabled,
          recipients,
          mode: emailMode,
          minSeverity: emailMinSeverity,
          cooldownSec: detail?.track.email.cooldownSec ?? 0,
          includeReport: emailIncludeReport,
        },
        portfolioEnabled: true,
      });
      await loadTrackData(activeTrack.id, tab === "briefings" ? pinnedRunId : null);
      notify(t("E-Mail-Einstellungen gespeichert.", "E-mail alert settings saved."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendTestEmail = async () => {
    if (!activeTrack) return;
    const recipients = emailRecipients
      .split(/[\s,;]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (recipients.length === 0) {
      notify(t("Bitte mindestens eine Empfänger-E-Mail angeben.", "Please enter at least one recipient e-mail address."));
      return;
    }
    setBusyKey("email:test");
    try {
      const res = await api<{ sent: number }>("/api/pulse/track/email-test", {
        workspaceId,
        trackId: activeTrack.id,
        recipients,
        includeReport: emailIncludeReport,
      });
      notify(
        t("Test-E-Mail an {0} Empfänger gesendet.", "Test e-mail sent to {0} recipient(s).").replace("{0}", String(res.sent)),
      );
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTrack) return;
    const cashVal = Number(initCash);
    if (!Number.isFinite(cashVal) || cashVal < 0) {
      notify(t("Bitte gültigen Barbestand eingeben.", "Please enter a valid cash balance."));
      return;
    }
    const holdings = initRows
      .filter((r) => r.symbol.trim() && Number(r.quantity) > 0 && Number(r.avgCost) > 0)
      .map((r) => {
        const cleanSym = r.symbol.trim().replace(/^(SH|SZ|BJ)/i, "");
        const prof = profileCache[cleanSym];
        return {
          symbol: cleanSym,
          name: r.name.trim() || prof?.name || undefined,
          sector: r.sector.trim() || prof?.sector || undefined,
          quantity: Number(r.quantity),
          avgCost: Number(r.avgCost),
          stopLoss: r.stopLoss.trim() ? Number(r.stopLoss) : null,
          takeProfit: r.takeProfit.trim() ? Number(r.takeProfit) : null,
        };
      });
    setBusyKey("init:save");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/init", {
        workspaceId,
        trackId: activeTrack.id,
        cashBalance: cashVal,
        holdings,
        autoStopLoss: false,
      });
      setSnapshot(next);
      setInitDirty(false);
      notify(t("Reales Portfolio importiert.", "Real portfolio initialized."));
      switchTab("desk");
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  const handleEnablePortfolioOnTrack = async (trackId: string) => {
    setBusyKey("track:enable");
    try {
      await api("/api/pulse/track/update", { workspaceId, trackId, portfolioEnabled: true });
      await loadAll();
      notify(t("Portfolio-Verfolgung aktiviert.", "Real portfolio tracking enabled."));
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  // Poll intraday AI re-evaluation status while active
  useEffect(() => {
    if (!reevalStatus?.running) return;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const st = await api<PulseIntradayReevalStatus>(
          `/api/pulse/portfolio/reeval-status?workspaceId=${encodeURIComponent(workspaceId)}`,
        );
        if (!alive) return;
        setReevalStatus(st);
        if (!st.running) {
          if (st.lastError) {
            notifyError(new Error(st.lastError));
          } else {
            notify(t("Intraday AI-Neubewertung abgeschlossen.", "Intraday AI re-evaluation finished."));
          }
          void loadAll({ silent: true, forceLatest: true });
        }
      } catch {
        // Keep polling transiently
      }
    }, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [reevalStatus?.running, workspaceId, loadAll, notify, notifyError, t]);

  const handleTriggerIntradayReeval = async () => {
    setBusyKey("reeval:start");
    try {
      const res = await api<PulseIntradayReevalStatus>("/api/pulse/portfolio/reeval", {
        workspaceId,
        reason: "用户在投委会实盘台手动点击盘中即时重评",
      });
      if (!res.available) {
        notifyError(new Error(res.reason || "Control API unavailable"));
        return;
      }
      setReevalStatus(res);
      notify(
        res.started
          ? t("AI-Neubewertung gestartet – Strategie & Watchlist werden in ca. 1–2 Min aktualisiert.", "AI re-evaluation started — strategy & timing watches will refresh in ~1–2 min.")
          : t("AI-Neubewertung läuft bereits.", "AI re-evaluation is already running."),
      );
    } catch (err) {
      notifyError(err);
    } finally {
      setBusyKey(null);
    }
  };

  if (loading && !overview) {
    return (
      <div className="ic-shell">
        <div className="ic-empty-state">
          <ChartLineUp size={32} />
          <p>{t("Lade Investment-Desk…", "Loading Investment Desk…")}</p>
        </div>
      </div>
    );
  }

  if (!activeTrack) {
    return (
      <div className="ic-shell">
        <div className="ic-empty-state">
          <ChartLineUp size={36} />
          <h2>{t("Investment-Desk", "Investment Desk")}</h2>
          <p>
            {t(
              "Noch kein Strategie-Track vorhanden. Sobald phantom-stock oder ein Pulse-Track Daten sendet, erscheint hier das vollständige Handels- und Research-Desk.",
              "No strategy track found yet. Once phantom-stock pushes its first run to Flowplan Pulse, your full trading desk and news memory will appear here.",
            )}
          </p>
        </div>
      </div>
    );
  }

  const summary = snapshot?.summary;
  const positions = snapshot?.positions || [];
  const watches = snapshot?.watches || [];
  const actionOrders = detail?.actionOrders || snapshot?.actionOrders || [];
  const activeAlerts = detail?.allAlerts?.filter((a) => a.state === "active") || [];
  const todayCST = summary?.todayDate || shanghaiDateKey(nowMs);
  const heldSymSet = new Set(positions.filter((p) => p.totalQty > 0).map((p) => p.symbol));
  const activeRunId = detail?.selectedRunId || null;
  const latestRunId = detail?.runs?.[0]?.id || null;
  const isViewingHistoricalRun = Boolean(pinnedRunId && latestRunId && activeRunId && activeRunId !== latestRunId);

  const watchByKey = new Map<string, PulsePortfolioWatch>();
  for (const w of watches) {
    watchByKey.set(`${w.symbol}|${w.kind}`, w);
  }

  // Split watches into Active (live / paused / ignored_today) vs Closed History (executed / expired)
  const activeWatches = watches
    .filter((w) => !isClosedWatchStatus(w.status))
    .slice()
    .sort((a, b) => {
      const rankDiff = watchStatusOrder(a.status) - watchStatusOrder(b.status);
      if (rankDiff !== 0) return rankDiff;
      if (a.priority !== b.priority) return b.priority - a.priority;
      return b.updatedAt - a.updatedAt;
    });
  const historyWatches = watches
    .filter((w) => isClosedWatchStatus(w.status))
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const executedHistoryCount = historyWatches.filter((w) => w.status === "executed").length;
  const expiredHistoryCount = historyWatches.filter((w) => w.status === "expired").length;

  const activeSellCountAll = activeWatches.filter((w) => isSellWatchKind(w.kind)).length;
  const activeBuyCountAll = activeWatches.length - activeSellCountAll;
  const visibleActiveWatches =
    watchFilter === "sell"
      ? activeWatches.filter((w) => isSellWatchKind(w.kind))
      : watchFilter === "buy"
        ? activeWatches.filter((w) => !isSellWatchKind(w.kind))
        : activeWatches;

  // Smartly classify Action Orders: Pending actionable vs Hold & Watch vs Completed today
  const isOrderDoneToday = (o: PulseActionOrder): boolean => {
    if (executedTodaySet.has(o.key)) return true;
    if (o.side === "sell") {
      if (!heldSymSet.has(o.symbol)) return true;
      const sw = watchByKey.get(`${o.symbol}|sell_timing`);
      if (sw && sw.status === "executed" && shanghaiDateKey(sw.updatedAt) === todayCST) return true;
    } else if (o.side === "buy" || o.side === "rotate") {
      const bw = watchByKey.get(`${o.symbol}|buy_dip`) || watchByKey.get(`${o.symbol}|rotate_in`);
      if (bw && bw.status === "executed" && shanghaiDateKey(bw.updatedAt) === todayCST) return true;
    }
    return false;
  };
  const pendingActionOrders: PulseActionOrder[] = [];
  const holdActionOrders: PulseActionOrder[] = [];
  const completedActionOrders: PulseActionOrder[] = [];
  for (const o of actionOrders) {
    if (o.side === "hold") {
      if (heldSymSet.has(o.symbol)) holdActionOrders.push(o);
      else completedActionOrders.push(o);
    } else if (isOrderDoneToday(o)) {
      completedActionOrders.push(o);
    } else {
      pendingActionOrders.push(o);
    }
  }

  // Live intraday triggers that have actually fired and have NOT been recorded as filled yet
  const livePendingOrders = pendingActionOrders.filter((o) => {
    if (!o.key.startsWith("watch:")) return false;
    const isBuyOrRot = o.side === "buy" || o.side === "rotate";
    if (isBuyOrRot) {
      const bw = watchByKey.get(`${o.symbol}|buy_dip`) || watchByKey.get(`${o.symbol}|rotate_in`);
      if (bw && (bw.status === "executed" || bw.status === "ignored_today" || bw.status === "expired")) return false;
    } else if (o.side === "sell") {
      const sw = watchByKey.get(`${o.symbol}|sell_timing`);
      if (sw && (sw.status === "executed" || sw.status === "ignored_today")) return false;
      if (!heldSymSet.has(o.symbol)) return false;
    }
    return true;
  });
  const livePendingSymSet = new Set(livePendingOrders.map((o) => o.symbol));
  const liveTriggeredWatches = activeWatches.filter(
    (w) => w.status === "triggered" && !livePendingSymSet.has(w.symbol) && (!isSellWatchKind(w.kind) || heldSymSet.has(w.symbol)),
  );
  const activeSellWatchesCount = activeWatches.filter(
    (w) => w.status === "watching" && isSellWatchKind(w.kind) && heldSymSet.has(w.symbol),
  ).length;
  const activeBuyWatchesCount = activeWatches.filter(
    (w) => w.status === "watching" && !isSellWatchKind(w.kind),
  ).length;
  const liveMonitoringCount = activeWatches.filter((w) => w.status === "watching" || w.status === "triggered").length;
  const hasLiveActionNow = livePendingOrders.length > 0 || liveTriggeredWatches.length > 0;
  const deskActionBadgeCount = pendingActionOrders.length + liveTriggeredWatches.length;

  const watchStatusLabel = (status: string): string => {
    switch (status) {
      case "triggered":
        return t("Ausgelöst", "Signal triggered");
      case "watching":
        return t("Aktiv", "Watching");
      case "ignored_today":
        return t("Heute ignoriert", "Ignore today");
      case "paused":
        return t("Pausiert", "Paused");
      case "executed":
        return t("Ausgeführt", "Executed");
      case "expired":
        return t("Abgelaufen", "Expired");
      default:
        return status;
    }
  };

  const watchKindLabel = (kind: string): string => {
    switch (kind) {
      case "sell_timing":
        return t("Verkaufs-Timing", "Sell timing");
      case "rotate_in":
        return t("Sektor-Rotation", "Rotate in");
      case "buy_dip":
        return t("Rücksetzer-Kauf", "Buy dip");
      default:
        return kind;
    }
  };

  return (
    <div className="ic-shell">
      {/* Top Command Bar */}
      <header className="ic-header">
        <div className="ic-header-left">
          <div className="ic-brand-title">
            <ChartLineUp size={20} weight="duotone" />
            {portfolioTracks.length > 1 ? (
              <select
                className="ic-track-select"
                value={activeTrack.id}
                onChange={(e) => void handleSelectTrack(e.target.value)}
                aria-label={t("Strategie-Track wählen", "Select strategy track")}
              >
                {portfolioTracks.map((tr) => (
                  <option key={tr.id} value={tr.id}>
                    {tr.name}
                  </option>
                ))}
              </select>
            ) : (
              <h1>{activeTrack.name}</h1>
            )}
            <span className={`ic-status-pill is-${activeTrack.effectiveStatus}`}>
              {activeTrack.primaryMetric?.value || activeTrack.effectiveStatus.toUpperCase()}
            </span>
          </div>
          <div className="ic-subline">
            <span className="ic-subline-headline">
              {activeTrack.headline || t("Bereit für Strategie-Updates", "Ready for strategy updates")}
            </span>
            <span className="ic-sep">·</span>
            <span>
              {t("Zuletzt aktualisiert", "Last run")}: {fmtRelTime(activeTrack.lastRunAt, nowMs)}
            </span>
            {lastSyncedAt > 0 && (
              <>
                <span className="ic-sep">·</span>
                <span className={`ic-sync-pill ${refreshing ? "is-syncing" : ""}`}>
                  <span className="ic-live-dot" />
                  {refreshing ? t("Synchronisiere…", "Syncing…") : `${t("Synchronisiert", "Synced")} ${fmtClockTime(lastSyncedAt)}`}
                </span>
              </>
            )}
          </div>
        </div>

        {/* 6-digit Instant Stock Inspector Input */}
        <form
          className="ic-inspect-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void runInspect(inspectInput, inspectDays);
          }}
        >
          <MagnifyingGlass size={15} className="ic-inspect-icon" />
          <input
            type="text"
            value={inspectInput}
            onChange={(e) => setInspectInput(e.target.value)}
            placeholder={t("6-stelligen Code prüfen (z.B. 600406)", "Inspect 6-digit code (e.g. 600406)")}
            maxLength={10}
          />
          <button type="submit" className="ic-btn-ghost" disabled={inspectLoading}>
            {inspectLoading ? t("Prüfe…", "Checking…") : t("Prüfen", "Inspect")}
          </button>
        </form>

        <div className="ic-header-actions">
          <button
            type="button"
            className="ic-btn-ghost"
            disabled={refreshing}
            onClick={handleManualRefresh}
            title={t(
              "Neueste Strategie, Depot & Live-Kurse abrufen",
              "Refresh latest strategy, portfolio, and live quotes",
            )}
          >
            <ArrowClockwise size={15} className={refreshing ? "spin" : ""} />
            <span>{t("Aktualisieren", "Refresh")}</span>
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                className="ic-btn-ghost"
                disabled={busyKey === "reeval:start" || Boolean(reevalStatus?.running)}
                onClick={() => void handleTriggerIntradayReeval()}
                title={t("AI-Strategie & Timing-Regeln jetzt sofort neu bewerten", "Re-run AI intraday strategy & timing watches right now")}
              >
                <Lightning size={15} weight={reevalStatus?.running ? "fill" : "regular"} className={reevalStatus?.running ? "spin" : ""} />
                <span>
                  {reevalStatus?.running
                    ? t("AI bewertet neu…", "AI re-evaluating…")
                    : t("AI-Sofortprüfung", "Intraday AI re-eval")}
                </span>
              </button>
              <button
                type="button"
                className="ic-btn-primary"
                onClick={() => {
                  setTradePreset({ side: "buy" });
                  setTradeModalOpen(true);
                }}
              >
                <Plus size={15} weight="bold" />
                <span>{t("Trade erfassen", "Log trade")}</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Enable portfolio banner if current track isn't enabled yet */}
      {!activeTrack.portfolioEnabled && canEdit && (
        <div className="ic-banner-warn">
          <span>
            {t(
              "Reales Portfolio-Tracking ist für diesen Track noch deaktiviert.",
              "Real portfolio ledger is not enabled on this track yet.",
            )}
          </span>
          <button
            type="button"
            className="ic-btn-primary"
            disabled={busyKey === "track:enable"}
            onClick={() => void handleEnablePortfolioOnTrack(activeTrack.id)}
          >
            {t("Portfolio aktivieren", "Enable real portfolio")}
          </button>
        </div>
      )}

      {/* Expandable 6-digit Stock Deep Inspector Drawer Card */}
      {inspection && (
        <section className="ic-inspector-card">
          <div className="ic-inspector-head">
            <div className="ic-inspector-title">
              <strong>
                {inspection.available
                  ? `${inspection.name || inspection.symbol} (${inspection.symbol})`
                  : t("Live-Inspektion nicht verfügbar", "Live inspection unavailable")}
              </strong>
              {inspection.available && inspection.sector && <span className="ic-chip">{inspection.sector}</span>}
              {inspection.available && inspection.report?.highVolumeStall && (
                <span className="ic-chip is-danger">{t("Hohes Volumen / Stagnation", "High-Vol Stall")}</span>
              )}
            </div>
            <div className="ic-inspector-actions">
              {inspection.available && canEdit && inspection.symbol && (
                <>
                  <button
                    type="button"
                    className="ic-btn-ghost"
                    disabled={busyKey === "inspect:watch"}
                    onClick={() => void handleAddInspectionToWatch()}
                  >
                    <Eye size={14} />
                    <span>{t("Auf Watchlist", "Add watch")}</span>
                  </button>
                  <button
                    type="button"
                    className="ic-btn-primary"
                    onClick={() => {
                      setTradePreset({
                        side: "buy",
                        symbol: inspection.symbol,
                        name: inspection.name,
                        vehicle: inspection.instrumentType === "etf" || inspection.instrumentType === "exchange_fund" ? "行业ETF" : "主板个股",
                        sector: inspection.sector,
                        price: inspection.report?.valuation?.lastPrice || inspection.report?.close,
                      });
                      setTradeModalOpen(true);
                    }}
                  >
                    <Plus size={14} />
                    <span>{t("Log buy", "Log buy")}</span>
                  </button>
                </>
              )}
              <button
                type="button"
                className="ic-icon-btn"
                onClick={() => setInspection(null)}
                aria-label={t("Schließen", "Close")}
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {!inspection.available ? (
            <p className="ic-muted">{inspection.reason}</p>
          ) : (
            <div className="ic-inspector-body">
              <div className="ic-inspector-metrics">
                <div className="ic-mini-kv">
                  <span>{t("Aktueller Kurs", "Live Price")}</span>
                  <strong
                    className={
                      (inspection.report?.valuation?.pctChange ?? inspection.report?.ret1Pct ?? 0) >= 0
                        ? "is-up"
                        : "is-down"
                    }
                  >
                    {fmtPx(
                      inspection.report?.valuation?.lastPrice || inspection.report?.close,
                      inspection.symbol || "",
                      inspection.instrumentType,
                    )}{" "}
                    ({fmtPct(inspection.report?.valuation?.pctChange ?? inspection.report?.ret1Pct ?? 0)})
                  </strong>
                </div>
                <div className="ic-mini-kv">
                  <span>{t("250T / 750T Rang", "250D / 750D Range")}</span>
                  <strong>
                    {(inspection.report?.pricePos250Pct ?? 0).toFixed(0)}% /{" "}
                    {(inspection.report?.pricePos750Pct ?? 0).toFixed(0)}%
                  </strong>
                </div>
                <div className="ic-mini-kv">
                  <span>{t("Trend MA20 / MA60", "Trend MA20 / MA60")}</span>
                  <strong>
                    {inspection.report?.aboveMa20 ? "≥MA20" : "<MA20"} · {inspection.report?.aboveMa60 ? "≥MA60" : "<MA60"}
                  </strong>
                </div>
                <div className="ic-mini-kv">
                  <span>{t("20T Kapitalfluss", "20D Fund Flow")}</span>
                  <strong className={(inspection.report?.fundFlow?.net20Yi ?? 0) >= 0 ? "is-up" : "is-down"}>
                    {inspection.report?.fundFlow?.available
                      ? `${inspection.report.fundFlow.net20Yi >= 0 ? "+" : ""}${inspection.report.fundFlow.net20Yi.toFixed(2)}亿 (${inspection.report.fundFlow.positiveDays20}/20)`
                      : "—"}
                  </strong>
                </div>
                <div className="ic-mini-kv">
                  <span>{t("5T / 20T Momentum", "5D / 20D Return")}</span>
                  <strong className={(inspection.report?.ret5Pct ?? 0) >= 0 ? "is-up" : "is-down"}>
                    {fmtPct(inspection.report?.ret5Pct ?? 0)} / {fmtPct(inspection.report?.ret20Pct ?? 0)}
                  </strong>
                </div>
                <div className="ic-mini-kv">
                  <span>{t("Volatilität (ATR14)", "Volatility (ATR14)")}</span>
                  <strong>{(inspection.report?.atr14Pct ?? 0).toFixed(2)}%</strong>
                </div>
              </div>

              {inspection.report?.gateReasons && inspection.report.gateReasons.length > 0 && (
                <div className="ic-gate-reasons">
                  <WarningCircle size={14} />
                  <span>{inspection.report.gateReasons.join(" · ")}</span>
                </div>
              )}

              {/* Multi-window Historical News Timeline */}
              <div className="ic-inspector-news">
                <div className="ic-inspector-news-head">
                  <strong>
                    <Newspaper size={14} />{" "}
                    {t("Historische Nachrichten & Meldungen", "Historical News & Disclosures")}
                    {inspection.newsTimeline && (
                      <span className="ic-muted">
                        {" "}
                        ({inspection.newsTimeline.totalCount}
                        {inspection.newsTimeline.riskCount > 0 ? ` · ⚠️${inspection.newsTimeline.riskCount}` : ""})
                      </span>
                    )}
                  </strong>
                  <div className="ic-window-pills">
                    {[
                      { d: 30, label: t("30T", "30d") },
                      { d: 90, label: t("90T", "90d") },
                      { d: 365, label: t("1J", "1y") },
                      { d: 0, label: t("Alle", "All") },
                    ].map((opt) => (
                      <button
                        key={opt.d}
                        type="button"
                        className={inspectDays === opt.d ? "is-active" : ""}
                        onClick={() => void runInspect(inspection.symbol || inspectInput, opt.d)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                {inspection.newsTimeline && inspection.newsTimeline.items.length > 0 ? (
                  <ul className="ic-mini-news-list">
                    {inspection.newsTimeline.items.slice(0, 10).map((item) => (
                      <li key={item.id} className={item.isRisk ? "is-risk" : ""}>
                        <span className="ic-news-date">{item.publishedDate.slice(0, 10)}</span>
                        <span className="ic-news-src">{SOURCE_LABELS[item.source] || item.source}</span>
                        {item.isRisk && <span className="ic-risk-dot">⚠️</span>}
                        <span className="ic-news-title">
                          {item.url ? (
                            <a href={item.url} target="_blank" rel="noreferrer">
                              {item.title}
                            </a>
                          ) : (
                            item.title
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ic-muted">
                    {t("Keine Meldungen in diesem Zeitraum.", "No disclosures or news items in this window.")}
                  </p>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Live Intraday Execution Status Banner: answers "act now vs wait" in 1 second */}
      {activeTrack.portfolioEnabled && (
        <section className={`ic-live-banner ${hasLiveActionNow ? "is-active" : "is-waiting"}`}>
          {hasLiveActionNow ? (
            <>
              <div className="ic-live-banner-head">
                <Lightning size={16} weight="fill" />
                <span>
                  {t(
                    "Jetzt ausführen – Intraday-Signal ausgelöst",
                    "Action Needed Now — Intraday Timing Triggered",
                  )}{" "}
                  ({livePendingOrders.length + liveTriggeredWatches.length})
                </span>
              </div>
              <div className="ic-live-cards">
                {livePendingOrders.map((o) => {
                  const tone = orderActionTone(o);
                  return (
                    <div key={o.key} className="ic-live-card">
                      <div className="ic-live-card-main">
                        <div className="ic-live-card-top">
                          <span className={`ic-order-badge ${tone}`}>{o.action}</span>
                          <button type="button" className="ic-sym-link" onClick={() => void runInspect(o.symbol, 90)}>
                            <strong>{o.name}</strong>
                            <span>{o.symbol}</span>
                          </button>
                          {o.currentPrice ? (
                            <span className="ic-tag">
                              {t("Kurs", "Live")} {fmtPx(o.currentPrice, o.symbol, o.vehicle)}
                            </span>
                          ) : null}
                          {o.suggestedQty ? (
                            <span className="ic-tag is-resonance">
                              {o.suggestedQty} {t("Stk.", "sh")}
                              {o.suggestedAmount ? ` · ≈${fmtMoney(o.suggestedAmount)}` : ""}
                            </span>
                          ) : null}
                        </div>
                        <div className="ic-live-cmd">{o.orderPrice || o.plainReason}</div>
                        {o.plainReason && o.orderPrice && o.plainReason !== o.orderPrice && (
                          <div className="ic-live-reason">{o.plainReason}</div>
                        )}
                      </div>
                      {canEdit && (
                        <div className="ic-live-card-actions">
                          <button
                            type="button"
                            className="ic-btn-primary"
                            onClick={() => {
                              setTradePreset(presetFromActionOrder(o, snapshot));
                              setTradeModalOpen(true);
                            }}
                          >
                            {o.side === "rotate" || o.action.includes("换仓")
                              ? t("2-Schritt-Rotation buchen", "Log 2-step rotation")
                              : t("Ausführung buchen", "Log execution")}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
                {liveTriggeredWatches.map((w) => {
                  const isSellWatch = w.kind === "sell_timing" || w.kind === "stop_loss" || w.kind === "take_profit";
                  return (
                    <div key={w.id} className="ic-live-card">
                      <div className="ic-live-card-main">
                        <div className="ic-live-card-top">
                          <span className={`ic-order-badge ${isSellWatch ? "is-sell" : "is-buy"}`}>
                            {isSellWatch ? t("Verkaufs-Timing", "Sell timing") : t("Rücksetzer-Kauf", "Buy dip")}
                          </span>
                          <strong>{w.name || w.symbol}</strong>
                          <span className="ic-muted">{w.symbol}</span>
                          {w.lastTriggerPrice > 0 && (
                            <span className="ic-tag is-resonance">
                              {t("Trigger", "Triggered")} {fmtPx(w.lastTriggerPrice, w.symbol, w.vehicle)}
                            </span>
                          )}
                        </div>
                        <div className="ic-live-cmd">
                          {formatTimingSummary(w.timingConfig, w.symbol, w.vehicle, w.buyLow, w.buyHigh, w.kind) || w.reason}
                        </div>
                      </div>
                      {canEdit && (
                        <div className="ic-live-card-actions">
                          <button
                            type="button"
                            className="ic-btn-primary"
                            onClick={() => {
                              setTradePreset(presetFromWatch(w, snapshot));
                              setTradeModalOpen(true);
                            }}
                          >
                            {isSellWatch ? t("Verkauf buchen", "Log sell") : t("Log buy", "Log buy")}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="ic-live-banner-head">
                <CheckCircle size={16} weight="fill" />
                <span>
                  {t(
                    "Aktuell kein sofortiger Handlungsbedarf – Sentinel überwacht laufend",
                    "No immediate action needed — wait for Sentinel trigger",
                  )}
                </span>
              </div>
              <div className="ic-live-banner-sub">
                {t("Überwacht aktiv", "Actively monitoring")}: {activeSellWatchesCount} {t("Verkaufs-Regeln", "sell rules")} ·{" "}
                {activeBuyWatchesCount} {t("Kauf-Regeln", "buy rules")}
              </div>
            </>
          )}
        </section>
      )}

      {/* KPI Strip + 8-Sector Rotation Radar */}
      <section className="ic-top-band">
        <div className="ic-kpi-grid">
          <div className="ic-kpi-card">
            <span className="ic-kpi-label">{t("Gesamtvermögen", "Total Equity")}</span>
            <strong className="ic-kpi-val">{summary ? fmtMoney(summary.totalEquity) : "—"}</strong>
            <span className="ic-kpi-sub">
              {summary ? `${summary.openPositionsCount} ${t("Positionen", "positions")}` : ""}
            </span>
          </div>
          <div className="ic-kpi-card">
            <span className="ic-kpi-label">{t("Investitionsquote", "Exposure")}</span>
            <strong className="ic-kpi-val">{summary ? `${summary.positionPct.toFixed(1)}%` : "—"}</strong>
            <span className="ic-kpi-sub">
              {summary
                ? `${fmtMoney(summary.marketValue)} · ${t("Limit", "Max")} ${snapshot?.account.maxPositionPct ?? 70}%`
                : ""}
            </span>
          </div>
          <div className="ic-kpi-card">
            <span className="ic-kpi-label">{t("Verfügbares Bargeld", "Available Cash")}</span>
            <strong className="ic-kpi-val">{summary ? fmtMoney(summary.availableCash) : "—"}</strong>
            <span className="ic-kpi-sub">
              {summary && snapshot?.account.cashReserve
                ? `${t("Gesamt", "Total")} ${fmtMoney(summary.cashBalance)}`
                : summary
                  ? `${t("T+1 gesperrt", "T+1 locked")}: ${summary.t1LockedPositionsCount}`
                  : ""}
            </span>
          </div>
          <div className="ic-kpi-card">
            <span className="ic-kpi-label">{t("Offener GuV", "Unrealized P&L")}</span>
            <strong className={`ic-kpi-val ${(summary?.unrealizedPnl ?? 0) >= 0 ? "is-up" : "is-down"}`}>
              {summary ? fmtSignedMoney(summary.unrealizedPnl) : "—"}
            </strong>
            <span className={`ic-kpi-sub ${(summary?.unrealizedPnlPct ?? 0) >= 0 ? "is-up" : "is-down"}`}>
              {summary ? fmtPct(summary.unrealizedPnlPct) : ""}
            </span>
          </div>
          <div className="ic-kpi-card">
            <span className="ic-kpi-label">{t("Realisierter GuV", "Realized P&L")}</span>
            <strong className={`ic-kpi-val ${(summary?.realizedPnl ?? 0) >= 0 ? "is-up" : "is-down"}`}>
              {summary ? fmtSignedMoney(summary.realizedPnl) : "—"}
            </strong>
            <span className="ic-kpi-sub">
              {summary ? `${summary.activeWatchesCount} ${t("aktive Alarme", "active watches")}` : ""}
            </span>
          </div>
        </div>

        {/* 8-Sector Rotation Radar */}
        <div className="ic-sector-radar">
          <div className="ic-radar-label">
            <Flame size={14} weight="duotone" />
            <span>{t("8-Sektoren-Rotation & Gewichtung", "8-Sector Rotation Radar × Real Weight")}</span>
          </div>
          <div className="ic-sector-grid">
            {sectorRadar.map((sec) => (
              <button
                key={sec.sector}
                type="button"
                className={`ic-sector-tile ${signalToneClass(sec.signal)} ${sec.overweight ? "is-overweight" : ""}`}
                title={
                  sec.driver
                    ? `${sec.sector} (${sec.repEtf}) · ${sec.signal} · ${sec.driver}`
                    : `${sec.sector} (${sec.repEtf}) · ${t("Klicken für Nachrichten", "Click for sector news")}`
                }
                onClick={() => {
                  setNewsSector(sec.sector);
                  setNewsQuery("");
                  switchTab("news");
                  void runNewsSearch({ sector: sec.sector, q: "" });
                }}
              >
                <div className="ic-sector-tile-top">
                  <span className="ic-sector-name">{sec.sector}</span>
                  <span className={`ic-sector-badge ${signalToneClass(sec.signal)}`}>{sec.signal}</span>
                </div>
                <div className="ic-sector-tile-mid">
                  <span className="ic-sector-wt">
                    {sec.weightPct > 0 ? `${sec.weightPct.toFixed(1)}%` : "0%"}
                    {sec.overweight && " ⚠️"}
                  </span>
                  <span
                    className="ic-sector-etf"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void runInspect(sec.repEtf, 90);
                    }}
                    title={t("ETF live prüfen", "Inspect sector ETF")}
                  >
                    {sec.repEtf}
                  </span>
                </div>
                <div className="ic-sector-bar-track">
                  <div
                    className="ic-sector-bar-fill"
                    style={{ width: `${Math.min(100, (sec.weightPct / Math.max(1, sec.maxSec)) * 100)}%` }}
                  />
                </div>
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Main Sub-Navigation Tabs */}
      <nav className="ic-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "desk"}
          className={tab === "desk" ? "is-active" : ""}
          onClick={() => switchTab("desk")}
        >
          <Pulse size={15} />
          <span>{t("Trading-Desk", "Trading Desk")}</span>
          {deskActionBadgeCount > 0 && <span className="ic-tab-count">{deskActionBadgeCount}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "performance"}
          className={tab === "performance" ? "is-active" : ""}
          onClick={() => switchTab("performance")}
        >
          <TrendUp size={15} />
          <span>{t("Renditekurve", "Performance")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "reviews"}
          className={tab === "reviews" ? "is-active" : ""}
          onClick={() => switchTab("reviews")}
        >
          <BookOpenText size={15} />
          <span>{t("Rückblicke", "Reviews")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "briefings"}
          className={tab === "briefings" ? "is-active" : ""}
          onClick={() => switchTab("briefings")}
        >
          <ChartLineUp size={15} />
          <span>{t("Berichte & Journal", "Briefings & Ledger")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "news"}
          className={tab === "news" ? "is-active" : ""}
          onClick={() => switchTab("news")}
        >
          <Newspaper size={15} />
          <span>{t("Nachrichten-Archiv", "News Memory")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "settings"}
          className={tab === "settings" ? "is-active" : ""}
          onClick={() => switchTab("settings")}
        >
          <GearSix size={15} />
          <span>{t("Einstellungen & Import", "Settings & Import")}</span>
        </button>
      </nav>

      {/* TAB 1: TRADING DESK */}
      {tab === "desk" && (
        <div className="ic-desk-grid">
          <div className="ic-desk-main">
            {/* Full-Width Real Holdings Table */}
            <section className="ic-panel">
              <div className="ic-panel-head">
                <h2>{t("Reale Positionen", "Real Holdings")}</h2>
                <div className="ic-panel-head-actions">
                  {canEdit && (
                    <button
                      type="button"
                      className="ic-btn-ghost"
                      onClick={() => {
                        setTradePreset({ side: "calibrate_cash" });
                        setTradeModalOpen(true);
                      }}
                    >
                      {t("Cash cal.", "Cash cal.")}
                    </button>
                  )}
                  {canEdit && positions.length === 0 && (
                    <button type="button" className="ic-btn-primary" onClick={() => switchTab("settings")}>
                      {t("Startbestand importieren", "Import initial holdings")}
                    </button>
                  )}
                </div>
              </div>

              {positions.length === 0 ? (
                <div className="ic-panel-empty">
                  <p>
                    {t(
                      "Aktuell keine offenen Positionen erfasst. Nutze 'Trade erfassen' oder importiere deinen Depotbestand unter Einstellungen.",
                      "No open positions yet. Click 'Log trade' above or batch-import your current broker positions in Settings.",
                    )}
                  </p>
                </div>
              ) : (
                <div className="ic-table-wrap">
                  <table className="ic-table">
                    <thead>
                      <tr>
                        <th>{t("Titel / Sektor", "Instrument")}</th>
                        <th className="num">{t("Bestand / Verkaufbar", "Qty / T+1")}</th>
                        <th className="num">{t("Einstand → Kurs", "Cost → Last")}</th>
                        <th className="num">{t("GuV / Gewicht", "P&L / Weight")}</th>
                        <th>{t("Stop-Loss-Puffer & Rücksetzer", "Stop Buffer & Drawdown")}</th>
                        <th className="act">{t("Aktionen", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {positions.map((p) => {
                        const px = p.lastPrice > 0 ? p.lastPrice : p.avgCost;
                        const stopBufPct =
                          p.stopLoss && p.stopLoss > 0 && px > 0 ? ((px - p.stopLoss) / px) * 100 : null;
                        const stopTone =
                          stopBufPct === null
                            ? "is-none"
                            : stopBufPct <= 0
                              ? "is-breached"
                              : stopBufPct < 3
                                ? "is-tight"
                                : "is-safe";
                        const isEditing = editingSym === p.symbol;
                        return (
                          <tr key={p.symbol} className={isEditing ? "is-editing-row" : ""}>
                            <td>
                              <div className="ic-sym-cell">
                                <button
                                  type="button"
                                  className="ic-sym-link"
                                  onClick={() => void runInspect(p.symbol, 90)}
                                  title={t("Live prüfen & Nachrichten", "Inspect live quote & news")}
                                >
                                  <strong>{p.name}</strong>
                                  <span>{p.symbol}</span>
                                </button>
                                <div className="ic-sym-tags">
                                  {p.sector && <span className="ic-tag">{p.sector}</span>}
                                  {p.holdDays > 0 && <span className="ic-tag">{p.holdDays}d</span>}
                                  {p.locked && <span className="ic-tag is-warn">🔒</span>}
                                </div>
                              </div>
                            </td>
                            <td className="num">
                              <div className="ic-qty-main">{p.totalQty.toLocaleString("zh-CN")}</div>
                              <div className="ic-qty-sub">
                                {p.todayBoughtQty > 0 ? (
                                  <span className="ic-t1-pill">
                                    {t("Verk.", "Sell")} {p.sellableQty} · T+1锁 {p.todayBoughtQty}
                                  </span>
                                ) : (
                                  <span className="ic-muted">
                                    {t("Verkaufbar", "Sellable")} {p.sellableQty}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="num">
                              <div>
                                <span className="ic-muted">{fmtPx(p.avgCost, p.symbol, p.vehicle)}</span> →{" "}
                                <strong>{fmtPx(px, p.symbol, p.vehicle)}</strong>
                              </div>
                              <div className={`ic-qty-sub ${p.lastChangePct >= 0 ? "is-up" : "is-down"}`}>
                                {fmtPct(p.lastChangePct)}
                              </div>
                            </td>
                            <td className="num">
                              <div className={p.unrealizedPnl >= 0 ? "is-up" : "is-down"}>
                                <strong>{fmtSignedMoney(p.unrealizedPnl)}</strong>
                              </div>
                              <div className="ic-qty-sub">
                                <span className={p.unrealizedPnlPct >= 0 ? "is-up" : "is-down"}>
                                  {fmtPct(p.unrealizedPnlPct)}
                                </span>{" "}
                                · {p.weightPct.toFixed(1)}%
                              </div>
                            </td>
                            <td>
                              {stopBufPct !== null ? (
                                <div className={`ic-stop-box ${stopTone}`}>
                                  <div className="ic-stop-meta">
                                    <span>
                                      SL {fmtPx(p.stopLoss, p.symbol, p.vehicle)} ({stopBufPct >= 0 ? `+${stopBufPct.toFixed(1)}%` : `${stopBufPct.toFixed(1)}%`})
                                    </span>
                                    {p.takeProfit ? (
                                      <span className="ic-muted">TP {fmtPx(p.takeProfit, p.symbol, p.vehicle)}</span>
                                    ) : null}
                                  </div>
                                  <div className="ic-stop-track">
                                    <div
                                      className="ic-stop-fill"
                                      style={{ width: `${Math.max(4, Math.min(100, (stopBufPct / 12) * 100))}%` }}
                                    />
                                  </div>
                                  {p.drawdownFromHighPct < -0.5 && (
                                    <div className="ic-stop-dd">
                                      {t("Rücksetzer vom Hoch", "From high")}: {p.drawdownFromHighPct.toFixed(1)}%
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="ic-muted">{t("Kein Stop-Loss", "No stop-loss")}</span>
                              )}
                              {isEditing && (
                                <div className="ic-inline-edit">
                                  <div className="ic-inline-grid">
                                    <label>
                                      <span>SL</span>
                                      <input value={editStop} onChange={(e) => setEditStop(e.target.value)} placeholder="Stop" />
                                    </label>
                                    <label>
                                      <span>TP</span>
                                      <input value={editTake} onChange={(e) => setEditTake(e.target.value)} placeholder="Target" />
                                    </label>
                                    <label>
                                      <span>Trail%</span>
                                      <input value={editTrailing} onChange={(e) => setEditTrailing(e.target.value)} placeholder="5" />
                                    </label>
                                    <label>
                                      <span>{t("Menge kal.", "Cal. Qty")}</span>
                                      <input value={editCalQty} onChange={(e) => setEditCalQty(e.target.value)} placeholder={String(p.totalQty)} />
                                    </label>
                                    <label>
                                      <span>{t("Einstand kal.", "Cal. Cost")}</span>
                                      <input value={editCalCost} onChange={(e) => setEditCalCost(e.target.value)} placeholder={String(p.avgCost)} />
                                    </label>
                                  </div>
                                  <div className="ic-inline-btns">
                                    <button
                                      type="button"
                                      className="ic-btn-primary"
                                      disabled={busyKey === `pos:save:${p.symbol}`}
                                      onClick={() => void handleSavePos(p.symbol)}
                                    >
                                      <Check size={13} /> {t("Speichern", "Save")}
                                    </button>
                                    <button type="button" className="ic-btn-ghost" onClick={() => setEditingSym(null)}>
                                      {t("Abbrechen", "Cancel")}
                                    </button>
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="act">
                              {canEdit && (
                                <div className="ic-row-actions">
                                  <button
                                    type="button"
                                    className="ic-mini-btn is-buy"
                                    onClick={() => {
                                      setTradePreset({
                                        side: "buy",
                                        symbol: p.symbol,
                                        name: p.name,
                                        vehicle: p.vehicle,
                                        sector: p.sector,
                                        price: px,
                                        stopLoss: p.stopLoss,
                                        takeProfit: p.takeProfit,
                                      });
                                      setTradeModalOpen(true);
                                    }}
                                  >
                                    +买
                                  </button>
                                  <button
                                    type="button"
                                    className="ic-mini-btn is-sell"
                                    disabled={p.sellableQty <= 0}
                                    title={p.sellableQty <= 0 ? t("Heute gekauft (T+1 gesperrt)", "Bought today (T+1 locked)") : ""}
                                    onClick={() => {
                                      setTradePreset({
                                        side: "sell",
                                        symbol: p.symbol,
                                        name: p.name,
                                        vehicle: p.vehicle,
                                        sector: p.sector,
                                        price: px,
                                        quantity: p.sellableQty,
                                        tPlusRule: p.tPlusRule,
                                      });
                                      setTradeModalOpen(true);
                                    }}
                                  >
                                    -卖
                                  </button>
                                  <button
                                    type="button"
                                    className="ic-icon-btn"
                                    title={p.watchEnabled ? t("Überwachung aktiv", "Intraday watch ON") : t("Überwachung aus", "Intraday watch OFF")}
                                    onClick={() => void handleTogglePosFlag(p, "watchEnabled")}
                                  >
                                    {p.watchEnabled ? <Bell size={14} /> : <BellSlash size={14} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="ic-icon-btn"
                                    title={p.locked ? t("Position gesperrt", "Position locked") : t("Position entsperrt", "Lock position")}
                                    onClick={() => void handleTogglePosFlag(p, "locked")}
                                  >
                                    {p.locked ? <LockSimple size={14} /> : <LockSimpleOpen size={14} />}
                                  </button>
                                  <button
                                    type="button"
                                    className="ic-icon-btn"
                                    title={t("Stop-Loss / Kalibrieren", "Edit rules / Calibrate")}
                                    onClick={() => (isEditing ? setEditingSym(null) : startEditPos(p))}
                                  >
                                    <PencilSimple size={14} />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Watchlist & Intraday Triggers — Active first, closed history quietly collapsed */}
            <section className="ic-panel">
              <div className="ic-panel-head">
                <div className="ic-panel-title-group">
                  <h2>{t("Beobachtungsliste & Intraday-Trigger", "Watchlist & Intraday Triggers")}</h2>
                  <span className={`ic-count-pill ${liveMonitoringCount > 0 ? "is-live" : ""}`}>
                    {liveMonitoringCount} {t("aktiv", "active")}
                  </span>
                </div>
                <div className="ic-panel-head-actions">
                  {activeSellCountAll > 0 && activeBuyCountAll > 0 && (
                    <div className="ic-seg-pills" role="group">
                      <button
                        type="button"
                        className={watchFilter === "all" ? "is-active" : ""}
                        onClick={() => setWatchFilter("all")}
                      >
                        {t("Alle", "All")} ({activeWatches.length})
                      </button>
                      <button
                        type="button"
                        className={watchFilter === "sell" ? "is-active" : ""}
                        onClick={() => setWatchFilter("sell")}
                      >
                        {t("Verkauf", "Sell")} ({activeSellCountAll})
                      </button>
                      <button
                        type="button"
                        className={watchFilter === "buy" ? "is-active" : ""}
                        onClick={() => setWatchFilter("buy")}
                      >
                        {t("Kauf", "Buy")} ({activeBuyCountAll})
                      </button>
                    </div>
                  )}
                  {canEdit && (
                    <button type="button" className="ic-btn-ghost" onClick={() => setShowAddWatch((v) => !v)}>
                      <Plus size={14} />
                      <span>{t("Beobachtung hinzufügen", "Add watch")}</span>
                    </button>
                  )}
                </div>
              </div>

              {showAddWatch && (
                <form className="ic-add-watch-form" onSubmit={handleAddWatch}>
                  <input value={wSymbol} onChange={(e) => setWSymbol(e.target.value)} placeholder={t("6-st. Code", "6-digit code")} required />
                  <input value={wName} onChange={(e) => setWName(e.target.value)} placeholder={t("e.g. NARI Tech", "e.g. NARI Tech")} />
                  <select value={wSector} onChange={(e) => setWSector(e.target.value)}>
                    <option value="">{t("Sektor", "Sector")}</option>
                    {CANONICAL_SECTORS.map((s) => (
                      <option key={s.sector} value={s.sector}>
                        {s.sector}
                      </option>
                    ))}
                  </select>
                  <select value={wKind} onChange={(e) => setWKind(e.target.value as PulsePortfolioWatchKind)}>
                    <option value="buy_dip">{t("Rücksetzer-Kauf", "Buy dip")}</option>
                    <option value="rotate_in">{t("Sektor-Rotation", "Rotate in")}</option>
                    <option value="sell_timing">{t("Verkaufs-Timing", "Sell timing")}</option>
                    <option value="custom">{t("Benutzerdefiniert", "Custom")}</option>
                  </select>
                  <input value={wBuyLow} onChange={(e) => setWBuyLow(e.target.value)} placeholder={wKind === "sell_timing" ? t("Ziel min", "Target low") : t("Kauf min", "Buy low")} />
                  <input value={wBuyHigh} onChange={(e) => setWBuyHigh(e.target.value)} placeholder={wKind === "sell_timing" ? t("Ziel max", "Target high") : t("Kauf max", "Buy high")} />
                  <input value={wStopLoss} onChange={(e) => setWStopLoss(e.target.value)} placeholder="Stop-Loss (opt.)" />
                  <input value={wTakeProfit} onChange={(e) => setWTakeProfit(e.target.value)} placeholder="Take-Profit (opt.)" />
                  <input value={wMaxGap} onChange={(e) => setWMaxGap(e.target.value)} placeholder="Max Gap % (opt.)" />
                  <input value={wReason} onChange={(e) => setWReason(e.target.value)} placeholder={t("Begründung", "Reason")} className="span-2" />
                  <button type="submit" className="ic-btn-primary" disabled={busyKey === "watch:add"}>
                    {t("Speichern", "Save")}
                  </button>
                </form>
              )}

              {visibleActiveWatches.length === 0 ? (
                <div className="ic-panel-empty">
                  <p>
                    {activeWatches.length === 0
                      ? t("Aktuell keine aktiven Intraday-Regeln.", "No active intraday watch rules right now.")
                      : t("Keine passenden Beobachtungsregeln.", "No matching watch rules.")}
                  </p>
                </div>
              ) : (
                <div className="ic-watch-list">
                  {visibleActiveWatches.map((w) => {
                    const isSellWatch = isSellWatchKind(w.kind);
                    const isLive = w.status === "watching" || w.status === "triggered";
                    const isHeld = heldSymSet.has(w.symbol);
                    const canLogTrade = isLive && (!isSellWatch || isHeld);
                    const timingLabel = formatTimingSummary(w.timingConfig, w.symbol, w.vehicle, w.buyLow, w.buyHigh, w.kind);
                    const { summary: noteSummary, detail: noteDetail } = splitWatchNote(w);
                    const isExpanded = Boolean(expandedWatchIds[w.id]);
                    return (
                      <div
                        key={w.id}
                        className={`ic-watch-row is-${w.status} ${isSellWatch ? "is-kind-sell" : w.kind === "rotate_in" ? "is-kind-rotate" : "is-kind-buy"}`}
                      >
                        <div className="ic-watch-main">
                          <div className="ic-watch-head">
                            <div className="ic-watch-title">
                              <button type="button" className="ic-sym-link" onClick={() => void runInspect(w.symbol, 90)}>
                                <strong>{w.name || w.symbol}</strong>
                                <span>{w.symbol}</span>
                              </button>
                              <span
                                className={`ic-tag ${isSellWatch ? "is-warn" : w.kind === "rotate_in" ? "is-rotate" : "is-resonance"}`}
                              >
                                {watchKindLabel(w.kind)}
                              </span>
                              <span className={`ic-status-chip is-${w.status}`}>
                                {w.status === "watching" && <span className="ic-live-dot" />}
                                {watchStatusLabel(w.status)}
                              </span>
                              {w.source === "manual" && <span className="ic-tag">{t("Manual", "Manual")}</span>}
                              {w.sector && <span className="ic-watch-sector">{w.sector}</span>}
                              {isSellWatch && !isHeld && (
                                <span className="ic-tag">{t("Position geschlossen", "Closed position")}</span>
                              )}
                            </div>
                            {canEdit && (
                              <div className="ic-row-actions">
                                {canLogTrade && (
                                  <button
                                    type="button"
                                    className={`ic-mini-btn ${isSellWatch ? "is-sell" : "is-buy"}`}
                                    onClick={() => {
                                      setTradePreset(presetFromWatch(w, snapshot));
                                      setTradeModalOpen(true);
                                    }}
                                  >
                                    {isSellWatch ? t("Verkauf buchen", "Log sell") : t("Log buy", "Log buy")}
                                  </button>
                                )}
                                {isLive ? (
                                  <button
                                    type="button"
                                    className="ic-icon-btn"
                                    title={t("Heute ignorieren", "Ignore today")}
                                    onClick={() => void handleWatchAction(w, "ignore_today")}
                                  >
                                    <EyeSlash size={14} />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="ic-icon-btn"
                                    title={t("Wieder aktivieren", "Resume")}
                                    onClick={() => void handleWatchAction(w, "resume")}
                                  >
                                    <Eye size={14} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="ic-icon-btn is-subtle-danger"
                                  title={t("Löschen", "Delete")}
                                  onClick={() => void handleWatchAction(w, "delete")}
                                >
                                  <Trash size={14} />
                                </button>
                              </div>
                            )}
                          </div>

                          <div className="ic-watch-meta">
                            {timingLabel ? (
                              <span className="ic-timing-pill">{timingLabel}</span>
                            ) : (
                              <span className="ic-timing-pill">
                                {isSellWatch ? t("Verkaufszone", "Sell zone") : t("Buy zone", "Buy zone")}:{" "}
                                {fmtPx(w.buyLow, w.symbol, w.vehicle)} – {fmtPx(w.buyHigh, w.symbol, w.vehicle)}
                              </span>
                            )}
                            {w.status === "triggered" && w.lastTriggerPrice > 0 && (
                              <span className="ic-tag is-resonance">
                                {t("Trigger", "Triggered")} {fmtPx(w.lastTriggerPrice, w.symbol, w.vehicle)}
                              </span>
                            )}
                            {w.rotateFromSymbol && (
                              <span className="ic-tag is-rotate">
                                {t("Rotate from", "Rotate from")} {w.rotateFromName || w.rotateFromSymbol}
                              </span>
                            )}
                            {w.stopLoss ? <span className="ic-muted">SL {fmtPx(w.stopLoss, w.symbol, w.vehicle)}</span> : null}
                            {!w.timingConfig?.maxGapUpPct && w.maxGapUpPct > 0 ? (
                              <span className="ic-muted">Gap≤+{w.maxGapUpPct}%</span>
                            ) : null}
                          </div>

                          {(noteSummary || noteDetail) && (
                            <div className="ic-watch-note">
                              <span className={isExpanded ? "" : "ic-watch-note-clamp"}>
                                {isExpanded && noteDetail ? `${noteSummary ? `${noteSummary}｜` : ""}${noteDetail}` : noteSummary || noteDetail}
                              </span>
                              {noteDetail && (
                                <button
                                  type="button"
                                  className="ic-inline-link"
                                  onClick={() =>
                                    setExpandedWatchIds((prev) => ({ ...prev, [w.id]: !prev[w.id] }))
                                  }
                                >
                                  {isExpanded ? t("Weniger", "Hide logic") : t("Details", "Show logic")}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Collapsible Closed History Archive (executed / expired) */}
              {historyWatches.length > 0 && (
                <div className="ic-watch-archive">
                  <div className="ic-watch-archive-bar">
                    <button
                      type="button"
                      className="ic-watch-archive-toggle"
                      onClick={() => setShowWatchHistory((v) => !v)}
                    >
                      {showWatchHistory ? <CaretDown size={13} /> : <CaretRight size={13} />}
                      <span>{t("Verlauf", "History")}</span>
                      <span className="ic-archive-counts">
                        {executedHistoryCount > 0 && `${t("Ausgeführt", "Executed")} ${executedHistoryCount}`}
                        {executedHistoryCount > 0 && expiredHistoryCount > 0 && " · "}
                        {expiredHistoryCount > 0 && `${t("Abgelaufen", "Expired")} ${expiredHistoryCount}`}
                      </span>
                    </button>
                    {canEdit && showWatchHistory && (
                      <button
                        type="button"
                        className="ic-inline-link is-danger"
                        disabled={busyKey === "watch:clear_history"}
                        onClick={() => void handleClearWatchHistory()}
                      >
                        {t("Verlauf leeren", "Clear history")}
                      </button>
                    )}
                  </div>

                  {showWatchHistory && (
                    <div className="ic-watch-history-list">
                      {historyWatches.map((w) => {
                        const timingLabel = formatTimingSummary(w.timingConfig, w.symbol, w.vehicle, w.buyLow, w.buyHigh, w.kind);
                        return (
                          <div key={w.id} className={`ic-watch-history-row is-${w.status}`}>
                            <div className="ic-watch-history-left">
                              <button type="button" className="ic-sym-link" onClick={() => void runInspect(w.symbol, 90)}>
                                <strong>{w.name || w.symbol}</strong>
                                <span>{w.symbol}</span>
                              </button>
                              <span className="ic-history-kind">{watchKindLabel(w.kind)}</span>
                              <span className={`ic-status-chip is-${w.status}`}>{watchStatusLabel(w.status)}</span>
                              {timingLabel && <span className="ic-history-rule">{timingLabel}</span>}
                            </div>
                            <div className="ic-watch-history-right">
                              <span className="ic-history-time">{fmtDateTime(w.updatedAt)}</span>
                              {canEdit && (
                                <button
                                  type="button"
                                  className="ic-icon-btn is-subtle-danger"
                                  title={t("Löschen", "Delete")}
                                  disabled={busyKey === `watch:${w.id}:delete`}
                                  onClick={() => void handleWatchAction(w, "delete")}
                                >
                                  <Trash size={13} />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* Right Rail: Action Orders & Active Alerts */}
          <aside className="ic-desk-rail">
            <section className="ic-panel">
              <div className="ic-panel-head">
                <div className="ic-panel-title-group">
                  <h2>{t("Heutige Handelsaufträge", "Action Orders")}</h2>
                  {pendingActionOrders.length > 0 && (
                    <span className="ic-count-pill is-live">{pendingActionOrders.length}</span>
                  )}
                </div>
                {completedActionOrders.length > 0 && (
                  <span className="ic-muted">
                    {t("Ausgeführt", "Filled")} {completedActionOrders.length}
                  </span>
                )}
              </div>
              {pendingActionOrders.length === 0 && holdActionOrders.length === 0 && completedActionOrders.length === 0 ? (
                <div className="ic-panel-empty">
                  <p>
                    {t(
                      "Aktuell keine offenen Kauf-/Verkaufsempfehlungen.",
                      "No active buy/sell/rotation orders for the current session.",
                    )}
                  </p>
                </div>
              ) : (
                <div className="ic-orders-list">
                  {pendingActionOrders.map((o) => {
                    const tone = orderActionTone(o);
                    return (
                      <div key={o.key} className={`ic-order-card ${tone}`}>
                        <div className="ic-order-head">
                          <span className={`ic-order-badge ${tone}`}>{o.action}</span>
                          <button
                            type="button"
                            className="ic-sym-link"
                            onClick={() => void runInspect(o.symbol, 90)}
                          >
                            <strong>{o.name}</strong>
                            <span>{o.symbol}</span>
                          </button>
                        </div>
                        {o.rotateFromSymbol && (
                          <div className="ic-order-rotate-line">
                            {t("Umschichten aus", "Rotate out of")}:{" "}
                            <strong>
                              {o.rotateFromName || o.rotateFromSymbol} ({o.rotateFromSymbol})
                            </strong>
                          </div>
                        )}
                        <div className="ic-order-nums">
                          {o.orderPrice && (
                            <span>
                              {t("Order", "Price")}: <strong>{o.orderPrice}</strong>
                            </span>
                          )}
                          {o.suggestedQty ? (
                            <span>
                              {t("Menge", "Qty")}: <strong>{o.suggestedQty}</strong>
                            </span>
                          ) : null}
                          {o.stopLoss ? (
                            <span>
                              SL: <strong>{fmtPx(o.stopLoss, o.symbol, o.vehicle)}</strong>
                            </span>
                          ) : null}
                          {o.takeProfit ? (
                            <span>
                              TP: <strong>{fmtPx(o.takeProfit, o.symbol, o.vehicle)}</strong>
                            </span>
                          ) : null}
                        </div>
                        {o.timingRule && o.timingRule.watchKind !== "none" && (
                          <div className="ic-order-timing-line">
                            <span className="ic-timing-pill">
                              {formatTimingSummary(o.timingRule, o.symbol, o.vehicle) || o.timingRule.note}
                            </span>
                          </div>
                        )}
                        {o.plainReason && <p className="ic-order-reason">{o.plainReason}</p>}
                        {o.todayLockedQty && o.todayLockedQty > 0 && o.sellableQty === 0 ? (
                          <div className="ic-order-t1-warn">
                            <ShieldWarning size={13} />{" "}
                            {t("T+1 gesperrt – frühestens nächster Handelstag", "T+1 locked until next trading day")}
                          </div>
                        ) : null}
                        {canEdit && (
                          <div className="ic-order-actions">
                            <button
                              type="button"
                              className="ic-btn-primary"
                              onClick={() => {
                                setTradePreset(presetFromActionOrder(o, snapshot));
                                setTradeModalOpen(true);
                              }}
                            >
                              {o.side === "rotate" || o.action.includes("换仓")
                                ? t("2-Schritt-Rotation buchen", "Log 2-step rotation")
                                : t("Ausführung buchen", "Log execution")}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {holdActionOrders.length > 0 && (
                    <div className="ic-orders-subblock">
                      <div className="ic-orders-subhead">{t("Halten & Beobachten", "Hold & Watch")}</div>
                      {holdActionOrders.map((o) => (
                        <div key={o.key} className="ic-order-card is-hold">
                          <div className="ic-order-head">
                            <span className="ic-order-badge is-hold">{o.action}</span>
                            <button
                              type="button"
                              className="ic-sym-link"
                              onClick={() => void runInspect(o.symbol, 90)}
                            >
                              <strong>{o.name}</strong>
                              <span>{o.symbol}</span>
                            </button>
                          </div>
                          {o.timingRule && o.timingRule.watchKind !== "none" && (
                            <div className="ic-order-timing-line">
                              <span className="ic-timing-pill">
                                {formatTimingSummary(o.timingRule, o.symbol, o.vehicle) || o.timingRule.note}
                              </span>
                            </div>
                          )}
                          {o.plainReason && <p className="ic-order-reason">{o.plainReason}</p>}
                        </div>
                      ))}
                    </div>
                  )}

                  {completedActionOrders.length > 0 && (
                    <div className="ic-watch-archive">
                      <div className="ic-watch-archive-bar">
                        <button
                          type="button"
                          className="ic-watch-archive-toggle"
                          onClick={() => setShowCompletedOrders((v) => !v)}
                        >
                          {showCompletedOrders ? <CaretDown size={13} /> : <CaretRight size={13} />}
                          <span>
                            {t("Heute erledigt", "Completed today")} ({completedActionOrders.length})
                          </span>
                          {!showCompletedOrders && (
                            <span className="ic-archive-counts">
                              {completedActionOrders.map((o) => o.name || o.symbol).join("、")}
                            </span>
                          )}
                        </button>
                      </div>
                      {showCompletedOrders && (
                        <div className="ic-completed-orders-list">
                          {completedActionOrders.map((o) => {
                            const tone = orderActionTone(o);
                            return (
                              <div key={o.key} className="ic-completed-order-row">
                                <span className={`ic-order-badge ${tone}`}>{o.action}</span>
                                <button
                                  type="button"
                                  className="ic-sym-link"
                                  onClick={() => void runInspect(o.symbol, 90)}
                                >
                                  <strong>{o.name}</strong>
                                  <span>{o.symbol}</span>
                                </button>
                                <span className="ic-done-pill">
                                  <CheckCircle size={13} weight="fill" /> {t("Ausgeführt", "Filled")}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Active Alerts */}
            {activeAlerts.length > 0 && (
              <section className="ic-panel">
                <div className="ic-panel-head">
                  <h2>{t("Aktive Hinweise", "Active Alerts")}</h2>
                  <span className="ic-muted">{activeAlerts.length}</span>
                </div>
                <div className="ic-alerts-list">
                  {activeAlerts.map((a) => (
                    <div key={a.key} className={`ic-alert-row is-${a.severity}`}>
                      <div className="ic-alert-body">
                        <strong>{a.title}</strong>
                        {a.detail && <p>{a.detail}</p>}
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          className="ic-btn-ghost"
                          disabled={busyKey === `alert:${a.key}`}
                          onClick={() => void handleAckAlert(a.key)}
                        >
                          {t("Quittieren", "Ack")}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </aside>
        </div>
      )}

      {/* TAB 2: PERFORMANCE & RETURN CURVE */}
      {tab === "performance" && (
        <IcPerformanceView
          workspaceId={workspaceId}
          trackId={activeTrack.id}
          refreshNonce={refreshNonce}
          onInspectSymbol={(sym) => void runInspect(sym, 90)}
          onOpenReview={(reviewId) => {
            setTab("reviews");
            onNavigateHash?.({ track: activeTrack.slug, tab: "reviews", review: reviewId });
          }}
          notifyError={notifyError}
        />
      )}

      {/* TAB 3: REVIEWS ARCHIVE (DAILY CLOSE & WEEKLY) */}
      {tab === "reviews" && (
        <IcReviewsView
          workspaceId={workspaceId}
          trackId={activeTrack.id}
          canEdit={canEdit}
          initialReviewId={initialPlace?.review}
          refreshNonce={refreshNonce}
          onReviewSelect={(reviewId) =>
            onNavigateHash?.({ track: activeTrack.slug, tab: "reviews", review: reviewId })
          }
          onInspectSymbol={(sym) => void runInspect(sym, 90)}
          notify={notify}
          notifyError={notifyError}
        />
      )}

      {/* TAB 3: BRIEFINGS & LEDGER */}
      {tab === "briefings" && (
        <div className="ic-briefings-wrap">
          <div className="ic-briefings-split">
            <aside className="ic-runs-rail">
              <div className="ic-panel-head">
                <h2>{t("Strategie-Läufe", "IC Runs")}</h2>
                <span className="ic-muted">{detail?.runs.length || 0}</span>
              </div>
              <div className="ic-runs-list">
                {(detail?.runs || []).map((r, idx) => (
                  <button
                    key={r.id}
                    type="button"
                    className={`ic-run-item ${activeRunId === r.id ? "is-selected" : ""}`}
                    onClick={() => {
                      const nextPin = idx === 0 ? null : r.id;
                      setPinnedRunId(nextPin);
                      void loadTrackData(activeTrack.id, nextPin);
                    }}
                  >
                    <div className="ic-run-top">
                      <span className={`ic-dot is-${r.status}`} />
                      <span className="ic-run-time">{fmtDateTime(r.createdAt)}</span>
                      {idx === 0 && <span className="ic-run-latest">{t("Aktuell", "Latest")}</span>}
                      {r.primaryMetric?.value && <span className="ic-run-metric">{r.primaryMetric.value}</span>}
                    </div>
                    <div className="ic-run-headline">{r.headline || t("Lauf ohne Zusammenfassung", "Run snapshot")}</div>
                  </button>
                ))}
              </div>
            </aside>

            <article className="ic-report-pane">
              {isViewingHistoricalRun && (
                <div className="ic-hist-run-banner">
                  <span>{t("Historischer Snapshot", "Viewing historical snapshot")}</span>
                  <button
                    type="button"
                    className="ic-inline-link"
                    onClick={() => {
                      setPinnedRunId(null);
                      void loadTrackData(activeTrack.id, null);
                    }}
                  >
                    {t("Zurück zum neuesten Stand", "Back to latest")}
                  </button>
                </div>
              )}
              {detail?.reportMarkdown ? (
                <AgentMarkdown text={detail.reportMarkdown} />
              ) : (
                <div className="ic-panel-empty">
                  <p>{t("Kein Bericht für diesen Lauf vorhanden.", "No Markdown report stored for this run.")}</p>
                </div>
              )}
            </article>
          </div>

          {/* Complete Trade Ledger + CSV Export */}
          <section className="ic-panel">
            <div className="ic-panel-head">
              <h2>{t("Trade ledger", "Trade ledger")}</h2>
              <button
                type="button"
                className="ic-btn-ghost"
                disabled={!snapshot?.recentTrades?.length}
                onClick={handleExportTradesCSV}
              >
                <DownloadSimple size={14} />
                <span>{t("CSV exportieren", "Export CSV")}</span>
              </button>
            </div>
            {!snapshot?.recentTrades?.length ? (
              <div className="ic-panel-empty">
                <p>{t("No trades recorded yet.", "No trades recorded yet.")}</p>
              </div>
            ) : (
              <div className="ic-table-wrap">
                <table className="ic-table">
                  <thead>
                    <tr>
                      <th>{t("Datum", "Date")}</th>
                      <th>{t("Typ", "Side")}</th>
                      <th>{t("Titel", "Symbol")}</th>
                      <th className="num">{t("Menge", "Qty")}</th>
                      <th className="num">{t("Preis", "Price")}</th>
                      <th className="num">{t("Gebühr", "Fee")}</th>
                      <th className="num">{t("Betrag", "Amount")}</th>
                      <th>{t("Notiz", "Notes")}</th>
                      <th className="act" />
                    </tr>
                  </thead>
                  <tbody>
                    {snapshot.recentTrades.map((tr) => (
                      <tr key={tr.id}>
                        <td>{tr.tradeDate}</td>
                        <td>
                          <span className={`ic-tag is-side-${tr.side}`}>{tr.side}</span>
                        </td>
                        <td>
                          {tr.symbol ? (
                            <button type="button" className="ic-sym-link" onClick={() => void runInspect(tr.symbol, 90)}>
                              <strong>{tr.name || tr.symbol}</strong> <span>{tr.symbol}</span>
                            </button>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="num">{tr.quantity ? tr.quantity.toLocaleString("zh-CN") : "—"}</td>
                        <td className="num">{tr.price ? fmtPx(tr.price, tr.symbol, tr.vehicle) : "—"}</td>
                        <td className="num">{tr.fee ? fmtMoney(tr.fee) : "—"}</td>
                        <td className="num">{fmtMoney(tr.amount)}</td>
                        <td className="ic-muted">{tr.notes || "—"}</td>
                        <td className="act">
                          {canEdit && (
                            <button
                              type="button"
                              className="ic-icon-btn"
                              title={t("Undo trade", "Undo trade")}
                              disabled={busyKey === `trade:del:${tr.id}`}
                              onClick={() => void handleUndoTrade(tr.id)}
                            >
                              <Trash size={14} />
                            </button>
                          )}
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

      {/* TAB 3: PERMANENT NEWS MEMORY (FTS5 + BGE-M3) */}
      {tab === "news" && (
        <div className="ic-news-wrap">
          {newsStats?.available && (
            <div className="ic-news-stats-bar">
              <span>
                <strong>{(newsStats.canonicalClusters ?? 0).toLocaleString("zh-CN")}</strong>{" "}
                {t("unabhängige Ereignisse", "event clusters")} ({(newsStats.totalItems ?? 0).toLocaleString("zh-CN")}{" "}
                {t("Rohmeldungen", "raw items")})
              </span>
              <span className="ic-sep">·</span>
              <span>
                {t("Vektor-Index", "Vectors")}:{" "}
                <strong>{(newsStats.vectorCount ?? 0).toLocaleString("zh-CN")}</strong>{" "}
                {newsStats.embeddingEnabled ? `(${newsStats.embeddingModel || "BGE-M3"})` : "(FTS5)"}
              </span>
              {newsStats.earliestDate && (
                <>
                  <span className="ic-sep">·</span>
                  <span>
                    {newsStats.earliestDate.slice(0, 10)} → {(newsStats.latestDate || "").slice(0, 10)}
                  </span>
                </>
              )}
            </div>
          )}

          <form
            className="ic-news-search-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void runNewsSearch();
            }}
          >
            <div className="ic-news-input-wrap">
              <MagnifyingGlass size={16} />
              <input
                type="text"
                value={newsQuery}
                onChange={(e) => setNewsQuery(e.target.value)}
                placeholder={t(
                  "Semantische & Volltextsuche (z.B. 特高压 国网招标, 铜矿停产, 减持)…",
                  "Hybrid FTS5 + BGE-M3 search (e.g. 特高压 国网招标, 铜矿停产, 业绩预增)…",
                )}
              />
            </div>
            <select
              value={newsSector}
              onChange={(e) => {
                setNewsSector(e.target.value);
                void runNewsSearch({ sector: e.target.value });
              }}
            >
              <option value="">{t("Alle 8 Sektoren", "All 8 sectors")}</option>
              {CANONICAL_SECTORS.map((s) => (
                <option key={s.sector} value={s.sector}>
                  {s.sector}
                </option>
              ))}
            </select>
            <input
              type="text"
              className="ic-news-sym-input"
              value={newsSymbol}
              onChange={(e) => setNewsSymbol(e.target.value)}
              placeholder={t("Code (opt.)", "Code")}
              maxLength={8}
            />
            <div className="ic-window-pills">
              {[
                { d: 30, label: t("30T", "30d") },
                { d: 90, label: t("90T", "90d") },
                { d: 365, label: t("1J", "1y") },
                { d: 0, label: t("Alle", "All") },
              ].map((opt) => (
                <button
                  key={opt.d}
                  type="button"
                  className={newsDays === opt.d ? "is-active" : ""}
                  onClick={() => {
                    setNewsDays(opt.d);
                    void runNewsSearch({ days: opt.d });
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <label className="ic-check-inline">
              <input
                type="checkbox"
                checked={newsOnlyRisk}
                onChange={(e) => {
                  setNewsOnlyRisk(e.target.checked);
                  void runNewsSearch({ risk: e.target.checked });
                }}
              />
              <span>{t("Nur Risiken", "Risk only")}</span>
            </label>
            <select
              value={newsSort}
              onChange={(e) => {
                const v = e.target.value as "relevance" | "recent";
                setNewsSort(v);
                void runNewsSearch({ sort: v });
              }}
            >
              <option value="relevance">{t("Relevanz", "Relevance")}</option>
              <option value="recent">{t("Neueste", "Newest")}</option>
            </select>
            <button type="submit" className="ic-btn-primary" disabled={newsLoading}>
              {newsLoading ? t("Suche…", "Searching…") : t("Suchen", "Search")}
            </button>
          </form>

          {newsRes && !newsRes.available ? (
            <div className="ic-panel-empty">
              <p>{newsRes.reason}</p>
            </div>
          ) : newsRes && newsRes.items.length > 0 ? (
            <div className="ic-news-results">
              {newsRes.items.map((item: PulseNewsHit) => (
                <article key={item.id} className={`ic-news-card ${item.isRisk ? "is-risk" : ""}`}>
                  <div className="ic-news-card-meta">
                    <span className="ic-news-date">{item.publishedDate}</span>
                    <span className="ic-news-src">{SOURCE_LABELS[item.source] || item.source}</span>
                    {item.sourceCount >= 2 && (
                      <span className="ic-tag is-resonance">
                        {t("Quellenresonanz", "Multi-source")} ×{item.sourceCount}
                      </span>
                    )}
                    {item.matchMode && item.matchMode !== "filter" && (
                      <span className="ic-tag">{item.matchMode.toUpperCase()}</span>
                    )}
                    {item.isRisk && <span className="ic-tag is-danger">⚠️ {t("Risiko", "Risk")}</span>}
                    {(item.sectors || []).map((sec) => (
                      <span key={sec} className="ic-tag">
                        {sec}
                      </span>
                    ))}
                    {(item.symbols || []).slice(0, 5).map((sym) => (
                      <button
                        key={sym}
                        type="button"
                        className="ic-tag is-clickable"
                        onClick={() => void runInspect(sym, 90)}
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                  <h3 className="ic-news-card-title">
                    {item.url ? (
                      <a href={item.url} target="_blank" rel="noreferrer">
                        {item.title} <ArrowSquareOut size={13} />
                      </a>
                    ) : (
                      item.title
                    )}
                  </h3>
                  {item.snippet && item.snippet !== item.title && (
                    <p className="ic-news-card-snippet">{item.snippet}</p>
                  )}
                  {item.tags && item.tags.length > 0 && (
                    <div className="ic-news-tags">
                      {item.tags.map((tg) => (
                        <span key={tg} className="ic-tag">
                          #{tg}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <div className="ic-panel-empty">
              <p>{newsLoading ? t("Durchsuche Archiv…", "Searching archive…") : t("Keine passenden Meldungen gefunden.", "No matching news items found.")}</p>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: UNIFIED SETTINGS & BATCH IMPORT */}
      {tab === "settings" && (
        <div className="ic-settings-grid">
          {/* Batch Real Portfolio Import — minimal 3 fields + instant auto-lookup */}
          <section className="ic-panel span-full">
            <div className="ic-panel-head">
              <div>
                <h2>{t("Startbestand & Bargeld importieren", "Batch Import Real Cash & Holdings")}</h2>
                <p className="ic-muted" style={{ margin: "3px 0 0" }}>
                  {t(
                    "Nur Code, Stückzahl und Einstand eingeben — Name, Sektor und Live-Kurs werden automatisch ermittelt.",
                    "Just enter code, shares, and avg cost — name, sector, and live quote fill in automatically.",
                  )}
                </p>
              </div>
              <button
                type="button"
                className="ic-btn-ghost"
                onClick={() => setShowInitAdvanced((v) => !v)}
              >
                {showInitAdvanced
                  ? t("Erweiterte Felder ausblenden", "Hide advanced fields")
                  : t("Name/Sektor/Stop anpassen", "Custom name / stop-loss")}
              </button>
            </div>
            <form className="ic-form-stack" onSubmit={handleInitSubmit}>
              <label className="ic-field" style={{ maxWidth: 260 }}>
                <span>{t("Verfügbares Bargeld (¥)", "Current Real Cash Balance (¥)")}</span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={initCash}
                  onChange={(e) => {
                    setInitDirty(true);
                    setInitCash(e.target.value);
                  }}
                  placeholder="100000"
                  required
                />
              </label>
              <div className="ic-init-rows">
                {initRows.map((row, idx) => {
                  const cleanSym = row.symbol.trim().replace(/^(SH|SZ|BJ)/i, "");
                  const prof = /^\d{6}$/.test(cleanSym) ? profileCache[cleanSym] : undefined;
                  const isLooking = /^\d{6}$/.test(cleanSym) && Boolean(lookupPending[cleanSym]);
                  const dispName = row.name.trim() || prof?.name || "";
                  const dispSector = row.sector.trim() || prof?.sector || "";
                  return (
                    <div key={idx} className="ic-init-row-group">
                      <div className="ic-init-row-simple">
                        <input
                          value={row.symbol}
                          onChange={(e) => {
                            setInitDirty(true);
                            const raw = e.target.value;
                            // Support quick paste: "603799 500 32.5" or "603799,500,32.5"
                            const parts = raw.trim().split(/[\s,\t]+/);
                            if (parts.length >= 3 && /^\d{6}$/.test(parts[0].replace(/^(SH|SZ|BJ)/i, ""))) {
                              setInitRows((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        symbol: parts[0].replace(/^(SH|SZ|BJ)/i, ""),
                                        quantity: parts[1],
                                        avgCost: parts[2],
                                      }
                                    : r,
                                ),
                              );
                              return;
                            }
                            setInitRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, symbol: raw, name: "", sector: "" } : r)),
                            );
                          }}
                          placeholder={t("6-st. Code", "6-digit code")}
                          maxLength={24}
                        />
                        <input
                          type="number"
                          min="0"
                          step="100"
                          value={row.quantity}
                          onChange={(e) => {
                            setInitDirty(true);
                            setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)));
                          }}
                          placeholder={t("Stückzahl", "Quantity")}
                        />
                        <input
                          type="number"
                          min="0"
                          step="0.001"
                          value={row.avgCost}
                          onChange={(e) => {
                            setInitDirty(true);
                            setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, avgCost: e.target.value } : r)));
                          }}
                          placeholder={t("Einstandspreis", "Avg cost")}
                        />
                        <div className="ic-init-auto-pill">
                          {isLooking ? (
                            <span className="ic-muted">{t("Erkenne…", "Resolving…")}</span>
                          ) : prof?.found ? (
                            <>
                              <strong>{dispName}</strong>
                              {dispSector && <span className="ic-tag">{dispSector}</span>}
                              <span className={prof.changePct >= 0 ? "is-up" : "is-down"}>
                                ¥{fmtPx(prof.lastPrice, prof.symbol, prof.vehicle)}
                              </span>
                            </>
                          ) : dispName ? (
                            <>
                              <strong>{dispName}</strong>
                              {dispSector && <span className="ic-tag">{dispSector}</span>}
                            </>
                          ) : (
                            <span className="ic-muted">
                              {t("Name/Sektor automatisch", "Auto-fills name & sector")}
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="ic-icon-btn"
                          onClick={() => {
                            setInitDirty(true);
                            setInitRows((prev) =>
                              prev.length > 1
                                ? prev.filter((_, i) => i !== idx)
                                : [{ symbol: "", name: "", sector: "", quantity: "", avgCost: "", stopLoss: "", takeProfit: "" }],
                            );
                          }}
                          aria-label={t("Zeile entfernen", "Remove row")}
                        >
                          <X size={14} />
                        </button>
                      </div>
                      {showInitAdvanced && (
                        <div className="ic-init-adv-row">
                          <input
                            value={row.name}
                            onChange={(e) => {
                              setInitDirty(true);
                              setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)));
                            }}
                            placeholder={prof?.name || t("Name (auto)", "Name (auto)")}
                          />
                          <select
                            value={row.sector}
                            onChange={(e) => {
                              setInitDirty(true);
                              setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, sector: e.target.value } : r)));
                            }}
                          >
                            <option value="">{prof?.sector ? `${prof.sector} (auto)` : t("Sektor (auto)", "Sector (auto)")}</option>
                            {CANONICAL_SECTORS.map((s) => (
                              <option key={s.sector} value={s.sector}>
                                {s.sector}
                              </option>
                            ))}
                          </select>
                          <input
                            type="number"
                            step="0.001"
                            value={row.stopLoss}
                            onChange={(e) => {
                              setInitDirty(true);
                              setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, stopLoss: e.target.value } : r)));
                            }}
                            placeholder="Stop-Loss (optional)"
                          />
                          <input
                            type="number"
                            step="0.001"
                            value={row.takeProfit}
                            onChange={(e) => {
                              setInitDirty(true);
                              setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, takeProfit: e.target.value } : r)));
                            }}
                            placeholder="Take-Profit (optional)"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="ic-btn-row">
                <button
                  type="button"
                  className="ic-btn-ghost"
                  onClick={() => {
                    setInitDirty(true);
                    setInitRows((prev) => [
                      ...prev,
                      { symbol: "", name: "", sector: "", quantity: "", avgCost: "", stopLoss: "", takeProfit: "" },
                    ]);
                  }}
                >
                  <Plus size={14} /> {t("Position hinzufügen", "Add row")}
                </button>
                <button type="submit" className="ic-btn-primary" disabled={!canEdit || busyKey === "init:save"}>
                  {t("Bestand übernehmen", "Apply real portfolio")}
                </button>
              </div>
            </form>
          </section>

          {/* Email Alerts */}
          <section className="ic-panel">
            <div className="ic-panel-head">
              <h2>
                <EnvelopeSimple size={16} /> {t("E-Mail-Benachrichtigungen", "E-mail Alerts")}
              </h2>
              {!detail?.mailConfigured && (
                <span className="ic-tag is-warn">{t("SMTP nicht konfiguriert", "Mail not configured")}</span>
              )}
            </div>
            <form className="ic-form-stack" onSubmit={handleSaveEmail}>
              <label className="ic-check-inline">
                <input
                  type="checkbox"
                  checked={emailEnabled}
                  onChange={(e) => setEmailEnabled(e.target.checked)}
                />
                <span>{t("E-Mail-Push für diesen Track aktivieren", "Enable e-mail push for this strategy track")}</span>
              </label>
              <label className="ic-field">
                <span>{t("Empfänger (kommagetrennt)", "Recipients (comma-separated)")}</span>
                <input
                  type="text"
                  value={emailRecipients}
                  onChange={(e) => setEmailRecipients(e.target.value)}
                  placeholder="trader@example.com"
                />
              </label>
              <div className="ic-field-row">
                <label className="ic-field">
                  <span>{t("Versandmodus", "Delivery mode")}</span>
                  <select value={emailMode} onChange={(e) => setEmailMode(e.target.value as PulseEmailMode)}>
                    {PULSE_EMAIL_MODES.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ic-field">
                  <span>{t("Mindest-Priorität", "Min severity")}</span>
                  <select
                    value={emailMinSeverity}
                    onChange={(e) => setEmailMinSeverity(e.target.value as PulseAlertSeverity)}
                  >
                    {PULSE_ALERT_SEVERITIES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="ic-check-inline">
                <input
                  type="checkbox"
                  checked={emailIncludeReport}
                  onChange={(e) => setEmailIncludeReport(e.target.checked)}
                />
                <span>{t("Vollständigen Strategiebericht anhängen", "Include full Markdown report in e-mail")}</span>
              </label>
              <div className="ic-btn-row">
                <button type="submit" className="ic-btn-primary" disabled={!canEdit || busyKey === "email:save"}>
                  {t("Speichern", "Save e-mail settings")}
                </button>
                <button
                  type="button"
                  className="ic-btn-ghost"
                  disabled={!canEdit || busyKey === "email:test"}
                  onClick={() => void handleSendTestEmail()}
                >
                  {t("Test-E-Mail senden", "Send test e-mail")}
                </button>
              </div>
            </form>
          </section>

          {/* Risk, Fees & Rotation Guardrails */}
          <section className="ic-panel">
            <div className="ic-panel-head">
              <h2>
                <SlidersHorizontal size={16} /> {t("Fee, risk & rotation rules", "Fee, risk & rotation rules")}
              </h2>
            </div>
            <form className="ic-form-stack" onSubmit={handleSaveAccountCfg}>
              <div className="ic-field-row">
                <label className="ic-field">
                  <span>{t("Cash reserve buffer (¥)", "Cash reserve buffer (¥)")}</span>
                  <input value={cfgReserve} onChange={(e) => setCfgReserve(e.target.value)} />
                </label>
                <label className="ic-field">
                  <span>{t("Max total exposure %", "Max total exposure %")}</span>
                  <input value={cfgMaxPos} onChange={(e) => setCfgMaxPos(e.target.value)} />
                </label>
              </div>
              <div className="ic-field-row">
                <label className="ic-field">
                  <span>{t("Max single position %", "Max single position %")}</span>
                  <input value={cfgMaxSingle} onChange={(e) => setCfgMaxSingle(e.target.value)} />
                </label>
                <label className="ic-field">
                  <span>{t("Max sector weight %", "Max sector weight %")}</span>
                  <input value={cfgMaxSector} onChange={(e) => setCfgMaxSector(e.target.value)} />
                </label>
              </div>
              <div className="ic-field-row">
                <label className="ic-field">
                  <span>{t("Commission (bps, e.g. 2.5)", "Commission (bps, e.g. 2.5)")}</span>
                  <input value={cfgCommBps} onChange={(e) => setCfgCommBps(e.target.value)} />
                </label>
                <label className="ic-field">
                  <span>{t("Min commission (¥)", "Min commission (¥)")}</span>
                  <input value={cfgMinComm} onChange={(e) => setCfgMinComm(e.target.value)} />
                </label>
              </div>
              <div className="ic-field-row">
                <label className="ic-field">
                  <span>{t("Rotation min hold days", "Rotation min hold days")}</span>
                  <input value={cfgMinHoldDays} onChange={(e) => setCfgMinHoldDays(e.target.value)} />
                </label>
                <label className="ic-field">
                  <span>{t("Trailing start gain %", "Trailing start gain %")}</span>
                  <input value={cfgTrailingAct} onChange={(e) => setCfgTrailingAct(e.target.value)} />
                </label>
                <label className="ic-field">
                  <span>{t("Trailing Drawdown %", "Trailing drawdown %")}</span>
                  <input value={cfgTrailingDd} onChange={(e) => setCfgTrailingDd(e.target.value)} />
                </label>
              </div>
              <label className="ic-check-inline">
                <input
                  type="checkbox"
                  checked={cfgEtfWaive}
                  onChange={(e) => setCfgEtfWaive(e.target.checked)}
                />
                <span>{t("Waive ¥5 min fee on ETFs", "Waive ¥5 min fee on ETFs")}</span>
              </label>
              <div className="ic-btn-row">
                <button type="submit" className="ic-btn-primary" disabled={!canEdit || busyKey === "acc:cfg"}>
                  {t("Save rules", "Save rules")}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* One-Click Trade & 2-Step Rotation Modal */}
      {activeTrack && (
        <PulseTradeModal
          open={tradeModalOpen}
          workspaceId={workspaceId}
          trackId={activeTrack.id}
          snapshot={snapshot}
          preset={tradePreset}
          onClose={() => {
            setTradeModalOpen(false);
            setTradePreset(null);
          }}
          onSaved={(next) => {
            setSnapshot(next);
            void loadTrackData(activeTrack.id, tab === "briefings" ? pinnedRunId : null);
          }}
          notify={notify}
        />
      )}
    </div>
  );
}
