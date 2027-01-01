"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@/app/quant-lab.css";
import {
  ArrowClockwise,
  ArrowsClockwise,
  ChartLine,
  CheckCircle,
  Clock,
  Copy,
  Database,
  Flask,
  FolderOpen,
  GearSix,
  Key,
  PushPin,
  ShieldCheck,
  TerminalWindow,
  Trash,
  UploadSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import { api } from "../ui";
import type {
  DatasetFreshnessLevel,
  DesktopQuantLabProgress,
  DesktopQuantLabStatus,
  QuantLabManifestFile,
  QuantLabOverviewResponse,
  QuantLabPlace,
  QuantLabRunDetail,
  QuantLabRunSummary,
  QuantLabTab,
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

const CHART_COLORS = ["#2563eb", "#16a34a", "#ea580c", "#9333ea", "#0891b2", "#e11d48"];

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

function freshnessMeta(level: DatasetFreshnessLevel, daysBehind: number | null): { cls: string; label: string } {
  if (level === "fresh") {
    return { cls: "ql-pill ql-pill-green", label: daysBehind === 0 ? "当日最新" : `最新 (T-${daysBehind})` };
  }
  if (level === "lagging") {
    return { cls: "ql-pill ql-pill-amber", label: `滞后 ${daysBehind ?? "?"} 天` };
  }
  if (level === "stale") {
    return { cls: "ql-pill ql-pill-red", label: `过旧 (${daysBehind ?? "?"} 天)` };
  }
  return { cls: "ql-pill ql-pill-neutral", label: "未拉取" };
}

function EquityOverlayChart({
  runs,
  mode,
}: {
  runs: QuantLabRunSummary[];
  mode: "equity" | "return";
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const seriesData = useMemo(() => {
    const valid = runs.filter((r) => r.equity_curve.length >= 2).slice(0, 6);
    if (!valid.length) return null;
    const dateSet = new Set<string>();
    for (const r of valid) {
      for (const p of r.equity_curve) dateSet.add(p.date);
    }
    const dates = [...dateSet].sort();
    const series = valid.map((r, idx) => {
      const base = r.summary.initial_cash || r.equity_curve[0]?.equity || 5000;
      const map = new Map(r.equity_curve.map((p) => [p.date, p.equity]));
      let lastVal = base;
      const values = dates.map((d) => {
        const raw = map.get(d);
        if (raw !== undefined) lastVal = raw;
        return mode === "return" ? ((lastVal / base) - 1) * 100 : lastVal;
      });
      return { id: r.id, name: r.name, color: CHART_COLORS[idx % CHART_COLORS.length], values };
    });

    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of series) {
      for (const v of s.values) {
        if (v < minY) minY = v;
        if (v > maxY) maxY = v;
      }
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null;
    if (minY === maxY) {
      minY -= 1;
      maxY += 1;
    }
    const pad = (maxY - minY) * 0.08;
    minY -= pad;
    maxY += pad;
    return { dates, series, minY, maxY };
  }, [runs, mode]);

  if (!seriesData) {
    return <div className="ql-empty">勾选至少一条含权益曲线的回测即可在此叠加对比。</div>;
  }

  const W = 920;
  const H = 280;
  const ML = 64;
  const MR = 18;
  const MT = 16;
  const MB = 28;
  const pw = W - ML - MR;
  const ph = H - MT - MB;
  const { dates, series, minY, maxY } = seriesData;
  const xOf = (i: number) => ML + (dates.length > 1 ? (i / (dates.length - 1)) * pw : 0);
  const yOf = (v: number) => MT + ph - ((v - minY) / (maxY - minY)) * ph;

  const ticks = 4;
  const yTicks = Array.from({ length: ticks + 1 }, (_, i) => minY + ((maxY - minY) * i) / ticks);
  const xTickIdx = [0, Math.floor(dates.length * 0.33), Math.floor(dates.length * 0.66), dates.length - 1].filter(
    (v, i, arr) => v >= 0 && v < dates.length && arr.indexOf(v) === i,
  );

  return (
    <div>
      <div className="ql-chart-legend">
        {series.map((s) => {
          const val = hoverIdx !== null ? s.values[hoverIdx] : s.values[s.values.length - 1];
          return (
            <span key={s.id} className="ql-legend-item">
              <span className="ql-legend-dot" style={{ background: s.color }} />
              <strong>{s.name}</strong>
              <span style={{ color: "var(--ql-muted)" }}>
                {mode === "return" ? fmtPct(val, 1) : fmtUsd(val, 0)}
              </span>
            </span>
          );
        })}
        {hoverIdx !== null && (
          <span style={{ marginLeft: "auto", color: "var(--ql-muted)", fontWeight: 600 }}>
            {dates[hoverIdx]}
          </span>
        )}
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
        {yTicks.map((tv, i) => {
          const y = yOf(tv);
          return (
            <g key={i}>
              <line x1={ML} x2={W - MR} y1={y} y2={y} stroke="var(--ql-border)" strokeDasharray="3 3" />
              <text x={ML - 8} y={y + 4} textAnchor="end" fontSize="11" fill="var(--ql-muted)">
                {mode === "return" ? `${tv.toFixed(0)}%` : `$${Math.round(tv).toLocaleString("en-US")}`}
              </text>
            </g>
          );
        })}
        {xTickIdx.map((idx) => (
          <text key={idx} x={xOf(idx)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--ql-muted)">
            {dates[idx]}
          </text>
        ))}
        {series.map((s) => {
          const d = s.values
            .map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`)
            .join(" ");
          return <path key={s.id} d={d} fill="none" stroke={s.color} strokeWidth="2.1" strokeLinejoin="round" />;
        })}
        {hoverIdx !== null && (
          <g>
            <line x1={xOf(hoverIdx)} x2={xOf(hoverIdx)} y1={MT} y2={MT + ph} stroke="var(--ql-muted)" strokeDasharray="2 2" />
            {series.map((s) => (
              <circle key={s.id} cx={xOf(hoverIdx)} cy={yOf(s.values[hoverIdx])} r="4" fill={s.color} stroke="var(--ql-card)" strokeWidth="1.5" />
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
  const [tab, setTab] = useState<QuantLabTab>(initialPlace?.tab || "overview");
  const [overview, setOverview] = useState<QuantLabOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [manifestFiles, setManifestFiles] = useState<QuantLabManifestFile[] | null>(null);
  const [manifestFilter, setManifestFilter] = useState("");

  // Backtest comparison & detail state
  const [selectedRunIds, setSelectedRunIds] = useState<string[]>([]);
  const [chartMode, setChartMode] = useState<"equity" | "return">("equity");
  const [activeRunId, setActiveRunId] = useState<string | null>(initialPlace?.run || null);
  const [activeRunDetail, setActiveRunDetail] = useState<QuantLabRunDetail | null>(null);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);
  const [tradeYearFilter, setTradeYearFilter] = useState("ALL");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Desktop one-click sync state
  const desktopBridge = useMemo(() => getDesktopQuantLab(), []);
  const [localDir, setLocalDir] = useState<string>("");
  const [desktopStatus, setDesktopStatus] = useState<DesktopQuantLabStatus | null>(null);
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

  const switchTab = (next: QuantLabTab, runId?: string) => {
    setTab(next);
    if (runId !== undefined) setActiveRunId(runId || null);
    onNavigateHash({ tab: next, ...(runId ? { run: runId } : {}) });
  };

  useEffect(() => {
    if (initialPlace?.tab && initialPlace.tab !== tab) setTab(initialPlace.tab);
    if (initialPlace?.run && initialPlace.run !== activeRunId) setActiveRunId(initialPlace.run);
  }, [initialPlace?.tab, initialPlace?.run]);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api<QuantLabOverviewResponse>(
        `/api/quant-lab/overview?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      setOverview(data);
      setAlpUrlInput(data.secrets.alpaca_base_url || "https://paper-api.alpaca.markets/v2");
      setCreditBudgetInput(String(data.datasets.credit_budget_usd || 125));
      setPyprojectInput(data.envSpec.pyproject_toml || "");
      setPipIndexInput(data.envSpec.pip_index_url || "");
      setNoProxyInput(data.envSpec.no_proxy_for_mirror);
      setDefaultDirInput(data.envSpec.default_local_dir || "~/quant-lab");
      setLocalDir((prev) => prev || data.envSpec.default_local_dir || "~/quant-lab");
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
    void loadOverview();
  }, [loadOverview]);

  const refreshDesktopStatus = useCallback(
    async (dirOverride?: string) => {
      if (!desktopBridge) return;
      try {
        const st = await desktopBridge.getStatus(dirOverride ?? (localDir || undefined));
        setDesktopStatus(st);
        if (st.localDir && !dirOverride) setLocalDir(st.localDir);
      } catch {}
    },
    [desktopBridge, localDir],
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

  return (
    <div className="ql-root">
      <div className="ql-header">
        <div className="ql-title-wrap">
          <div className="ql-title-icon">
            <Flask size={22} weight="duotone" />
          </div>
          <div>
            <h1 className="ql-title">Quant Lab · 回测工坊</h1>
            <p className="ql-subtitle">
              独立量化数据中心 · 远程加密密钥 / 环境配置 / Parquet 行情一键同步与回测可视化（与 A 股投委会及嘉信实盘完全隔离）
            </p>
          </div>
        </div>
        <div className="ql-header-actions">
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
          <button className="ql-btn" onClick={() => fileInputRef.current?.click()}>
            <UploadSimple size={15} />
            导入回测 JSON
          </button>
          <button
            className="ql-btn"
            disabled={loading}
            onClick={() => {
              setManifestFiles(null);
              void loadOverview();
              void refreshDesktopStatus();
            }}
          >
            <ArrowClockwise size={15} />
            刷新
          </button>
        </div>
      </div>

      <div className="ql-tabs" role="tablist">
        <button className={`ql-tab ${tab === "overview" ? "active" : ""}`} onClick={() => switchTab("overview")}>
          <ArrowsClockwise size={16} />
          总览与一键同步
        </button>
        <button className={`ql-tab ${tab === "datasets" ? "active" : ""}`} onClick={() => switchTab("datasets")}>
          <Database size={16} />
          数据集与新鲜度
        </button>
        <button className={`ql-tab ${tab === "backtests" ? "active" : ""}`} onClick={() => switchTab("backtests")}>
          <ChartLine size={16} />
          回测可视化 ({overview?.runs.length ?? 0})
        </button>
        <button className={`ql-tab ${tab === "config" ? "active" : ""}`} onClick={() => switchTab("config")}>
          <GearSix size={16} />
          密钥与环境配置
        </button>
      </div>

      {loading && !overview ? (
        <div className="ql-card ql-empty">正在加载 Quant Lab 数据中心…</div>
      ) : !overview ? (
        <div className="ql-card ql-empty">无法加载 Quant Lab 数据，请检查权限或重试。</div>
      ) : (
        <>
          {/* ==================== TAB 1: OVERVIEW & ONE-CLICK SYNC ==================== */}
          {tab === "overview" && (
            <>
              <div className="ql-sync-hero">
                <div className="ql-sync-top">
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                      <strong style={{ fontSize: 15 }}>一键同步本地回测环境与行情数据</strong>
                      {desktopBridge ? (
                        <span className="ql-pill ql-pill-green">
                          <CheckCircle size={12} weight="fill" /> NekoDeck 桌面直连已就绪
                        </span>
                      ) : (
                        <span className="ql-pill ql-pill-neutral">
                          <TerminalWindow size={12} /> 网页模式（使用 NekoDeck 客户端可一键直连）
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--ql-muted)" }}>
                      把远程加密存储的 API 密钥、Python 依赖（国内镜像免代理加速）和增量 Parquet 数据按 SHA-256 校验同步到本机；绝不远程遥控执行策略。
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {desktopBridge && (
                      <>
                        <button className="ql-btn" onClick={handlePickLocalDir} disabled={syncing}>
                          <FolderOpen size={15} />
                          选择目录
                        </button>
                        {desktopStatus?.dirExists && (
                          <button className="ql-btn" onClick={() => void desktopBridge.openDir(localDir || undefined)}>
                            打开目录
                          </button>
                        )}
                        <button
                          className="ql-btn ql-btn-primary"
                          disabled={syncing || (!syncSecrets && !syncEnv && !syncData)}
                          onClick={handleDesktopSync}
                        >
                          <ArrowsClockwise size={15} />
                          {syncing ? "正在同步…" : "一键同步环境与数据"}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {desktopBridge ? (
                  <>
                    <div className="ql-sync-meta">
                      <span className="ql-path-chip" title={desktopStatus?.localDir || localDir}>
                        目录: {desktopStatus?.localDir || localDir || defaultDirInput}
                      </span>
                      <span className={`ql-pill ${desktopStatus?.envPresent ? "ql-pill-green" : "ql-pill-amber"}`}>
                        .env {desktopStatus?.envPresent ? "已就绪" : "未同步"}
                      </span>
                      <span className={`ql-pill ${desktopStatus?.venvPresent ? "ql-pill-green" : "ql-pill-amber"}`}>
                        .venv {desktopStatus?.venvPresent ? "已就绪" : "未安装"}
                      </span>
                      <span className="ql-pill ql-pill-neutral">
                        本机数据: {desktopStatus?.localFiles ?? 0} / {overview.datasets.file_count} 文件 (
                        {fmtBytes(desktopStatus?.localBytes)} / {fmtBytes(overview.datasets.total_bytes)})
                      </span>
                    </div>

                    <div className="ql-sync-opts">
                      <label>
                        <input type="checkbox" checked={syncSecrets} onChange={(e) => setSyncSecrets(e.target.checked)} disabled={syncing} />
                        同步加密密钥 → 本地 <code>.env</code> (chmod 600)
                      </label>
                      <label>
                        <input type="checkbox" checked={syncEnv} onChange={(e) => setSyncEnv(e.target.checked)} disabled={syncing} />
                        同步 <code>pyproject.toml</code> 并安装 <code>.venv</code>
                      </label>
                      <label>
                        <input type="checkbox" checked={syncData} onChange={(e) => setSyncData(e.target.checked)} disabled={syncing} />
                        增量同步 Parquet 行情 ({fmtBytes(overview.datasets.total_bytes)}，仅拉取差异分片)
                      </label>
                    </div>

                    {syncProgress && (
                      <div className="ql-progress-wrap">
                        <div className="ql-progress-track">
                          <div
                            className="ql-progress-fill"
                            style={{
                              width: `${progressPct}%`,
                              background: syncProgress.phase === "error" ? "var(--ql-red)" : syncProgress.phase === "done" ? "var(--ql-green)" : "var(--ql-accent)",
                            }}
                          />
                        </div>
                        <div className="ql-progress-text">
                          <span>{syncProgress.message}</span>
                          <span>
                            {syncProgress.total
                              ? `${syncProgress.current ?? 0} / ${syncProgress.total}`
                              : `${progressPct}%`}
                          </span>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div style={{ marginTop: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, color: "var(--ql-muted)" }}>
                      <span>浏览器模式下可用 CLI 一键同步（先在「密钥与环境配置」生成一次性 Sync Token）：</span>
                      <button
                        className="ql-btn ql-btn-sm"
                        onClick={() => {
                          void navigator.clipboard.writeText(cliSyncCommand);
                          notify("已复制同步命令");
                        }}
                      >
                        <Copy size={13} /> 复制命令
                      </button>
                    </div>
                    <div className="ql-code-box">{cliSyncCommand}</div>
                  </div>
                )}
              </div>

              {/* 4 KPI cards */}
              <div className="ql-grid-4">
                <div className="ql-card">
                  <div className="ql-kpi-label">
                    <span>SPY 正股 1m (Alpaca SIP)</span>
                    {(() => {
                      const f = freshnessMeta(spy?.equity_1m.freshness || "missing", spy?.equity_1m.calendar_days_behind ?? null);
                      return <span className={f.cls}>{f.label}</span>;
                    })()}
                  </div>
                  <div className="ql-kpi-value">{spy?.equity_1m.last_date || "—"}</div>
                  <div className="ql-kpi-sub">
                    区间：{spy?.equity_1m.first_date || "—"} ~ {spy?.equity_1m.last_date || "—"}
                    <br />
                    {spy?.equity_1m.months ?? 0} 个月 · {fmtBytes(spy?.equity_1m.bytes)} · 费用 $0.00
                  </div>
                </div>

                <div className="ql-card">
                  <div className="ql-kpi-label">
                    <span>SPY 0DTE 期权 1m (OPRA)</span>
                    {(() => {
                      const f = freshnessMeta(spy?.options_0dte_1m.freshness || "missing", spy?.options_0dte_1m.calendar_days_behind ?? null);
                      return <span className={f.cls}>{f.label}</span>;
                    })()}
                  </div>
                  <div className="ql-kpi-value">{spy?.options_0dte_1m.last_date || "—"}</div>
                  <div className="ql-kpi-sub">
                    覆盖：{spy?.options_0dte_1m.first_date || "—"} ~ {spy?.options_0dte_1m.last_date || "—"}
                    <br />
                    {spy?.downloaded_option_days ?? 0} 交易日 · {fmtBytes(spy?.options_0dte_1m.bytes)}
                  </div>
                </div>

                <div className="ql-card">
                  <div className="ql-kpi-label">
                    <span>Databento 赠金消耗</span>
                    <span className="ql-pill ql-pill-accent">{spendPct.toFixed(1)}%</span>
                  </div>
                  <div className="ql-kpi-value">
                    {fmtUsd(spendUsd, 2)} <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ql-muted)" }}>/ {fmtUsd(budgetUsd, 0)}</span>
                  </div>
                  <div className="ql-progress-track" style={{ margin: "6px 0" }}>
                    <div className="ql-progress-fill" style={{ width: `${spendPct}%` }} />
                  </div>
                  <div className="ql-kpi-sub">剩余赠金约 {fmtUsd(Math.max(0, budgetUsd - spendUsd), 2)} · T+1 日增量约 $0.005/天</div>
                </div>

                <div className="ql-card">
                  <div className="ql-kpi-label">
                    <span>服务端 T+1 自动更新</span>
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
                  <div className="ql-kpi-value" style={{ fontSize: 16, marginTop: 10 }}>
                    {fmtUtcToLocal(overview.datasets.updater?.last_run_utc || overview.datasets.updated_at_utc)}
                  </div>
                  <div className="ql-kpi-sub">
                    {overview.datasets.updater?.message || `Manifest 文件 ${overview.datasets.file_count} 个 · ${fmtBytes(overview.datasets.total_bytes)}`}
                  </div>
                </div>
              </div>

              {/* Quick Curve Preview */}
              <div className="ql-card ql-chart-card">
                <div className="ql-card-title">
                  <span>策略权益曲线对比预览</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      className={`ql-btn ql-btn-sm ${chartMode === "equity" ? "ql-btn-primary" : ""}`}
                      onClick={() => setChartMode("equity")}
                    >
                      净值 ($)
                    </button>
                    <button
                      className={`ql-btn ql-btn-sm ${chartMode === "return" ? "ql-btn-primary" : ""}`}
                      onClick={() => setChartMode("return")}
                    >
                      收益率 (%)
                    </button>
                    <button className="ql-btn ql-btn-sm" onClick={() => switchTab("backtests")}>
                      进入完整排行榜 →
                    </button>
                  </div>
                </div>
                <EquityOverlayChart runs={selectedRuns} mode={chartMode} />
              </div>
            </>
          )}

          {/* ==================== TAB 2: DATASETS & FRESHNESS ==================== */}
          {tab === "datasets" && (
            <>
              <div className="ql-card" style={{ marginBottom: 16 }}>
                <div className="ql-card-title">
                  <span>远程行情数据集目录与新鲜度</span>
                  <span className="ql-pill ql-pill-neutral">
                    总计 {overview.datasets.file_count} 个 Parquet 文件 · {fmtBytes(overview.datasets.total_bytes)}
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
                        <th className="ql-num">压缩体积</th>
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
                              <td>{s.equity_1m.first_date || "—"}</td>
                              <td><strong>{s.equity_1m.last_date || "—"}</strong></td>
                              <td className="ql-num">{s.equity_1m.months} 个月</td>
                              <td className="ql-num">{fmtBytes(s.equity_1m.bytes)}</td>
                              <td><span className={eqF.cls}>{eqF.label}</span></td>
                            </tr>,
                            <tr key={`${s.symbol}-opt`}>
                              <td><strong>{s.symbol}</strong></td>
                              <td>Databento OPRA cbbo-1m (0DTE 期权)</td>
                              <td>{s.options_0dte_1m.first_date || "—"}</td>
                              <td><strong>{s.options_0dte_1m.last_date || "—"}</strong></td>
                              <td className="ql-num">{s.options_0dte_1m.months} 个月 / {s.downloaded_option_days} 日</td>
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
                  <span>Parquet 分片清单 (SHA-256 校验)</span>
                  <input
                    className="ql-input"
                    style={{ width: 240 }}
                    placeholder="过滤文件名（如 2026-12）…"
                    value={manifestFilter}
                    onChange={(e) => setManifestFilter(e.target.value)}
                  />
                </div>
                <div className="ql-table-wrap" style={{ maxHeight: 420, overflowY: "auto" }}>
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
                            <td style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 }}>{f.path}</td>
                            <td className="ql-num">{fmtBytes(f.bytes)}</td>
                            <td style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 11.5, color: "var(--ql-muted)" }}>
                              {f.sha256.slice(0, 14)}…
                            </td>
                            <td style={{ fontSize: 12, color: "var(--ql-muted)" }}>{fmtUtcToLocal(f.mtime_utc)}</td>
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
                  <span>多策略权益曲线叠加对比（已选 {selectedRuns.length} 条）</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      className={`ql-btn ql-btn-sm ${chartMode === "equity" ? "ql-btn-primary" : ""}`}
                      onClick={() => setChartMode("equity")}
                    >
                      净值 ($)
                    </button>
                    <button
                      className={`ql-btn ql-btn-sm ${chartMode === "return" ? "ql-btn-primary" : ""}`}
                      onClick={() => setChartMode("return")}
                    >
                      收益率 (%)
                    </button>
                  </div>
                </div>
                <EquityOverlayChart runs={selectedRuns} mode={chartMode} />
              </div>

              <div className="ql-card">
                <div className="ql-card-title">
                  <span>本地回测排行榜（点击任意行查看分年收益与逐笔明细）</span>
                  <span style={{ fontSize: 12, color: "var(--ql-muted)" }}>
                    注：本地结果均标注数据源，不覆盖原有 QuantConnect 冻结报告
                  </span>
                </div>
                <div className="ql-table-wrap">
                  <table className="ql-table">
                    <thead>
                      <tr>
                        <th style={{ width: 32 }}>对比</th>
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
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.runs.length === 0 ? (
                        <tr>
                          <td colSpan={12} className="ql-empty">
                            暂无回测记录。本地跑完 `engine.py` 后点右上角「导入回测 JSON」或用 `sync_client.py upload` 上传。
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
                                onNavigateHash({ tab: "backtests", run: r.id });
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
                              <td style={{ fontSize: 12, whiteSpace: "nowrap" }}>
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
                                  className="ql-btn ql-btn-sm"
                                  title={r.pinned ? "取消置顶" : "置顶"}
                                  onClick={() => void handleTogglePin(r)}
                                  style={{ marginRight: 4 }}
                                >
                                  <PushPin size={12} weight={r.pinned ? "fill" : "regular"} />
                                </button>
                                <button
                                  className="ql-btn ql-btn-sm ql-btn-danger"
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
                          <strong style={{ fontSize: 16 }}>{activeRunDetail.name}</strong>
                          <span style={{ marginLeft: 10, fontSize: 12, color: "var(--ql-muted)" }}>
                            数据源：{activeRunDetail.data_source} · 初始本金 {fmtUsd(activeRunDetail.summary.initial_cash, 0)} · 总手续费{" "}
                            {fmtUsd(activeRunDetail.summary.total_fees, 2)}
                          </span>
                        </div>
                        <button className="ql-btn ql-btn-sm" onClick={() => setActiveRunId(null)}>
                          收起详情
                        </button>
                      </div>

                      {activeRunDetail.parity_vs_qc && (
                        <div
                          style={{
                            padding: "10px 14px",
                            borderRadius: 9,
                            background: "var(--ql-green-soft)",
                            marginBottom: 14,
                            fontSize: 12.5,
                          }}
                        >
                          <strong>QuantConnect 核对基准：</strong>
                          {activeRunDetail.parity_vs_qc.qc_final_equity !== undefined && (
                            <> QC 期末净值 {fmtUsd(activeRunDetail.parity_vs_qc.qc_final_equity, 2)} · </>
                          )}
                          {activeRunDetail.parity_vs_qc.qc_max_dd_pct !== undefined && (
                            <> QC 最大回撤 {activeRunDetail.parity_vs_qc.qc_max_dd_pct}% · </>
                          )}
                          {activeRunDetail.parity_vs_qc.overlap_days !== undefined && (
                            <> 重合交易日 {activeRunDetail.parity_vs_qc.overlap_days} 天 · </>
                          )}
                          {activeRunDetail.parity_vs_qc.mean_abs_entry_diff !== undefined && (
                            <> 平均入场价差 ${activeRunDetail.parity_vs_qc.mean_abs_entry_diff} · </>
                          )}
                          {activeRunDetail.parity_vs_qc.note}
                        </div>
                      )}

                      <div className="ql-grid-2">
                        <div>
                          <h4 style={{ margin: "0 0 8px", fontSize: 13 }}>分年度表现</h4>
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
                                    <td><strong>{y.year}</strong></td>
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
                          <h4 style={{ margin: "0 0 8px", fontSize: 13 }}>退出与跳过原因统计</h4>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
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
                        <h4 style={{ margin: 0, fontSize: 13 }}>逐笔交易记录（共 {activeRunDetail.trades.length} 笔）</h4>
                        <select
                          className="ql-input"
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
                                  <td>{tr.date}</td>
                                  <td>
                                    <span className={`ql-pill ${tr.dir === "CALL" ? "ql-pill-green" : "ql-pill-red"}`}>
                                      {tr.dir}
                                    </span>
                                  </td>
                                  <td style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 }}>{tr.symbol}</td>
                                  <td className="ql-num">{tr.qty}</td>
                                  <td style={{ fontSize: 12 }}>
                                    {tr.entry_time} @ {tr.entry_price?.toFixed(2)}
                                  </td>
                                  <td style={{ fontSize: 12 }}>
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
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Key size={16} /> 远程加密 API 密钥库 (AES-256-GCM)
                    </span>
                    <span className="ql-pill ql-pill-green">
                      <ShieldCheck size={12} /> 加密源：{overview.secrets.encryption_source}
                    </span>
                  </div>
                  <p style={{ fontSize: 12, color: "var(--ql-muted)", marginTop: 0 }}>
                    密钥在服务端用实例主密钥加密落盘，前端仅显示尾号掩码；留空表示保持已保存密钥不变。
                  </p>
                  <div className="ql-form-grid">
                    <div className="ql-field">
                      <label>
                        Databento API Key{" "}
                        {overview.secrets.databento_configured && (
                          <span style={{ color: "var(--ql-green)" }}>（已配置 {overview.secrets.databento_hint}）</span>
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
                      <label>Databento 赠金预算 ($ USD)</label>
                      <input
                        type="number"
                        className="ql-input"
                        value={creditBudgetInput}
                        onChange={(e) => setCreditBudgetInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field">
                      <label>
                        Alpaca API Key{" "}
                        {overview.secrets.alpaca_configured && (
                          <span style={{ color: "var(--ql-green)" }}>（已配置 {overview.secrets.alpaca_key_hint}）</span>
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
                      <label>Alpaca API Secret</label>
                      <input
                        type="password"
                        className="ql-input"
                        placeholder={overview.secrets.alpaca_configured ? "留空保持现有 Secret" : "输入 Secret"}
                        value={alpSecInput}
                        onChange={(e) => setAlpSecInput(e.target.value)}
                      />
                    </div>
                    <div className="ql-field" style={{ gridColumn: "1 / -1" }}>
                      <label>Alpaca Endpoint URL</label>
                      <input className="ql-input" value={alpUrlInput} onChange={(e) => setAlpUrlInput(e.target.value)} />
                    </div>
                  </div>
                </div>

                <div className="ql-card">
                  <div className="ql-card-title">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <TerminalWindow size={16} /> CLI 专用 Sync Token（可选）
                    </span>
                    <span className={`ql-pill ${overview.secrets.sync_token_configured ? "ql-pill-green" : "ql-pill-neutral"}`}>
                      {overview.secrets.sync_token_configured ? "已启用" : "未生成"}
                    </span>
                  </div>
                  <p style={{ fontSize: 12, color: "var(--ql-muted)", marginTop: 0 }}>
                    在 NekoDeck 桌面端一键同步时无需 Token（复用当前登录态）。仅当你需要在纯终端或新机器用 `sync_client.py` 拉数据或上传回测 JSON 时才需要生成。
                  </p>
                  <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                    <button className="ql-btn" onClick={() => void handleRotateSyncToken(false)}>
                      {overview.secrets.sync_token_configured ? "轮换新 Token" : "生成 Sync Token"}
                    </button>
                    {overview.secrets.sync_token_configured && (
                      <button className="ql-btn ql-btn-danger" onClick={() => void handleRotateSyncToken(true)}>
                        撤销 Token
                      </button>
                    )}
                  </div>
                  {freshSyncToken && (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ fontSize: 12, color: "var(--ql-amber)", fontWeight: 600 }}>
                        请立即复制保存，刷新后将不再展示明文：
                      </div>
                      <div className="ql-code-box" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span>{freshSyncToken}</span>
                        <button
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
                  <div style={{ marginTop: 12, fontSize: 12, color: "var(--ql-muted)" }}>
                    <Clock size={12} style={{ verticalAlign: "-2px" }} /> 上次配置更新：{fmtUtcToLocal(overview.secrets.updated_at_utc)}
                  </div>
                </div>
              </div>

              <div className="ql-card">
                <div className="ql-card-title">
                  <span>Python 回测环境清单（同步时自动下发并安装 `.venv`）</span>
                  <button className="ql-btn ql-btn-primary" disabled={savingConfig} onClick={handleSaveConfig}>
                    {savingConfig ? "正在保存…" : "保存密钥与环境配置"}
                  </button>
                </div>
                <div className="ql-form-grid" style={{ marginBottom: 12 }}>
                  <div className="ql-field">
                    <label>本机默认同步目录</label>
                    <input className="ql-input" value={defaultDirInput} onChange={(e) => setDefaultDirInput(e.target.value)} />
                  </div>
                  <div className="ql-field">
                    <label>PyPI 镜像源（国内加速）</label>
                    <input className="ql-input" value={pipIndexInput} onChange={(e) => setPipIndexInput(e.target.value)} />
                  </div>
                </div>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, marginBottom: 10 }}>
                  <input type="checkbox" checked={noProxyInput} onChange={(e) => setNoProxyInput(e.target.checked)} />
                  安装依赖时自动清除系统代理变量（<code>NO_PROXY=*</code>，避免国内镜像被本机代理卡死）
                </label>
                <div className="ql-field">
                  <label>pyproject.toml</label>
                  <textarea className="ql-textarea" value={pyprojectInput} onChange={(e) => setPyprojectInput(e.target.value)} />
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
