"use client";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Check, WarningCircle, X } from "@phosphor-icons/react";
import { useT } from "../i18n";
import { api } from "../ui";
import {
  estimateAShareTradeFee,
  isAShareEtfSymbol,
  type PulseActionOrder,
  type PulsePortfolioAccount,
  type PulsePortfolioPosition,
  type PulsePortfolioSnapshot,
  type PulsePortfolioTradeSide,
  type PulsePortfolioWatch,
  type PulseSymbolLookupResponse,
  type PulseSymbolProfile,
} from "@/lib/pulse-shared";

export type TradeModalPreset = {
  side: PulsePortfolioTradeSide;
  symbol?: string;
  name?: string;
  vehicle?: string;
  sector?: string;
  price?: number;
  quantity?: number;
  stopLoss?: number | null;
  takeProfit?: number | null;
  tPlusRule?: 0 | 1;
  signalKey?: string;
  notes?: string;
  /** Optional linked Step 2 buy leg when executing a rotation (换仓) order. */
  nextRotationLeg?: {
    symbol: string;
    name: string;
    vehicle?: string;
    sector?: string;
    price?: number;
    targetPositionPct?: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    signalKey?: string;
    notes?: string;
  };
};

export function presetFromActionOrder(
  order: PulseActionOrder,
  snapshot: PulsePortfolioSnapshot | null,
): TradeModalPreset {
  const pos = snapshot?.positions.find((p) => p.symbol === order.symbol);
  const isRotate = order.side === "rotate" || (order.action.includes("换仓") && Boolean(order.rotateFromSymbol));
  if (isRotate && order.rotateFromSymbol) {
    const fromPos = snapshot?.positions.find((p) => p.symbol === order.rotateFromSymbol);
    const sellQty = order.rotateFromQty || fromPos?.sellableQty || 0;
    const sellPx = order.rotateFromPrice || fromPos?.lastPrice || fromPos?.avgCost || 0;
    return {
      side: "sell",
      symbol: order.rotateFromSymbol,
      name: order.rotateFromName || fromPos?.name || order.rotateFromSymbol,
      vehicle: fromPos?.vehicle || (isAShareEtfSymbol(order.rotateFromSymbol) ? "行业ETF" : "主板个股"),
      sector: fromPos?.sector || "",
      price: sellPx > 0 ? sellPx : undefined,
      quantity: sellQty > 0 ? sellQty : undefined,
      tPlusRule: fromPos?.tPlusRule ?? 1,
      signalKey: order.key,
      notes: `换仓卖出 → 切入 ${order.name} (${order.symbol})`,
      nextRotationLeg: {
        symbol: order.symbol,
        name: order.name,
        vehicle: order.vehicle,
        sector: order.sector,
        price: order.suggestedPrice || order.currentPrice,
        targetPositionPct: order.targetPositionPct,
        stopLoss: order.stopLoss ?? null,
        takeProfit: order.takeProfit ?? null,
        signalKey: order.key,
        notes: `换仓买入 ← 自 ${order.rotateFromName || order.rotateFromSymbol}`,
      },
    };
  }

  const isSell =
    order.side === "sell" ||
    order.action.includes("卖") ||
    order.action.includes("止损") ||
    order.action.includes("止盈") ||
    order.action.includes("减仓");

  if (isSell) {
    const sellable = order.sellableQty ?? pos?.sellableQty ?? 0;
    const defaultQty = order.suggestedQty && order.suggestedQty > 0 ? order.suggestedQty : sellable;
    return {
      side: "sell",
      symbol: order.symbol,
      name: order.name || pos?.name || order.symbol,
      vehicle: order.vehicle || pos?.vehicle,
      sector: order.sector || pos?.sector,
      price: order.suggestedPrice || order.currentPrice || pos?.lastPrice || undefined,
      quantity: defaultQty > 0 ? defaultQty : undefined,
      tPlusRule: pos?.tPlusRule ?? 1,
      signalKey: order.key,
      notes: order.plainReason || order.action,
    };
  }

  return {
    side: "buy",
    symbol: order.symbol,
    name: order.name,
    vehicle: order.vehicle,
    sector: order.sector,
    price: order.suggestedPrice || order.currentPrice || undefined,
    quantity: order.suggestedQty && order.suggestedQty > 0 ? order.suggestedQty : undefined,
    stopLoss: order.stopLoss ?? null,
    takeProfit: order.takeProfit ?? null,
    tPlusRule: pos?.tPlusRule ?? 1,
    signalKey: order.key,
    notes: order.plainReason || order.action,
  };
}

export function presetFromWatch(watch: PulsePortfolioWatch, snapshot: PulsePortfolioSnapshot | null): TradeModalPreset {
  const isSell = watch.kind === "sell_timing" || watch.kind === "stop_loss" || watch.kind === "take_profit";
  const pos = snapshot?.positions.find((p) => p.symbol === watch.symbol);
  if (isSell) {
    const refPx = watch.lastTriggerPrice || pos?.lastPrice || watch.buyHigh || watch.buyLow || 0;
    let qty: number | undefined = pos && pos.sellableQty > 0 ? pos.sellableQty : undefined;
    const ratio = watch.timingConfig?.sellRatioPct;
    if (qty && ratio && ratio > 0 && ratio < 99) {
      const lots = Math.floor((qty * (ratio / 100)) / 100) * 100;
      qty = lots >= 100 ? Math.min(qty, lots) : qty;
    }
    return {
      side: "sell",
      symbol: watch.symbol,
      name: watch.name || pos?.name,
      vehicle: watch.vehicle || pos?.vehicle,
      sector: watch.sector || pos?.sector,
      price: refPx > 0 ? refPx : undefined,
      quantity: qty,
      tPlusRule: pos?.tPlusRule ?? 1,
      notes: watch.timingConfig?.note || watch.reason || "择时卖点触发卖出",
    };
  }
  const refPx = watch.lastTriggerPrice || watch.buyHigh || watch.buyLow || 0;
  let qty: number | undefined;
  if (refPx > 0 && snapshot) {
    const eq = snapshot.summary.totalEquity;
    const avail = snapshot.summary.availableCash;
    const targetAmt = watch.targetPositionPct > 0 && eq > 0 ? (eq * watch.targetPositionPct) / 100 : avail;
    const budget = Math.min(avail, targetAmt > 0 ? targetAmt : avail);
    const lots = Math.floor(budget / (refPx * 100));
    if (lots > 0) qty = lots * 100;
  }
  return {
    side: "buy",
    symbol: watch.symbol,
    name: watch.name,
    vehicle: watch.vehicle,
    sector: watch.sector,
    price: refPx > 0 ? refPx : undefined,
    quantity: qty,
    stopLoss: watch.stopLoss,
    takeProfit: watch.takeProfit,
    notes: watch.timingConfig?.note || watch.reason || "盯盘触发买入",
  };
}

function todayShanghaiDate(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function fmtPrice(v: number, isEtf: boolean): string {
  if (!Number.isFinite(v) || v <= 0) return "";
  return v.toFixed(isEtf ? 3 : 2);
}

export function PulseTradeModal({
  open,
  workspaceId,
  trackId,
  snapshot,
  preset,
  onClose,
  onSaved,
  notify,
}: {
  open: boolean;
  workspaceId: string;
  trackId: string;
  snapshot: PulsePortfolioSnapshot | null;
  preset: TradeModalPreset | null;
  onClose: () => void;
  onSaved: (next: PulsePortfolioSnapshot) => void;
  notify: (msg: string) => void;
}) {
  const t = useT();
  const [side, setSide] = useState<PulsePortfolioTradeSide>("buy");
  const [symbol, setSymbol] = useState("");
  const [name, setName] = useState("");
  const [vehicle, setVehicle] = useState("");
  const [sector, setSector] = useState("");
  const [priceStr, setPriceStr] = useState("");
  const [qtyStr, setQtyStr] = useState("");
  const [feeStr, setFeeStr] = useState("");
  const [amountStr, setAmountStr] = useState("");
  const [tradeDate, setTradeDate] = useState(() => todayShanghaiDate());
  const [stopLossStr, setStopLossStr] = useState("");
  const [takeProfitStr, setTakeProfitStr] = useState("");
  const [tPlusRule, setTPlusRule] = useState<0 | 1>(1);
  const [signalKey, setSignalKey] = useState("");
  const [notes, setNotes] = useState("");
  const [allowOverSell, setAllowOverSell] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [pendingNextLeg, setPendingNextLeg] = useState<TradeModalPreset["nextRotationLeg"] | null>(null);
  const [rotationStep, setRotationStep] = useState<0 | 1 | 2>(0);
  const [resolvedProfile, setResolvedProfile] = useState<PulseSymbolProfile | null>(null);
  const [showMetaFields, setShowMetaFields] = useState(false);

  useEffect(() => {
    if (!open) return;
    const p = preset || { side: "buy" as const };
    const isEtf = isAShareEtfSymbol(p.symbol || "", p.vehicle || "");
    setSide(p.side);
    setSymbol(p.symbol || "");
    setName(p.name || "");
    setVehicle(p.vehicle || (p.symbol ? (isEtf ? "行业ETF" : "主板个股") : ""));
    setSector(p.sector || "");
    setPriceStr(p.price && p.price > 0 ? fmtPrice(p.price, isEtf) : "");
    setQtyStr(p.quantity && p.quantity > 0 ? String(p.quantity) : "");
    setFeeStr("");
    setAmountStr(p.side === "deposit" || p.side === "withdraw" || p.side === "dividend" || p.side === "calibrate_cash" ? (p.price ? String(p.price) : "") : "");
    setTradeDate(todayShanghaiDate());
    setStopLossStr(p.stopLoss && p.stopLoss > 0 ? fmtPrice(p.stopLoss, isEtf) : "");
    setTakeProfitStr(p.takeProfit && p.takeProfit > 0 ? fmtPrice(p.takeProfit, isEtf) : "");
    setTPlusRule(p.tPlusRule ?? 1);
    setSignalKey(p.signalKey || "");
    setNotes(p.notes || "");
    setAllowOverSell(false);
    setErrorMsg("");
    setPendingNextLeg(p.nextRotationLeg || null);
    setRotationStep(p.nextRotationLeg ? 1 : 0);
    setResolvedProfile(null);
    setShowMetaFields(false);
  }, [open, preset]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const normalizedSym = symbol.trim().toUpperCase().replace(/^(SH|SZ|BJ)/i, "").replace(/\.(SH|SZ|BJ)$/i, "");
  const matchedPos: PulsePortfolioPosition | undefined = useMemo(
    () => snapshot?.positions.find((p) => p.symbol === normalizedSym),
    [snapshot, normalizedSym],
  );

  // Instant 6-digit symbol auto-lookup (fills name, sector, vehicle, live price & default SL/TP)
  useEffect(() => {
    if (!open || !/^\d{6}$/.test(normalizedSym)) {
      setResolvedProfile(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api<PulseSymbolLookupResponse>(
          `/api/pulse/portfolio/lookup?workspaceId=${encodeURIComponent(workspaceId)}&symbols=${encodeURIComponent(normalizedSym)}`,
        );
        if (!alive || !res.available || !res.items[0]) return;
        const prof = res.items[0];
        setResolvedProfile(prof);
        setName((cur) => (cur.trim() && cur.trim() !== normalizedSym ? cur : prof.name || cur));
        setSector((cur) => (cur.trim() ? cur : prof.sector || cur));
        setVehicle((cur) => (cur.trim() ? cur : prof.vehicle || cur));
        if (prof.lastPrice > 0) {
          const isEtf = isAShareEtfSymbol(prof.symbol, prof.vehicle);
          setPriceStr((cur) => (cur.trim() ? cur : fmtPrice(prof.lastPrice, isEtf)));
        }
      } catch {
        // Silent fallback: backend also enriches on submit
      }
    }, 180);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [open, workspaceId, normalizedSym, side]);
  const acc: PulsePortfolioAccount | undefined = snapshot?.account;

  const numPrice = Number(priceStr) || 0;
  const numQty = Number(qtyStr) || 0;
  const numAmount = Number(amountStr) || 0;
  const gross = numPrice > 0 && numQty > 0 ? Math.round(numPrice * numQty * 100) / 100 : 0;

  const autoFee = useMemo(() => {
    if ((side !== "buy" && side !== "sell") || gross <= 0) return 0;
    return estimateAShareTradeFee({
      side,
      symbol: normalizedSym,
      vehicle: vehicle || matchedPos?.vehicle || "",
      amount: gross,
      commissionRate: acc?.commissionRate,
      minCommission: acc?.minCommission,
      etfWaiveMinFee: acc?.etfWaiveMinFee,
      stampDutyRate: acc?.stampDutyRate,
      transferFeeRate: acc?.transferFeeRate,
    });
  }, [side, gross, normalizedSym, vehicle, matchedPos, acc]);

  const effectiveFee = feeStr.trim() !== "" ? Math.max(0, Number(feeStr) || 0) : autoFee;
  const netCashDelta =
    side === "buy"
      ? -(gross + effectiveFee)
      : side === "sell"
        ? gross - effectiveFee
        : side === "deposit" || side === "dividend"
          ? numAmount
          : side === "withdraw"
            ? -numAmount
            : 0;

  const sellableQty = matchedPos ? (tPlusRule === 0 ? matchedPos.totalQty : matchedPos.sellableQty) : 0;
  const t1Warning =
    side === "sell" &&
    matchedPos &&
    tradeDate === todayShanghaiDate() &&
    numQty > sellableQty + 0.0001;
  const lotWarning =
    side === "buy" && numQty > 0 && numQty % 100 !== 0;
  const cashWarning =
    side === "buy" && snapshot && gross + effectiveFee > snapshot.account.cashBalance + 0.01;

  if (!open || typeof document === "undefined") return null;

  const isTradeSide = side === "buy" || side === "sell";
  const isCashSide = side === "deposit" || side === "withdraw" || side === "calibrate_cash" || side === "dividend";
  const isCalibratePos = side === "calibrate_position";
  const isSplit = side === "split";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        workspaceId,
        trackId,
        side,
        tradeDate,
        notes: notes.trim(),
        signalKey: signalKey.trim(),
      };
      if (isTradeSide) {
        if (!normalizedSym) throw new Error(t("Bitte Symbol eingeben.", "Please enter a stock/ETF code."));
        if (numPrice <= 0 || numQty <= 0) throw new Error(t("Preis und Menge müssen > 0 sein.", "Price and quantity must be > 0."));
        payload.symbol = normalizedSym;
        payload.name = name.trim() || matchedPos?.name || normalizedSym;
        payload.vehicle = vehicle.trim() || matchedPos?.vehicle || (isAShareEtfSymbol(normalizedSym) ? "行业ETF" : "主板个股");
        payload.sector = sector.trim() || matchedPos?.sector || "";
        payload.price = numPrice;
        payload.quantity = numQty;
        if (feeStr.trim() !== "") payload.fee = Math.max(0, Number(feeStr) || 0);
        payload.tPlusRule = tPlusRule;
        payload.allowOverSell = allowOverSell;
        if (side === "buy") {
          if (stopLossStr.trim()) payload.stopLoss = Number(stopLossStr);
          if (takeProfitStr.trim()) payload.takeProfit = Number(takeProfitStr);
        }
      } else if (isCashSide) {
        if (numAmount < 0 || (side !== "calibrate_cash" && numAmount <= 0)) {
          throw new Error(t("Bitte gültigen Betrag eingeben.", "Please enter a valid amount."));
        }
        payload.price = numAmount;
        payload.amount = numAmount;
        if (side === "dividend" && normalizedSym) {
          payload.symbol = normalizedSym;
          payload.name = name.trim() || matchedPos?.name || normalizedSym;
        }
      } else if (isCalibratePos) {
        if (!normalizedSym) throw new Error(t("Bitte Symbol eingeben.", "Please enter a stock/ETF code."));
        payload.symbol = normalizedSym;
        payload.name = name.trim() || matchedPos?.name || normalizedSym;
        payload.vehicle = vehicle.trim() || matchedPos?.vehicle || (isAShareEtfSymbol(normalizedSym) ? "行业ETF" : "主板个股");
        payload.sector = sector.trim() || matchedPos?.sector || "";
        payload.quantity = Math.max(0, numQty);
        payload.price = Math.max(0, numPrice);
        payload.tPlusRule = tPlusRule;
        if (stopLossStr.trim()) payload.stopLoss = Number(stopLossStr);
        if (takeProfitStr.trim()) payload.takeProfit = Number(takeProfitStr);
      } else if (isSplit) {
        if (!normalizedSym || numQty <= 0) throw new Error(t("Symbol und Bonusmenge erforderlich.", "Symbol and bonus share quantity are required."));
        payload.symbol = normalizedSym;
        payload.name = name.trim() || matchedPos?.name || normalizedSym;
        payload.quantity = numQty;
        payload.price = 0;
      }

      const res = await api<{ snapshot: PulsePortfolioSnapshot }>("/api/pulse/portfolio/trades", payload);
      onSaved(res.snapshot);

      // If this was Step 1 of a 2-step rotation, advance directly into Step 2 (buy new leg) with updated cash!
      if (rotationStep === 1 && pendingNextLeg) {
        const leg = pendingNextLeg;
        const nextIsEtf = isAShareEtfSymbol(leg.symbol, leg.vehicle || "");
        const refPx = leg.price || 0;
        let nextQty = 0;
        if (refPx > 0) {
          const avail = res.snapshot.summary.availableCash;
          const eq = res.snapshot.summary.totalEquity;
          const targetAmt = leg.targetPositionPct && eq > 0 ? (eq * leg.targetPositionPct) / 100 : avail;
          const budget = Math.min(avail, targetAmt > 0 ? targetAmt : avail);
          nextQty = Math.floor(budget / (refPx * 100)) * 100;
        }
        setSide("buy");
        setSymbol(leg.symbol);
        setName(leg.name);
        setVehicle(leg.vehicle || (nextIsEtf ? "行业ETF" : "主板个股"));
        setSector(leg.sector || "");
        setPriceStr(refPx > 0 ? fmtPrice(refPx, nextIsEtf) : "");
        setQtyStr(nextQty > 0 ? String(nextQty) : "");
        setFeeStr("");
        setStopLossStr(leg.stopLoss && leg.stopLoss > 0 ? fmtPrice(leg.stopLoss, nextIsEtf) : "");
        setTakeProfitStr(leg.takeProfit && leg.takeProfit > 0 ? fmtPrice(leg.takeProfit, nextIsEtf) : "");
        setTPlusRule(1);
        setSignalKey(leg.signalKey || "");
        setNotes(leg.notes || "");
        setPendingNextLeg(null);
        setRotationStep(2);
        notify(t("Schritt 1 (Verkauf) verbucht. Jetzt Schritt 2 (Kauf) erfassen.", "Step 1 (Sell) recorded — ready for Step 2 (Buy) with updated cash."));
        return;
      }

      notify(t("Buchung gespeichert & Depot aktualisiert.", "Trade recorded & portfolio updated."));
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t("Speichern fehlgeschlagen.", "Failed to save trade."));
    } finally {
      setSaving(false);
    }
  };

  const quickBuyLot = (lots: number) => setQtyStr(String(Math.max(100, lots * 100)));
  const quickBuyMax = () => {
    if (!snapshot || numPrice <= 0) return;
    const lots = Math.floor(snapshot.summary.availableCash / (numPrice * 100 * 1.001));
    if (lots > 0) setQtyStr(String(lots * 100));
  };

  return createPortal(
    <div className="pulse-modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="pulse-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={t("Transaktion erfassen", "Record trade")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pulse-modal-head">
          <div className="pulse-modal-title-group">
            <h3>
              {rotationStep === 1
                ? t("Umschichtung · Schritt 1/2: Altposition verkaufen", "Rotation · Step 1/2: Sell old leg")
                : rotationStep === 2
                  ? t("Umschichtung · Schritt 2/2: Zielposition kaufen", "Rotation · Step 2/2: Buy new leg")
                  : t("Transaktion / Buchung erfassen", "Log fill / adjustment")}
            </h3>
            {snapshot && (
              <span className="pulse-modal-cash">
                {t("Verfügbares Bargeld", "Cash")}: ¥{snapshot.account.cashBalance.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
            )}
          </div>
          <button type="button" className="pulse-icon-btn" onClick={onClose} aria-label={t("Schließen", "Close")}>
            <X size={16} />
          </button>
        </div>

        <div className="pulse-trade-side-tabs" role="tablist">
          {(
            [
              ["buy", t("Kauf", "Buy")],
              ["sell", t("Verkauf", "Sell")],
              ["deposit", t("Einzahlung", "Deposit")],
              ["withdraw", t("Auszahlung", "Withdraw")],
              ["dividend", t("Dividende", "Dividend")],
              ["split", t("Bonusaktien", "Split")],
              ["calibrate_cash", t("Bargeld abgleichen", "Calibrate cash")],
              ["calibrate_position", t("Position abgleichen", "Calibrate pos.")],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              role="tab"
              aria-selected={side === val}
              className={`pulse-side-pill side-${val}${side === val ? " is-active" : ""}`}
              onClick={() => {
                setSide(val);
                setErrorMsg("");
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <form className="pulse-modal-form" onSubmit={handleSubmit}>
          {(isTradeSide || isCalibratePos || isSplit || side === "dividend") && (
            <>
              <div className="pulse-modal-grid">
                <label className="pulse-field">
                  <span>
                    {t("Wertpapiercode", "Symbol")}
                    {side === "dividend" ? ` (${t("optional", "optional")})` : ""}
                  </span>
                  <input
                    type="text"
                    value={symbol}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setSymbol(nextVal);
                      if (nextVal.trim().replace(/^(SH|SZ|BJ)/i, "") !== normalizedSym) {
                        setName("");
                        setSector("");
                      }
                    }}
                    placeholder="600406 / 512400"
                    required={side !== "dividend"}
                  />
                </label>
                <label className="pulse-field">
                  <span>{t("Handelsdatum", "Trade date")}</span>
                  <input
                    type="date"
                    value={tradeDate}
                    onChange={(e) => setTradeDate(e.target.value)}
                    required
                  />
                </label>
              </div>
              <div className="pulse-sym-auto-row">
                <div className="pulse-sym-auto-info">
                  {resolvedProfile?.found ? (
                    <>
                      <strong>{name || resolvedProfile.name}</strong>
                      {(sector || resolvedProfile.sector) && (
                        <span className="ic-tag">{sector || resolvedProfile.sector}</span>
                      )}
                      <span className={resolvedProfile.changePct >= 0 ? "is-up" : "is-down"}>
                        ¥{fmtPrice(resolvedProfile.lastPrice, isAShareEtfSymbol(resolvedProfile.symbol, resolvedProfile.vehicle))}
                      </span>
                    </>
                  ) : matchedPos ? (
                    <>
                      <strong>{matchedPos.name}</strong>
                      {matchedPos.sector && <span className="ic-tag">{matchedPos.sector}</span>}
                    </>
                  ) : name ? (
                    <>
                      <strong>{name}</strong>
                      {sector && <span className="ic-tag">{sector}</span>}
                    </>
                  ) : (
                    <span className="ic-muted">
                      {t("Name & Sektor werden nach 6-stelligem Code automatisch erkannt", "Name & sector auto-fill from 6-digit code")}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="pulse-link-btn"
                  onClick={() => setShowMetaFields((v) => !v)}
                >
                  {showMetaFields ? t("Ausblenden", "Hide") : t("Name/Sektor ändern", "Edit name/sector")}
                </button>
              </div>
              {showMetaFields && (
                <div className="pulse-modal-grid">
                  <label className="pulse-field">
                    <span>{t("Name", "Name")}</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={matchedPos?.name || resolvedProfile?.name || t("z. B. NARI Tech", "e.g. NARI Tech")}
                    />
                  </label>
                  <label className="pulse-field">
                    <span>{t("Sektor", "Sector")}</span>
                    <input
                      type="text"
                      value={sector}
                      onChange={(e) => setSector(e.target.value)}
                      placeholder={matchedPos?.sector || resolvedProfile?.sector || t("z. B. Stromnetz / ETF", "e.g. Grid / ETF")}
                    />
                  </label>
                </div>
              )}
            </>
          )}

          {isTradeSide && (
            <>
              {side === "sell" && matchedPos && (
                <div className="pulse-t1-banner">
                  <span>
                    {t("Bestand", "Held")}: <strong>{matchedPos.totalQty}</strong>
                    {" · "}
                    {t("Heute verkaufbar", "Sellable today")}: <strong className="is-ok">{sellableQty}</strong>
                    {matchedPos.todayBoughtQty > 0 && (
                      <>
                        {" · "}
                        <span className="is-warn">
                          {t("T+1 gesperrt", "T+1 locked")}: {matchedPos.todayBoughtQty}
                        </span>
                      </>
                    )}
                  </span>
                  <div className="pulse-quick-qty">
                    {sellableQty >= 200 && (
                      <button type="button" onClick={() => setQtyStr(String(Math.floor(sellableQty / 200) * 100))}>
                        1/2
                      </button>
                    )}
                    {sellableQty > 0 && (
                      <button type="button" onClick={() => setQtyStr(String(sellableQty))}>
                        {t("Alle verkaufbaren", "All sellable")}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="pulse-modal-grid">
                <label className="pulse-field">
                  <span>{t("Ausführungspreis", "Fill price")}</span>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={priceStr}
                    onChange={(e) => setPriceStr(e.target.value)}
                    placeholder="0.00"
                    required
                  />
                </label>
                <label className="pulse-field">
                  <span>{t("Stückzahl", "Quantity (shares)")}</span>
                  <input
                    type="number"
                    step="100"
                    min="0"
                    value={qtyStr}
                    onChange={(e) => setQtyStr(e.target.value)}
                    placeholder="100"
                    required
                  />
                  {side === "buy" && (
                    <div className="pulse-quick-qty">
                      <button type="button" onClick={() => quickBuyLot(1)}>100</button>
                      <button type="button" onClick={() => quickBuyLot(5)}>500</button>
                      <button type="button" onClick={() => quickBuyLot(10)}>1000</button>
                      {numPrice > 0 && snapshot && (
                        <button type="button" onClick={quickBuyMax}>{t("Max. bar", "Max cash")}</button>
                      )}
                    </div>
                  )}
                </label>
                <label className="pulse-field">
                  <span>
                    {t("Gebühr (leer = auto)", "Fee (blank = auto)")}
                    {autoFee > 0 ? ` ≈ ¥${autoFee.toFixed(2)}` : ""}
                  </span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={feeStr}
                    onChange={(e) => setFeeStr(e.target.value)}
                    placeholder={autoFee > 0 ? autoFee.toFixed(2) : "0.00"}
                  />
                </label>
                <label className="pulse-field">
                  <span>{t("Abwicklungsregel", "Settlement")}</span>
                  <select value={String(tPlusRule)} onChange={(e) => setTPlusRule(e.target.value === "0" ? 0 : 1)}>
                    <option value="1">T+1 ({t("Standard A-Aktien / ETF", "Standard A-share")})</option>
                    <option value="0">T+0 ({t("Cross-Border / Rohstoff-ETF", "T+0 ETF")})</option>
                  </select>
                </label>
              </div>

              {side === "buy" && (
                <div className="pulse-modal-grid">
                  <label className="pulse-field">
                    <span>{t("Stop-Loss (optional)", "Stop-loss (optional)")}</span>
                    <input
                      type="number"
                      step="0.001"
                      min="0"
                      value={stopLossStr}
                      onChange={(e) => setStopLossStr(e.target.value)}
                      placeholder={t("Wird direkt ins Monitoring übernommen", "Auto-synced to live watch")}
                    />
                  </label>
                  <label className="pulse-field">
                    <span>{t("Take-Profit (optional)", "Take-profit (optional)")}</span>
                    <input
                      type="number"
                      step="0.001"
                      min="0"
                      value={takeProfitStr}
                      onChange={(e) => setTakeProfitStr(e.target.value)}
                      placeholder={t("Zielpreis für Teilgewinnmitnahme", "Target trim price")}
                    />
                  </label>
                </div>
              )}

              {gross > 0 && (
                <div className="pulse-trade-summary-strip">
                  <span>{t("Volumen", "Gross")}: <strong>¥{gross.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong></span>
                  <span>{t("Gebühr", "Fee")}: <strong>¥{effectiveFee.toFixed(2)}</strong></span>
                  <span>
                    {t("Cash-Effekt", "Net cash")}:{" "}
                    <strong className={netCashDelta >= 0 ? "is-pos" : "is-neg"}>
                      {netCashDelta >= 0 ? "+" : ""}¥{netCashDelta.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </strong>
                  </span>
                </div>
              )}

              {lotWarning && (
                <div className="pulse-modal-warn">
                  <WarningCircle size={14} />
                  <span>{t("Hinweis: A-Aktien-Käufe erfolgen regulär in 100er-Lots.", "Note: A-share buys normally require 100-share lots.")}</span>
                </div>
              )}
              {cashWarning && (
                <div className="pulse-modal-warn">
                  <WarningCircle size={14} />
                  <span>{t("Betrag übersteigt den gebuchten Barbestand — falls Sie erst eingezahlt oder verkauft haben, bitte zuerst buchen.", "Exceeds recorded cash balance — record deposit or sell first if needed.")}</span>
                </div>
              )}
              {t1Warning && (
                <div className="pulse-modal-warn is-err">
                  <WarningCircle size={14} />
                  <div>
                    <div>
                      {t("T+1-Sperre: Heute maximal {0} Stück verkaufbar.", "T+1 guard: max {0} shares sellable today.").replace("{0}", String(sellableQty))}
                    </div>
                    <label className="pulse-inline-check">
                      <input type="checkbox" checked={allowOverSell} onChange={(e) => setAllowOverSell(e.target.checked)} />
                      <span>{t("T+1-Prüfung für diese Buchung überschreiben", "Override T+1 check for this entry")}</span>
                    </label>
                  </div>
                </div>
              )}
            </>
          )}

          {isCashSide && (
            <div className="pulse-modal-grid">
              <label className="pulse-field">
                <span>
                  {side === "calibrate_cash"
                    ? t("Neuer exakter Bargeldbestand (¥)", "Exact broker cash balance (¥)")
                    : t("Betrag (¥)", "Amount (¥)")}
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                  placeholder="50000.00"
                  required
                />
              </label>
              {side !== "dividend" && (
                <label className="pulse-field">
                  <span>{t("Datum", "Date")}</span>
                  <input type="date" value={tradeDate} onChange={(e) => setTradeDate(e.target.value)} required />
                </label>
              )}
            </div>
          )}

          {isCalibratePos && (
            <div className="pulse-modal-grid">
              <label className="pulse-field">
                <span>{t("Ziel-Stückzahl (0 = Position schließen)", "Exact share qty (0 = closed)")}</span>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={qtyStr}
                  onChange={(e) => setQtyStr(e.target.value)}
                  required
                />
              </label>
              <label className="pulse-field">
                <span>{t("Durchschnittlicher Einstandspreis", "Broker avg cost")}</span>
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  value={priceStr}
                  onChange={(e) => setPriceStr(e.target.value)}
                  required
                />
              </label>
              <label className="pulse-field">
                <span>{t("Stop-Loss (optional)", "Stop-loss (optional)")}</span>
                <input type="number" step="0.001" min="0" value={stopLossStr} onChange={(e) => setStopLossStr(e.target.value)} />
              </label>
              <label className="pulse-field">
                <span>{t("Take-Profit (optional)", "Take-profit (optional)")}</span>
                <input type="number" step="0.001" min="0" value={takeProfitStr} onChange={(e) => setTakeProfitStr(e.target.value)} />
              </label>
            </div>
          )}

          {isSplit && (
            <label className="pulse-field">
              <span>{t("Erhaltene Bonus-/Split-Aktien (Stück)", "Bonus / split shares received")}</span>
              <input
                type="number"
                step="1"
                min="1"
                value={qtyStr}
                onChange={(e) => setQtyStr(e.target.value)}
                required
              />
            </label>
          )}

          <label className="pulse-field">
            <span>{t("Notiz (optional)", "Notes (optional)")}</span>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("z. B. Limit-Order über Broker-App", "e.g. Limit fill in broker app")}
            />
          </label>

          {errorMsg && <div className="pulse-modal-error">{errorMsg}</div>}

          <div className="pulse-modal-foot">
            <button type="button" className="pulse-btn" onClick={onClose} disabled={saving}>
              {t("Abbrechen", "Cancel")}
            </button>
            <button type="submit" className="pulse-btn is-primary" disabled={saving || (Boolean(t1Warning) && !allowOverSell)}>
              {rotationStep === 1 ? (
                <>
                  <span>{saving ? t("Speichere…", "Saving…") : t("Verkauf buchen → weiter zu Kauf", "Record sell → Step 2 buy")}</span>
                  <ArrowRight size={14} />
                </>
              ) : (
                <>
                  <Check size={14} />
                  <span>{saving ? t("Speichere…", "Saving…") : t("Buchung bestätigen", "Confirm & save")}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
