"use client";
import { useState } from "react";
import {
  Bell,
  BellSlash,
  CaretDown,
  CaretRight,
  Check,
  Lock,
  LockOpen,
  PencilSimple,
  Plus,
  Trash,
  Wallet,
} from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import {
  isAShareEtfSymbol,
  type PulsePortfolioPosition,
  type PulsePortfolioSnapshot,
  type PulsePortfolioWatch,
} from "@/lib/pulse-shared";
import { presetFromWatch, type TradeModalPreset } from "./pulse-trade-modal";

type InitRow = {
  symbol: string;
  name: string;
  sector: string;
  quantity: string;
  todayBoughtQty: string;
  avgCost: string;
  stopLoss: string;
  takeProfit: string;
};

function fmtMoney(v: number): string {
  return `¥${v.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPx(v: number | null | undefined, symbol: string, vehicle = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return "—";
  return v.toFixed(isAShareEtfSymbol(symbol, vehicle) ? 3 : 2);
}

function fmtSignedPct(v: number): string {
  if (!Number.isFinite(v)) return "0.00%";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function sideLabel(side: string, t: (de: string, en: string) => string): string {
  switch (side) {
    case "buy":
      return t("Kauf", "Buy");
    case "sell":
      return t("Verkauf", "Sell");
    case "deposit":
      return t("Einzahlung", "Deposit");
    case "withdraw":
      return t("Auszahlung", "Withdraw");
    case "dividend":
      return t("Dividende", "Dividend");
    case "split":
      return t("Split", "Split");
    case "calibrate_cash":
      return t("Cash-Abgleich", "Cash cal.");
    case "calibrate_position":
      return t("Bestandsabgleich", "Pos. cal.");
    default:
      return side;
  }
}

export function PulsePortfolioPanel({
  workspaceId,
  trackId,
  snapshot,
  loading,
  canEdit,
  onSnapshotChange,
  onOpenTradeModal,
  notify,
}: {
  workspaceId: string;
  trackId: string;
  snapshot: PulsePortfolioSnapshot | null;
  loading: boolean;
  canEdit: boolean;
  onSnapshotChange: (next: PulsePortfolioSnapshot) => void;
  onOpenTradeModal: (preset: TradeModalPreset) => void;
  notify: (msg: string) => void;
}) {
  const t = useT();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Batch initial setup state
  const [showInitForm, setShowInitForm] = useState(false);
  const [initCash, setInitCash] = useState("");
  const [initRows, setInitRows] = useState<InitRow[]>([
    { symbol: "", name: "", sector: "", quantity: "", todayBoughtQty: "", avgCost: "", stopLoss: "", takeProfit: "" },
  ]);

  // Inline position edit state
  const [editingSym, setEditingSym] = useState<string | null>(null);
  const [editStopLoss, setEditStopLoss] = useState("");
  const [editTakeProfit, setEditTakeProfit] = useState("");
  const [editTrailing, setEditTrailing] = useState("");
  const [editTPlus, setEditTPlus] = useState<"1" | "0">("1");
  const [editSector, setEditSector] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editCalQty, setEditCalQty] = useState("");
  const [editCalCost, setEditCalCost] = useState("");

  // Manual watch form state
  const [showAddWatch, setShowAddWatch] = useState(false);
  const [wSymbol, setWSymbol] = useState("");
  const [wName, setWName] = useState("");
  const [wSector, setWSector] = useState("");
  const [wBuyLow, setWBuyLow] = useState("");
  const [wBuyHigh, setWBuyHigh] = useState("");
  const [wStopLoss, setWStopLoss] = useState("");
  const [wTakeProfit, setWTakeProfit] = useState("");
  const [wTargetPct, setWTargetPct] = useState("15");
  const [wMaxGap, setWMaxGap] = useState("2.5");
  const [wReason, setWReason] = useState("");

  // Collapsible sections
  const [showWatchHistory, setShowWatchHistory] = useState(false);
  const [showTrades, setShowTrades] = useState(false);
  const [showAccountCfg, setShowAccountCfg] = useState(false);
  const [cfgReserve, setCfgReserve] = useState("");
  const [cfgMaxPos, setCfgMaxPos] = useState("");
  const [cfgMaxSingle, setCfgMaxSingle] = useState("");
  const [cfgMaxSector, setCfgMaxSector] = useState("");
  const [cfgCommRate, setCfgCommRate] = useState("");
  const [cfgMinComm, setCfgMinComm] = useState("");
  const [cfgEtfWaive, setCfgEtfWaive] = useState(true);
  const [cfgRotDays, setCfgRotDays] = useState("");
  const [cfgTrailAct, setCfgTrailAct] = useState("");
  const [cfgTrailDd, setCfgTrailDd] = useState("");

  if (loading && !snapshot) {
    return <div className="pulse-empty-box">{t("Lade Depotdaten…", "Loading portfolio…")}</div>;
  }

  const summary = snapshot?.summary;
  const positions = snapshot?.positions || [];
  const watches = snapshot?.watches || [];
  const activeWatches = watches.filter((w) => w.status !== "executed" && w.status !== "expired");
  const historyWatches = watches
    .filter((w) => w.status === "executed" || w.status === "expired")
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const heldSymSet = new Set(positions.filter((p) => p.totalQty > 0).map((p) => p.symbol));
  const trades = snapshot?.recentTrades || [];

  const watchStatusText = (status: string): string => {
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
  const account = snapshot?.account;
  const isEmptyPortfolio = !snapshot || (positions.length === 0 && trades.length === 0 && account?.cashBalance === 0);

  const openEditPos = (p: PulsePortfolioPosition) => {
    if (editingSym === p.symbol) {
      setEditingSym(null);
      return;
    }
    const isEtf = isAShareEtfSymbol(p.symbol, p.vehicle);
    setEditingSym(p.symbol);
    setEditStopLoss(p.stopLoss ? p.stopLoss.toFixed(isEtf ? 3 : 2) : "");
    setEditTakeProfit(p.takeProfit ? p.takeProfit.toFixed(isEtf ? 3 : 2) : "");
    setEditTrailing(p.trailingStopPct ? String(p.trailingStopPct) : "");
    setEditTPlus(p.tPlusRule === 0 ? "0" : "1");
    setEditSector(p.sector || "");
    setEditNotes(p.notes || "");
    setEditCalQty("");
    setEditCalCost("");
  };

  const handleSavePositionEdit = async (p: PulsePortfolioPosition) => {
    setBusyKey(`pos:${p.symbol}`);
    try {
      const body: Record<string, unknown> = {
        workspaceId,
        trackId,
        symbol: p.symbol,
        sector: editSector.trim(),
        tPlusRule: editTPlus === "0" ? 0 : 1,
        stopLoss: editStopLoss.trim() ? Number(editStopLoss) : null,
        takeProfit: editTakeProfit.trim() ? Number(editTakeProfit) : null,
        trailingStopPct: editTrailing.trim() ? Number(editTrailing) : null,
        notes: editNotes.trim(),
      };
      if (editCalQty.trim() !== "") body.calibrateQty = Number(editCalQty);
      if (editCalCost.trim() !== "") body.calibrateAvgCost = Number(editCalCost);
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/positions/update", body);
      onSnapshotChange(next);
      setEditingSym(null);
      notify(t("Position & Regeln aktualisiert.", "Position & watch rules saved."));
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Fehler beim Speichern.", "Save failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleTogglePosFlag = async (p: PulsePortfolioPosition, field: "watchEnabled" | "locked") => {
    setBusyKey(`pos:${p.symbol}:${field}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/positions/update", {
        workspaceId,
        trackId,
        symbol: p.symbol,
        [field]: !p[field],
      });
      onSnapshotChange(next);
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Aktualisierung fehlgeschlagen.", "Update failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cashVal = Number(initCash);
    if (!Number.isFinite(cashVal) || cashVal < 0) {
      notify(t("Bitte gültigen Barbestand eingeben.", "Please enter a valid cash balance."));
      return;
    }
    const holdings = initRows
      .filter((r) => r.symbol.trim() && Number(r.quantity) > 0 && Number(r.avgCost) > 0)
      .map((r) => ({
        symbol: r.symbol.trim(),
        name: r.name.trim() || undefined,
        sector: r.sector.trim() || undefined,
        quantity: Number(r.quantity),
        todayBoughtQty: Number(r.todayBoughtQty) > 0 ? Number(r.todayBoughtQty) : 0,
        avgCost: Number(r.avgCost),
        stopLoss: r.stopLoss.trim() ? Number(r.stopLoss) : null,
        takeProfit: r.takeProfit.trim() ? Number(r.takeProfit) : null,
      }));
    setBusyKey("init");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/init", {
        workspaceId,
        trackId,
        cashBalance: cashVal,
        holdings,
      });
      onSnapshotChange(next);
      setShowInitForm(false);
      notify(t("Depot erfolgreich initialisiert.", "Real portfolio initialized."));
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Initialisierung fehlgeschlagen.", "Initialization failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddWatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wSymbol.trim()) return;
    setBusyKey("watch:add");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/upsert", {
        workspaceId,
        trackId,
        watches: [
          {
            symbol: wSymbol.trim(),
            name: wName.trim() || undefined,
            sector: wSector.trim() || undefined,
            kind: "buy_dip",
            source: "manual",
            status: "watching",
            priority: 80,
            buyLow: wBuyLow.trim() ? Number(wBuyLow) : null,
            buyHigh: wBuyHigh.trim() ? Number(wBuyHigh) : null,
            maxGapUpPct: Number(wMaxGap) || 2.5,
            stopLoss: wStopLoss.trim() ? Number(wStopLoss) : null,
            takeProfit: wTakeProfit.trim() ? Number(wTakeProfit) : null,
            targetPositionPct: Number(wTargetPct) || 0,
            reason: wReason.trim() || undefined,
          },
        ],
      });
      onSnapshotChange(next);
      setShowAddWatch(false);
      setWSymbol("");
      setWName("");
      setWSector("");
      setWBuyLow("");
      setWBuyHigh("");
      setWStopLoss("");
      setWTakeProfit("");
      setWReason("");
      notify(t("Beobachtungsregel hinzugefügt.", "Watch rule added."));
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Fehler beim Speichern.", "Save failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleWatchAction = async (w: PulsePortfolioWatch, action: "ignore_today" | "resume" | "pause" | "delete") => {
    setBusyKey(`watch:${w.id}:${action}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/watches/action", {
        workspaceId,
        trackId,
        watchId: w.id,
        action,
      });
      onSnapshotChange(next);
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Aktion fehlgeschlagen.", "Action failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteTrade = async (tradeId: string) => {
    setBusyKey(`trade:${tradeId}`);
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/trades/delete", {
        workspaceId,
        trackId,
        tradeId,
      });
      onSnapshotChange(next);
      notify(t("Buchung widerrufen & Depot neu berechnet.", "Trade undone & portfolio recomputed."));
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Löschen fehlgeschlagen.", "Undo failed."));
    } finally {
      setBusyKey(null);
    }
  };

  const openAccountCfg = () => {
    if (!showAccountCfg && account) {
      setCfgReserve(String(account.cashReserve));
      setCfgMaxPos(String(account.maxPositionPct));
      setCfgMaxSingle(String(account.maxSinglePct));
      setCfgMaxSector(String(account.maxSectorPct));
      setCfgCommRate(String(account.commissionRate * 10_000));
      setCfgMinComm(String(account.minCommission));
      setCfgEtfWaive(account.etfWaiveMinFee);
      setCfgRotDays(String(account.rotationMinHoldDays));
      setCfgTrailAct(String(account.trailingActivatePct));
      setCfgTrailDd(String(account.trailingDrawdownPct));
    }
    setShowAccountCfg((v) => !v);
  };

  const handleSaveAccountCfg = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey("acc:cfg");
    try {
      const next = await api<PulsePortfolioSnapshot>("/api/pulse/portfolio/account", {
        workspaceId,
        trackId,
        cashReserve: Math.max(0, Number(cfgReserve) || 0),
        maxPositionPct: Math.min(100, Math.max(0, Number(cfgMaxPos) || 80)),
        maxSinglePct: Math.min(100, Math.max(1, Number(cfgMaxSingle) || 25)),
        maxSectorPct: Math.min(100, Math.max(1, Number(cfgMaxSector) || 35)),
        commissionRate: Math.max(0, (Number(cfgCommRate) || 2.5) / 10_000),
        minCommission: Math.max(0, Number(cfgMinComm) || 0),
        etfWaiveMinFee: cfgEtfWaive,
        rotationMinHoldDays: Math.max(0, Math.round(Number(cfgRotDays) || 0)),
        trailingActivatePct: Math.max(1, Number(cfgTrailAct) || 8),
        trailingDrawdownPct: Math.max(0.5, Number(cfgTrailDd) || 3.5),
      });
      onSnapshotChange(next);
      setShowAccountCfg(false);
      notify(t("Konto- & Risikoparameter gespeichert.", "Account & risk settings saved."));
    } catch (err) {
      notify(err instanceof Error ? err.message : t("Speichern fehlgeschlagen.", "Save failed."));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="pulse-tab-content pulse-portfolio-root">
      {/* Top Equity / Cash KPI Strip */}
      {summary && (
        <section className="pulse-pf-summary">
          <div className="pulse-pf-kpi-grid">
            <div className="pulse-pf-kpi">
              <span className="pulse-pf-kpi-label">{t("Gesamtvermögen", "Total equity")}</span>
              <strong className="pulse-pf-kpi-val">{fmtMoney(summary.totalEquity)}</strong>
              <span className="pulse-pf-kpi-sub">
                {t("Investiert", "Invested")} {summary.positionPct.toFixed(1)}%
              </span>
            </div>
            <div className="pulse-pf-kpi">
              <span className="pulse-pf-kpi-label">{t("Bargeld", "Cash")}</span>
              <strong className="pulse-pf-kpi-val">{fmtMoney(summary.cashBalance)}</strong>
              <span className="pulse-pf-kpi-sub">
                {t("Einsatzbereit", "Usable")} {fmtMoney(summary.availableCash)}
              </span>
            </div>
            <div className="pulse-pf-kpi">
              <span className="pulse-pf-kpi-label">{t("Buchgewinn", "Unrealized P&L")}</span>
              <strong className={`pulse-pf-kpi-val ${summary.unrealizedPnl >= 0 ? "is-pos" : "is-neg"}`}>
                {summary.unrealizedPnl >= 0 ? "+" : ""}
                {fmtMoney(summary.unrealizedPnl)}
              </strong>
              <span className={`pulse-pf-kpi-sub ${summary.unrealizedPnlPct >= 0 ? "is-pos" : "is-neg"}`}>
                {fmtSignedPct(summary.unrealizedPnlPct)}
              </span>
            </div>
            <div className="pulse-pf-kpi">
              <span className="pulse-pf-kpi-label">{t("Realisiert", "Realized P&L")}</span>
              <strong className={`pulse-pf-kpi-val ${summary.realizedPnl >= 0 ? "is-pos" : "is-neg"}`}>
                {summary.realizedPnl >= 0 ? "+" : ""}
                {fmtMoney(summary.realizedPnl)}
              </strong>
              <span className="pulse-pf-kpi-sub">
                {positions.length} {t("Pos.", "pos.")} · {summary.activeWatchesCount} {t("Watch", "watch")}
              </span>
            </div>
          </div>

          {summary.sectorWeights.length > 0 && (
            <div className="pulse-pf-sectors">
              {summary.sectorWeights.map((sw) => {
                const over = account && sw.weightPct > account.maxSectorPct;
                return (
                  <span key={sw.sector} className={`pulse-pf-sector-chip${over ? " is-over" : ""}`}>
                    {sw.sector} {sw.weightPct.toFixed(0)}%
                  </span>
                );
              })}
            </div>
          )}

          {canEdit && (
            <div className="pulse-pf-toolbar">
              <button
                type="button"
                className="pulse-btn is-primary"
                onClick={() => onOpenTradeModal({ side: "buy" })}
              >
                <Plus size={13} />
                {t("Order buchen", "Log trade")}
              </button>
              <button
                type="button"
                className="pulse-btn"
                onClick={() => onOpenTradeModal({ side: "calibrate_cash", price: summary.cashBalance })}
              >
                <Wallet size={13} />
                {t("Bargeld / Transfer", "Cash / Transfer")}
              </button>
              <button
                type="button"
                className="pulse-btn"
                onClick={() => {
                  setInitCash(summary.cashBalance > 0 ? String(summary.cashBalance) : "");
                  setShowInitForm((v) => !v);
                }}
              >
                {t("Bestand importieren", "Batch import")}
              </button>
            </div>
          )}
        </section>
      )}

      {/* First-run onboarding or batch import */}
      {canEdit && (isEmptyPortfolio || showInitForm) && (
        <form className="pulse-pf-init-card" onSubmit={handleInitSubmit}>
          <div className="pulse-pf-init-head">
            <strong>{t("Echtes Depot & Bargeld importieren", "Import real holdings & cash")}</strong>
            {!isEmptyPortfolio && (
              <button type="button" className="pulse-link-reset" onClick={() => setShowInitForm(false)}>
                {t("Schließen", "Close")}
              </button>
            )}
          </div>
          <p className="pulse-email-hint">
            {t(
              "Tragen Sie Ihren aktuellen Barbestand und bestehende Positionen ein. Danach kennt die Strategie Ihren echten Bestand, T+1-Status und rechnet 100er-Lots automatisch aus.",
              "Enter your current broker cash and holdings. Once saved, the strategy and intraday watcher track your real positions, T+1 lockups, and exact 100-share lots.",
            )}
          </p>
          <label className="pulse-field">
            <span>{t("Aktuelles verfügbares Bargeld (¥)", "Current cash balance (¥)")}</span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={initCash}
              onChange={(e) => setInitCash(e.target.value)}
              placeholder="100000"
              required
            />
          </label>
          <div className="pulse-init-rows">
            {initRows.map((row, idx) => (
              <div key={idx} className="pulse-init-row">
                <input
                  type="text"
                  placeholder={t("Code (600406)", "Code")}
                  value={row.symbol}
                  onChange={(e) =>
                    setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, symbol: e.target.value } : r)))
                  }
                />
                <input
                  type="number"
                  placeholder={t("Stück", "Qty")}
                  value={row.quantity}
                  onChange={(e) =>
                    setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, quantity: e.target.value } : r)))
                  }
                />
                <input
                  type="number"
                  step="0.001"
                  placeholder={t("Einstand", "Avg cost")}
                  value={row.avgCost}
                  onChange={(e) =>
                    setInitRows((prev) => prev.map((r, i) => (i === idx ? { ...r, avgCost: e.target.value } : r)))
                  }
                />
                {initRows.length > 1 && (
                  <button
                    type="button"
                    className="pulse-icon-btn"
                    onClick={() => setInitRows((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={t("Zeile entfernen", "Remove row")}
                  >
                    <Trash size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="pulse-pf-init-foot">
            <button
              type="button"
              className="pulse-btn"
              onClick={() =>
                setInitRows((prev) => [
                  ...prev,
                  { symbol: "", name: "", sector: "", quantity: "", todayBoughtQty: "", avgCost: "", stopLoss: "", takeProfit: "" },
                ])
              }
            >
              <Plus size={12} />
              {t("Weitere Position", "Add row")}
            </button>
            <button type="submit" className="pulse-btn is-primary" disabled={busyKey === "init"}>
              <Check size={13} />
              {busyKey === "init" ? t("Importiere…", "Importing…") : t("Depot übernehmen", "Save initial portfolio")}
            </button>
          </div>
        </form>
      )}

      {/* Active Real Holdings */}
      <section className="pulse-pf-section">
        <div className="pulse-pf-sec-head">
          <h3 className="pulse-section-label">
            {t("Aktuelle Positionen", "Open positions")} ({positions.length})
          </h3>
        </div>
        {positions.length === 0 ? (
          <p className="pulse-no-report">{t("Noch keine offenen Positionen erfasst.", "No open positions recorded yet.")}</p>
        ) : (
          <div className="pulse-pf-list">
            {positions.map((p) => {
              const isEditing = editingSym === p.symbol;
              return (
                <div key={p.symbol} className={`pulse-pf-card${!p.watchEnabled ? " is-paused" : ""}`}>
                  <div className="pulse-pf-card-top">
                    <div className="pulse-pf-title">
                      <strong>{p.name}</strong>
                      <code className="pulse-code">{p.symbol}</code>
                      {p.sector && <span className="pulse-pf-tag">{p.sector}</span>}
                      {p.tPlusRule === 0 && <span className="pulse-pf-tag is-accent">T+0</span>}
                      {p.locked && <span className="pulse-pf-tag is-warn">{t("Gesperrt", "Locked")}</span>}
                      {!p.watchEnabled && <span className="pulse-pf-tag is-muted">{t("Watch aus", "Watch off")}</span>}
                    </div>
                    <div className="pulse-pf-pnl-col">
                      <span className={`pulse-pf-pnl-pct ${p.unrealizedPnl >= 0 ? "is-pos" : "is-neg"}`}>
                        {fmtSignedPct(p.unrealizedPnlPct)}
                      </span>
                      <span className={`pulse-pf-pnl-amt ${p.unrealizedPnl >= 0 ? "is-pos" : "is-neg"}`}>
                        {p.unrealizedPnl >= 0 ? "+" : ""}
                        {fmtMoney(p.unrealizedPnl)}
                      </span>
                    </div>
                  </div>

                  <div className="pulse-pf-metrics-row">
                    <span>
                      {t("Stück", "Qty")}: <strong>{p.totalQty}</strong>
                      {" · "}
                      {t("Verkaufbar", "Sellable")}: <strong className={p.sellableQty > 0 ? "is-pos" : "is-warn"}>{p.sellableQty}</strong>
                      {p.todayBoughtQty > 0 && <em className="pulse-t1-chip">T+1 锁 {p.todayBoughtQty}</em>}
                    </span>
                    <span>
                      {t("Einstand", "Cost")} <code>{fmtPx(p.avgCost, p.symbol, p.vehicle)}</code>
                      {" → "}
                      {t("Kurs", "Last")} <code>{fmtPx(p.lastPrice, p.symbol, p.vehicle)}</code>
                      {p.lastChangePct !== 0 && (
                        <small className={p.lastChangePct >= 0 ? "is-pos" : "is-neg"}>
                          {" "}({fmtSignedPct(p.lastChangePct)})
                        </small>
                      )}
                    </span>
                  </div>

                  <div className="pulse-pf-metrics-row is-sub">
                    <span>
                      {t("Anteil", "Weight")}: <strong>{p.weightPct.toFixed(1)}%</strong> ({fmtMoney(p.marketValue)})
                      {p.holdDays > 0 && ` · ${t("Gehalten", "Held")} ${p.holdDays}d`}
                    </span>
                    <span>
                      {t("Stop", "SL")}: <code className="is-neg">{fmtPx(p.stopLoss, p.symbol, p.vehicle)}</code>
                      {" / "}
                      {t("Ziel", "TP")}: <code className="is-pos">{fmtPx(p.takeProfit, p.symbol, p.vehicle)}</code>
                      {p.highWaterPrice > 0 && p.drawdownFromHighPct >= 1 && (
                        <span> · {t("Hoch", "High")} -{p.drawdownFromHighPct.toFixed(1)}%</span>
                      )}
                    </span>
                  </div>

                  {p.notes && <div className="pulse-pf-note">{p.notes}</div>}

                  {canEdit && (
                    <div className="pulse-pf-card-actions">
                      <button
                        type="button"
                        className="pulse-alert-btn"
                        onClick={() =>
                          onOpenTradeModal({
                            side: "buy",
                            symbol: p.symbol,
                            name: p.name,
                            vehicle: p.vehicle,
                            sector: p.sector,
                            price: p.lastPrice || p.avgCost,
                            stopLoss: p.stopLoss,
                            takeProfit: p.takeProfit,
                            tPlusRule: p.tPlusRule,
                          })
                        }
                      >
                        +{t("Kauf", "Buy")}
                      </button>
                      <button
                        type="button"
                        className="pulse-alert-btn is-ack"
                        onClick={() =>
                          onOpenTradeModal({
                            side: "sell",
                            symbol: p.symbol,
                            name: p.name,
                            vehicle: p.vehicle,
                            sector: p.sector,
                            price: p.lastPrice || p.avgCost,
                            quantity: p.sellableQty > 0 ? p.sellableQty : undefined,
                            tPlusRule: p.tPlusRule,
                          })
                        }
                      >
                        -{t("Verkauf", "Sell")}
                      </button>
                      <button type="button" className="pulse-alert-btn" onClick={() => openEditPos(p)}>
                        <PencilSimple size={12} />
                        {t("Regeln / Abgleich", "Rules / Calibrate")}
                      </button>
                      <button
                        type="button"
                        className="pulse-icon-btn"
                        disabled={busyKey !== null}
                        title={p.watchEnabled ? t("Live-Watch pausieren", "Pause live watch") : t("Live-Watch aktivieren", "Resume live watch")}
                        onClick={() => void handleTogglePosFlag(p, "watchEnabled")}
                      >
                        {p.watchEnabled ? <Bell size={13} /> : <BellSlash size={13} />}
                      </button>
                      <button
                        type="button"
                        className="pulse-icon-btn"
                        disabled={busyKey !== null}
                        title={p.locked ? t("Position entsperren (KI darf Verkauf vorschlagen)", "Unlock (allow AI sell/rotate)") : t("Position sperren (KI schlägt keinen Verkauf vor)", "Lock (prevent AI sell/rotate)")}
                        onClick={() => void handleTogglePosFlag(p, "locked")}
                      >
                        {p.locked ? <Lock size={13} /> : <LockOpen size={13} />}
                      </button>
                    </div>
                  )}

                  {isEditing && canEdit && (
                    <div className="pulse-pf-inline-edit">
                      <div className="pulse-modal-grid">
                        <label className="pulse-field">
                          <span>{t("Stop-Loss", "Stop-loss")}</span>
                          <input type="number" step="0.001" value={editStopLoss} onChange={(e) => setEditStopLoss(e.target.value)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Take-Profit", "Take-profit")}</span>
                          <input type="number" step="0.001" value={editTakeProfit} onChange={(e) => setEditTakeProfit(e.target.value)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Trailing-Rücksetzer %", "Trailing drawdown %")}</span>
                          <input type="number" step="0.1" value={editTrailing} onChange={(e) => setEditTrailing(e.target.value)} placeholder={String(account?.trailingDrawdownPct ?? 3.5)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Regel", "Settlement")}</span>
                          <select value={editTPlus} onChange={(e) => setEditTPlus(e.target.value === "0" ? "0" : "1")}>
                            <option value="1">T+1</option>
                            <option value="0">T+0</option>
                          </select>
                        </label>
                        <label className="pulse-field">
                          <span>{t("Sektor", "Sector")}</span>
                          <input type="text" value={editSector} onChange={(e) => setEditSector(e.target.value)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Notiz", "Notes")}</span>
                          <input type="text" value={editNotes} onChange={(e) => setEditNotes(e.target.value)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Stückzahl abgleichen (optional)", "Reconcile qty (optional)")}</span>
                          <input type="number" step="1" min="0" value={editCalQty} onChange={(e) => setEditCalQty(e.target.value)} placeholder={String(p.totalQty)} />
                        </label>
                        <label className="pulse-field">
                          <span>{t("Einstand abgleichen (optional)", "Reconcile avg cost (optional)")}</span>
                          <input type="number" step="0.001" min="0" value={editCalCost} onChange={(e) => setEditCalCost(e.target.value)} placeholder={fmtPx(p.avgCost, p.symbol, p.vehicle)} />
                        </label>
                      </div>
                      <div className="pulse-pf-inline-foot">
                        <button type="button" className="pulse-btn" onClick={() => setEditingSym(null)}>
                          {t("Abbrechen", "Cancel")}
                        </button>
                        <button
                          type="button"
                          className="pulse-btn is-primary"
                          disabled={busyKey !== null}
                          onClick={() => void handleSavePositionEdit(p)}
                        >
                          <Check size={12} />
                          {t("Speichern", "Save")}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Watchlist / Intraday Buy & Rotation Triggers */}
      <section className="pulse-pf-section">
        <div className="pulse-pf-sec-head">
          <h3 className="pulse-section-label">
            {t("Watchlist & Intraday-Trigger", "Watchlist & intraday triggers")} ({activeWatches.length})
          </h3>
          {canEdit && (
            <button type="button" className="pulse-link-reset" onClick={() => setShowAddWatch((v) => !v)}>
              {showAddWatch ? t("Schließen", "Close") : `+ ${t("Regel hinzufügen", "Add watch")}`}
            </button>
          )}
        </div>

        {canEdit && showAddWatch && (
          <form className="pulse-pf-inline-edit" onSubmit={handleAddWatch}>
            <div className="pulse-modal-grid">
              <label className="pulse-field">
                <span>{t("Code", "Symbol")}</span>
                <input type="text" value={wSymbol} onChange={(e) => setWSymbol(e.target.value)} placeholder="512400" required />
              </label>
              <label className="pulse-field">
                <span>{t("Name", "Name")}</span>
                <input type="text" value={wName} onChange={(e) => setWName(e.target.value)} placeholder={t("optional", "optional")} />
              </label>
              <label className="pulse-field">
                <span>{t("Kaufzone von", "Buy zone low")}</span>
                <input type="number" step="0.001" value={wBuyLow} onChange={(e) => setWBuyLow(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Kaufzone bis", "Buy zone high")}</span>
                <input type="number" step="0.001" value={wBuyHigh} onChange={(e) => setWBuyHigh(e.target.value)} required />
              </label>
              <label className="pulse-field">
                <span>{t("Stop-Loss", "Stop-loss")}</span>
                <input type="number" step="0.001" value={wStopLoss} onChange={(e) => setWStopLoss(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Take-Profit", "Take-profit")}</span>
                <input type="number" step="0.001" value={wTakeProfit} onChange={(e) => setWTakeProfit(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Zielgewichtung %", "Target %")}</span>
                <input type="number" step="1" min="0" max="100" value={wTargetPct} onChange={(e) => setWTargetPct(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Max. Gap-Up %", "Max gap-up %")}</span>
                <input type="number" step="0.5" min="0.5" value={wMaxGap} onChange={(e) => setWMaxGap(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Sektor", "Sector")}</span>
                <input type="text" value={wSector} onChange={(e) => setWSector(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Grund", "Reason")}</span>
                <input type="text" value={wReason} onChange={(e) => setWReason(e.target.value)} />
              </label>
            </div>
            <div className="pulse-pf-inline-foot">
              <button type="submit" className="pulse-btn is-primary" disabled={busyKey === "watch:add"}>
                <Check size={12} />
                {t("Watch speichern", "Save watch")}
              </button>
            </div>
          </form>
        )}

        {activeWatches.length === 0 ? (
          <p className="pulse-no-report">{t("Aktuell keine aktiven Intraday-Regeln.", "No active intraday watch rules right now.")}</p>
        ) : (
          <div className="pulse-pf-list">
            {activeWatches.map((w) => {
              const isSellWatch = w.kind === "sell_timing" || w.kind === "stop_loss" || w.kind === "take_profit";
              const isLive = w.status === "watching" || w.status === "triggered";
              const canLog = isLive && (!isSellWatch || heldSymSet.has(w.symbol));
              return (
                <div key={w.id} className={`pulse-pf-card is-watch status-${w.status}`}>
                  <div className="pulse-pf-card-top">
                    <div className="pulse-pf-title">
                      <strong>{w.name}</strong>
                      <code className="pulse-code">{w.symbol}</code>
                      <span className={`pulse-pf-tag status-${w.status}`}>{watchStatusText(w.status)}</span>
                      {w.source === "manual" && <span className="pulse-pf-tag">{t("Manuell", "Manual")}</span>}
                      {w.rotateFromSymbol && (
                        <span className="pulse-pf-tag is-accent">
                          {t("Tausch aus", "Rotate from")} {w.rotateFromName || w.rotateFromSymbol}
                        </span>
                      )}
                    </div>
                    {w.targetPositionPct > 0 && <span className="pulse-pf-weight">{w.targetPositionPct}%</span>}
                  </div>
                  <div className="pulse-pf-metrics-row is-sub">
                    <span>
                      {isSellWatch ? t("Verkaufszone", "Sell zone") : t("Kaufzone", "Buy zone")}:{" "}
                      <code>
                        {w.buyLow ? fmtPx(w.buyLow, w.symbol, w.vehicle) : "≤"}–{fmtPx(w.buyHigh, w.symbol, w.vehicle)}
                      </code>
                      {w.maxGapUpPct > 0 ? ` · Gap ≤ +${w.maxGapUpPct}%` : ""}
                    </span>
                    {(w.stopLoss || w.takeProfit) && (
                      <span>
                        {t("Stop", "SL")} <code>{fmtPx(w.stopLoss, w.symbol, w.vehicle)}</code> / {t("Ziel", "TP")}{" "}
                        <code>{fmtPx(w.takeProfit, w.symbol, w.vehicle)}</code>
                      </span>
                    )}
                  </div>
                  {(w.timingConfig?.note || w.reason) && (
                    <div className="pulse-pf-note">{w.timingConfig?.note || w.reason}</div>
                  )}
                  {canEdit && (
                    <div className="pulse-pf-card-actions">
                      {canLog && (
                        <button
                          type="button"
                          className="pulse-alert-btn is-ack"
                          onClick={() => onOpenTradeModal(presetFromWatch(w, snapshot))}
                        >
                          {isSellWatch ? t("Verkauf buchen", "Log sell") : t("Kauf buchen", "Log buy")}
                        </button>
                      )}
                      {isLive ? (
                        <button
                          type="button"
                          className="pulse-alert-btn"
                          disabled={busyKey !== null}
                          onClick={() => void handleWatchAction(w, "ignore_today")}
                        >
                          {t("Heute ignorieren", "Ignore today")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="pulse-alert-btn"
                          disabled={busyKey !== null}
                          onClick={() => void handleWatchAction(w, "resume")}
                        >
                          {t("Wieder aktivieren", "Resume")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="pulse-icon-btn"
                        disabled={busyKey !== null}
                        title={t("Regel löschen", "Delete rule")}
                        onClick={() => void handleWatchAction(w, "delete")}
                      >
                        <Trash size={13} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {historyWatches.length > 0 && (
          <div className="pulse-muted-section" style={{ marginTop: 8 }}>
            <button type="button" className="pulse-muted-toggle" onClick={() => setShowWatchHistory((v) => !v)}>
              {showWatchHistory ? <CaretDown size={13} /> : <CaretRight size={13} />}
              <span>
                {t("Verlauf", "History")} ({historyWatches.length})
              </span>
            </button>
            {showWatchHistory && (
              <div className="pulse-pf-list" style={{ marginTop: 6 }}>
                {historyWatches.map((w) => (
                  <div key={w.id} className={`pulse-pf-card is-watch status-${w.status}`} style={{ opacity: 0.72 }}>
                    <div className="pulse-pf-card-top">
                      <div className="pulse-pf-title">
                        <strong>{w.name}</strong>
                        <code className="pulse-code">{w.symbol}</code>
                        <span className={`pulse-pf-tag status-${w.status}`}>{watchStatusText(w.status)}</span>
                      </div>
                      {canEdit && (
                        <button
                          type="button"
                          className="pulse-icon-btn"
                          disabled={busyKey !== null}
                          title={t("Regel löschen", "Delete rule")}
                          onClick={() => void handleWatchAction(w, "delete")}
                        >
                          <Trash size={13} />
                        </button>
                      )}
                    </div>
                    {(w.timingConfig?.note || w.reason) && (
                      <div className="pulse-pf-note">{w.timingConfig?.note || w.reason}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Collapsible Recent Trades */}
      <section className="pulse-muted-section">
        <button type="button" className="pulse-muted-toggle" onClick={() => setShowTrades((v) => !v)}>
          {showTrades ? <CaretDown size={13} /> : <CaretRight size={13} />}
          <span>
            {t("Transaktionshistorie", "Trade ledger")} ({trades.length})
          </span>
        </button>
        {showTrades && (
          <div className="pulse-trade-list">
            {trades.length === 0 ? (
              <p className="pulse-no-report">{t("Noch keine Buchungen.", "No trades recorded yet.")}</p>
            ) : (
              trades.map((tr) => (
                <div key={tr.id} className="pulse-trade-row">
                  <div className="pulse-trade-main">
                    <span className={`pulse-pf-tag side-${tr.side}`}>{sideLabel(tr.side, t)}</span>
                    <span className="pulse-trade-date">{tr.tradeDate}</span>
                    {tr.symbol && (
                      <strong>
                        {tr.name || tr.symbol} <code>{tr.symbol}</code>
                      </strong>
                    )}
                    {tr.quantity > 0 && (
                      <span>
                        {tr.quantity} × {fmtPx(tr.price, tr.symbol, tr.vehicle)}
                      </span>
                    )}
                    {tr.fee > 0 && <span className="pulse-trade-fee">{t("Gebühr", "Fee")} ¥{tr.fee.toFixed(2)}</span>}
                    {tr.notes && <span className="pulse-trade-note">· {tr.notes}</span>}
                  </div>
                  <div className="pulse-trade-right">
                    {tr.amount !== 0 && (
                      <span className={tr.amount >= 0 ? "is-pos" : "is-neg"}>
                        {tr.amount >= 0 ? "+" : ""}
                        {fmtMoney(tr.amount)}
                      </span>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="pulse-icon-btn"
                        disabled={busyKey !== null}
                        title={t("Buchung widerrufen", "Undo trade")}
                        onClick={() => void handleDeleteTrade(tr.id)}
                      >
                        <Trash size={12} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      {/* Collapsible Account Risk & Fee Settings */}
      {canEdit && account && (
        <section className="pulse-muted-section">
          <button type="button" className="pulse-muted-toggle" onClick={openAccountCfg}>
            {showAccountCfg ? <CaretDown size={13} /> : <CaretRight size={13} />}
            <span>{t("Gebühren-, Risiko- & Rotationsparameter", "Fee, risk & rotation rules")}</span>
          </button>
          {showAccountCfg && (
            <form className="pulse-pf-inline-edit" onSubmit={handleSaveAccountCfg}>
              <div className="pulse-modal-grid">
                <label className="pulse-field">
                  <span>{t("Bargeld-Puffer (¥)", "Cash reserve buffer (¥)")}</span>
                  <input type="number" step="100" min="0" value={cfgReserve} onChange={(e) => setCfgReserve(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Max. Gesamtquote %", "Max total exposure %")}</span>
                  <input type="number" step="5" min="0" max="100" value={cfgMaxPos} onChange={(e) => setCfgMaxPos(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Max. Einzeltitel %", "Max single position %")}</span>
                  <input type="number" step="1" min="1" max="100" value={cfgMaxSingle} onChange={(e) => setCfgMaxSingle(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Max. Sektorquote %", "Max sector weight %")}</span>
                  <input type="number" step="1" min="1" max="100" value={cfgMaxSector} onChange={(e) => setCfgMaxSector(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Provision (‱, z. B. 2.5)", "Commission (bps, e.g. 2.5)")}</span>
                  <input type="number" step="0.1" min="0" value={cfgCommRate} onChange={(e) => setCfgCommRate(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Mindestprovision (¥)", "Min commission (¥)")}</span>
                  <input type="number" step="0.5" min="0" value={cfgMinComm} onChange={(e) => setCfgMinComm(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Min. Haltedauer Rotation (Tage)", "Rotation min hold days")}</span>
                  <input type="number" step="1" min="0" value={cfgRotDays} onChange={(e) => setCfgRotDays(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Trailing-Start ab Gewinn %", "Trailing start gain %")}</span>
                  <input type="number" step="0.5" min="1" value={cfgTrailAct} onChange={(e) => setCfgTrailAct(e.target.value)} />
                </label>
                <label className="pulse-field">
                  <span>{t("Trailing-Rücksetzer %", "Trailing drawdown %")}</span>
                  <input type="number" step="0.5" min="0.5" value={cfgTrailDd} onChange={(e) => setCfgTrailDd(e.target.value)} />
                </label>
                <label className="pulse-inline-check">
                  <input type="checkbox" checked={cfgEtfWaive} onChange={(e) => setCfgEtfWaive(e.target.checked)} />
                  <span>{t("ETF ohne Mindestprovision (免5)", "Waive ¥5 min fee on ETFs")}</span>
                </label>
              </div>
              <div className="pulse-pf-inline-foot">
                <button type="submit" className="pulse-btn is-primary" disabled={busyKey === "acc:cfg"}>
                  <Check size={12} />
                  {t("Parameter speichern", "Save rules")}
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
