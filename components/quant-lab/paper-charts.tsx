"use client";

import { useMemo, useState } from "react";
import type {
  PaperCurvesBatchResponse,
  PaperEquityPoint,
  PaperSparkPoint,
} from "@/lib/quant-lab-shared";

export const PAPER_CHART_COLORS = ["#3b3fd8", "#2f7d4f", "#d97706", "#9333ea", "#0891b2", "#dc2626"];

export function fmtPaperUsd(v: number | null | undefined, signed = false, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const prefix = v < 0 ? "−$" : signed && v > 0 ? "+$" : "$";
  return `${prefix}${Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function fmtPaperUsdCompact(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const prefix = v < 0 ? "−$" : "$";
  return `${prefix}${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

export function fmtPaperPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const prefix = v > 0 ? "+" : v < 0 ? "−" : "";
  return `${prefix}${Math.abs(v).toFixed(digits)}%`;
}

export function fmtPaperMs(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1000) return `${(v / 1000).toFixed(2)}s`;
  return `${Math.round(v)}ms`;
}

export function fmtBeijingTime(value: string | number | null | undefined, withSeconds = true): string {
  if (value === null || value === undefined || value === "") return "—";
  try {
    const d = typeof value === "number" ? new Date(value > 1e12 ? value : value * 1000) : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      ...(withSeconds ? { second: "2-digit" } : {}),
      hour12: false,
    }).format(d);
  } catch {
    return String(value);
  }
}

export function fmtElapsedSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}

export function paperPnlClass(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || Math.abs(v) < 1e-6) return "";
  return v > 0 ? "ql-pos" : "ql-neg";
}

export function parseOptionSymbolFriendly(symbol: string | null | undefined): {
  root: string;
  expiry: string;
  side: "CALL" | "PUT" | null;
  strike: string;
} {
  if (!symbol) return { root: "—", expiry: "", side: null, strike: "" };
  const m = symbol.match(/^([A-Z]{1,6})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if (!m) return { root: symbol, expiry: "", side: null, strike: "" };
  const [, root, yy, mm, dd, right, strikeRaw] = m;
  const strikeNum = Number(strikeRaw) / 1000;
  const strike = Number.isInteger(strikeNum) ? String(strikeNum) : strikeNum.toFixed(2);
  return {
    root,
    expiry: `${mm}/${dd}/${yy}`,
    side: right === "C" ? "CALL" : "PUT",
    strike,
  };
}

export function PaperSparkline({
  points,
  positive,
  width = 88,
  height = 28,
}: {
  points: PaperSparkPoint[];
  positive: boolean | null;
  width?: number;
  height?: number;
}) {
  if (!points || points.length < 2) {
    return (
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <line
          x1={2}
          y1={height / 2}
          x2={width - 2}
          y2={height / 2}
          stroke="var(--ql-border-strong)"
          strokeDasharray="3 3"
          strokeWidth={1.4}
        />
      </svg>
    );
  }
  const vals = points.map((p) => p.equity);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const pad = 3;
  const coords = vals.map((v, i) => {
    const x = pad + (i / (vals.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return [x, y] as const;
  });
  const d = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const color = positive === null ? "var(--ql-accent)" : positive ? "var(--ql-green)" : "var(--ql-red)";
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={d} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={coords[coords.length - 1][0]} cy={coords[coords.length - 1][1]} r={2.4} fill={color} />
    </svg>
  );
}

export type SinglePaperChartMode = "equity" | "return" | "daily";

export function PaperEquityChart({
  points,
  principal,
  mode,
}: {
  points: PaperEquityPoint[];
  principal: number | null;
  mode: SinglePaperChartMode;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 760;
  const H = 248;
  const ML = 64;
  const MR = 18;
  const MT = 16;
  const MB = 28;
  const plotW = W - ML - MR;
  const plotH = H - MT - MB;

  const computed = useMemo(() => {
    if (!points.length) return null;
    const values = points.map((p) => (mode === "equity" ? p.equity : mode === "return" ? p.return_pct : p.daily_pnl));
    const baseline = mode === "equity" ? (principal ?? points[0].initial_cash ?? points[0].equity) : 0;
    let min = Math.min(...values, baseline);
    let max = Math.max(...values, baseline);
    if (min === max) {
      const bump = Math.max(Math.abs(min) * 0.05, mode === "return" ? 1 : 25);
      min -= bump;
      max += bump;
    } else {
      const pad = (max - min) * 0.12;
      min -= pad;
      max += pad;
    }
    const span = max - min || 1;
    const xFor = (i: number) => (points.length === 1 ? ML + plotW / 2 : ML + (i / (points.length - 1)) * plotW);
    const yFor = (v: number) => MT + (1 - (v - min) / span) * plotH;
    const ticks = Array.from({ length: 5 }, (_, k) => min + (k / 4) * span);
    return { values, baseline, xFor, yFor, ticks };
  }, [points, principal, mode, plotW, plotH]);

  if (!points.length || !computed) {
    return (
      <div className="ql-empty">
        暂无可绘制的交易日净值记录（等待首个交易日开盘产生数据后自动绘制走势图）。
      </div>
    );
  }

  const { values, baseline, xFor, yFor, ticks } = computed;
  const baseY = yFor(baseline);
  const lastVal = values[values.length - 1];
  const strokeColor = lastVal > baseline ? "var(--ql-green)" : lastVal < baseline ? "var(--ql-red)" : "var(--ql-accent)";

  const linePath = values.map((v, i) => `${i === 0 ? "M" : "L"}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`).join(" ");
  const areaPath =
    points.length > 1
      ? `${linePath} L${xFor(points.length - 1).toFixed(1)},${(MT + plotH).toFixed(1)} L${xFor(0).toFixed(1)},${(MT + plotH).toFixed(1)} Z`
      : "";

  const activePoint = hoverIdx !== null ? points[hoverIdx] : null;
  const activeX = hoverIdx !== null ? xFor(hoverIdx) : 0;
  const tooltipOnLeft = hoverIdx !== null && hoverIdx > points.length * 0.55;
  const barW = Math.max(4, Math.min(26, plotW / Math.max(points.length, 6) - 4));

  const formatTick = (v: number) => {
    if (mode === "return") return `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`;
    return `${v < 0 ? "−" : ""}$${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  };

  return (
    <div className="ql-p-chart-box" onMouseLeave={() => setHoverIdx(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="ql-chart-svg" role="img" aria-label="模拟盘净值与每日盈亏走势">
        <defs>
          <linearGradient id="qlPaperAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.22" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
          </linearGradient>
        </defs>

        {ticks.map((t, i) => {
          const y = yFor(t);
          return (
            <g key={i}>
              <line x1={ML} y1={y} x2={W - MR} y2={y} stroke="var(--ql-border)" strokeDasharray="3 3" />
              <text x={ML - 8} y={y + 3.5} textAnchor="end" fill="var(--ql-muted)" fontSize={11} className="ql-mono">
                {formatTick(t)}
              </text>
            </g>
          );
        })}

        <line x1={ML} y1={baseY} x2={W - MR} y2={baseY} stroke="var(--ql-border-strong)" strokeDasharray="4 4" strokeWidth={1.2} />

        {mode === "daily" ? (
          points.map((p, i) => {
            const x = xFor(i) - barW / 2;
            const y = yFor(p.daily_pnl);
            const top = Math.min(y, baseY);
            const h = Math.max(2, Math.abs(y - baseY));
            const fill = p.daily_pnl > 0 ? "var(--ql-green)" : p.daily_pnl < 0 ? "var(--ql-red)" : "var(--ql-border-strong)";
            return (
              <rect
                key={p.date_ny}
                x={x}
                y={top}
                width={barW}
                height={h}
                rx={2.5}
                fill={fill}
                opacity={hoverIdx === null || hoverIdx === i ? 0.92 : 0.42}
              />
            );
          })
        ) : (
          <>
            {areaPath && <path d={areaPath} fill="url(#qlPaperAreaGrad)" />}
            {points.length > 1 && (
              <path d={linePath} fill="none" stroke={strokeColor} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
            )}
            {points.map((p, i) => (
              <circle
                key={p.date_ny}
                cx={xFor(i)}
                cy={yFor(values[i])}
                r={hoverIdx === i ? 4.5 : points.length <= 24 ? 2.6 : 0}
                fill={strokeColor}
                stroke="var(--ql-card)"
                strokeWidth={hoverIdx === i ? 2 : 0}
              />
            ))}
          </>
        )}

        {points.length === 1 ? (
          <text x={ML + plotW / 2} y={H - 6} textAnchor="middle" fill="var(--ql-muted)" fontSize={11} className="ql-mono">
            {points[0].date_ny}
          </text>
        ) : (
          <>
            <text x={ML} y={H - 6} fill="var(--ql-muted)" fontSize={11} className="ql-mono">
              {points[0].date_ny}
            </text>
            {points.length > 2 && (
              <text x={ML + plotW / 2} y={H - 6} textAnchor="middle" fill="var(--ql-muted)" fontSize={11} className="ql-mono">
                {points[Math.floor(points.length / 2)].date_ny}
              </text>
            )}
            <text x={W - MR} y={H - 6} textAnchor="end" fill="var(--ql-muted)" fontSize={11} className="ql-mono">
              {points[points.length - 1].date_ny}
            </text>
          </>
        )}

        {hoverIdx !== null && (
          <line x1={activeX} y1={MT} x2={activeX} y2={MT + plotH} stroke="var(--ql-muted)" strokeDasharray="2 3" strokeOpacity={0.7} />
        )}

        {points.map((p, i) => {
          const step = points.length > 1 ? plotW / (points.length - 1) : plotW;
          const x = points.length === 1 ? ML : Math.max(ML, xFor(i) - step / 2);
          const w = points.length === 1 ? plotW : step;
          return (
            <rect
              key={p.date_ny}
              x={x}
              y={MT}
              width={w}
              height={plotH}
              fill="transparent"
              style={{ cursor: "crosshair" }}
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>

      {activePoint && (
        <div className="ql-p-tooltip" style={tooltipOnLeft ? { left: 72 } : { right: 20 }}>
          <div className="ql-mono" style={{ fontWeight: 700, marginBottom: 4 }}>
            美东 {activePoint.date_ny}
          </div>
          <div className="ql-p-tooltip-row">
            <span>期末权益</span>
            <span className="ql-mono" style={{ fontWeight: 600 }}>
              {fmtPaperUsd(activePoint.equity)}
            </span>
          </div>
          <div className="ql-p-tooltip-row">
            <span>当日盈亏</span>
            <span className={`ql-mono ${paperPnlClass(activePoint.daily_pnl)}`} style={{ fontWeight: 600 }}>
              {fmtPaperUsd(activePoint.daily_pnl, true)}
            </span>
          </div>
          <div className="ql-p-tooltip-row">
            <span>累计收益率</span>
            <span className={`ql-mono ${paperPnlClass(activePoint.return_pct)}`} style={{ fontWeight: 600 }}>
              {fmtPaperPct(activePoint.return_pct)}
            </span>
          </div>
          <div className="ql-p-tooltip-row">
            <span>动态回撤</span>
            <span className="ql-mono" style={{ color: "var(--ql-amber)" }}>
              {activePoint.drawdown_pct > 0 ? `−${activePoint.drawdown_pct.toFixed(2)}%` : "0.00%"}
            </span>
          </div>
          <div className="ql-p-tooltip-row">
            <span>当日成交</span>
            <span className="ql-mono">{activePoint.fills_count} 笔</span>
          </div>
        </div>
      )}
    </div>
  );
}

export type OverlayPaperChartMode = "equity" | "return" | "drawdown";

export function PaperOverlayChart({
  curves,
  mode,
}: {
  curves: PaperCurvesBatchResponse["curves"];
  mode: OverlayPaperChartMode;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());

  const data = useMemo(() => {
    const valid = curves.filter((c) => c.equity_curve.length >= 1).slice(0, 6);
    if (!valid.length) return null;
    const dateSet = new Set<string>();
    for (const c of valid) {
      for (const p of c.equity_curve) dateSet.add(p.date_ny);
    }
    const dates = [...dateSet].sort();
    const allSeries = valid.map((c, idx) => {
      const base = c.initial_cash || c.equity_curve[0]?.initial_cash || 5000;
      const byDate = new Map(c.equity_curve.map((p) => [p.date_ny, p.equity]));
      let lastVal = base;
      let peak = base;
      const values = dates.map((d) => {
        const raw = byDate.get(d);
        if (raw !== undefined) lastVal = raw;
        if (lastVal > peak) peak = lastVal;
        if (mode === "return") return (lastVal / base - 1) * 100;
        if (mode === "drawdown") return peak > 0 ? (lastVal / peak - 1) * 100 : 0;
        return lastVal;
      });
      return {
        id: c.id,
        name: c.name,
        color: PAPER_CHART_COLORS[idx % PAPER_CHART_COLORS.length],
        values,
        hidden: hiddenIds.has(c.id),
      };
    });
    const visible = allSeries.filter((s) => !s.hidden);
    const active = visible.length > 0 ? visible : allSeries;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const s of active) {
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
      const bump = mode === "return" ? 2 : 100;
      minY -= bump;
      maxY += bump;
    }
    const pad = (maxY - minY) * 0.08;
    minY -= pad;
    if (mode !== "drawdown") maxY += pad;
    return { dates, allSeries, visible: active, minY, maxY };
  }, [curves, mode, hiddenIds]);

  const toggleSeries = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!data) {
    return (
      <div className="ql-empty">
        当前所选模拟盘策略尚无交易日净值曲线（本轮已清空并切换为 0s 即刻成交，待首个交易日美东 09:30 开盘产生数据后自动叠加显示）。
      </div>
    );
  }

  const W = 940;
  const H = 268;
  const ML = 64;
  const MR = 16;
  const MT = 14;
  const MB = 26;
  const pw = W - ML - MR;
  const ph = H - MT - MB;
  const { dates, allSeries, visible, minY, maxY } = data;
  const xOf = (i: number) => (dates.length <= 1 ? ML + pw / 2 : ML + (i / (dates.length - 1)) * pw);
  const yOf = (v: number) => MT + ph - ((v - minY) / (maxY - minY)) * ph;
  const yTicks = Array.from({ length: 5 }, (_, i) => minY + ((maxY - minY) * i) / 4);
  const xTickIdx = [0, Math.floor(dates.length * 0.25), Math.floor(dates.length * 0.5), Math.floor(dates.length * 0.75), dates.length - 1].filter(
    (v, i, arr) => v >= 0 && v < dates.length && arr.indexOf(v) === i,
  );
  const fmtAxisY = (tv: number) => {
    if (mode === "return" || mode === "drawdown") return `${tv.toFixed(1)}%`;
    return `$${Math.round(tv).toLocaleString("en-US")}`;
  };
  const fmtVal = (v: number) => {
    if (mode === "return") return fmtPaperPct(v, 2);
    if (mode === "drawdown") return `${v.toFixed(2)}%`;
    return fmtPaperUsd(v, false, 0);
  };
  const zeroY = mode === "return" && minY < 0 && maxY > 0 ? yOf(0) : null;

  return (
    <div>
      <div className="ql-chart-legend">
        {allSeries.map((s) => {
          const val = hoverIdx !== null ? s.values[hoverIdx] : s.values[s.values.length - 1];
          const dimmed = s.hidden || (hoverId !== null && hoverId !== s.id);
          return (
            <button
              key={s.id}
              type="button"
              className={`ql-legend-chip ${dimmed ? "dimmed" : ""}`}
              onClick={() => toggleSeries(s.id)}
              onMouseEnter={() => setHoverId(s.id)}
              onMouseLeave={() => setHoverId(null)}
            >
              <span className="ql-legend-dot" style={{ background: s.color }} />
              <span className="ql-legend-name ql-mono">{s.name}</span>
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
          setHoverIdx(dates.length <= 1 ? 0 : Math.round(norm * (dates.length - 1)));
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        {yTicks.map((tv, i) => {
          const y = yOf(tv);
          return (
            <g key={i}>
              <line x1={ML} x2={W - MR} y1={y} y2={y} stroke="var(--ql-border)" strokeDasharray="3 3" />
              <text x={ML - 8} y={y + 3.5} textAnchor="end" fontSize="11" fill="var(--ql-muted)" className="ql-mono">
                {fmtAxisY(tv)}
              </text>
            </g>
          );
        })}
        {zeroY !== null && <line x1={ML} x2={W - MR} y1={zeroY} y2={zeroY} stroke="var(--ql-muted)" strokeOpacity="0.45" />}
        {xTickIdx.map((idx) => (
          <text key={idx} x={xOf(idx)} y={H - 5} textAnchor="middle" fontSize="11" fill="var(--ql-muted)" className="ql-mono">
            {dates[idx]}
          </text>
        ))}

        {visible.map((s) => {
          const emphasized = hoverId === null || hoverId === s.id;
          if (dates.length === 1) {
            return (
              <circle
                key={s.id}
                cx={xOf(0)}
                cy={yOf(s.values[0])}
                r={5}
                fill={s.color}
                fillOpacity={emphasized ? 1 : 0.25}
              />
            );
          }
          const d = s.values.map((v, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
          return (
            <path
              key={s.id}
              d={d}
              fill="none"
              stroke={s.color}
              strokeWidth={hoverId === s.id ? 2.6 : 2.0}
              strokeOpacity={emphasized ? 1 : 0.25}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          );
        })}

        {hoverIdx !== null && (
          <g>
            <line x1={xOf(hoverIdx)} x2={xOf(hoverIdx)} y1={MT} y2={MT + ph} stroke="var(--ql-muted)" strokeDasharray="2 3" strokeOpacity="0.7" />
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

export function PaperOrRuler({
  symbol,
  orLow,
  orHigh,
  vwap,
  lastClose,
}: {
  symbol: string;
  orLow: number | null;
  orHigh: number | null;
  vwap: number | null;
  lastClose: number | null;
}) {
  if (orLow === null || orHigh === null || orHigh <= orLow) {
    return (
      <div className="ql-p-or-ruler">
        <div style={{ fontSize: 12.5, color: "var(--ql-muted)" }}>
          {symbol} 09:30–10:00 ET 开盘区间尚未建立（最新分钟收盘：{fmtPaperUsd(lastClose)}）
        </div>
      </div>
    );
  }
  const vals = [orLow, orHigh, ...(vwap !== null ? [vwap] : []), ...(lastClose !== null ? [lastClose] : [])];
  const range = Math.max(orHigh - orLow, 0.01);
  const min = Math.min(...vals) - range * 0.28;
  const max = Math.max(...vals) + range * 0.28;
  const span = max - min || 1;
  const pct = (v: number) => `${Math.max(2, Math.min(98, ((v - min) / span) * 100)).toFixed(1)}%`;

  const positionLabel =
    lastClose === null
      ? "等待报价"
      : lastClose > orHigh
        ? "位于开盘高点上方（多头突破区）"
        : lastClose < orLow
          ? "位于开盘低点下方（空头破位区）"
          : "位于开盘区间内部";
  const pillCls =
    lastClose === null
      ? "ql-pill ql-pill-neutral"
      : lastClose > orHigh
        ? "ql-pill ql-pill-green"
        : lastClose < orLow
          ? "ql-pill ql-pill-red"
          : "ql-pill ql-pill-accent";

  return (
    <div className="ql-p-or-ruler">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{symbol} 开盘区间标尺（OR30）</span>
        <span className={pillCls}>{positionLabel}</span>
      </div>
      <div className="ql-p-or-track">
        <div
          className="ql-p-or-band"
          style={{
            left: pct(orLow),
            width: `${Math.max(4, ((orHigh - orLow) / span) * 100).toFixed(1)}%`,
          }}
        />
        {vwap !== null && <div className="ql-p-or-marker is-vwap" style={{ left: pct(vwap) }} title={`VWAP ${fmtPaperUsd(vwap)}`} />}
        {lastClose !== null && <div className="ql-p-or-marker is-price" style={{ left: pct(lastClose) }} title={`现价 ${fmtPaperUsd(lastClose)}`} />}
      </div>
      <div className="ql-mono" style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 11.5, color: "var(--ql-secondary)" }}>
        <span>OR 低点 {fmtPaperUsd(orLow)}</span>
        <span>OR 高点 {fmtPaperUsd(orHigh)}</span>
        <span style={{ color: "var(--ql-amber)" }}>VWAP {fmtPaperUsd(vwap)}</span>
        <span className="ql-pos" style={{ fontWeight: 700 }}>
          现价 {fmtPaperUsd(lastClose)}
        </span>
      </div>
    </div>
  );
}

export function PaperMonitorBarChart({
  trend,
  trendStart,
  bucketSeconds,
  metric,
  now,
}: {
  trend: Array<{ bucket: number; total: number; failed: number; mean_ms?: number | null }>;
  trendStart: number;
  bucketSeconds: number;
  metric: "total" | "mean_ms";
  now: number;
}) {
  const [hoverBucket, setHoverBucket] = useState<number | null>(null);
  const byBucket = useMemo(() => {
    const map = new Map<number, { total: number; failed: number; mean_ms?: number | null }>();
    for (const r of trend) map.set(r.bucket, r);
    return map;
  }, [trend]);

  const count = 36;
  const max = Math.max(...trend.map((r) => (metric === "total" ? r.total : r.mean_ms || 0)), 1);
  const W = 540;
  const H = 148;
  const active = hoverBucket !== null ? byBucket.get(hoverBucket) : null;

  return (
    <div className="ql-p-chart-box" onMouseLeave={() => setHoverBucket(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="ql-chart-svg">
        <line x1={0} y1={120} x2={W} y2={120} stroke="var(--ql-border-strong)" strokeWidth={1} />
        {Array.from({ length: count }, (_, idx) => {
          const row = byBucket.get(idx);
          const val = row ? (metric === "total" ? row.total : row.mean_ms || 0) : 0;
          const bh = (val / max) * 98;
          const x = idx * 15 + 2;
          const failedH = metric === "total" && row?.failed ? (row.failed / max) * 98 : 0;
          return (
            <g key={idx} onMouseEnter={() => setHoverBucket(idx)} style={{ cursor: "pointer" }}>
              <rect x={x - 1} y={14} width={14} height={108} fill="transparent" />
              {bh > 0 && (
                <rect
                  x={x}
                  y={120 - bh}
                  width={10}
                  height={Math.max(2, bh)}
                  rx={2}
                  fill={metric === "total" ? "var(--ql-green)" : "var(--ql-accent)"}
                  opacity={hoverBucket === null || hoverBucket === idx ? 0.88 : 0.4}
                />
              )}
              {failedH > 0 && <rect x={x} y={120 - failedH} width={10} height={Math.max(2, failedH)} rx={2} fill="var(--ql-red)" />}
            </g>
          );
        })}
        <text x={2} y={11} fill="var(--ql-muted)" fontSize={10.5} className="ql-mono">
          {metric === "mean_ms" ? fmtPaperMs(max) : `${max} 次`}
        </text>
        <text x={2} y={141} fill="var(--ql-muted)" fontSize={10.5} className="ql-mono">
          {fmtBeijingTime(trendStart, false)}
        </text>
        <text x={W - 2} y={141} textAnchor="end" fill="var(--ql-muted)" fontSize={10.5} className="ql-mono">
          {fmtBeijingTime(now, false)}
        </text>
      </svg>

      {hoverBucket !== null && (
        <div className="ql-p-tooltip" style={{ right: 8, top: 4, minWidth: 146 }}>
          <div className="ql-mono" style={{ fontWeight: 600, marginBottom: 3 }}>
            {fmtBeijingTime(trendStart + hoverBucket * bucketSeconds, false)}
          </div>
          {metric === "total" ? (
            <>
              <div className="ql-p-tooltip-row">
                <span>总请求</span>
                <span className="ql-mono">{active?.total ?? 0} 次</span>
              </div>
              <div className="ql-p-tooltip-row">
                <span>异常</span>
                <span className={`ql-mono ${(active?.failed ?? 0) > 0 ? "ql-neg" : ""}`}>{active?.failed ?? 0} 次</span>
              </div>
            </>
          ) : (
            <div className="ql-p-tooltip-row">
              <span>平均耗时</span>
              <span className="ql-mono">{fmtPaperMs(active?.mean_ms ?? null)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
