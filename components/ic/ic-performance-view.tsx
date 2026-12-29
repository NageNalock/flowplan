"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  BookOpenText,
  CalendarBlank,
  ChartLineUp,
  TrendUp,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import type {
  PulsePerformanceBenchmarkKey,
  PulsePortfolioPerformanceResponse,
} from "@/lib/pulse-shared";

type ChartMode = "return" | "equity";
type RangeDays = 0 | 7 | 30 | 90;
type SymbolFilter = "strategy" | "all" | "legacy";

const BENCH_COLORS: Record<PulsePerformanceBenchmarkKey, string> = {
  hs300: "#64748b",
  sh: "#0284c7",
  cyb: "#d97706",
  kc50: "#7c3aed",
  zz1000: "#0d9488",
};

function fmtMoney(v: number): string {
  if (!Number.isFinite(v)) return "¥0.00";
  const sign = v < 0 ? "-" : "";
  return `${sign}¥${Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtCompactMoney(v: number): string {
  if (!Number.isFinite(v)) return "¥0";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 10000) return `${sign}¥${(abs / 10000).toFixed(2)}万`;
  return `${sign}¥${abs.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
}

function fmtSignedMoney(v: number): string {
  if (!Number.isFinite(v)) return "¥0.00";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}¥${Math.abs(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number): string {
  if (!Number.isFinite(v)) return "0.00%";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function shortDate(d: string): string {
  return d && d.length >= 10 ? d.slice(5) : d;
}

function toneSign(v: number): string {
  if (v > 0.005) return "ic-up";
  if (v < -0.005) return "ic-down";
  return "";
}

export function IcPerformanceView({
  workspaceId,
  trackId,
  refreshNonce,
  onInspectSymbol,
  onOpenReview,
  notifyError,
}: {
  workspaceId: string;
  trackId: string;
  refreshNonce?: number;
  onInspectSymbol?: (symbol: string) => void;
  onOpenReview?: (reviewId: string) => void;
  notifyError: (e: unknown) => void;
}) {
  const t = useT();
  const [rangeDays, setRangeDays] = useState<RangeDays>(0);
  const [chartMode, setChartMode] = useState<ChartMode>("return");
  const [enabledBenchmarks, setEnabledBenchmarks] = useState<PulsePerformanceBenchmarkKey[]>(["hs300", "cyb", "kc50"]);
  const [symbolFilter, setSymbolFilter] = useState<SymbolFilter>("strategy");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [data, setData] = useState<PulsePortfolioPerformanceResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ workspaceId, trackId });
      if (rangeDays > 0) qs.set("days", String(rangeDays));
      const res = await api<PulsePortfolioPerformanceResponse>(`/api/pulse/portfolio/performance?${qs.toString()}`);
      setData(res);
      setHoverIdx(null);
    } catch (err) {
      notifyError(err);
    } finally {
      setLoading(false);
    }
  }, [workspaceId, trackId, rangeDays, notifyError]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!refreshNonce) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshNonce]);

  const points = data?.points || [];
  const benchmarks = data?.benchmarks || [];
  const hasLegacy = useMemo(() => (data?.symbols || []).some((s) => s.isLegacy), [data?.symbols]);
  const hasStrategy = useMemo(() => (data?.symbols || []).some((s) => !s.isLegacy), [data?.symbols]);

  const effectiveSymbolFilter: SymbolFilter =
    symbolFilter === "strategy" && !hasStrategy
      ? "all"
      : symbolFilter === "legacy" && !hasLegacy
        ? "all"
        : symbolFilter;

  const filteredSymbols = useMemo(() => {
    const list = data?.symbols || [];
    if (effectiveSymbolFilter === "strategy") return list.filter((s) => !s.isLegacy);
    if (effectiveSymbolFilter === "legacy") return list.filter((s) => s.isLegacy);
    return list;
  }, [data?.symbols, effectiveSymbolFilter]);

  const activeBenchmarks = useMemo(
    () => benchmarks.filter((b) => enabledBenchmarks.includes(b.key)),
    [benchmarks, enabledBenchmarks],
  );

  const toggleBenchmark = (key: PulsePerformanceBenchmarkKey) => {
    setEnabledBenchmarks((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const primaryBench = useMemo(() => {
    if (!benchmarks.length) return null;
    return benchmarks.find((b) => b.key === "hs300") || benchmarks[0];
  }, [benchmarks]);

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length
      ? hoverIdx
      : Math.max(0, points.length - 1);
  const activePoint = points[activeIdx] || null;

  const totalClosedStrat = (data?.strategyClosedWins || 0) + (data?.strategyClosedLosses || 0);
  const stratWinRate =
    totalClosedStrat > 0 ? Math.round(((data?.strategyClosedWins || 0) / totalClosedStrat) * 100) : null;

  // Compute SVG chart geometry
  const chartGeom = useMemo(() => {
    if (points.length < 2) return null;
    const W = 820;
    const H = 264;
    const PL = 64;
    const PR = 18;
    const PT = 16;
    const MAIN_H = 172;
    const MAIN_BOTTOM = PT + MAIN_H;
    const POS_TOP = MAIN_BOTTOM + 16;
    const POS_H = 34;
    const POS_BOTTOM = POS_TOP + POS_H;
    const cw = W - PL - PR;

    const xOf = (i: number) => PL + (i / (points.length - 1)) * cw;

    const vals: number[] = [];
    if (chartMode === "return") {
      vals.push(0);
      for (const p of points) {
        vals.push(p.cumReturnPct);
        for (const b of activeBenchmarks) {
          const bp = p.benchmarks[b.key];
          if (bp) vals.push(bp.cumPct);
        }
      }
    } else {
      for (const p of points) vals.push(p.totalEquity);
    }

    let rawMin = Math.min(...vals);
    let rawMax = Math.max(...vals);
    if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
      rawMin = 0;
      rawMax = 1;
    }
    const span = Math.max(chartMode === "return" ? 1.2 : Math.max(100, rawMax * 0.01), rawMax - rawMin);
    const pad = span * 0.14;
    const yMin = rawMin - pad;
    const yMax = rawMax + pad;
    const yOf = (v: number) => PT + ((yMax - v) / (yMax - yMin)) * MAIN_H;

    const tickCount = 4;
    const yTicks: number[] = [];
    for (let i = 0; i <= tickCount; i += 1) {
      yTicks.push(yMax - (i / tickCount) * (yMax - yMin));
    }

    const lastIsLive = points[points.length - 1].isLive;
    const solidCount = lastIsLive ? points.length - 1 : points.length;
    const mainVal = (p: (typeof points)[number]) => (chartMode === "return" ? p.cumReturnPct : p.totalEquity);

    const solidPath =
      solidCount >= 2
        ? points
            .slice(0, solidCount)
            .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(mainVal(p)).toFixed(1)}`)
            .join(" ")
        : "";
    const liveTailPath =
      lastIsLive && points.length >= 2
        ? `M${xOf(points.length - 2).toFixed(1)},${yOf(mainVal(points[points.length - 2])).toFixed(1)} L${xOf(points.length - 1).toFixed(1)},${yOf(mainVal(points[points.length - 1])).toFixed(1)}`
        : "";
    const fullPath = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(mainVal(p)).toFixed(1)}`)
      .join(" ");
    const baseLineY = chartMode === "return" ? Math.min(MAIN_BOTTOM, Math.max(PT, yOf(0))) : MAIN_BOTTOM;
    const areaPath = `${fullPath} L${xOf(points.length - 1).toFixed(1)},${baseLineY.toFixed(1)} L${xOf(0).toFixed(1)},${baseLineY.toFixed(1)} Z`;

    const benchPaths =
      chartMode === "return"
        ? activeBenchmarks
            .map((b) => {
              let seg = "";
              points.forEach((p, i) => {
                const bp = p.benchmarks[b.key];
                if (!bp) return;
                seg += `${seg === "" ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(bp.cumPct).toFixed(1)} `;
              });
              return { key: b.key, name: b.name, color: BENCH_COLORS[b.key], d: seg.trim() };
            })
            .filter((b) => b.d.length > 0)
        : [];

    const maxLabels = 8;
    const labelStride = Math.max(1, Math.ceil(points.length / maxLabels));

    return {
      W,
      H,
      PL,
      PR,
      PT,
      MAIN_BOTTOM,
      POS_TOP,
      POS_H,
      POS_BOTTOM,
      cw,
      yMin,
      yMax,
      xOf,
      yOf,
      yTicks,
      solidPath,
      liveTailPath,
      areaPath,
      benchPaths,
      labelStride,
      mainVal,
    };
  }, [points, chartMode, activeBenchmarks]);

  return (
    <div className="ic-perf-wrap">
      {/* Top KPI Summary Row */}
      <div className="ic-perf-kpi-grid">
        <div className="ic-kpi-card">
          <span className="ic-kpi-label">
            {t("Zeitraum-Rendite", "Period Return")}
            {activePoint?.isLive && <span className="ic-perf-live-dot">{t("Echtzeit", "Realtime")}</span>}
          </span>
          <span className={`ic-kpi-val ${toneSign(data?.totalReturnPct || 0)}`}>
            {data ? fmtPct(data.totalReturnPct) : "—"}
          </span>
          <span className="ic-kpi-sub">
            {data
              ? `${fmtSignedMoney(data.totalPnl)} · ${fmtCompactMoney(data.startEquity)} → ${fmtCompactMoney(data.latestEquity)}`
              : t("Wird geladen…", "Loading…")}
          </span>
        </div>

        <div className="ic-kpi-card">
          <span className="ic-kpi-label">
            {primaryBench
              ? t("Alpha vs. {0}", "Excess vs {0}").replace("{0}", primaryBench.name)
              : t("Benchmark-Vergleich", "Benchmark Alpha")}
          </span>
          <span className={`ic-kpi-val ${toneSign(primaryBench?.excessReturnPct || 0)}`}>
            {primaryBench ? fmtPct(primaryBench.excessReturnPct) : "—"}
          </span>
          <span className="ic-kpi-sub">
            {primaryBench
              ? `${primaryBench.name} ${fmtPct(primaryBench.cumReturnPct)} (${shortDate(primaryBench.latestDate)})`
              : t("Keine Benchmark-Daten", "No benchmark data yet")}
          </span>
        </div>

        <div className="ic-kpi-card">
          <span className="ic-kpi-label">{t("Max. Drawdown / Ø-Quote", "Max Drawdown / Avg Exposure")}</span>
          <span className={`ic-kpi-val ${data && data.maxDrawdownPct < 0 ? "ic-down" : ""}`}>
            {data ? fmtPct(data.maxDrawdownPct) : "—"}
          </span>
          <span className="ic-kpi-sub">
            {data
              ? `${t("Handelstage", "Trading Days")} ${data.winDays}W/${data.lossDays}L · ${t("Ø Quote", "Avg Exp")} ${data.avgPositionPct.toFixed(1)}%`
              : "—"}
          </span>
        </div>

        <div className="ic-kpi-card">
          <span className="ic-kpi-label">
            {hasLegacy
              ? t("Strategie-GuV (ohne Altbestand)", "Strategy P&L (ex-Legacy)")
              : t("Gesamt-GuV & Gebühren", "Total P&L & Fees")}
          </span>
          <span className={`ic-kpi-val ${toneSign(data?.strategyTotalPnl || 0)}`}>
            {data ? fmtSignedMoney(data.strategyTotalPnl) : "—"}
          </span>
          <span className="ic-kpi-sub">
            {data
              ? totalClosedStrat > 0
                ? `${t("Abgeschl.", "Settled")} ${data.strategyClosedWins}W/${data.strategyClosedLosses}L (${stratWinRate}%) · ${t("Geb.", "Fees")} ${fmtMoney(data.totalFees)}`
                : `${t("Gebühren", "Fees")} ${fmtMoney(data.totalFees)} · ${data.totalTrades} ${t("Trades", "trades")}`
              : "—"}
          </span>
        </div>
      </div>

      {/* Main Equity & Return Curve Card */}
      <section className="ic-panel ic-perf-chart-panel">
        <div className="ic-perf-chart-head">
          <div className="ic-perf-head-left">
            <h2 className="ic-perf-title">
              <TrendUp size={16} />
              <span>{t("Rendite- & Equity-Kurve", "Return & Equity Curve")}</span>
            </h2>
            <div className="ic-perf-seg" role="group" aria-label={t("Anzeigemodus", "Chart mode")}>
              <button
                type="button"
                className={chartMode === "return" ? "is-active" : ""}
                onClick={() => setChartMode("return")}
              >
                {t("Rendite %", "Return %")}
              </button>
              <button
                type="button"
                className={chartMode === "equity" ? "is-active" : ""}
                onClick={() => setChartMode("equity")}
              >
                {t("Vermögen ¥", "Equity ¥")}
              </button>
            </div>
          </div>

          <div className="ic-perf-head-right">
            <div className="ic-perf-seg" role="group" aria-label={t("Zeitraum", "Date range")}>
              {(
                [
                  [7, t("7T", "7D")],
                  [30, t("30T", "30D")],
                  [90, t("90T", "90D")],
                  [0, t("Alle", "All")],
                ] as [RangeDays, string][]
              ).map(([d, label]) => (
                <button
                  key={d}
                  type="button"
                  className={rangeDays === d ? "is-active" : ""}
                  onClick={() => setRangeDays(d)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Benchmark Toggles (Return % mode) */}
        {chartMode === "return" && benchmarks.length > 0 && (
          <div className="ic-perf-bench-bar">
            <span className="ic-perf-bench-chip is-portfolio">
              <span className="ic-perf-swatch" style={{ background: "var(--accent, var(--blue, #3b3fd8))" }} />
              <span>{t("Echtgeld-Depot", "Real Portfolio")}</span>
              {activePoint && <strong>{fmtPct(activePoint.cumReturnPct)}</strong>}
            </span>
            {benchmarks.map((b) => {
              const on = enabledBenchmarks.includes(b.key);
              const ptVal = activePoint?.benchmarks[b.key]?.cumPct;
              return (
                <button
                  key={b.key}
                  type="button"
                  className={`ic-perf-bench-chip ${on ? "is-on" : ""}`}
                  onClick={() => toggleBenchmark(b.key)}
                  title={t("Benchmark ein-/ausblenden", "Toggle benchmark curve")}
                >
                  <span className="ic-perf-swatch is-dashed" style={{ borderColor: BENCH_COLORS[b.key] }} />
                  <span>{b.name}</span>
                  <strong>{ptVal !== undefined ? fmtPct(ptVal) : fmtPct(b.cumReturnPct)}</strong>
                </button>
              );
            })}
          </div>
        )}

        {/* Active Point Readout */}
        {activePoint && (
          <div className="ic-perf-readout">
            <span className="ic-perf-readout-date">
              <CalendarBlank size={13} />
              <span>{activePoint.date}</span>
              {activePoint.isLive && <span className="ic-perf-live-tag">{t("Echtzeit", "Realtime")}</span>}
            </span>
            <span>
              {t("Vermögen", "Equity")}: <strong>{fmtMoney(activePoint.totalEquity)}</strong>
            </span>
            <span>
              {t("Kumuliert", "Cumulative")}:{" "}
              <strong className={toneSign(activePoint.cumReturnPct)}>
                {fmtPct(activePoint.cumReturnPct)} ({fmtSignedMoney(activePoint.cumPnl)})
              </strong>
            </span>
            {activeIdx > 0 && (
              <span>
                {t("Tagesänderung", "Day change")}:{" "}
                <strong className={toneSign(activePoint.dayPnl)}>
                  {fmtPct(activePoint.dayReturnPct)} ({fmtSignedMoney(activePoint.dayPnl)})
                </strong>
              </span>
            )}
            <span>
              {t("Quote", "Exposure")}: <strong>{activePoint.positionPct.toFixed(1)}%</strong>
            </span>
            {activePoint.drawdownPct < 0 && (
              <span>
                {t("Drawdown", "Drawdown")}: <strong className="ic-down">{fmtPct(activePoint.drawdownPct)}</strong>
              </span>
            )}
            {activePoint.reviewId && onOpenReview && (
              <button
                type="button"
                className="ic-perf-review-link"
                onClick={() => onOpenReview(activePoint.reviewId!)}
              >
                <BookOpenText size={13} />
                <span>{t("Tagesrückblick", "Daily Review")}</span>
                <ArrowRight size={12} />
              </button>
            )}
          </div>
        )}

        {/* Chart Area */}
        {loading && !data ? (
          <div className="ic-empty">{t("Lade Renditekurve…", "Loading performance curve…")}</div>
        ) : points.length === 0 ? (
          <div className="ic-empty">
            {t(
              "Noch keine Vermögens-Snapshots vorhanden. Importiere deine Startpositionen oder warte auf den ersten Tagesrückblick.",
              "No equity snapshots yet. Import your initial portfolio or wait for the first daily closing review.",
            )}
          </div>
        ) : points.length === 1 ? (
          <div className="ic-perf-single">
            <ChartLineUp size={18} />
            <span>
              {t(
                "Erster Vermögensknoten erfasst: {0} · {1} (Quote {2}%). Ab 2 Handelstagen wird die Kurve automatisch gezeichnet.",
                "First equity node captured: {0} · {1} (exposure {2}%). Curve renders automatically once 2+ trading days are recorded.",
              )
                .replace("{0}", points[0].date)
                .replace("{1}", fmtMoney(points[0].totalEquity))
                .replace("{2}", points[0].positionPct.toFixed(1))}
            </span>
          </div>
        ) : chartGeom ? (
          <div className="ic-perf-svg-wrap">
            <div className="ic-perf-svg-stage">
              <svg
                viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`}
                className="ic-perf-svg"
                role="img"
                aria-label={t("A-Share Renditekurve", "A-share return curve")}
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (!rect.width) return;
                  const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                  const ratio = Math.max(0, Math.min(1, (svgX - chartGeom.PL) / Math.max(1, chartGeom.cw)));
                  const nearest = Math.round(ratio * (points.length - 1));
                  if (nearest !== hoverIdx) setHoverIdx(nearest);
                }}
                onMouseLeave={() => setHoverIdx(null)}
              >
                <defs>
                  <linearGradient id="icPerfAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent, var(--blue, #3b3fd8))" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="var(--accent, var(--blue, #3b3fd8))" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Y gridlines */}
                {chartGeom.yTicks.map((tick, idx) => {
                  const y = chartGeom.yOf(tick);
                  return (
                    <g key={idx}>
                      <line
                        x1={chartGeom.PL}
                        y1={y}
                        x2={chartGeom.W - chartGeom.PR}
                        y2={y}
                        className="ic-perf-grid"
                      />
                      <text x={chartGeom.PL - 8} y={y + 4} textAnchor="end" className="ic-perf-axis">
                        {chartMode === "return" ? `${tick >= 0 ? "+" : ""}${tick.toFixed(1)}%` : fmtCompactMoney(tick)}
                      </text>
                    </g>
                  );
                })}

                {/* 0% reference baseline in Return % mode */}
                {chartMode === "return" && chartGeom.yMin < 0 && chartGeom.yMax > 0 && (
                  <line
                    x1={chartGeom.PL}
                    y1={chartGeom.yOf(0)}
                    x2={chartGeom.W - chartGeom.PR}
                    y2={chartGeom.yOf(0)}
                    className="ic-perf-zero"
                  />
                )}

                {/* Benchmark dashed curves */}
                {chartGeom.benchPaths.map((b) => (
                  <path
                    key={b.key}
                    d={b.d}
                    fill="none"
                    stroke={b.color}
                    strokeWidth={1.6}
                    strokeDasharray="4 3"
                    opacity={0.85}
                  />
                ))}

                {/* Portfolio area + main polyline */}
                <path d={chartGeom.areaPath} fill="url(#icPerfAreaGrad)" />
                {chartGeom.solidPath && (
                  <path
                    d={chartGeom.solidPath}
                    fill="none"
                    stroke="var(--accent, var(--blue, #3b3fd8))"
                    strokeWidth={2.4}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {chartGeom.liveTailPath && (
                  <path
                    d={chartGeom.liveTailPath}
                    fill="none"
                    stroke="var(--accent, var(--blue, #3b3fd8))"
                    strokeWidth={2.2}
                    strokeDasharray="5 3"
                    strokeLinecap="round"
                  />
                )}

                {/* Integrated Position Exposure Mini-Band */}
                <line
                  x1={chartGeom.PL}
                  y1={chartGeom.POS_TOP}
                  x2={chartGeom.W - chartGeom.PR}
                  y2={chartGeom.POS_TOP}
                  className="ic-perf-grid"
                />
                <line
                  x1={chartGeom.PL}
                  y1={chartGeom.POS_BOTTOM}
                  x2={chartGeom.W - chartGeom.PR}
                  y2={chartGeom.POS_BOTTOM}
                  className="ic-perf-grid"
                />
                <text x={chartGeom.PL - 8} y={chartGeom.POS_TOP + chartGeom.POS_H / 2 + 4} textAnchor="end" className="ic-perf-axis">
                  {t("Quote", "Exp%")}
                </text>

                {points.map((p, i) => {
                  const cx = chartGeom.xOf(i);
                  const bw = Math.min(26, Math.max(4, (chartGeom.cw / points.length) * 0.45));
                  const bh = Math.max(2, (Math.min(100, Math.max(0, p.positionPct)) / 100) * (chartGeom.POS_H - 4));
                  const isAct = i === activeIdx;
                  return (
                    <rect
                      key={`pos-${p.date}`}
                      x={cx - bw / 2}
                      y={chartGeom.POS_BOTTOM - bh}
                      width={bw}
                      height={bh}
                      rx={2}
                      fill="var(--accent, var(--blue, #3b3fd8))"
                      opacity={isAct ? 0.55 : 0.22}
                    />
                  );
                })}

                {/* Hover vertical crosshair */}
                <line
                  x1={chartGeom.xOf(activeIdx)}
                  y1={chartGeom.PT}
                  x2={chartGeom.xOf(activeIdx)}
                  y2={chartGeom.POS_BOTTOM}
                  className="ic-perf-crosshair"
                />

                {/* Nodes + X-axis labels */}
                {points.map((p, i) => {
                  const cx = chartGeom.xOf(i);
                  const cy = chartGeom.yOf(chartGeom.mainVal(p));
                  const isAct = i === activeIdx;
                  const showLabel = i === 0 || i === points.length - 1 || i % chartGeom.labelStride === 0;
                  return (
                    <g key={p.date}>
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isAct ? 4.5 : points.length <= 25 ? 3 : 0}
                        fill={isAct ? "var(--accent, var(--blue, #3b3fd8))" : "var(--surface)"}
                        stroke="var(--accent, var(--blue, #3b3fd8))"
                        strokeWidth={2}
                      />
                      {showLabel && (
                        <text
                          x={cx}
                          y={chartGeom.H - 6}
                          textAnchor="middle"
                          className={`ic-perf-axis ${isAct ? "is-active" : ""}`}
                        >
                          {shortDate(p.date)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* Floating hover tooltip pinned beside crosshair */}
              {hoverIdx !== null && activePoint && (
                <div
                  className={`ic-perf-tooltip ${activeIdx > points.length / 2 ? "is-left" : ""}`}
                  style={{ left: `${(chartGeom.xOf(activeIdx) / chartGeom.W) * 100}%` }}
                >
                  <div className="ic-perf-tooltip-head">
                    <span>{activePoint.date}</span>
                    {activePoint.isLive && <span className="ic-perf-live-tag">{t("Echtzeit", "Realtime")}</span>}
                  </div>
                  <div className="ic-perf-tooltip-row">
                    <span>{t("Vermögen", "Equity")}</span>
                    <strong>{fmtMoney(activePoint.totalEquity)}</strong>
                  </div>
                  {activeIdx > 0 && (
                    <div className="ic-perf-tooltip-row">
                      <span>{t("Tagesänderung", "Day change")}</span>
                      <strong className={toneSign(activePoint.dayPnl)}>
                        {fmtSignedMoney(activePoint.dayPnl)} ({fmtPct(activePoint.dayReturnPct)})
                      </strong>
                    </div>
                  )}
                  <div className="ic-perf-tooltip-row">
                    <span>{t("Kumuliert", "Cumulative")}</span>
                    <strong className={toneSign(activePoint.cumReturnPct)}>
                      {fmtPct(activePoint.cumReturnPct)} ({fmtSignedMoney(activePoint.cumPnl)})
                    </strong>
                  </div>
                  <div className="ic-perf-tooltip-row">
                    <span>{t("Quote", "Exposure")}</span>
                    <strong>
                      {activePoint.positionPct.toFixed(1)}%
                      {activePoint.tradesCount > 0 ? ` · ${activePoint.tradesCount}${t("Tr.", "tr")}` : ""}
                    </strong>
                  </div>
                  {chartMode === "return" &&
                    activeBenchmarks.map((b) => {
                      const bp = activePoint.benchmarks[b.key];
                      if (!bp) return null;
                      return (
                        <div key={b.key} className="ic-perf-tooltip-row is-bench">
                          <span>{b.name}</span>
                          <span>{fmtPct(bp.cumPct)}</span>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {/* Extra stats footer */}
        {data && points.length >= 2 && (
          <div className="ic-perf-stats-strip">
            {data.bestDay && (
              <span>
                {t("Bester Tag", "Best Day")}:{" "}
                <strong className="ic-up">
                  {shortDate(data.bestDay.date)} {fmtPct(data.bestDay.pct)} ({fmtSignedMoney(data.bestDay.pnl)})
                </strong>
              </span>
            )}
            {data.worstDay && (
              <span>
                {t("Schlechtester Tag", "Worst Day")}:{" "}
                <strong className="ic-down">
                  {shortDate(data.worstDay.date)} {fmtPct(data.worstDay.pct)} ({fmtSignedMoney(data.worstDay.pnl)})
                </strong>
              </span>
            )}
            {data.maxDrawdownStart && data.maxDrawdownEnd && data.maxDrawdownPct < 0 && (
              <span>
                {t("Drawdown-Phase", "Drawdown Span")}:{" "}
                <strong>
                  {shortDate(data.maxDrawdownStart)} → {shortDate(data.maxDrawdownEnd)}
                </strong>
              </span>
            )}
            {Math.abs(data.netExternalFlow) >= 0.01 && (
              <span>
                {t("Netto-Ein-/Auszahlung", "Net Cash Flow")}: <strong>{fmtSignedMoney(data.netExternalFlow)}</strong>
              </span>
            )}
            {hasLegacy && (
              <span className="ic-muted">
                {t("Hinweis: Realisierte Altbestand-GuV", "Note: Cleared legacy P&L")}:{" "}
                <strong className={toneSign(data.legacyRealizedPnl)}>{fmtSignedMoney(data.legacyRealizedPnl)}</strong>
              </span>
            )}
          </div>
        )}
      </section>

      {/* Bottom 2-Column Breakdown: Symbol P&L Attribution + Daily Equity Table */}
      <div className="ic-perf-grid-2">
        {/* Symbol Attribution */}
        <section className="ic-panel">
          <div className="ic-panel-head">
            <h2>{t("GuV nach Wertpapier", "P&L by Instrument")}</h2>
            <div className="ic-perf-seg">
              {hasStrategy && (
                <button
                  type="button"
                  className={effectiveSymbolFilter === "strategy" ? "is-active" : ""}
                  onClick={() => setSymbolFilter("strategy")}
                >
                  {t("Strategie", "Strategy")}
                </button>
              )}
              <button
                type="button"
                className={effectiveSymbolFilter === "all" ? "is-active" : ""}
                onClick={() => setSymbolFilter("all")}
              >
                {t("Alle", "All")}
              </button>
              {hasLegacy && (
                <button
                  type="button"
                  className={effectiveSymbolFilter === "legacy" ? "is-active" : ""}
                  onClick={() => setSymbolFilter("legacy")}
                >
                  {t("Altbestand", "Legacy")}
                </button>
              )}
            </div>
          </div>

          {filteredSymbols.length === 0 ? (
            <div className="ic-empty">{t("Keine Positionen oder Trades.", "No positions or trades yet.")}</div>
          ) : (
            <div className="ic-table-wrap">
              <table className="ic-table ic-perf-table">
                <thead>
                  <tr>
                    <th>{t("Instrument", "Instrument")}</th>
                    <th>{t("Status", "Status")}</th>
                    <th className="num">{t("Gesamt-GuV", "Total P&L")}</th>
                    <th className="num">{t("Real. / Offen", "Real. / Open")}</th>
                    <th className="num">{t("Trades / Geb.", "Trades / Fee")}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSymbols.map((s) => (
                    <tr key={s.symbol}>
                      <td>
                        <button
                          type="button"
                          className="ic-sym-link"
                          onClick={() => onInspectSymbol?.(s.symbol)}
                        >
                          <strong>{s.name}</strong>
                          <span className="ic-muted">{s.symbol}</span>
                        </button>
                      </td>
                      <td>
                        <span
                          className={`ic-perf-status-pill ${s.isOpen ? "is-open" : s.isLegacy ? "is-legacy" : "is-closed"}`}
                        >
                          {s.isOpen
                            ? t("Bestand", "Holding")
                            : s.isLegacy
                              ? t("Altbestand", "Legacy")
                              : t("Verkauft", "Exited")}
                        </span>
                      </td>
                      <td className="num">
                        <div className={`ic-perf-num-main ${toneSign(s.totalPnl)}`}>{fmtSignedMoney(s.totalPnl)}</div>
                        {s.returnPct !== null && (
                          <div className={`ic-perf-num-sub ${toneSign(s.returnPct)}`}>{fmtPct(s.returnPct)}</div>
                        )}
                      </td>
                      <td className="num">
                        <div className={toneSign(s.realizedPnl)}>{fmtSignedMoney(s.realizedPnl)}</div>
                        {s.isOpen && (
                          <div className={`ic-perf-num-sub ${toneSign(s.unrealizedPnl)}`}>
                            {t("Offen", "Unr")} {fmtSignedMoney(s.unrealizedPnl)}
                          </div>
                        )}
                      </td>
                      <td className="num">
                        <div>
                          {s.buyCount}B/{s.sellCount}S
                        </div>
                        <div className="ic-perf-num-sub ic-muted">{fmtMoney(s.totalFees)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Daily Equity Ledger */}
        <section className="ic-panel">
          <div className="ic-panel-head">
            <h2>{t("Tages-Vermögensverlauf", "Daily Equity Ledger")}</h2>
            <span className="ic-muted">
              {points.length} {t("Tage", "days")}
            </span>
          </div>

          {points.length === 0 ? (
            <div className="ic-empty">{t("Keine Tagesdaten vorhanden.", "No daily records yet.")}</div>
          ) : (
            <div className="ic-table-wrap">
              <table className="ic-table ic-perf-table">
                <thead>
                  <tr>
                    <th>{t("Datum", "Date")}</th>
                    <th className="num">{t("Vermögen", "Equity")}</th>
                    <th className="num">{t("Tages-GuV", "Day P&L")}</th>
                    <th className="num">{t("Kumuliert", "Cum.")}</th>
                    <th className="num">{t("Quote", "Exp.")}</th>
                    <th>{t("Tagesrückblick", "Daily Review")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...points].reverse().map((p) => {
                    const origIdx = points.findIndex((x) => x.date === p.date);
                    return (
                      <tr
                        key={p.date}
                        className={origIdx === activeIdx ? "is-selected" : ""}
                        onMouseEnter={() => setHoverIdx(origIdx)}
                      >
                        <td className="ic-perf-date-cell">
                          <span>{p.date}</span>
                          {p.isLive && <span className="ic-perf-live-tag">{t("Echtzeit", "Realtime")}</span>}
                        </td>
                        <td className="num">{fmtMoney(p.totalEquity)}</td>
                        <td className="num">
                          {origIdx === 0 ? (
                            <span className="ic-muted">—</span>
                          ) : (
                            <>
                              <div className={toneSign(p.dayPnl)}>{fmtSignedMoney(p.dayPnl)}</div>
                              <div className={`ic-perf-num-sub ${toneSign(p.dayReturnPct)}`}>{fmtPct(p.dayReturnPct)}</div>
                            </>
                          )}
                        </td>
                        <td className={`num ${toneSign(p.cumReturnPct)}`}>{fmtPct(p.cumReturnPct)}</td>
                        <td className="num">
                          <div>{p.positionPct.toFixed(1)}%</div>
                          {p.tradesCount > 0 && (
                            <div className="ic-perf-num-sub ic-muted">
                              {p.tradesCount} {t("Tr.", "tr")}
                            </div>
                          )}
                        </td>
                        <td>
                          {p.reviewId && onOpenReview ? (
                            <button
                              type="button"
                              className="ic-perf-row-review"
                              onClick={() => onOpenReview(p.reviewId!)}
                              title={p.reviewTitle || p.date}
                            >
                              <span>{p.reviewTitle || t("Ansehen", "View details")}</span>
                            </button>
                          ) : (
                            <span className="ic-muted">
                              {p.isLive ? t("Echtzeit-Stand", "Live snapshot") : "—"}
                            </span>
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
      </div>
    </div>
  );
}
