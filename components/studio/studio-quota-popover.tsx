"use client";

import React, { useState } from "react";
import { ArrowsClockwise, Check, CurrencyDollar, Gauge, HardDrive, X } from "@phosphor-icons/react";
import type { StudioClientConfig, StudioQuotaSummary } from "./studio-types";

export function StudioQuotaPopover({
  quota,
  config,
  onClose,
  onRefresh,
  onSaveConfig,
}: {
  quota: StudioQuotaSummary | null;
  config: StudioClientConfig;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [monthlyBudget, setMonthlyBudget] = useState(String(config.monthlyBudgetUsd ?? 40));
  const [hardStop, setHardStop] = useState(String(config.hardStopBudgetUsd ?? 0));
  const [creditSnap, setCreditSnap] = useState(
    config.gcpCreditSnapshotUsd !== null && config.gcpCreditSnapshotUsd !== undefined
      ? String(config.gcpCreditSnapshotUsd)
      : "",
  );
  const [welcomeSnap, setWelcomeSnap] = useState(
    config.gcpWelcomeCreditUsd !== null && config.gcpWelcomeCreditUsd !== undefined
      ? String(config.gcpWelcomeCreditUsd)
      : "300",
  );
  const [autoLock, setAutoLock] = useState(String(config.autoLockMinutes ?? 10));
  const [saving, setSaving] = useState(false);

  const workerLabel =
    quota?.worker.status === "busy"
      ? "L4 渲染中"
      : quota?.worker.status === "waking"
        ? "L4 冷启动唤醒中…"
        : quota?.worker.status === "warm"
          ? `L4 热机就绪（约 ${Math.ceil((quota.worker.warmLeftSec || 0) / 60)} 分钟内免冷启）`
          : "L4 休眠中 · 零计算费";

  const pct = quota?.budget.pctUsed ?? 0;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSaveConfig({
        monthlyBudgetUsd: Math.max(0, Number(monthlyBudget) || 40),
        hardStopBudgetUsd: Math.max(0, Number(hardStop) || 0),
        gcpCreditSnapshotUsd: creditSnap.trim() === "" ? null : Number(creditSnap),
        gcpWelcomeCreditUsd: welcomeSnap.trim() === "" ? null : Number(welcomeSnap),
        gcpCreditSyncedAt: Date.now(),
        autoLockMinutes: Math.max(0, Number(autoLock) || 0),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ps-popover" role="dialog" aria-label="额度与算力状态" onClick={(e) => e.stopPropagation()}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, fontSize: 13.5 }}>
          <Gauge size={16} />
          <span>算力与额度总览</span>
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          <button type="button" className="ps-btn ghost icon-only sm" onClick={() => void onRefresh()} title="刷新">
            <ArrowsClockwise size={14} />
          </button>
          <button type="button" className="ps-btn ghost icon-only sm" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Live Worker */}
      <div
        style={{
          padding: "8px 10px",
          borderRadius: 9,
          background: "var(--ps-pane)",
          border: "1px solid var(--ps-border)",
          display: "flex",
          flexDirection: "column",
          gap: 4,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 500 }}>
          <span className={`ps-dot ${quota?.worker.status || "sleeping"}`} />
          <span>{workerLabel}</span>
        </div>
        {quota?.worker.lastModel && (
          <div style={{ fontSize: 11.5, color: "var(--ps-secondary)" }}>
            最近驻留底模：{quota.worker.lastModel}
          </div>
        )}
        <div style={{ fontSize: 11.5, color: "var(--ps-muted)" }} className="ps-tabular">
          队列：运行 {quota?.queue.running ?? 0} · 排队 {quota?.queue.queued ?? 0} · 失败 {quota?.queue.failed ?? 0}
        </div>
      </div>

      {/* Usage Breakdown */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <div
          style={{
            padding: "8px 10px",
            borderRadius: 9,
            background: "var(--ps-pane)",
            border: "1px solid var(--ps-border)",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--ps-muted)" }}>今日 ({quota?.today.day || "—"})</div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }} className="ps-tabular">
            {quota?.today.images ?? 0} 张
          </div>
          <div style={{ fontSize: 11.5, color: "var(--ps-secondary)" }} className="ps-tabular">
            L4 {quota?.today.gpuSec ?? 0}s · ≈ US${(quota?.today.computeUsd ?? 0).toFixed(3)}
          </div>
        </div>

        <div
          style={{
            padding: "8px 10px",
            borderRadius: 9,
            background: "var(--ps-pane)",
            border: "1px solid var(--ps-border)",
          }}
        >
          <div style={{ fontSize: 11, color: "var(--ps-muted)" }}>本月 ({quota?.month.month || "—"})</div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }} className="ps-tabular">
            ≈ US${(quota?.month.totalEstUsd ?? 0).toFixed(2)}
          </div>
          <div style={{ fontSize: 11.5, color: "var(--ps-secondary)" }} className="ps-tabular">
            {quota?.month.images ?? 0} 张 · ≈ HK${(quota?.month.totalEstHkd ?? 0).toFixed(1)}
          </div>
        </div>
      </div>

      {/* Storage & Budget Bar */}
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 12,
            color: "var(--ps-secondary)",
          }}
          className="ps-tabular"
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <HardDrive size={13} />
            GCS 权重桶：{quota?.month.gcsGb ?? 0} GB（{quota?.month.gcsModelCount ?? 0} 个文件）
          </span>
          <span>≈ US${(quota?.month.gcsMonthlyUsd ?? 0).toFixed(2)}/月</span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }} className="ps-tabular">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <CurrencyDollar size={13} />
            月度预算进度
          </span>
          <span>
            US${(quota?.month.totalEstUsd ?? 0).toFixed(2)} / US${quota?.budget.monthlyBudgetUsd ?? 40} ({pct}%)
          </span>
        </div>
        <div className="ps-progress-bar" style={{ height: 6 }}>
          <div
            className="ps-progress-fill"
            style={{
              width: `${Math.min(100, pct)}%`,
              background: pct >= 90 ? "var(--danger)" : pct >= 75 ? "var(--warn)" : "var(--ps-accent)",
            }}
          />
        </div>
        <div style={{ fontSize: 11, color: "var(--ps-muted)" }}>
          {quota?.budget.gcpCreditNote || "GCP 赠金自动抵扣（含 HK$600 预算告警兜底）"}
          {quota?.budget.gcpCreditSnapshotUsd !== null && quota?.budget.gcpCreditSnapshotUsd !== undefined && (
            <> · 记录月度赠金余 US${quota.budget.gcpCreditSnapshotUsd}</>
          )}
          {quota?.budget.gcpWelcomeCreditUsd !== null && quota?.budget.gcpWelcomeCreditUsd !== undefined && (
            <> · 迎新赠金 US${quota.budget.gcpWelcomeCreditUsd}</>
          )}
        </div>
      </div>

      {/* Inline Guard Settings */}
      <div
        style={{
          borderTop: "1px solid var(--ps-border)",
          paddingTop: 10,
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: 8,
        }}
      >
        <div className="ps-field">
          <label>月度软预算 (USD)</label>
          <input
            type="number"
            min="0"
            step="5"
            className="ps-input ps-tabular"
            value={monthlyBudget}
            onChange={(e) => setMonthlyBudget(e.target.value)}
          />
        </div>
        <div className="ps-field">
          <label>硬停熔断 (0=关闭)</label>
          <input
            type="number"
            min="0"
            step="5"
            className="ps-input ps-tabular"
            value={hardStop}
            onChange={(e) => setHardStop(e.target.value)}
          />
        </div>
        <div className="ps-field">
          <label>记录月赠金余额 (USD)</label>
          <input
            type="number"
            min="0"
            step="1"
            placeholder="如 100 或 40"
            className="ps-input ps-tabular"
            value={creditSnap}
            onChange={(e) => setCreditSnap(e.target.value)}
          />
        </div>
        <div className="ps-field">
          <label>闲置自动上锁 (分钟)</label>
          <input
            type="number"
            min="0"
            step="1"
            className="ps-input ps-tabular"
            value={autoLock}
            onChange={(e) => setAutoLock(e.target.value)}
          />
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end" }}>
        <button type="button" className="ps-btn primary sm" disabled={saving} onClick={() => void handleSave()}>
          <Check size={13} />
          <span>{saving ? "保存中…" : "保存额度与锁屏配置"}</span>
        </button>
      </div>
    </div>
  );
}
