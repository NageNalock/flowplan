"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@/app/quant-lab.css";
import {
  ArrowClockwise,
  ArrowRight,
  ArrowSquareOut,
  ArrowsClockwise,
  CaretDown,
  CaretUp,
  ChartLine,
  Clock,
  Copy,
  Database,
  Flask,
  FolderOpen,
  GearSix,
  Key,
  Pause,
  Play,
  Pulse,
  PushPin,
  ShieldCheck,
  SlidersHorizontal,
  TerminalWindow,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { api } from "../ui";
import { PaperWorkspace } from "./paper-workspace";
import {
  resolveQuantLabMode,
  type DatasetFreshnessLevel,
  type DesktopQuantLabProgress,
  type DesktopQuantLabStatus,
  type QuantLabManifestFile,
  type QuantLabMode,
  type QuantLabOverviewResponse,
  type QuantLabPaperTab,
  type QuantLabPlace,
  type QuantLabRunDetail,
  type QuantLabRunSummary,
  type QuantLabTab,
} from "@/lib/quant-lab-shared";

interface DesktopQuantLabBridge {
  getStatus: (localDir?: string) => Promise<DesktopQuantLabStatus>;
  pickDir: (currentDir?: string) => Promise<{ cancelled: boolean; path?: string }>;
  openDir: (localDir?: string) => Promise<{ ok: boolean }>;
  sync: (options: {
    workspaceId: string;
    localDir?: string;
    syncSecrets?: boolean;
    syncEnv?: boolean;
    syncData?: boolean;
  }) => Promise<{
    ok: boolean;
    localDir?: string;
    secretsWritten?: boolean;
    venvSynced?: boolean;
    downloadedFiles?: number;
    skippedFiles?: number;
    downloadedBytes?: number;
    error?: string;
  }>;
  onProgress: (cb: (p: DesktopQuantLabProgress) => void) => () => void;
}

function getDesktopQuantLab(): DesktopQuantLabBridge | null {
  if (typeof window === "undefined") return null;
  const fd = (window as unknown as { FlowplanDesktop?: { quantLab?: DesktopQuantLabBridge } }).FlowplanDesktop;
  return fd?.quantLab ?? null;
}

function readSavedLocalDir(workspaceId: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(`quant-lab:localDir:${workspaceId}`) || "";
  } catch {
    return "";
  }
}

function writeSavedLocalDir(workspaceId: string, dir: string): void {
  if (typeof window === "undefined") return;
  try {
    if (dir) window.localStorage.setItem(`quant-lab:localDir:${workspaceId}`, dir);
    else window.localStorage.removeItem(`quant-lab:localDir:${workspaceId}`);
  } catch {}
}

type ChartMode = "equity" | "return" | "drawdown";

const CHART_COLORS = ["#3b3fd8", "#2f7d4f", "#d97706", "#9333ea", "#0891b2", "#dc2626"];

function fmtUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtSignedUsd(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

function fmtBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtUtcToLocal(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function fmtShortTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${mi}`;
  } catch {
    return iso;
  }
}

function shortenPath(raw: string): string {
  if (!raw) return "~/quant-lab";
  return raw.replace(/^\/Users\/[^/]+/, "~");
}

function freshnessMeta(level: DatasetFreshnessLevel, daysBehind: number | null): { cls: string; label: string } {
  if (level === "fresh") {
    return { cls: "ql-pill ql-pill-green", label: daysBehind === 0 ? "当日最新" : `最新 T-${daysBehind}` };
  }
  if (level === "lagging") {
    return { cls: "ql-pill ql-pill-amber", label: `滞后 ${daysBehind ?? "?"} 天` };
  }
  if (level === "stale") {
    return { cls: "ql-pill ql-pill-red", label: `过旧 ${daysBehind ?? "?"} 天` };
  }
  return { cls: "ql-pill ql-pill-neutral", label: "未拉取" };
}

function EquityOverlayChart({
  runs,
  mode,
}: {
  runs: QuantLabRunSummary[];
  mode: ChartMode;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverSeriesId, setHoverSeriesId] = useState<string | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());

  const seriesData = useMemo(() => {
    const valid = runs.filter((r) => r.equity_curve.length >= 2).slice(0, 6);
    if (!valid.length) return null;
    const dateSet = new Set<string>();
    for (const r of valid) {
      for (const p of r.equity_curve) dateSet.add(p.date);
    }
    const dates = [...dateSet].sort();
    const allSeries = valid.map((r, idx) => {
      const base = r.summary.initial_cash || r.equity_curve[0]?.equity || 5000;
      const map = new Map(r.equity_curve.map((p) => [p.date, p.equity]));
      let lastVal = base;
      let peak = base;
      const values = dates.map((d) => {
        const raw = map.get(d);
        if (raw !== undefined) lastVal = raw;
        if (lastVal > peak) peak = lastVal;
        if (mode === "return") return (lastVal / base - 1) * 100;
        if (mode === "drawdown") return peak > 0 ? (lastVal / peak - 1) * 100 : 0;
        return lastVal;
      });
      return {
        id: r.id,
        name: r.name,
        color: CHART_COLORS[idx % CHART_COLORS.length],
        values,
        hidden: hiddenIds.has(r.id),
      };
    });

    const visible = allSeries.filter((s) => !s.hidden);
    const activeSet = visible.length > 0 ? visible : allSeries;

    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of activeSet) {
      for (const v of s.values) {
        if (v < minY) minY = v;
        if (v > maxY) maxY = v;
      }
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null;
    if (mode === "drawdown") {
      maxY = 0;
      if (minY > -5) minY = -5;
    } else if (minY === maxY) {
      minY -= 1;
      maxY += 1;
    }
    const pad = (maxY - minY) * (mode === "drawdown" ? 0.06 : 0.08);
    minY -= pad;
    if (mode !== "drawdown") maxY += pad;
    return { dates, allSeries, visible: activeSet, minY, maxY };
  }, [runs, mode, hiddenIds]);

  const toggleSeries = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!seriesData) {
    return <div className="ql-empty">勾选至少一条含权益曲线的回测即可在此叠加对比。</div>;
  }

  const W = 940;
  const H = 268;
  const ML = 64;
  const MR = 16;
  const MT = 14;
  const MB = 26;
  const pw = W - ML - MR;
  const ph = H - MT - MB;
  const { dates, allSeries, visible, minY, maxY } = seriesData;
  const xOf = (i: number) => ML + (dates.length > 1 ? (i / (dates.length - 1)) * pw : 0);
  const yOf = (v: number) => MT + ph - ((v - minY) / (maxY - minY)) * ph;

  const ticks = 4;
  const yTicks = Array.from({ length: ticks + 1 }, (_, i) => minY + ((maxY - minY) * i) / ticks);
  const xTickIdx = [0, Math.floor(dates.length * 0.25), Math.floor(dates.length * 0.5), Math.floor(dates.length * 0.75), dates.length - 1].filter(
    (v, i, arr) => v >= 0 && v < dates.length && arr.indexOf(v) === i,
  );

  const fmtAxisY = (tv: number) => {
    if (mode === "return" || mode === "drawdown") return `${tv.toFixed(0)}%`;
    if (Math.abs(tv) >= 1000) return `$${(tv / 1000).toFixed(tv >= 10000 ? 0 : 1)}k`;
    return `$${Math.round(tv).toLocaleString("en-US")}`;
  };

  const fmtVal = (v: number) => {
    if (mode === "return") return fmtPct(v, 1);
    if (mode === "drawdown") return `${v.toFixed(1)}%`;
    return fmtUsd(v, 0);
  };

  const primarySeries = visible.find((s) => s.id === hoverSeriesId) || visible[0];
  const zeroY = mode === "return" && minY < 0 && maxY > 0 ? yOf(0) : null;

  return (
    <div>
      <div className="ql-chart-legend">
        {allSeries.map((s) => {
          const val = hoverIdx !== null ? s.values[hoverIdx] : s.values[s.values.length - 1];
          const isDimmed = s.hidden || (hoverSeriesId !== null && hoverSeriesId !== s.id);
          return (
            <button
              key={s.id}
              type="button"
              className={`ql-legend-chip ${isDimmed ? "dimmed" : ""}`}
              title={`${s.name}（点击显隐该曲线）`}
              onClick={() => toggleSeries(s.id)}
              onMouseEnter={() => setHoverSeriesId(s.id)}
              onMouseLeave={() => setHoverSeriesId(null)}
            >
              <span className="ql-legend-dot" style={{ background: s.color }} />
              <span className="ql-legend-name">{s.name}</span>
              <span className="ql-legend-val">{fmtVal(val)}</span>
            </button>
          );
        })}
        {hoverIdx !== null && <span className="ql-legend-date">{dates[hoverIdx]}</span>}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="ql-chart-svg"
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          const norm = Math.max(0, Math.min(1, (relX - ML) / pw));
          setHoverIdx(Math.round(norm * (dates.length - 1)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="qlAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={primarySeries.color} stopOpacity="0.14" />
            <stop offset="100%" stopColor={primarySeries.color} stopOpacity="0.0" />
          </linearGradient>
        </defs>

        {yTicks.map((tv, i) => {
          const y = yOf(tv);
          return (
            <g key={i}>
              <line x1={ML} x2={W - MR} y1={y} y2={y} stroke="var(--ql-border)" strokeDasharray="3 3" />
              <text x={ML - 8} y={y + 3.5} textAnchor="end" fontSize="11" fill="var(--ql-muted)" style={{ fontFamily: "var(--ql-mono)" }}>
                {fmtAxisY(tv)}
              </text>
            </g>
          );
        })}

        {zeroY !== null && (
          <line x1={ML} x2={W - MR} y1={zeroY} y2={zeroY} stroke="var(--ql-muted)" strokeWidth="1" strokeOpacity="0.45" />
        )}

        {xTickIdx.map((idx) => (
          <text key={idx} x={xOf(idx)} y={H - 5} textAnchor="middle" fontSize="11" fill="var(--ql-muted)" style={{ fontFamily: "var(--ql-mono)" }}>
            {dates[idx]}
          </text>
        ))}

        {/* Soft area fill for primary/hovered series */}
        {primarySeries && mode !== "drawdown" && (
          <path
            d={
              primarySeries.values.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ") +
              ` L${xOf(dates.length - 1).toFixed(1)},${(MT + ph).toFixed(1)} L${xOf(0).toFixed(1)},${(MT + ph).toFixed(1)} Z`
            }
            fill="url(#qlAreaGrad)"
          />
        )}

        {visible.map((s) => {
          const d = s.values.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
          const emphasized = hoverSeriesId === null || hoverSeriesId === s.id;
          return (
            <path
              key={s.id}
              d={d}
              fill="none"
              stroke={s.color}
              strokeWidth={hoverSeriesId === s.id ? "2.6" : "2.0"}
              strokeOpacity={emphasized ? 1 : 0.25}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          );
        })}

        {hoverIdx !== null && (
          <g>
            <line
              x1={xOf(hoverIdx)}
              x2={xOf(hoverIdx)}
              y1={MT}
              y2={MT + ph}
              stroke="var(--ql-muted)"
              strokeDasharray="2 3"
              strokeOpacity="0.7"
            />
            {visible.map((s) => (
              <circle
                key={s.id}
                cx={xOf(hoverIdx)}
                cy={yOf(s.values[hoverIdx])}
                r="3.8"
                fill={s.color}
                stroke="var(--ql-card)"
                strokeWidth="1.5"
              />
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}

export function QuantLabWorkspace({
  workspaceId,
  initialPlace,
  onNavigateHash,
  notify,
  notifyError,
}: {
  workspaceId: string;
  canEdit: boolean;
  initialPlace: QuantLabPlace | null;
  onNavigateHash: (place: QuantLabPlace) => void;
  notify: (msg: string) => void;
  notifyError: (msg: string) => void;
}) {
  const [mode, setMode] = useState<QuantLabMode>(() => resolveQuantLabMode(initialPlace));
  const [paperTab, setPaperTab] = useState<QuantLabPaperTab>(initialPlace?.paperTab || "desk");
  const [selectedPaperStrategy, setSelectedPaperStrategy] = useState<string | null>(initialPlace?.strategy || null);
  const [paperAutoRefresh, setPaperAutoRefresh] = useState(true);
  const [paperRefreshNonce, setPaperRefreshNonce] = useState(0);
  const [paperMeta, setPaperMeta] = useState<{ strategyCount: number; lastUpdatedAt: number | null; loading: boolean }>({
    strategyCount: 0,
    lastUpdatedAt: null,
    loading: true,
  });

  const [tab, setTab] = useState<QuantLabTab>(initialPlace?.tab || "overview");
  const [overview, setOverview] = useState<QuantLabOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [manifestFiles, setManifestFiles] = useState<QuantLabManifestFile[] | null>(null);
  const [manifestFilter, setManifestFilter] = useState("");
  const backtestLoadedRef = useRef(false);

  // Backtest comparison & detail state
  const [selectedRunIds, setSelectedRunIds] = useState<string[]>([]);
  const [chartMode, setChartMode] = useState<ChartMode>("equity");
  const [activeRunId, setActiveRunId] = useState<string | null>(initialPlace?.run || null);
  const [activeRunDetail, setActiveRunDetail] = useState<QuantLabRunDetail | null>(null);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);
  const [tradeYearFilter, setTradeYearFilter] = useState("ALL");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Desktop one-click sync state
  const desktopBridge = useMemo(() => getDesktopQuantLab(), []);
  const [localDir, setLocalDir] = useState<string>(() => readSavedLocalDir(workspaceId));
  const [desktopStatus, setDesktopStatus] = useState<DesktopQuantLabStatus | null>(null);
  const [syncOptsOpen, setSyncOptsOpen] = useState(false);
  const [syncSecrets, setSyncSecrets] = useState(true);
  const [syncEnv, setSyncEnv] = useState(true);
  const [syncData, setSyncData] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState<DesktopQuantLabProgress | null>(null);

  // Config tab form state
  const [dbKeyInput, setDbKeyInput] = useState("");
  const [alpKeyInput, setAlpKeyInput] = useState("");
  const [alpSecInput, setAlpSecInput] = useState("");
  const [alpUrlInput, setAlpUrlInput] = useState("https://paper-api.alpaca.markets/v2");
  const [creditBudgetInput, setCreditBudgetInput] = useState("125");
  const [pyprojectInput, setPyprojectInput] = useState("");
  const [pipIndexInput, setPipIndexInput] = useState("https://mirrors.aliyun.com/pypi/simple/");
  const [noProxyInput, setNoProxyInput] = useState(true);
  const [defaultDirInput, setDefaultDirInput] = useState("~/quant-lab");
  const [savingConfig, setSavingConfig] = useState(false);
  const [freshSyncToken, setFreshSyncToken] = useState<string | null>(null);

  const switchMode = (nextMode: QuantLabMode) => {
    setMode(nextMode);
    if (nextMode === "paper") {
      if (paperTab === "desk" && !selectedPaperStrategy) {
        onNavigateHash({});
      } else {
        onNavigateHash({
          mode: "paper",
          ...(paperTab !== "desk" ? { paperTab } : {}),
          ...(selectedPaperStrategy ? { strategy: selectedPaperStrategy } : {}),
        });
      }
    } else {
      onNavigateHash({
        mode: "backtest",
        ...(tab !== "overview" ? { tab } : {}),
        ...(activeRunId ? { run: activeRunId } : {}),
      });
    }
  };

  const handleSelectPaperTab = useCallback(
    (nextPaperTab: QuantLabPaperTab) => {
      setMode("paper");
      setPaperTab(nextPaperTab);
      if (nextPaperTab !== "desk") {
        setSelectedPaperStrategy(null);
      }
      if (nextPaperTab === "desk") {
        onNavigateHash({});
      } else {
        onNavigateHash({ mode: "paper", paperTab: nextPaperTab });
      }
    },
    [onNavigateHash],
  );

  const handleSelectPaperStrategy = useCallback(
    (strategyId: string | null) => {
      setMode("paper");
      setPaperTab("desk");
      setSelectedPaperStrategy(strategyId);
      if (strategyId) {
        onNavigateHash({ mode: "paper", strategy: strategyId });
      } else {
        onNavigateHash({});
      }
    },
    [onNavigateHash],
  );

  const handlePaperOverviewMeta = useCallback(
    (meta: { strategyCount: number; lastUpdatedAt: number | null; loading: boolean }) => {
      setPaperMeta((prev) => ({
        strategyCount: meta.strategyCount || prev.strategyCount,
        lastUpdatedAt: meta.lastUpdatedAt ?? prev.lastUpdatedAt,
        loading: meta.loading,
      }));
    },
    [],
  );

  const switchTab = (next: QuantLabTab, runId?: string) => {
    setMode("backtest");
    setTab(next);
    if (runId !== undefined) setActiveRunId(runId || null);
    onNavigateHash({
      mode: "backtest",
      ...(next !== "overview" ? { tab: next } : {}),
      ...(runId ? { run: runId } : {}),
    });
  };

  useEffect(() => {
    if (!initialPlace) return;
    const nextMode = resolveQuantLabMode(initialPlace);
    setMode(nextMode);
    if (nextMode === "paper") {
      setPaperTab(initialPlace.paperTab || "desk");
      setSelectedPaperStrategy(initialPlace.strategy || null);
    } else {
      setTab(initialPlace.tab || "overview");
      if (initialPlace.run !== undefined) setActiveRunId(initialPlace.run || null);
    }
  }, [initialPlace?.mode, initialPlace?.tab, initialPlace?.run, initialPlace?.paperTab, initialPlace?.strategy]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<QuantLabOverviewResponse>(
        `/api/quant-lab/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      backtestLoadedRef.current = true;
      setOverview(data);
      setAlpUrlInput(data.secrets.alpaca_base_url || "https://paper-api.alpaca.markets/v2");
      setCreditBudgetInput(String(data.datasets.credit_budget_usd || 125));
      setPyprojectInput(data.envSpec.pyproject_toml || "");
      setPipIndexInput(data.envSpec.pip_index_url || "");
      setNoProxyInput(data.envSpec.no_proxy_for_mirror);
      setDefaultDirInput(data.envSpec.default_local_dir || "~/quant-lab");
      setLocalDir((prev) => prev || readSavedLocalDir(workspaceId) || data.envSpec.default_local_dir || "~/quant-lab");
      setSelectedRunIds((prev) => {
        if (prev.length > 0) return prev.filter((id) => data.runs.some((r) => r.id === id));
        return data.runs.slice(0, 4).map((r) => r.id);
      });
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "加载 Quant Lab 概览失败");
    } finally {
      setLoading(false);
    }
  }, [workspaceId, notifyError]);

  useEffect(() => {
    if (mode === "backtest" && !backtestLoadedRef.current) {
      void loadOverview();
    }
  }, [mode, loadOverview]);

  const refreshDesktopStatus = useCallback(
    async (dirOverride?: string) => {
      if (!desktopBridge) return;
      try {
        const target = dirOverride ?? (localDir || readSavedLocalDir(workspaceId) || undefined);
        const st = await desktopBridge.getStatus(target);
        setDesktopStatus(st);
        if (st.localDir && !dirOverride) {
          setLocalDir(st.localDir);
        }
      } catch {}
    },
    [desktopBridge, localDir, workspaceId],
  );

  useEffect(() => {
    if (!desktopBridge) return;
    void refreshDesktopStatus();
    const unsub = desktopBridge.onProgress((p) => {
      setSyncProgress(p);
      if (p.phase === "done" || p.phase === "error") {
        setSyncing(false);
        void refreshDesktopStatus();
      }
    });
    return () => unsub?.();
  }, [desktopBridge, refreshDesktopStatus]);

  useEffect(() => {
    if (tab !== "datasets" || manifestFiles !== null) return;
    api<{ files: QuantLabManifestFile[] }>(
      `/api/quant-lab/manifest?workspaceId=${encodeURIComponent(workspaceId)}`,
    )
      .then((res) => setManifestFiles(res.files || []))
      .catch(() => setManifestFiles([]));
  }, [tab, manifestFiles, workspaceId]);

  useEffect(() => {
    if (!activeRunId) {
      setActiveRunDetail(null);
      return;
    }
    setLoadingRunDetail(true);
    api<QuantLabRunDetail>(
      `/api/quant-lab/runs/${encodeURIComponent(activeRunId)}?workspaceId=${encodeURIComponent(workspaceId)}`,
    )
      .then((d) => {
        setActiveRunDetail(d);
        setTradeYearFilter("ALL");
      })
      .catch((err) => notifyError(err instanceof Error ? err.message : "读取回测详情失败"))
      .finally(() => setLoadingRunDetail(false));
  }, [activeRunId, workspaceId, notifyError]);

  const handlePickLocalDir = async () => {
    if (!desktopBridge) return;
    const res = await desktopBridge.pickDir(localDir || undefined);
    if (!res.cancelled && res.path) {
      setLocalDir(res.path);
      writeSavedLocalDir(workspaceId, res.path);
      void refreshDesktopStatus(res.path);
    }
  };

  const handleDesktopSync = async () => {
    if (!desktopBridge) return;
    setSyncing(true);
    setSyncProgress({ phase: "starting", message: "正在连接服务端获取配置与清单…" });
    try {
      const res = await desktopBridge.sync({
        workspaceId,
        localDir: localDir || undefined,
        syncSecrets,
        syncEnv,
        syncData,
      });
      if (res.ok) {
        if (res.localDir) writeSavedLocalDir(workspaceId, res.localDir);
        notify(
          `同步完成：下载 ${res.downloadedFiles ?? 0} 个文件（${fmtBytes(res.downloadedBytes)}），跳过 ${res.skippedFiles ?? 0} 个已最新文件`,
        );
      } else {
        notifyError(res.error || "同步失败");
      }
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "同步过程出错");
    } finally {
      setSyncing(false);
      void refreshDesktopStatus();
    }
  };

  const handleUploadRunJson = async (file: File) => {
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      let savedCount = 0;
      for (const item of list) {
        await api(`/api/quant-lab/runs?workspaceId=${encodeURIComponent(workspaceId)}`, {
          method: "POST",
          body: JSON.stringify(item),
        });
        savedCount++;
      }
      notify(`已导入 ${savedCount} 条回测记录`);
      await loadOverview();
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "导入回测 JSON 失败");
    }
  };

  const handleTogglePin = async (run: QuantLabRunSummary) => {
    try {
      await api(`/api/quant-lab/runs/${encodeURIComponent(run.id)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "PATCH",
        body: JSON.stringify({ pinned: !run.pinned }),
      });
      await loadOverview();
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "更新置顶状态失败");
    }
  };

  const handleDeleteRun = async (run: QuantLabRunSummary) => {
    if (!window.confirm(`确定删除回测记录「${run.name}」吗？`)) return;
    try {
      await api(`/api/quant-lab/runs/${encodeURIComponent(run.id)}?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "DELETE",
      });
      if (activeRunId === run.id) setActiveRunId(null);
      notify(`已删除 ${run.name}`);
      await loadOverview();
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      await api(`/api/quant-lab/config?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
        body: JSON.stringify({
          workspaceId,
          ...(dbKeyInput.trim() ? { databento_api_key: dbKeyInput.trim() } : {}),
          ...(alpKeyInput.trim() ? { alpaca_api_key: alpKeyInput.trim() } : {}),
          ...(alpSecInput.trim() ? { alpaca_api_secret: alpSecInput.trim() } : {}),
          alpaca_base_url: alpUrlInput.trim() || "https://paper-api.alpaca.markets/v2",
          credit_budget_usd: Number(creditBudgetInput) || 125,
          envSpec: {
            python_version: "3.12",
            pyproject_toml: pyprojectInput,
            pip_index_url: pipIndexInput.trim(),
            no_proxy_for_mirror: noProxyInput,
            default_local_dir: defaultDirInput.trim() || "~/quant-lab",
          },
        }),
      });
      setDbKeyInput("");
      setAlpKeyInput("");
      setAlpSecInput("");
      notify("Quant Lab 密钥与环境配置已加密保存");
      await loadOverview();
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "保存配置失败");
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRotateSyncToken = async (revoke = false) => {
    try {
      const res = await api<{ token: string | null }>(`/api/quant-lab/sync-token?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
        body: JSON.stringify({ workspaceId, revoke }),
      });
      setFreshSyncToken(res.token);
      notify(revoke ? "已撤销 CLI Sync Token" : "已生成新 CLI Sync Token（仅显示一次）");
      await loadOverview();
    } catch (err) {
      notifyError(err instanceof Error ? err.message : "操作 Token 失败");
    }
  };

  const spy = overview?.datasets.symbols["SPY"] || Object.values(overview?.datasets.symbols || {})[0] || null;
  const spendUsd = overview?.datasets.total_databento_spend_usd ?? 0;
  const budgetUsd = overview?.datasets.credit_budget_usd ?? 125;
  const spendPct = Math.min(100, budgetUsd > 0 ? (spendUsd / budgetUsd) * 100 : 0);

  const selectedRuns = useMemo(
    () => (overview?.runs || []).filter((r) => selectedRunIds.includes(r.id)),
    [overview?.runs, selectedRunIds],
  );

  const cliSyncCommand = useMemo(() => {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://your-nekodeck";
    const tok = freshSyncToken || "<YOUR_SYNC_TOKEN>";
    return `python sync_client.py sync --server ${origin} --workspace ${workspaceId} --token ${tok} --dir "${defaultDirInput || "."}"`;
  }, [workspaceId, freshSyncToken, defaultDirInput]);

  const filteredManifest = useMemo(() => {
    if (!manifestFiles) return [];
    const q = manifestFilter.trim().toLowerCase();
    return q ? manifestFiles.filter((f) => f.path.toLowerCase().includes(q)) : manifestFiles;
  }, [manifestFiles, manifestFilter]);

  const progressPct = useMemo(() => {
    if (!syncProgress) return 0;
    if (syncProgress.phase === "done") return 100;
    if (syncProgress.total && syncProgress.total > 0 && syncProgress.current !== undefined) {
      return Math.min(100, Math.round((syncProgress.current / syncProgress.total) * 100));
    }
    if (syncProgress.phase === "secrets") return 15;
    if (syncProgress.phase === "env") return 35;
    if (syncProgress.phase === "datasets") return 55;
    return 8;
  }, [syncProgress]);

  const enabledSyncCount = (syncSecrets ? 1 : 0) + (syncEnv ? 1 : 0) + (syncData ? 1 : 0);
  const displayDir = desktopStatus?.localDir || localDir || defaultDirInput;
  const updaterIso = overview?.datasets.updater?.last_run_utc || overview?.datasets.updated_at_utc;

  const renderChartModeSwitch = () => (
    <div className="ql-segmented" role="group" aria-label="图表视图模式">
      <button type="button" className={`ql-seg-btn ${chartMode === "equity" ? "active" : ""}`} onClick={() => setChartMode("equity")}>
        净值 ($)
      </button>
      <button type="button" className={`ql-seg-btn ${chartMode === "return" ? "active" : ""}`} onClick={() => setChartMode("return")}>
        收益率 (%)
      </button>
      <button type="button" className={`ql-seg-btn ${chartMode === "drawdown" ? "active" : ""}`} onClick={() => setChartMode("drawdown")}>
        回撤 (%)
      </button>
    </div>
  );

  return (
    <div className="ql-root">
      {/* Header with Top-Level Dual-Mode Switcher (Paper Forward vs Offline Backtest) */}
      <div className="ql-header">
        <div className="ql-title-wrap">
          <div className="ql-title-icon">
            <Flask size={20} weight="duotone" />
          </div>
          <div className="ql-title-row">
            <h1 className="ql-title">Quant Lab</h1>
            <div className="ql-mode-switch" role="tablist" aria-label="Quant Lab 模式切换">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "paper"}
                className={`ql-mode-btn ${mode === "paper" ? "active" : ""}`}
                onClick={() => switchMode("paper")}
              >
                <Pulse size={14} weight={mode === "paper" ? "bold" : "regular"} />
                <span>实时模拟盘</span>
                {paperMeta.strategyCount > 0 && <span className="ql-mode-count">{paperMeta.strategyCount}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "backtest"}
                className={`ql-mode-btn ${mode === "backtest" ? "active" : ""}`}
                onClick={() => switchMode("backtest")}
              >
                <Database size={14} weight={mode === "backtest" ? "bold" : "regular"} />
                <span>离线回测</span>
                {overview && <span className="ql-mode-count">{overview.runs.length}</span>}
              </button>
            </div>
          </div>
        </div>

        <div className="ql-header-actions">
          {mode === "paper" ? (
            <>
              <button
                type="button"
                className={`ql-btn ${paperAutoRefresh ? "" : "ql-btn-ghost"}`}
                onClick={() => setPaperAutoRefresh((v) => !v)}
                title={paperAutoRefresh ? "点击暂停每 10 秒自动刷新" : "点击恢复每 10 秒自动刷新"}
              >
                {paperAutoRefresh ? <Pause size={13} /> : <Play size={13} />}
                <span>{paperAutoRefresh ? "10s 自动刷新" : "已暂停刷新"}</span>
              </button>
              <button
                type="button"
                className="ql-btn"
                disabled={paperMeta.loading}
                onClick={() => setPaperRefreshNonce((n) => n + 1)}
              >
                <ArrowClockwise size={14} className={paperMeta.loading ? "ql-spin" : ""} />
                刷新
              </button>
              <a
                className="ql-btn ql-btn-ghost"
                href="https://43.155.134.182:1126/v2/"
                target="_blank"
                rel="noopener noreferrer"
                title="在新标签页打开原 1126 独立模拟盘面板"
              >
                原面板
                <ArrowSquareOut size={13} />
              </a>
            </>
          ) : (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadRunJson(f);
                  e.target.value = "";
                }}
              />
              <button type="button" className="ql-btn" onClick={() => fileInputRef.current?.click()}>
                <UploadSimple size={14} />
                导入 JSON
              </button>
              <button
                type="button"
                className="ql-btn"
                disabled={loading}
                onClick={() => {
                  setManifestFiles(null);
                  void loadOverview();
                  void refreshDesktopStatus();
                }}
              >
                <ArrowClockwise size={14} className={loading ? "ql-spin" : ""} />
                刷新
              </button>
            </>
          )}
        </div>
      </div>

      {mode === "paper" ? (
        <PaperWorkspace
          workspaceId={workspaceId}
          paperTab={paperTab}
          selectedStrategy={selectedPaperStrategy}
          autoRefresh={paperAutoRefresh}
          refreshNonce={paperRefreshNonce}
          onSelectPaperTab={handleSelectPaperTab}
          onSelectStrategy={handleSelectPaperStrategy}
          onOverviewMeta={handlePaperOverviewMeta}
          notify={notify}
          notifyError={notifyError}
        />
      ) : (
        <>
          {/* Tabs (Offline Backtest) */}
          <div className="ql-tabs" role="tablist">
            <button type="button" className={`ql-tab ${tab === "overview" ? "active" : ""}`} onClick={() => switchTab("overview")}>
              <ArrowsClockwise size={15} />
              总览
            </button>
            <button type="button" className={`ql-tab ${tab === "backtests" ? "active" : ""}`} onClick={() => switchTab("backtests")}>
              <ChartLine size={15} />
              回测对比
              <span className="ql-tab-count">{overview?.runs.length ?? 0}</span>
            </button>
            <button type="button" className={`ql-tab ${tab === "datasets" ? "active" : ""}`} onClick={() => switchTab("datasets")}>
              <Database size={15} />
              数据分片
              <span className="ql-tab-count">{overview?.datasets.file_count ?? 0}</span>
            </button>
            <button type="button" className={`ql-tab ${tab === "config" ? "active" : ""}`} onClick={() => switchTab("config")}>
              <GearSix size={15} />
              密钥与环境
            </button>
          </div>

          {loading && !overview ? (
            <div className="ql-card ql-empty">正在加载离线回测环境…</div>
          ) : !overview ? (
            <div className="ql-card ql-empty">无法加载离线回测数据，请检查权限或重试。</div>
          ) : (
        <>
          {/* ==================== TAB 1: OVERVIEW ==================== */}
          {tab === "overview" && (
            <>
              {/* Slim Single-Row Sync Bar */}
              <div className="ql-sync-bar">
                <div className="ql-sync-main">
                  <div className="ql-sync-left">
                    <span className="ql-bridge-tag">
                      <span className={`ql-dot ${desktopBridge ? "ql-dot-green" : ""}`} />
                      {desktopBridge ? "桌面直连" : "网页 CLI 模式"}
                    </span>

                    <span className="ql-divider-v" />

                    {desktopBridge ? (
                      <>
                        <button
                          type="button"
                          className="ql-path-btn"
                          onClick={handlePickLocalDir}
                          disabled={syncing}
                          title={`点击切换本机回测目录：${displayDir}`}
                        >
                          <FolderOpen size={13} />
                          <span>{shortenPath(displayDir)}</span>
                        </button>

                        <div className="ql-status-inline">
                          <span className={`ql-status-item ${desktopStatus?.envPresent ? "ok" : ""}`} title="API 密钥文件 .env">
                            <span className={`ql-dot ${desktopStatus?.envPresent ? "ql-dot-green" : "ql-dot-amber"}`} />
                            .env
                          </span>
                          <span className={`ql-status-item ${desktopStatus?.venvPresent ? "ok" : ""}`} title="Python 虚拟环境 .venv">
                            <span className={`ql-dot ${desktopStatus?.venvPresent ? "ql-dot-green" : "ql-dot-amber"}`} />
                            .venv
                          </span>
                          <span
                            className={`ql-status-item ${
                              (desktopStatus?.localFiles ?? 0) >= overview.datasets.file_count && overview.datasets.file_count > 0 ? "ok" : ""
                            }`}
                            title={`本机已同步 ${fmtBytes(desktopStatus?.localBytes)} / 远端 ${fmtBytes(overview.datasets.total_bytes)}`}
                          >
                            <span
                              className={`ql-dot ${
                                (desktopStatus?.localFiles ?? 0) >= overview.datasets.file_count && overview.datasets.file_count > 0
                                  ? "ql-dot-green"
                                  : "ql-dot-amber"
                              }`}
                            />
                            {desktopStatus?.localFiles ?? 0}/{overview.datasets.file_count} 分片
                          </span>
                        </div>
                      </>
                    ) : (
                      <span style={{ fontSize: 12.5, color: "var(--ql-muted)" }}>
                        使用 NekoDeck 客户端可一键直连，或展开右侧 CLI 同步命令
                      </span>
                    )}
                  </div>

                  <div className="ql-sync-right">
                    {desktopBridge ? (
                      <>
                        {desktopStatus?.dirExists && (
                          <button
                            type="button"
                            className="ql-btn ql-btn-sm ql-btn-ghost"
                            onClick={() => void desktopBridge.openDir(localDir || undefined)}
                          >
                            打开目录
                          </button>
                        )}
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm"
                          onClick={() => setSyncOptsOpen((v) => !v)}
                          aria-expanded={syncOptsOpen}
                        >
                          <SlidersHorizontal size={13} />
                          同步项 {enabledSyncCount}/3
                          {syncOptsOpen ? <CaretUp size={12} /> : <CaretDown size={12} />}
                        </button>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm ql-btn-primary"
                          disabled={syncing || enabledSyncCount === 0}
                          onClick={handleDesktopSync}
                        >
                          <ArrowsClockwise size={13} className={syncing ? "ql-spin" : ""} />
                          {syncing ? "同步中…" : "一键同步"}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm"
                          onClick={() => setSyncOptsOpen((v) => !v)}
                          aria-expanded={syncOptsOpen}
                        >
                          <TerminalWindow size={13} />
                          {syncOptsOpen ? "收起命令" : "CLI 命令"}
                        </button>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm ql-btn-primary"
                          onClick={() => {
                            void navigator.clipboard.writeText(cliSyncCommand);
                            notify("已复制同步命令");
                          }}
                        >
                          <Copy size={13} />
                          复制命令
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Collapsible Sync Options / CLI Command Drawer */}
                {syncOptsOpen && (
                  <div className="ql-sync-drawer">
                    {desktopBridge ? (
                      <div className="ql-sync-opts">
                        <label className="ql-check">
                          <input type="checkbox" checked={syncSecrets} onChange={(e) => setSyncSecrets(e.target.checked)} disabled={syncing} />
                          <span>加密密钥 → <code>.env</code></span>
                          <span className="ql-check-hint">(0600)</span>
                        </label>
                        <label className="ql-check">
                          <input type="checkbox" checked={syncEnv} onChange={(e) => setSyncEnv(e.target.checked)} disabled={syncing} />
                          <span>Python 依赖 → <code>.venv</code></span>
                          <span className="ql-check-hint">(国内镜像)</span>
                        </label>
                        <label className="ql-check">
                          <input type="checkbox" checked={syncData} onChange={(e) => setSyncData(e.target.checked)} disabled={syncing} />
                          <span>Parquet 行情增量</span>
                          <span className="ql-check-hint">({fmtBytes(overview.datasets.total_bytes)} · SHA-256 差异拉取)</span>
                        </label>
                      </div>
                    ) : (
                      <div className="ql-code-row">
                        <div className="ql-code-box">{cliSyncCommand}</div>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(cliSyncCommand);
                            notify("已复制同步命令");
                          }}
                        >
                          <Copy size={13} /> 复制
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Progress Strip (visible only during/after sync) */}
                {syncProgress && (
                  <div className="ql-progress-wrap">
                    <div className="ql-progress-track">
                      <div
                        className="ql-progress-fill"
                        style={{
                          width: `${progressPct}%`,
                          background:
                            syncProgress.phase === "error"
                              ? "var(--ql-red)"
                              : syncProgress.phase === "done"
                                ? "var(--ql-green)"
                                : "var(--ql-accent)",
                        }}
                      />
                    </div>
                    <div className="ql-progress-text">
                      <span>{syncProgress.message}</span>
                      <span className="ql-mono">
                        {syncProgress.total ? `${syncProgress.current ?? 0} / ${syncProgress.total}` : `${progressPct}%`}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* 4 Strictly Aligned KPI Cards */}
              <div className="ql-grid-4">
                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">SPY 正股 1m</span>
                    {(() => {
                      const f = freshnessMeta(spy?.equity_1m.freshness || "missing", spy?.equity_1m.calendar_days_behind ?? null);
                      return <span className={f.cls}>{f.label}</span>;
                    })()}
                  </div>
                  <div className="ql-kpi-value">{spy?.equity_1m.last_date || "—"}</div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      Alpaca SIP · {spy?.equity_1m.months ?? 0} 月 · {fmtBytes(spy?.equity_1m.bytes)}
                    </span>
                    <span className="ql-kpi-foot-line">起自 {spy?.equity_1m.first_date || "—"} · 费用 $0</span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">SPY 期权 0DTE</span>
                    {(() => {
                      const f = freshnessMeta(spy?.options_0dte_1m.freshness || "missing", spy?.options_0dte_1m.calendar_days_behind ?? null);
                      return <span className={f.cls}>{f.label}</span>;
                    })()}
                  </div>
                  <div className="ql-kpi-value">{spy?.options_0dte_1m.last_date || "—"}</div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line">
                      OPRA 1m · {(spy?.downloaded_option_days ?? 0).toLocaleString("en-US")} 日 · {fmtBytes(spy?.options_0dte_1m.bytes)}
                    </span>
                    <span className="ql-kpi-foot-line">起自 {spy?.options_0dte_1m.first_date || "—"}</span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">Databento 赠金</span>
                    <span className="ql-pill ql-pill-accent">{spendPct.toFixed(1)}%</span>
                  </div>
                  <div className="ql-kpi-value">
                    {fmtUsd(spendUsd, 2)}
                    <span className="ql-kpi-unit">/ {fmtUsd(budgetUsd, 0)}</span>
                  </div>
                  <div className="ql-kpi-foot">
                    <div className="ql-progress-track" style={{ height: 4 }}>
                      <div className="ql-progress-fill" style={{ width: `${spendPct}%` }} />
                    </div>
                    <span className="ql-kpi-foot-line">
                      余 {fmtUsd(Math.max(0, budgetUsd - spendUsd), 2)} · 增量约 $0.005/日
                    </span>
                  </div>
                </div>

                <div className="ql-card ql-kpi-card">
                  <div className="ql-kpi-head">
                    <span className="ql-kpi-label">T+1 自动更新</span>
                    <span
                      className={`ql-pill ${
                        overview.datasets.updater?.status === "ok" || overview.datasets.updater?.status === "up_to_date"
                          ? "ql-pill-green"
                          : overview.datasets.updater?.status === "error"
                            ? "ql-pill-red"
                            : "ql-pill-neutral"
                      }`}
                    >
                      {overview.datasets.updater?.status === "ok"
                        ? "已增量更新"
                        : overview.datasets.updater?.status === "up_to_date"
                          ? "已是最新"
                          : overview.datasets.updater?.status === "error"
                            ? "更新异常"
                            : "待首次运行"}
                    </span>
                  </div>
                  <div className="ql-kpi-value" title={fmtUtcToLocal(updaterIso)}>
                    {fmtShortTime(updaterIso)}
                  </div>
                  <div className="ql-kpi-foot">
                    <span className="ql-kpi-foot-line" title={overview.datasets.updater?.message || ""}>
                      {overview.datasets.updater?.message || "服务端每日定时拉取"}
                    </span>
                    <span className="ql-kpi-foot-line">
                      共 {overview.datasets.file_count} 分片 · {fmtBytes(overview.datasets.total_bytes)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Hero Equity Curve Card — Above the Fold */}
              <div className="ql-card ql-chart-card">
                <div className="ql-card-title">
                  <span className="ql-card-title-left">
                    <span>策略权益曲线对比</span>
                    <span className="ql-pill ql-pill-neutral">{selectedRuns.length} 条</span>
                  </span>
                  <div className="ql-card-actions">
                    {renderChartModeSwitch()}
                    <button type="button" className="ql-btn ql-btn-sm ql-btn-ghost" onClick={() => switchTab("backtests")}>
                      完整排行榜
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </div>
                <EquityOverlayChart runs={selectedRuns} mode={chartMode} />

                {selectedRuns.length > 0 && (
                  <div className="ql-mini-table-wrap">
                    <table className="ql-table">
                      <thead>
                        <tr>
                          <th>策略</th>
                          <th>区间</th>
                          <th className="ql-num">期末净值</th>
                          <th className="ql-num">总收益</th>
                          <th className="ql-num">年化</th>
                          <th className="ql-num">最大回撤</th>
                          <th className="ql-num">夏普</th>
                          <th className="ql-num">笔数 / 胜率</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedRuns.map((r, idx) => (
                          <tr
                            key={r.id}
                            style={{ cursor: "pointer" }}
                            onClick={() => switchTab("backtests", r.id)}
                          >
                            <td>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                                <span className="ql-legend-dot" style={{ background: CHART_COLORS[idx % CHART_COLORS.length] }} />
                                <strong>{r.name}</strong>
                              </span>
                            </td>
                            <td className="ql-mono" style={{ fontSize: 11.5, color: "var(--ql-muted)", whiteSpace: "nowrap" }}>
                              {r.summary.start_date || "—"} ~ {r.summary.end_date || "—"}
                            </td>
                            <td className="ql-num"><strong>{fmtUsd(r.summary.final_equity, 0)}</strong></td>
                            <td className={`ql-num ${r.summary.total_ret_pct >= 0 ? "ql-pos" : "ql-neg"}`}>
                              {fmtPct(r.summary.total_ret_pct, 1)}
                            </td>
                            <td className="ql-num">{fmtPct(r.summary.cagr_pct, 1)}</td>
                            <td className="ql-num ql-neg">-{r.summary.max_dd_pct.toFixed(1)}%</td>
                            <td className="ql-num">{r.summary.sharpe.toFixed(2)}</td>
                            <td className="ql-num">
                              {r.summary.trades} / {r.summary.win_rate !== null ? `${(r.summary.win_rate * 100).toFixed(1)}%` : "—"}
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

          {/* ==================== TAB 2: DATASETS & FRESHNESS ==================== */}
          {tab === "datasets" && (
            <>
              <div className="ql-card" style={{ marginBottom: 14 }}>
                <div className="ql-card-title">
                  <span>远程行情数据集与新鲜度</span>
                  <span className="ql-pill ql-pill-neutral">
                    {overview.datasets.file_count} 分片 · {fmtBytes(overview.datasets.total_bytes)}
                  </span>
                </div>
                <div className="ql-table-wrap">
                  <table className="ql-table">
                    <thead>
                      <tr>
                        <th>标的</th>
                        <th>数据源</th>
                        <th>起始日期</th>
                        <th>最新日期</th>
                        <th className="ql-num">覆盖量</th>
                        <th className="ql-num">体积</th>
                        <th>新鲜度</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.values(overview.datasets.symbols).length === 0 ? (
                        <tr>
                          <td colSpan={7} className="ql-empty">
                            服务端尚未同步数据集（manifest.json 未找到）。
                          </td>
                        </tr>
                      ) : (
                        Object.values(overview.datasets.symbols).flatMap((s) => {
                          const eqF = freshnessMeta(s.equity_1m.freshness, s.equity_1m.calendar_days_behind);
                          const optF = freshnessMeta(s.options_0dte_1m.freshness, s.options_0dte_1m.calendar_days_behind);
                          return [
                            <tr key={`${s.symbol}-eq`}>
                              <td><strong>{s.symbol}</strong></td>
                              <td>Alpaca SIP 1m (RAW 正股)</td>
                              <td className="ql-mono">{s.equity_1m.first_date || "—"}</td>
                              <td className="ql-mono"><strong>{s.equity_1m.last_date || "—"}</strong></td>
                              <td className="ql-num">{s.equity_1m.months} 个月</td>
                              <td className="ql-num">{fmtBytes(s.equity_1m.bytes)}</td>
                              <td><span className={eqF.cls}>{eqF.label}</span></td>
                            </tr>,
                            <tr key={`${s.symbol}-opt`}>
                              <td><strong>{s.symbol}</strong></td>
                              <td>Databento OPRA cbbo-1m (0DTE 期权)</td>
                              <td className="ql-mono">{s.options_0dte_1m.first_date || "—"}</td>
                              <td className="ql-mono"><strong>{s.options_0dte_1m.last_date || "—"}</strong></td>
                              <td className="ql-num">{s.options_0dte_1m.months} 月 / {s.downloaded_option_days} 日</td>
                              <td className="ql-num">{fmtBytes(s.options_0dte_1m.bytes)}</td>
                              <td><span className={optF.cls}>{optF.label}</span></td>
                            </tr>,
                          ];
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="ql-card">
                <div className="ql-card-title">
                  <span>Parquet 分片清单 (SHA-256)</span>
                  <input
                    className="ql-input"
                    style={{ width: 220 }}
                    placeholder="搜索文件名（如 2026-12）…"
                    value={manifestFilter}
                    onChange={(e) => setManifestFilter(e.target.value)}
                  />
                </div>
                <div className="ql-table-wrap" style={{ maxHeight: 440, overflowY: "auto" }}>
                  <table className="ql-table">
                    <thead>
                      <tr>
                        <th>相对路径</th>
                        <th className="ql-num">体积</th>
                        <th>SHA-256</th>
                        <th>更新时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredManifest.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="ql-empty">暂无匹配分片</td>
                        </tr>
                      ) : (
                        filteredManifest.map((f) => (
                          <tr key={f.path}>
                            <td className="ql-mono" style={{ fontSize: 12 }}>{f.path}</td>
                            <td className="ql-num">{fmtBytes(f.bytes)}</td>
                            <td className="ql-mono" style={{ fontSize: 11.5, color: "var(--ql-muted)" }}>
                              {f.sha256.slice(0, 14)}…
                            </td>
                            <td className="ql-mono" style={{ fontSize: 11.5, color: "var(--ql-muted)" }}>
                              {fmtUtcToLocal(f.mtime_utc)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {/* ==================== TAB 3: BACKTESTS VISUALIZATION ==================== */}
          {tab === "backtests" && (
            <>
              <div className="ql-card ql-chart-card">
                <div className="ql-card-title">
                  <span className="ql-card-title-left">
                    <span>多策略权益曲线叠加对比</span>
                    <span className="ql-pill ql-pill-neutral">已选 {selectedRuns.length} 条</span>
                  </span>
                  {renderChartModeSwitch()}
                </div>
                <EquityOverlayChart runs={selectedRuns} mode={chartMode} />
              </div>

              <div className="ql-card">
                <div className="ql-card-title">
                  <span>本地回测排行榜</span>
                  <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ql-muted)" }}>
                    点击任意行展开分年收益与逐笔明细 · 本地结果独立标注，不覆盖原 QC 报告
                  </span>
                </div>
                <div className="ql-table-wrap">
                  <table className="ql-table">
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>对比</th>
                        <th>策略名称</th>
                        <th>区间</th>
                        <th className="ql-num">期末净值</th>
                        <th className="ql-num">总收益</th>
                        <th className="ql-num">年化</th>
                        <th className="ql-num">最大回撤</th>
                        <th className="ql-num">夏普</th>
                        <th className="ql-num">笔数 / 胜率</th>
                        <th className="ql-num">耗时</th>
                        <th>QC 对照</th>
                        <th style={{ width: 72 }}>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.runs.length === 0 ? (
                        <tr>
                          <td colSpan={12} className="ql-empty">
                            暂无回测记录。本地跑完后可点右上角「导入 JSON」或用 <code>sync_client.py upload</code> 上传。
                          </td>
                        </tr>
                      ) : (
                        overview.runs.map((r) => {
                          const checked = selectedRunIds.includes(r.id);
                          return (
                            <tr
                              key={r.id}
                              className={activeRunId === r.id ? "selected" : ""}
                              style={{ cursor: "pointer" }}
                              onClick={() => {
                                setActiveRunId(r.id);
                                onNavigateHash({ mode: "backtest", tab: "backtests", run: r.id });
                              }}
                            >
                              <td onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    setSelectedRunIds((prev) =>
                                      e.target.checked ? [...prev.slice(0, 5), r.id] : prev.filter((x) => x !== r.id),
                                    );
                                  }}
                                />
                              </td>
                              <td>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                  {r.pinned && <PushPin size={13} weight="fill" color="var(--ql-accent)" />}
                                  <strong>{r.name}</strong>
                                </div>
                                <div style={{ fontSize: 11.5, color: "var(--ql-muted)" }}>
                                  {r.strategy_id} · {r.data_source}
                                </div>
                              </td>
                              <td className="ql-mono" style={{ fontSize: 11.5, color: "var(--ql-muted)", whiteSpace: "nowrap" }}>
                                {r.summary.start_date || "—"} ~ {r.summary.end_date || "—"}
                              </td>
                              <td className="ql-num"><strong>{fmtUsd(r.summary.final_equity, 2)}</strong></td>
                              <td className={`ql-num ${r.summary.total_ret_pct >= 0 ? "ql-pos" : "ql-neg"}`}>
                                {fmtPct(r.summary.total_ret_pct, 1)}
                              </td>
                              <td className="ql-num">{fmtPct(r.summary.cagr_pct, 1)}</td>
                              <td className="ql-num ql-neg">-{r.summary.max_dd_pct.toFixed(1)}%</td>
                              <td className="ql-num">{r.summary.sharpe.toFixed(2)}</td>
                              <td className="ql-num">
                                {r.summary.trades} / {r.summary.win_rate !== null ? `${(r.summary.win_rate * 100).toFixed(1)}%` : "—"}
                              </td>
                              <td className="ql-num" style={{ color: "var(--ql-muted)" }}>
                                {r.elapsed_ms ? `${(r.elapsed_ms / 1000).toFixed(2)}s` : "—"}
                              </td>
                              <td>
                                {r.parity_vs_qc ? (
                                  <span className="ql-pill ql-pill-green" title={r.parity_vs_qc.note || ""}>
                                    <ShieldCheck size={12} />
                                    {r.parity_vs_qc.qc_final_equity ? `QC ${fmtUsd(r.parity_vs_qc.qc_final_equity, 0)}` : "已核对"}
                                  </span>
                                ) : (
                                  <span style={{ color: "var(--ql-muted)", fontSize: 12 }}>—</span>
                                )}
                              </td>
                              <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: "nowrap" }}>
                                <button
                                  type="button"
                                  className="ql-btn ql-btn-sm ql-btn-icon"
                                  title={r.pinned ? "取消置顶" : "置顶"}
                                  onClick={() => void handleTogglePin(r)}
                                  style={{ marginRight: 4 }}
                                >
                                  <PushPin size={12} weight={r.pinned ? "fill" : "regular"} />
                                </button>
                                <button
                                  type="button"
                                  className="ql-btn ql-btn-sm ql-btn-icon ql-btn-danger"
                                  title="删除"
                                  onClick={() => void handleDeleteRun(r)}
                                >
                                  <Trash size={12} />
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Run Detail Deep-Dive */}
              {activeRunId && (
                <div className="ql-card ql-detail-panel">
                  {loadingRunDetail || !activeRunDetail ? (
                    <div className="ql-empty">正在加载回测明细…</div>
                  ) : (
                    <>
                      <div className="ql-card-title">
                        <div>
                          <strong style={{ fontSize: 15 }}>{activeRunDetail.name}</strong>
                          <span style={{ marginLeft: 10, fontSize: 12, fontWeight: 400, color: "var(--ql-muted)" }}>
                            {activeRunDetail.data_source} · 本金 {fmtUsd(activeRunDetail.summary.initial_cash, 0)} · 手续费{" "}
                            {fmtUsd(activeRunDetail.summary.total_fees, 2)}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm ql-btn-ghost"
                          onClick={() => {
                            setActiveRunId(null);
                            onNavigateHash({ mode: "backtest", tab: "backtests" });
                          }}
                        >
                          <X size={13} /> 收起
                        </button>
                      </div>

                      <div className="ql-detail-metrics">
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">期末净值</div>
                          <div className="ql-metric-tile-val">{fmtUsd(activeRunDetail.summary.final_equity, 2)}</div>
                        </div>
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">总收益</div>
                          <div className={`ql-metric-tile-val ${activeRunDetail.summary.total_ret_pct >= 0 ? "ql-pos" : "ql-neg"}`}>
                            {fmtPct(activeRunDetail.summary.total_ret_pct, 1)}
                          </div>
                        </div>
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">年化 CAGR</div>
                          <div className="ql-metric-tile-val">{fmtPct(activeRunDetail.summary.cagr_pct, 1)}</div>
                        </div>
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">最大回撤</div>
                          <div className="ql-metric-tile-val ql-neg">-{activeRunDetail.summary.max_dd_pct.toFixed(1)}%</div>
                        </div>
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">夏普 / PF</div>
                          <div className="ql-metric-tile-val">
                            {activeRunDetail.summary.sharpe.toFixed(2)} / {activeRunDetail.summary.profit_factor?.toFixed(2) ?? "—"}
                          </div>
                        </div>
                        <div className="ql-metric-tile">
                          <div className="ql-metric-tile-label">交易 / 胜率</div>
                          <div className="ql-metric-tile-val">
                            {activeRunDetail.summary.trades} /{" "}
                            {activeRunDetail.summary.win_rate !== null ? `${(activeRunDetail.summary.win_rate * 100).toFixed(1)}%` : "—"}
                          </div>
                        </div>
                      </div>

                      {activeRunDetail.parity_vs_qc && (
                        <div className="ql-parity-banner">
                          <ShieldCheck size={15} color="var(--ql-green)" weight="fill" />
                          <strong>QuantConnect 核对基准</strong>
                          {activeRunDetail.parity_vs_qc.qc_final_equity !== undefined && (
                            <span>QC 终值 {fmtUsd(activeRunDetail.parity_vs_qc.qc_final_equity, 2)}</span>
                          )}
                          {activeRunDetail.parity_vs_qc.qc_max_dd_pct !== undefined && (
                            <span>· QC 回撤 {activeRunDetail.parity_vs_qc.qc_max_dd_pct}%</span>
                          )}
                          {activeRunDetail.parity_vs_qc.overlap_days !== undefined && (
                            <span>· 重合 {activeRunDetail.parity_vs_qc.overlap_days} 日</span>
                          )}
                          {activeRunDetail.parity_vs_qc.mean_abs_entry_diff !== undefined && (
                            <span>· 入场均差 ${activeRunDetail.parity_vs_qc.mean_abs_entry_diff}</span>
                          )}
                          {activeRunDetail.parity_vs_qc.note && (
                            <span style={{ color: "var(--ql-secondary)" }}>· {activeRunDetail.parity_vs_qc.note}</span>
                          )}
                        </div>
                      )}

                      <div className="ql-grid-2">
                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>分年度表现</div>
                          <div className="ql-table-wrap">
                            <table className="ql-table">
                              <thead>
                                <tr>
                                  <th>年份</th>
                                  <th className="ql-num">收益率</th>
                                  <th className="ql-num">最大回撤</th>
                                  <th className="ql-num">笔数 / 胜率</th>
                                  <th className="ql-num">Call PnL</th>
                                  <th className="ql-num">Put PnL</th>
                                </tr>
                              </thead>
                              <tbody>
                                {activeRunDetail.yearly.map((y) => (
                                  <tr key={y.year}>
                                    <td className="ql-mono"><strong>{y.year}</strong></td>
                                    <td className={`ql-num ${y.ret_pct >= 0 ? "ql-pos" : "ql-neg"}`}>{fmtPct(y.ret_pct, 1)}</td>
                                    <td className="ql-num ql-neg">-{y.max_dd_pct.toFixed(1)}%</td>
                                    <td className="ql-num">
                                      {y.trades} / {y.win_rate !== null ? `${(y.win_rate * 100).toFixed(0)}%` : "—"}
                                    </td>
                                    <td className="ql-num">{fmtSignedUsd(y.call_pnl, 0)}</td>
                                    <td className="ql-num">{fmtSignedUsd(y.put_pnl, 0)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div>
                          <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 8 }}>退出与跳过原因</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                            {Object.entries(activeRunDetail.exits || {}).map(([k, v]) => (
                              <span key={k} className="ql-pill ql-pill-accent">
                                {k}: {v}
                              </span>
                            ))}
                          </div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {Object.entries(activeRunDetail.skips || {})
                              .sort((a, b) => b[1] - a[1])
                              .slice(0, 10)
                              .map(([k, v]) => (
                                <span key={k} className="ql-pill ql-pill-neutral">
                                  {k}: {v}
                                </span>
                              ))}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", margin: "12px 0 8px" }}>
                        <span style={{ fontSize: 12.5, fontWeight: 600 }}>逐笔交易记录（共 {activeRunDetail.trades.length} 笔）</span>
                        <select
                          className="ql-select"
                          style={{ width: 120, padding: "4px 8px" }}
                          value={tradeYearFilter}
                          onChange={(e) => setTradeYearFilter(e.target.value)}
                        >
                          <option value="ALL">全部年份</option>
                          {activeRunDetail.yearly.map((y) => (
                            <option key={y.year} value={y.year}>
                              {y.year}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="ql-table-wrap" style={{ maxHeight: 340, overflowY: "auto" }}>
                        <table className="ql-table">
                          <thead>
                            <tr>
                              <th>日期</th>
                              <th>方向</th>
                              <th>合约</th>
                              <th className="ql-num">张数</th>
                              <th>入场</th>
                              <th>出场</th>
                              <th>退出原因</th>
                              <th className="ql-num">净盈亏</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeRunDetail.trades
                              .filter((tr) => tradeYearFilter === "ALL" || tr.date.startsWith(tradeYearFilter))
                              .slice()
                              .reverse()
                              .slice(0, 200)
                              .map((tr, idx) => (
                                <tr key={`${tr.date}-${idx}`}>
                                  <td className="ql-mono" style={{ fontSize: 12 }}>{tr.date}</td>
                                  <td>
                                    <span className={`ql-pill ${tr.dir === "CALL" ? "ql-pill-green" : "ql-pill-red"}`}>
                                      {tr.dir}
                                    </span>
                                  </td>
                                  <td className="ql-mono" style={{ fontSize: 12 }}>{tr.symbol}</td>
                                  <td className="ql-num">{tr.qty}</td>
                                  <td className="ql-mono" style={{ fontSize: 11.5 }}>
                                    {tr.entry_time} @ {tr.entry_price?.toFixed(2)}
                                  </td>
                                  <td className="ql-mono" style={{ fontSize: 11.5 }}>
                                    {tr.exit_time} @ {tr.exit_price?.toFixed(2)}
                                  </td>
                                  <td style={{ fontSize: 12, color: "var(--ql-muted)" }}>{tr.exit_reason}</td>
                                  <td className={`ql-num ${tr.pnl >= 0 ? "ql-pos" : "ql-neg"}`}>{fmtSignedUsd(tr.pnl, 2)}</td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {/* ==================== TAB 4: SECRETS & ENV CONFIG ==================== */}
          {tab === "config" && (
            <>
              <div className="ql-grid-2">
                <div className="ql-card">
                  <div className="ql-card-title">
                    <span className="ql-card-title-left">
                      <Key size={15} />
                      <span>远程加密 API 密钥库 (AES-256-GCM)</span>
                    </span>
                    <span className="ql-pill ql-pill-green">
                      <ShieldCheck size={12} /> {overview.secrets.encryption_source}
                    </span>
                  </div>
                  <p className="ql-note">
                    密钥在服务端加密落盘，前端仅显示尾号掩码；留空表示保持已保存密钥不变。
                  </p>
                  <div className="ql-form-grid">
                    <div className="ql-field">
                      <label>
                        <span>Databento API Key</span>
                        {overview.secrets.databento_configured && (
                          <span style={{ color: "var(--ql-green)", fontSize: 11.5 }}>已配置 {overview.secrets.databento_hint}</span>
                        )}
                      </label>
                      <input
                        type="password"
                        className="ql-input"
                        placeholder={overview.secrets.databento_configured ? "留空保持现有密钥" : "输入 db-..."}
                        value={dbKeyInput}
                        onChange={(e) => setDbKeyInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field">
                      <label><span>Databento 赠金预算 ($ USD)</span></label>
                      <input
                        type="number"
                        className="ql-input"
                        value={creditBudgetInput}
                        onChange={(e) => setCreditBudgetInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field">
                      <label>
                        <span>Alpaca API Key</span>
                        {overview.secrets.alpaca_configured && (
                          <span style={{ color: "var(--ql-green)", fontSize: 11.5 }}>已配置 {overview.secrets.alpaca_key_hint}</span>
                        )}
                      </label>
                      <input
                        type="password"
                        className="ql-input"
                        placeholder={overview.secrets.alpaca_configured ? "留空保持现有 Key" : "输入 PK..."}
                        value={alpKeyInput}
                        onChange={(e) => setAlpKeyInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field">
                      <label><span>Alpaca API Secret</span></label>
                      <input
                        type="password"
                        className="ql-input"
                        placeholder={overview.secrets.alpaca_configured ? "留空保持现有 Secret" : "输入 Secret"}
                        value={alpSecInput}
                        onChange={(e) => setAlpSecInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field" style={{ gridColumn: "1 / -1" }}>
                      <label><span>Alpaca Endpoint URL</span></label>
                      <input className="ql-input" value={alpUrlInput} onChange={(e) => setAlpUrlInput(e.target.value)} />
                    </div>
                  </div>
                </div>

                <div className="ql-card">
                  <div className="ql-card-title">
                    <span className="ql-card-title-left">
                      <TerminalWindow size={15} />
                      <span>CLI 专用 Sync Token（可选）</span>
                    </span>
                    <span className={`ql-pill ${overview.secrets.sync_token_configured ? "ql-pill-green" : "ql-pill-neutral"}`}>
                      {overview.secrets.sync_token_configured ? "已启用" : "未生成"}
                    </span>
                  </div>
                  <p className="ql-note">
                    NekoDeck 桌面端一键同步自动复用登录态，无需 Token。仅在终端脚本用 <code>sync_client.py</code> 同步或上传时才需要生成。
                  </p>
                  <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                    <button type="button" className="ql-btn" onClick={() => void handleRotateSyncToken(false)}>
                      {overview.secrets.sync_token_configured ? "轮换新 Token" : "生成 Sync Token"}
                    </button>
                    {overview.secrets.sync_token_configured && (
                      <button type="button" className="ql-btn ql-btn-danger" onClick={() => void handleRotateSyncToken(true)}>
                        撤销 Token
                      </button>
                    )}
                  </div>
                  {freshSyncToken && (
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontSize: 12, color: "var(--ql-amber)", fontWeight: 600, marginBottom: 5 }}>
                        请立即复制保存，刷新后不再展示明文：
                      </div>
                      <div className="ql-code-row">
                        <div className="ql-code-box">{freshSyncToken}</div>
                        <button
                          type="button"
                          className="ql-btn ql-btn-sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(freshSyncToken);
                            notify("已复制 Sync Token");
                          }}
                        >
                          <Copy size={12} /> 复制
                        </button>
                      </div>
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: "var(--ql-muted)", display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Clock size={12} /> 上次配置更新：{fmtUtcToLocal(overview.secrets.updated_at_utc)}
                  </div>
                </div>
              </div>

              <div className="ql-card">
                <div className="ql-card-title">
                  <span>Python 回测环境清单</span>
                  <button type="button" className="ql-btn ql-btn-primary" disabled={savingConfig} onClick={handleSaveConfig}>
                    {savingConfig ? "保存中…" : "保存密钥与环境配置"}
                  </button>
                </div>
                <div className="ql-form-grid" style={{ marginBottom: 12 }}>
                  <div className="ql-field">
                    <label><span>本机默认同步目录</span></label>
                    <input className="ql-input" value={defaultDirInput} onChange={(e) => setDefaultDirInput(e.target.value)} />
                  </div>
                  <div className="ql-field">
                    <label><span>PyPI 镜像源</span></label>
                    <input className="ql-input" value={pipIndexInput} onChange={(e) => setPipIndexInput(e.target.value)} />
                  </div>
                </div>
                <div style={{ marginBottom: 12 }}>
                  <label className="ql-check">
                    <input type="checkbox" checked={noProxyInput} onChange={(e) => setNoProxyInput(e.target.checked)} />
                    <span>安装依赖时自动清除代理变量 <code>NO_PROXY=*</code>（避免国内镜像被本机代理阻断）</span>
                  </label>
                </div>
                <div className="ql-field">
                  <label><span>pyproject.toml</span></label>
                  <textarea className="ql-textarea" value={pyprojectInput} onChange={(e) => setPyprojectInput(e.target.value)} />
                </div>
              </div>
            </>
          )}
        </>
          )}
        </>
      )}
    </div>
  );
}
