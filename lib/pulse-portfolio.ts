import { z } from "zod";
import { all, id, one, run, transaction } from "./db";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import { ct } from "./content-locale";
import type { Identity } from "./types";
import type { PulseTokenAuth, TrackRow } from "./pulse";
import {
  estimateAShareTradeFee,
  isAShareEtfSymbol,
  PULSE_PORTFOLIO_TRADE_SIDES,
  PULSE_PORTFOLIO_WATCH_KINDS,
  PULSE_PORTFOLIO_WATCH_STATUSES,
  PULSE_REVIEW_KINDS,
  type PulseActionOrder,
  type PulseIntradayReevalStatus,
  type PulseMetric,
  type PulseNewsSearchResponse,
  type PulseNewsStatsResponse,
  type PulsePortfolioAccount,
  type PulsePerformanceBenchmarkKey,
  type PulsePerformanceBenchmarkPoint,
  type PulsePerformanceBenchmarkSeries,
  type PulsePerformancePoint,
  type PulsePerformanceSymbolRow,
  type PulsePortfolioPerformanceResponse,
  type PulsePortfolioPosition,
  type PulsePortfolioSnapshot,
  type PulsePortfolioTrade,
  type PulsePortfolioTradeSide,
  type PulsePortfolioWatch,
  type PulsePortfolioWatchKind,
  type PulsePortfolioWatchStatus,
  type PulseReviewDetail,
  type PulseReviewKind,
  type PulseReviewListResponse,
  type PulseReviewSummary,
  type PulseReviewTriggerStatus,
  type PulseStockInspectionResponse,
  type PulseSymbolLookupResponse,
  type PulseSymbolProfile,
  type PulseWatchTimingConfig,
} from "./pulse-shared";

const uuid = z.uuid();

export type PulsePortfolioAuth =
  | { kind: "user"; user: Identity }
  | { kind: "pulse_token"; auth: PulseTokenAuth };

type AccountRow = {
  track_id: string;
  workspace_id: string;
  currency: string;
  cash_balance: number;
  cash_reserve: number;
  max_position_pct: number;
  max_single_pct: number;
  max_sector_pct: number;
  commission_rate: number;
  min_commission: number;
  etf_waive_min_fee: number;
  stamp_duty_rate: number;
  transfer_fee_rate: number;
  rotation_min_hold_days: number;
  trailing_activate_pct: number;
  trailing_drawdown_pct: number;
  updated_at: number;
};

type TradeRow = {
  id: string;
  track_id: string;
  workspace_id: string;
  trade_date: string;
  executed_at: number;
  side: string;
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  quantity: number;
  price: number;
  fee: number;
  amount: number;
  t_plus_rule: number;
  stop_loss: number | null;
  take_profit: number | null;
  signal_key: string;
  notes: string;
  created_by: string;
  created_at: number;
};

type PositionRow = {
  track_id: string;
  symbol: string;
  workspace_id: string;
  name: string;
  vehicle: string;
  sector: string;
  total_qty: number;
  avg_cost: number;
  realized_pnl: number;
  first_buy_date: string;
  last_buy_date: string;
  last_trade_at: number;
  high_water_price: number;
  last_price: number;
  last_change_pct: number;
  quote_updated_at: number;
  t_plus_rule: number;
  stop_loss: number | null;
  take_profit: number | null;
  trailing_stop_pct: number | null;
  watch_enabled: number;
  locked: number;
  notes: string;
  updated_at: number;
};

type WatchRow = {
  id: string;
  track_id: string;
  workspace_id: string;
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  kind: string;
  source: string;
  status: string;
  priority: number;
  buy_low: number | null;
  buy_high: number | null;
  max_gap_up_pct: number;
  stop_loss: number | null;
  take_profit: number | null;
  timing_config_json?: string;
  target_position_pct: number;
  rotate_from_symbol: string;
  rotate_from_name: string;
  reason: string;
  ignored_date: string;
  last_triggered_at: number;
  last_trigger_price: number;
  trigger_count_today: number;
  trigger_date: string;
  created_at: number;
  updated_at: number;
};

const shanghaiDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function shanghaiDateString(ms = Date.now()): string {
  return shanghaiDateFmt.format(new Date(ms));
}

export function normalizePortfolioSymbol(raw: string): string {
  let s = raw.trim().toUpperCase();
  s = s.replace(/\.(SH|SZ|BJ|SS)$/i, "");
  s = s.replace(/^(SH|SZ|BJ)/i, "");
  return s.replace(/[^A-Z0-9]/g, "").slice(0, 16);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function calendarDaysBetween(fromDate: string, toDate: string): number {
  if (!fromDate || !toDate) return 0;
  const a = Date.parse(`${fromDate}T00:00:00+08:00`);
  const b = Date.parse(`${toDate}T00:00:00+08:00`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function rowToAccount(row: AccountRow): PulsePortfolioAccount {
  return {
    trackId: row.track_id,
    workspaceId: row.workspace_id,
    currency: row.currency || "CNY",
    cashBalance: round2(Number(row.cash_balance || 0)),
    cashReserve: round2(Number(row.cash_reserve ?? 500)),
    maxPositionPct: round2(Number(row.max_position_pct ?? 80)),
    maxSinglePct: round2(Number(row.max_single_pct ?? 25)),
    maxSectorPct: round2(Number(row.max_sector_pct ?? 35)),
    commissionRate: Number(row.commission_rate ?? 0.00025),
    minCommission: round2(Number(row.min_commission ?? 5)),
    etfWaiveMinFee: Number(row.etf_waive_min_fee ?? 1) !== 0,
    stampDutyRate: Number(row.stamp_duty_rate ?? 0.0005),
    transferFeeRate: Number(row.transfer_fee_rate ?? 0.00001),
    rotationMinHoldDays: Math.max(0, Math.round(Number(row.rotation_min_hold_days ?? 3))),
    trailingActivatePct: round2(Number(row.trailing_activate_pct ?? 8)),
    trailingDrawdownPct: round2(Number(row.trailing_drawdown_pct ?? 3.5)),
    updatedAt: Number(row.updated_at || 0),
  };
}

function rowToTrade(row: TradeRow): PulsePortfolioTrade {
  return {
    id: row.id,
    tradeDate: row.trade_date,
    executedAt: Number(row.executed_at || 0),
    side: row.side as PulsePortfolioTradeSide,
    symbol: row.symbol || "",
    name: row.name || "",
    vehicle: row.vehicle || "",
    sector: row.sector || "",
    quantity: Number(row.quantity || 0),
    price: Number(row.price || 0),
    fee: round2(Number(row.fee || 0)),
    amount: round2(Number(row.amount || 0)),
    tPlusRule: Number(row.t_plus_rule ?? 1) === 0 ? 0 : 1,
    stopLoss: row.stop_loss === null || row.stop_loss === undefined ? null : Number(row.stop_loss),
    takeProfit: row.take_profit === null || row.take_profit === undefined ? null : Number(row.take_profit),
    signalKey: row.signal_key || "",
    notes: row.notes || "",
    createdBy: row.created_by || "",
    createdAt: Number(row.created_at || 0),
  };
}

function rowToWatch(row: WatchRow, todayCST: string): PulsePortfolioWatch {
  let status = row.status as PulsePortfolioWatchStatus;
  if (status === "ignored_today" && row.ignored_date && row.ignored_date !== todayCST) {
    status = "watching";
  }
  if (status === "triggered" && row.trigger_date && row.trigger_date !== todayCST) {
    status = "watching";
  }
  const triggerCountToday = row.trigger_date === todayCST ? Number(row.trigger_count_today || 0) : 0;
  return {
    id: row.id,
    symbol: row.symbol,
    name: row.name || row.symbol,
    vehicle: row.vehicle || "",
    sector: row.sector || "",
    kind: row.kind as PulsePortfolioWatchKind,
    source: row.source === "manual" ? "manual" : "ic",
    status,
    priority: Number(row.priority ?? 50),
    buyLow: row.buy_low === null || row.buy_low === undefined ? null : Number(row.buy_low),
    buyHigh: row.buy_high === null || row.buy_high === undefined ? null : Number(row.buy_high),
    maxGapUpPct: round2(Number(row.max_gap_up_pct ?? 0)),
    stopLoss: row.stop_loss === null || row.stop_loss === undefined ? null : Number(row.stop_loss),
    takeProfit: row.take_profit === null || row.take_profit === undefined ? null : Number(row.take_profit),
    timingConfig: (() => {
      const parsed = parseJson<PulseWatchTimingConfig | null>(row.timing_config_json, null);
      return parsed && typeof parsed === "object" && Object.keys(parsed).length > 0 ? parsed : null;
    })(),
    targetPositionPct: round2(Number(row.target_position_pct || 0)),
    rotateFromSymbol: row.rotate_from_symbol || "",
    rotateFromName: row.rotate_from_name || "",
    reason: row.reason || "",
    ignoredDate: row.ignored_date || "",
    lastTriggeredAt: Number(row.last_triggered_at || 0),
    lastTriggerPrice: Number(row.last_trigger_price || 0),
    triggerCountToday,
    triggerDate: row.trigger_date || "",
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

async function resolveTrackForAuth(
  auth: PulsePortfolioAuth,
  selector: { workspaceId?: string; trackId?: string; slug?: string },
  minRole: "viewer" | "editor",
): Promise<{ track: TrackRow; actorId: string }> {
  let workspaceId: string;
  let actorId: string;
  if (auth.kind === "pulse_token") {
    workspaceId = auth.auth.workspaceId;
    if (selector.workspaceId && selector.workspaceId !== workspaceId) {
      throw new HttpError(403, ct("Pulse-Token gilt nicht für diesen Arbeitsbereich.", "Pulse token is scoped to another workspace."));
    }
    actorId = `pulse_token:${auth.auth.tokenId}`;
  } else {
    if (!selector.workspaceId) throw new HttpError(400, ct("workspaceId fehlt.", "workspaceId is required."));
    workspaceId = uuid.parse(selector.workspaceId);
    await requireMember(auth.user, workspaceId, minRole);
    actorId = auth.user.id;
  }

  let track: TrackRow | undefined;
  if (selector.trackId) {
    const tid = uuid.parse(selector.trackId);
    track = await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=?", tid, workspaceId);
  } else if (selector.slug) {
    const slug = selector.slug.trim().toLowerCase();
    track = await one<TrackRow>("SELECT * FROM pulse_tracks WHERE slug=? AND workspace_id=?", slug, workspaceId);
  } else {
    throw new HttpError(400, ct("trackId oder slug fehlt.", "trackId or slug is required."));
  }
  if (!track) throw new HttpError(404, ct("Pulse-Eintrag nicht gefunden.", "Pulse track not found."));
  return { track, actorId };
}

async function ensureAccountInTx(trackId: string, workspaceId: string, nowMs: number): Promise<AccountRow> {
  let row = await one<AccountRow>("SELECT * FROM pulse_portfolio_accounts WHERE track_id=?", trackId);
  if (!row) {
    await run(
      `INSERT INTO pulse_portfolio_accounts(
         track_id,workspace_id,currency,cash_balance,cash_reserve,
         max_position_pct,max_single_pct,max_sector_pct,
         commission_rate,min_commission,etf_waive_min_fee,stamp_duty_rate,transfer_fee_rate,
         rotation_min_hold_days,trailing_activate_pct,trailing_drawdown_pct,updated_at
       ) VALUES(?,?,'CNY',0,500,80,25,35,0.00025,5,1,0.0005,0.00001,3,8,3.5,?)`,
      trackId,
      workspaceId,
      nowMs,
    );
    row = (await one<AccountRow>("SELECT * FROM pulse_portfolio_accounts WHERE track_id=?", trackId))!;
  }
  return row;
}

type DerivedPosition = {
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  totalQty: number;
  avgCost: number;
  realizedPnl: number;
  firstBuyDate: string;
  lastBuyDate: string;
  lastTradeAt: number;
  highWaterPrice: number;
  tPlusRule: 0 | 1;
  stopLoss: number | null;
  takeProfit: number | null;
  trailingStopPct: number | null;
  watchEnabled: number;
  locked: number;
  notes: string;
  lastPrice: number;
  lastChangePct: number;
  quoteUpdatedAt: number;
};

/**
 * Replays the full trade ledger chronologically inside an active transaction,
 * updating cash_balance and all position rows while strictly preserving
 * user-owned watch controls and live market quotes.
 */
async function recomputePortfolioInTx(trackId: string, workspaceId: string, nowMs: number): Promise<void> {
  await ensureAccountInTx(trackId, workspaceId, nowMs);
  const existingPosRows = await all<PositionRow>("SELECT * FROM pulse_portfolio_positions WHERE track_id=?", trackId);
  const existingBySym = new Map<string, PositionRow>();
  for (const r of existingPosRows) existingBySym.set(r.symbol, r);

  const trades = await all<TradeRow>(
    "SELECT * FROM pulse_portfolio_trades WHERE track_id=? ORDER BY executed_at ASC, created_at ASC, id ASC",
    trackId,
  );

  let cashBalance = 0;
  const derived = new Map<string, DerivedPosition>();

  const getOrCreate = (sym: string, tr?: TradeRow): DerivedPosition => {
    let p = derived.get(sym);
    if (!p) {
      const prev = existingBySym.get(sym);
      p = {
        symbol: sym,
        name: prev?.name || tr?.name || sym,
        vehicle: prev?.vehicle || tr?.vehicle || (isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股"),
        sector: prev?.sector || tr?.sector || "",
        totalQty: 0,
        avgCost: 0,
        realizedPnl: 0,
        firstBuyDate: "",
        lastBuyDate: "",
        lastTradeAt: 0,
        highWaterPrice: Number(prev?.high_water_price || 0),
        tPlusRule: prev ? (Number(prev.t_plus_rule) === 0 ? 0 : 1) : (tr && Number(tr.t_plus_rule) === 0 ? 0 : 1),
        stopLoss: prev?.stop_loss ?? null,
        takeProfit: prev?.take_profit ?? null,
        trailingStopPct: prev?.trailing_stop_pct ?? null,
        watchEnabled: prev ? Number(prev.watch_enabled) : 1,
        locked: prev ? Number(prev.locked) : 0,
        notes: prev?.notes || "",
        lastPrice: Number(prev?.last_price || 0),
        lastChangePct: Number(prev?.last_change_pct || 0),
        quoteUpdatedAt: Number(prev?.quote_updated_at || 0),
      };
      derived.set(sym, p);
    }
    if (tr) {
      if (tr.name) p.name = tr.name;
      if (tr.vehicle) p.vehicle = tr.vehicle;
      if (tr.sector) p.sector = tr.sector;
    }
    return p;
  };

  for (const tr of trades) {
    const qty = Number(tr.quantity || 0);
    const price = Number(tr.price || 0);
    const fee = Math.max(0, Number(tr.fee || 0));
    const amt = Number(tr.amount || 0);
    const sym = normalizePortfolioSymbol(tr.symbol || "");

    switch (tr.side as PulsePortfolioTradeSide) {
      case "deposit": {
        const delta = Math.abs(amt || price);
        cashBalance += delta;
        break;
      }
      case "withdraw": {
        const delta = Math.abs(amt || price);
        cashBalance -= delta;
        break;
      }
      case "calibrate_cash": {
        cashBalance = price;
        break;
      }
      case "buy": {
        if (!sym || qty <= 0 || price < 0) break;
        const p = getOrCreate(sym, tr);
        const gross = qty * price;
        const totalCostBefore = p.totalQty * p.avgCost;
        const nextQty = round4(p.totalQty + qty);
        p.avgCost = nextQty > 0 ? round4((totalCostBefore + gross + fee) / nextQty) : 0;
        p.totalQty = nextQty;
        cashBalance -= gross + fee;
        if (!p.firstBuyDate) p.firstBuyDate = tr.trade_date;
        p.lastBuyDate = tr.trade_date;
        p.lastTradeAt = Math.max(p.lastTradeAt, Number(tr.executed_at || 0));
        if (price > p.highWaterPrice) p.highWaterPrice = price;
        if (p.lastPrice <= 0 && price > 0) p.lastPrice = price;
        if (tr.stop_loss !== null && tr.stop_loss !== undefined && Number(tr.stop_loss) > 0 && p.stopLoss === null) {
          p.stopLoss = Number(tr.stop_loss);
        }
        if (tr.take_profit !== null && tr.take_profit !== undefined && Number(tr.take_profit) > 0 && p.takeProfit === null) {
          p.takeProfit = Number(tr.take_profit);
        }
        break;
      }
      case "sell": {
        if (!sym || qty <= 0 || price < 0) break;
        const p = getOrCreate(sym, tr);
        const gross = qty * price;
        const matchedQty = Math.min(qty, p.totalQty);
        const proceeds = gross - fee;
        p.realizedPnl = round2(p.realizedPnl + (proceeds - matchedQty * p.avgCost));
        p.totalQty = Math.max(0, round4(p.totalQty - qty));
        cashBalance += proceeds;
        p.lastTradeAt = Math.max(p.lastTradeAt, Number(tr.executed_at || 0));
        if (p.totalQty <= 0.0001) {
          p.totalQty = 0;
          p.avgCost = 0;
          p.firstBuyDate = "";
          p.highWaterPrice = 0;
        }
        break;
      }
      case "dividend": {
        const cashDiv = Math.abs(amt || price);
        cashBalance += cashDiv;
        if (sym) {
          const p = getOrCreate(sym, tr);
          p.realizedPnl = round2(p.realizedPnl + cashDiv);
          p.lastTradeAt = Math.max(p.lastTradeAt, Number(tr.executed_at || 0));
        }
        break;
      }
      case "split": {
        if (!sym || qty <= 0) break;
        const p = getOrCreate(sym, tr);
        const oldCostTotal = p.totalQty * p.avgCost;
        p.totalQty = round4(p.totalQty + qty);
        p.avgCost = p.totalQty > 0 ? round4(oldCostTotal / p.totalQty) : 0;
        p.lastTradeAt = Math.max(p.lastTradeAt, Number(tr.executed_at || 0));
        break;
      }
      case "calibrate_position": {
        if (!sym) break;
        const p = getOrCreate(sym, tr);
        p.totalQty = Math.max(0, round4(qty));
        p.avgCost = p.totalQty > 0 ? Math.max(0, round4(price)) : 0;
        p.lastTradeAt = Math.max(p.lastTradeAt, Number(tr.executed_at || 0));
        if (p.totalQty > 0) {
          if (!p.firstBuyDate) p.firstBuyDate = tr.trade_date;
          const refPx = Math.max(p.lastPrice, p.avgCost);
          if (refPx > p.highWaterPrice) p.highWaterPrice = refPx;
          if (p.lastPrice <= 0 && p.avgCost > 0) p.lastPrice = p.avgCost;
          if (tr.stop_loss !== null && tr.stop_loss !== undefined && Number(tr.stop_loss) > 0 && p.stopLoss === null) {
            p.stopLoss = Number(tr.stop_loss);
          }
          if (tr.take_profit !== null && tr.take_profit !== undefined && Number(tr.take_profit) > 0 && p.takeProfit === null) {
            p.takeProfit = Number(tr.take_profit);
          }
        } else {
          p.firstBuyDate = "";
          p.highWaterPrice = 0;
        }
        break;
      }
    }
  }

  cashBalance = round2(cashBalance);
  await run(
    "UPDATE pulse_portfolio_accounts SET cash_balance=?, updated_at=? WHERE track_id=?",
    cashBalance,
    nowMs,
    trackId,
  );

  // Upsert derived positions and zero-out any stale position whose trades were all deleted.
  for (const [sym, p] of derived.entries()) {
    await run(
      `INSERT INTO pulse_portfolio_positions(
         track_id,symbol,workspace_id,name,vehicle,sector,
         total_qty,avg_cost,realized_pnl,first_buy_date,last_buy_date,last_trade_at,
         high_water_price,last_price,last_change_pct,quote_updated_at,
         t_plus_rule,stop_loss,take_profit,trailing_stop_pct,watch_enabled,locked,notes,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(track_id,symbol) DO UPDATE SET
         name=excluded.name,
         vehicle=excluded.vehicle,
         sector=excluded.sector,
         total_qty=excluded.total_qty,
         avg_cost=excluded.avg_cost,
         realized_pnl=excluded.realized_pnl,
         first_buy_date=excluded.first_buy_date,
         last_buy_date=excluded.last_buy_date,
         last_trade_at=excluded.last_trade_at,
         high_water_price=excluded.high_water_price,
         last_price=excluded.last_price,
         stop_loss=excluded.stop_loss,
         take_profit=excluded.take_profit,
         updated_at=excluded.updated_at`,
      trackId,
      sym,
      workspaceId,
      p.name,
      p.vehicle,
      p.sector,
      p.totalQty,
      p.avgCost,
      p.realizedPnl,
      p.firstBuyDate,
      p.lastBuyDate,
      p.lastTradeAt,
      p.highWaterPrice,
      p.lastPrice,
      p.lastChangePct,
      p.quoteUpdatedAt,
      p.tPlusRule,
      p.stopLoss,
      p.takeProfit,
      p.trailingStopPct,
      p.watchEnabled,
      p.locked,
      p.notes,
      nowMs,
    );
  }

  for (const prev of existingPosRows) {
    if (!derived.has(prev.symbol)) {
      await run("DELETE FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?", trackId, prev.symbol);
    }
  }
}

async function buildSnapshotForTrack(track: TrackRow, nowMs = Date.now()): Promise<PulsePortfolioSnapshot> {
  const todayCST = shanghaiDateString(nowMs);
  const accRow = await one<AccountRow>("SELECT * FROM pulse_portfolio_accounts WHERE track_id=?", track.id);
  const account: PulsePortfolioAccount = accRow
    ? rowToAccount(accRow)
    : {
        trackId: track.id,
        workspaceId: track.workspace_id,
        currency: "CNY",
        cashBalance: 0,
        cashReserve: 500,
        maxPositionPct: 80,
        maxSinglePct: 25,
        maxSectorPct: 35,
        commissionRate: 0.00025,
        minCommission: 5,
        etfWaiveMinFee: true,
        stampDutyRate: 0.0005,
        transferFeeRate: 0.00001,
        rotationMinHoldDays: 3,
        trailingActivatePct: 8,
        trailingDrawdownPct: 3.5,
        updatedAt: 0,
      };

  const posRows = await all<PositionRow>(
    "SELECT * FROM pulse_portfolio_positions WHERE track_id=? ORDER BY symbol ASC",
    track.id,
  );
  const todayBuyRows = await all<{ symbol: string; qty: number }>(
    `SELECT symbol, SUM(quantity) AS qty
     FROM pulse_portfolio_trades
     WHERE track_id=? AND side='buy' AND trade_date=?
     GROUP BY symbol`,
    track.id,
    todayCST,
  );
  const todayBoughtBySym = new Map<string, number>();
  for (const r of todayBuyRows) {
    todayBoughtBySym.set(r.symbol, Number(r.qty || 0));
  }

  const todaySignalRows = await all<{ signal_key: string }>(
    `SELECT DISTINCT signal_key
     FROM pulse_portfolio_trades
     WHERE track_id=? AND trade_date=? AND signal_key != ''`,
    track.id,
    todayCST,
  );
  const executedSignalKeysToday = todaySignalRows.map((r) => r.signal_key).filter(Boolean);

  const watchRows = await all<WatchRow>(
    "SELECT * FROM pulse_portfolio_watches WHERE track_id=? ORDER BY priority DESC, updated_at DESC",
    track.id,
  );
  const watches = watchRows.map((r) => rowToWatch(r, todayCST));

  const tradeRows = await all<TradeRow>(
    "SELECT * FROM pulse_portfolio_trades WHERE track_id=? ORDER BY executed_at DESC, created_at DESC LIMIT 100",
    track.id,
  );
  const recentTrades = tradeRows.map(rowToTrade);

  // First pass: calculate total market value & realized P&L across all rows (including closed).
  let totalMarketValue = 0;
  let totalCostBasis = 0;
  let totalRealizedPnl = 0;
  for (const r of posRows) {
    totalRealizedPnl += Number(r.realized_pnl || 0);
    const qty = Number(r.total_qty || 0);
    if (qty <= 0.0001) continue;
    const refPx = Number(r.last_price || 0) > 0 ? Number(r.last_price) : Number(r.avg_cost || 0);
    totalMarketValue += qty * refPx;
    totalCostBasis += qty * Number(r.avg_cost || 0);
  }
  totalMarketValue = round2(totalMarketValue);
  totalRealizedPnl = round2(totalRealizedPnl);

  const totalEquity = round2(account.cashBalance + totalMarketValue);
  const availableCash = round2(Math.max(0, account.cashBalance - account.cashReserve));
  const positionPct = totalEquity > 0 ? round2((totalMarketValue / totalEquity) * 100) : 0;

  const sectorMap = new Map<string, number>();
  const positions: PulsePortfolioPosition[] = [];
  let t1LockedCount = 0;

  for (const r of posRows) {
    const totalQty = Number(r.total_qty || 0);
    if (totalQty <= 0.0001) continue;
    const tPlusRule: 0 | 1 = Number(r.t_plus_rule ?? 1) === 0 ? 0 : 1;
    const rawTodayBought = todayBoughtBySym.get(r.symbol) || 0;
    const todayBoughtQty = tPlusRule === 0 ? 0 : Math.min(totalQty, round4(rawTodayBought));
    const sellableQty = Math.max(0, round4(totalQty - todayBoughtQty));
    if (todayBoughtQty > 0) t1LockedCount += 1;

    const avgCost = Number(r.avg_cost || 0);
    const lastPrice = Number(r.last_price || 0) > 0 ? Number(r.last_price) : avgCost;
    const marketValue = round2(totalQty * lastPrice);
    const weightPct = totalEquity > 0 ? round2((marketValue / totalEquity) * 100) : 0;
    const unrealizedPnl = round2(marketValue - totalQty * avgCost);
    const unrealizedPnlPct = avgCost > 0 ? round2(((lastPrice - avgCost) / avgCost) * 100) : 0;
    const highWaterPrice = Math.max(Number(r.high_water_price || 0), lastPrice);
    const drawdownFromHighPct =
      highWaterPrice > 0 && lastPrice > 0 ? round2(((highWaterPrice - lastPrice) / highWaterPrice) * 100) : 0;
    const holdDays = calendarDaysBetween(r.first_buy_date, todayCST);

    const sec = r.sector || "未分类";
    sectorMap.set(sec, round2((sectorMap.get(sec) || 0) + marketValue));

    positions.push({
      symbol: r.symbol,
      name: r.name || r.symbol,
      vehicle: r.vehicle || (isAShareEtfSymbol(r.symbol) ? "行业ETF" : "主板个股"),
      sector: r.sector || "",
      totalQty,
      todayBoughtQty,
      sellableQty,
      avgCost,
      lastPrice,
      lastChangePct: round2(Number(r.last_change_pct || 0)),
      quoteUpdatedAt: Number(r.quote_updated_at || 0),
      marketValue,
      weightPct,
      unrealizedPnl,
      unrealizedPnlPct,
      realizedPnl: round2(Number(r.realized_pnl || 0)),
      firstBuyDate: r.first_buy_date || "",
      lastBuyDate: r.last_buy_date || "",
      holdDays,
      highWaterPrice,
      drawdownFromHighPct,
      tPlusRule,
      stopLoss: r.stop_loss === null || r.stop_loss === undefined ? null : Number(r.stop_loss),
      takeProfit: r.take_profit === null || r.take_profit === undefined ? null : Number(r.take_profit),
      trailingStopPct: r.trailing_stop_pct === null || r.trailing_stop_pct === undefined ? null : Number(r.trailing_stop_pct),
      watchEnabled: Number(r.watch_enabled ?? 1) !== 0,
      locked: Number(r.locked ?? 0) !== 0,
      notes: r.notes || "",
      updatedAt: Number(r.updated_at || 0),
    });
  }

  positions.sort((a, b) => b.marketValue - a.marketValue);

  const sectorWeights = [...sectorMap.entries()]
    .map(([sector, mv]) => ({
      sector,
      marketValue: round2(mv),
      weightPct: totalEquity > 0 ? round2((mv / totalEquity) * 100) : 0,
    }))
    .sort((a, b) => b.marketValue - a.marketValue);

  const unrealizedPnl = round2(totalMarketValue - totalCostBasis);
  const unrealizedPnlPct = totalCostBasis > 0 ? round2((unrealizedPnl / totalCostBasis) * 100) : 0;
  const activeWatchesCount = watches.filter((w) => w.status === "watching" || w.status === "triggered").length;
  const actionOrders = parseJson<PulseActionOrder[]>(track.action_orders_json, []);

  return {
    trackId: track.id,
    slug: track.slug,
    portfolioEnabled: Number(track.portfolio_enabled || 0) !== 0,
    account,
    summary: {
      todayDate: todayCST,
      totalEquity,
      marketValue: totalMarketValue,
      cashBalance: account.cashBalance,
      availableCash,
      positionPct,
      unrealizedPnl,
      unrealizedPnlPct,
      realizedPnl: totalRealizedPnl,
      openPositionsCount: positions.length,
      t1LockedPositionsCount: t1LockedCount,
      activeWatchesCount,
      sectorWeights,
    },
    positions,
    watches,
    recentTrades,
    actionOrders,
    executedSignalKeysToday,
  };
}

// ---- Public Service Commands ----

export async function getPulsePortfolioSnapshot(
  auth: PulsePortfolioAuth,
  query: { workspaceId?: string; trackId?: string; slug?: string },
): Promise<PulsePortfolioSnapshot> {
  const { track } = await resolveTrackForAuth(auth, query, "viewer");
  return buildSnapshotForTrack(track);
}

const accountPatchSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  portfolioEnabled: z.boolean().optional(),
  currency: z.string().trim().min(1).max(12).optional(),
  cashReserve: z.number().finite().min(0).max(1e9).optional(),
  maxPositionPct: z.number().finite().min(0).max(100).optional(),
  maxSinglePct: z.number().finite().min(1).max(100).optional(),
  maxSectorPct: z.number().finite().min(1).max(100).optional(),
  commissionRate: z.number().finite().min(0).max(0.05).optional(),
  minCommission: z.number().finite().min(0).max(500).optional(),
  etfWaiveMinFee: z.boolean().optional(),
  stampDutyRate: z.number().finite().min(0).max(0.05).optional(),
  transferFeeRate: z.number().finite().min(0).max(0.01).optional(),
  rotationMinHoldDays: z.number().int().min(0).max(60).optional(),
  trailingActivatePct: z.number().finite().min(1).max(100).optional(),
  trailingDrawdownPct: z.number().finite().min(0.5).max(50).optional(),
});

export async function updatePulsePortfolioAccount(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = accountPatchSchema.parse(rawInput);
  const { track } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();

  await transaction(async () => {
    const acc = await ensureAccountInTx(track.id, track.workspace_id, nowMs);
    await run(
      `UPDATE pulse_portfolio_accounts
       SET currency=?, cash_reserve=?, max_position_pct=?, max_single_pct=?, max_sector_pct=?,
           commission_rate=?, min_commission=?, etf_waive_min_fee=?, stamp_duty_rate=?, transfer_fee_rate=?,
           rotation_min_hold_days=?, trailing_activate_pct=?, trailing_drawdown_pct=?, updated_at=?
       WHERE track_id=?`,
      input.currency ?? acc.currency,
      input.cashReserve ?? acc.cash_reserve,
      input.maxPositionPct ?? acc.max_position_pct,
      input.maxSinglePct ?? acc.max_single_pct,
      input.maxSectorPct ?? acc.max_sector_pct,
      input.commissionRate ?? acc.commission_rate,
      input.minCommission ?? acc.min_commission,
      input.etfWaiveMinFee === undefined ? acc.etf_waive_min_fee : input.etfWaiveMinFee ? 1 : 0,
      input.stampDutyRate ?? acc.stamp_duty_rate,
      input.transferFeeRate ?? acc.transfer_fee_rate,
      input.rotationMinHoldDays ?? acc.rotation_min_hold_days,
      input.trailingActivatePct ?? acc.trailing_activate_pct,
      input.trailingDrawdownPct ?? acc.trailing_drawdown_pct,
      nowMs,
      track.id,
    );
    if (input.portfolioEnabled !== undefined) {
      await run("UPDATE pulse_tracks SET portfolio_enabled=? WHERE id=?", input.portfolioEnabled ? 1 : 0, track.id);
    } else if (!track.portfolio_enabled) {
      await run("UPDATE pulse_tracks SET portfolio_enabled=1 WHERE id=?", track.id);
    }
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const initHoldingSchema = z.object({
  symbol: z.string().trim().min(1).max(20),
  name: z.string().trim().max(60).optional(),
  vehicle: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(40).optional(),
  quantity: z.number().finite().positive().max(1e9),
  todayBoughtQty: z.number().finite().min(0).max(1e9).optional(),
  avgCost: z.number().finite().positive().max(1e6),
  stopLoss: z.number().finite().positive().max(1e6).nullable().optional(),
  takeProfit: z.number().finite().positive().max(1e6).nullable().optional(),
  tPlusRule: z.union([z.literal(0), z.literal(1)]).optional(),
  locked: z.boolean().optional(),
  notes: z.string().trim().max(300).optional(),
});

const initPortfolioSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  cashBalance: z.number().finite().min(0).max(1e11),
  holdings: z.array(initHoldingSchema).max(100).default([]),
  autoStopLoss: z.boolean().optional(),
  notes: z.string().trim().max(300).optional(),
});

export async function initPulsePortfolio(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = initPortfolioSchema.parse(rawInput);
  const { track, actorId } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();
  const todayCST = shanghaiDateString(nowMs);

  // Auto-resolve missing name, 8-sector mapping & live price BEFORE SQLite transaction (never auto-inject SL/TP unless explicitly opted in)
  const symsToEnrich = input.holdings.map((h) => normalizePortfolioSymbol(h.symbol)).filter((s) => s.length === 6);
  const profiles = symsToEnrich.length > 0 ? await fetchSymbolProfilesInternal(symsToEnrich) : new Map<string, PulseSymbolProfile>();
  const autoRisk = input.autoStopLoss ?? false;

  await transaction(async () => {
    await ensureAccountInTx(track.id, track.workspace_id, nowMs);
    await run("UPDATE pulse_tracks SET portfolio_enabled=1 WHERE id=?", track.id);

    let seqOffset = 0;
    // Record initial/calibrated cash first
    await run(
      `INSERT INTO pulse_portfolio_trades(
         id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
         quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
       ) VALUES(?,?,?,?,?,'calibrate_cash','','','','',0,?,0,?,1,NULL,NULL,'',?,?,?)`,
      id(),
      track.id,
      track.workspace_id,
      todayCST,
      nowMs + seqOffset++,
      round2(input.cashBalance),
      round2(input.cashBalance),
      input.notes || "期初现金导入",
      actorId,
      nowMs,
    );

    for (const h of input.holdings) {
      const sym = normalizePortfolioSymbol(h.symbol);
      if (!sym) continue;
      const prof = profiles.get(sym);
      const resolvedName = (h.name && h.name.trim() !== sym ? h.name.trim() : prof?.name || h.name || sym).trim();
      const vehicle = h.vehicle?.trim() || prof?.vehicle || (isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股");
      const resolvedSector = (h.sector?.trim() || prof?.sector || "").trim();
      const resolvedStop = h.stopLoss !== undefined && h.stopLoss !== null ? h.stopLoss : autoRisk && prof?.defaultStopLoss ? prof.defaultStopLoss : null;
      const resolvedTake = h.takeProfit !== undefined && h.takeProfit !== null ? h.takeProfit : autoRisk && prof?.defaultTakeProfit ? prof.defaultTakeProfit : null;
      const tPlus = h.tPlusRule ?? 1;
      const todayQty = Math.min(h.quantity, Math.max(0, Number(h.todayBoughtQty || 0)));
      const priorQty = round4(h.quantity - todayQty);

      if (priorQty > 0) {
        await run(
          `INSERT INTO pulse_portfolio_trades(
             id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
             quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
           ) VALUES(?,?,?,?,?,'calibrate_position',?,?,?,?,?,?,0,0,?,?,?,'',?,?,?)`,
          id(),
          track.id,
          track.workspace_id,
          todayCST,
          nowMs + seqOffset++,
          sym,
          resolvedName,
          vehicle,
          resolvedSector,
          priorQty,
          round4(h.avgCost),
          tPlus,
          resolvedStop,
          resolvedTake,
          h.notes || "期初实盘持仓导入",
          actorId,
          nowMs,
        );
      }

      if (todayQty > 0) {
        // Record today's portion as a buy (with matching cash top-up so cashBalance stays exact!)
        const gross = round2(todayQty * h.avgCost);
        await run(
          `INSERT INTO pulse_portfolio_trades(
             id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
             quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
           ) VALUES(?,?,?,?,?,'buy',?,?,?,?,?,?,0,?,?,?,?, '',?,?,?)`,
          id(),
          track.id,
          track.workspace_id,
          todayCST,
          nowMs + seqOffset++,
          sym,
          resolvedName,
          vehicle,
          resolvedSector,
          todayQty,
          round4(h.avgCost),
          -gross,
          tPlus,
          resolvedStop,
          resolvedTake,
          "期初导入（今日买入 T+1 锁定部分）",
          actorId,
          nowMs,
        );
      }
    }

    // Re-anchor exact cashBalance after any today-bought portion so cash matches user input precisely.
    if (input.holdings.some((h) => (h.todayBoughtQty || 0) > 0)) {
      await run(
        `INSERT INTO pulse_portfolio_trades(
           id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
           quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
         ) VALUES(?,?,?,?,?,'calibrate_cash','','','','',0,?,0,?,1,NULL,NULL,'',?,?,?)`,
        id(),
        track.id,
        track.workspace_id,
        todayCST,
        nowMs + seqOffset++,
        round2(input.cashBalance),
        round2(input.cashBalance),
        "期初现金对齐",
        actorId,
        nowMs,
      );
    }

    await recomputePortfolioInTx(track.id, track.workspace_id, nowMs);

    // Apply explicit user controls & immediate live quotes from lookup
    for (const h of input.holdings) {
      const sym = normalizePortfolioSymbol(h.symbol);
      if (!sym) continue;
      const prof = profiles.get(sym);
      const resolvedStop = h.stopLoss !== undefined && h.stopLoss !== null ? h.stopLoss : autoRisk && prof?.defaultStopLoss ? prof.defaultStopLoss : null;
      const resolvedTake = h.takeProfit !== undefined && h.takeProfit !== null ? h.takeProfit : autoRisk && prof?.defaultTakeProfit ? prof.defaultTakeProfit : null;
      if (prof && prof.lastPrice > 0) {
        const highPx = Math.max(prof.lastPrice, prof.highPrice || 0, h.avgCost);
        await run(
          `UPDATE pulse_portfolio_positions
           SET stop_loss=?, take_profit=?, t_plus_rule=?, locked=?, notes=?,
               last_price=?, last_change_pct=?, high_water_price=?, quote_updated_at=?, updated_at=?
           WHERE track_id=? AND symbol=?`,
          resolvedStop,
          resolvedTake,
          h.tPlusRule ?? 1,
          h.locked ? 1 : 0,
          h.notes || "",
          prof.lastPrice,
          round2(prof.changePct || 0),
          highPx,
          nowMs,
          nowMs,
          track.id,
          sym,
        );
      } else {
        await run(
          `UPDATE pulse_portfolio_positions
           SET stop_loss=?, take_profit=?, t_plus_rule=?, locked=?, notes=?, updated_at=?
           WHERE track_id=? AND symbol=?`,
          resolvedStop,
          resolvedTake,
          h.tPlusRule ?? 1,
          h.locked ? 1 : 0,
          h.notes || "",
          nowMs,
          track.id,
          sym,
        );
      }
    }
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const recordTradeSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  side: z.enum(PULSE_PORTFOLIO_TRADE_SIDES),
  symbol: z.string().trim().max(20).optional(),
  name: z.string().trim().max(60).optional(),
  vehicle: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(40).optional(),
  quantity: z.number().finite().min(0).max(1e9).default(0),
  price: z.number().finite().min(0).max(1e11).default(0),
  fee: z.number().finite().min(0).max(1e7).nullable().optional(),
  amount: z.number().finite().min(-1e11).max(1e11).optional(),
  tradeDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  executedAt: z.number().int().positive().optional(),
  tPlusRule: z.union([z.literal(0), z.literal(1)]).optional(),
  stopLoss: z.number().finite().positive().max(1e6).nullable().optional(),
  takeProfit: z.number().finite().positive().max(1e6).nullable().optional(),
  signalKey: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(400).optional(),
  allowOverSell: z.boolean().optional(),
});

export async function recordPulsePortfolioTrade(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<{ trade: PulsePortfolioTrade; snapshot: PulsePortfolioSnapshot }> {
  const input = recordTradeSchema.parse(rawInput);
  const { track, actorId } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();
  const executedAt = input.executedAt ?? nowMs;
  const tradeDate = input.tradeDate || shanghaiDateString(executedAt);
  const sym = normalizePortfolioSymbol(input.symbol || "");

  const needsSymbol =
    input.side === "buy" ||
    input.side === "sell" ||
    input.side === "split" ||
    input.side === "calibrate_position";
  if (needsSymbol && !sym) {
    throw new HttpError(400, ct("Wertpapiercode fehlt.", "Symbol is required for this trade side."));
  }
  if ((input.side === "buy" || input.side === "sell") && (input.quantity <= 0 || input.price <= 0)) {
    throw new HttpError(400, ct("Menge und Preis müssen größer als 0 sein.", "Quantity and price must be positive."));
  }
  if ((input.side === "deposit" || input.side === "withdraw" || input.side === "dividend") && (input.amount ?? input.price) <= 0) {
    throw new HttpError(400, ct("Betrag muss größer als 0 sein.", "Amount must be positive."));
  }
  if (input.side === "split" && input.quantity <= 0) {
    throw new HttpError(400, ct("Zusatzmenge muss größer als 0 sein.", "Bonus share quantity must be positive."));
  }

  let tradeId = "";

  // Auto-resolve missing name / sector outside SQLite transaction for zero-friction manual trades
  let autoProfile: PulseSymbolProfile | undefined;
  if (sym.length === 6 && (!input.name || input.name.trim() === sym || !input.sector)) {
    const map = await fetchSymbolProfilesInternal([sym]);
    autoProfile = map.get(sym);
  }

  await transaction(async () => {
    const accRow = await ensureAccountInTx(track.id, track.workspace_id, nowMs);
    const acc = rowToAccount(accRow);
    await run("UPDATE pulse_tracks SET portfolio_enabled=1 WHERE id=?", track.id);

    const existingPos = sym
      ? await one<PositionRow>("SELECT * FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?", track.id, sym)
      : undefined;

    const vehicle = (input.vehicle || existingPos?.vehicle || autoProfile?.vehicle || (sym ? (isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股") : "")).trim();
    const rawName = input.name?.trim() || "";
    const name = (
      (rawName && rawName !== sym ? rawName : "") ||
      (existingPos?.name && existingPos.name !== sym ? existingPos.name : "") ||
      autoProfile?.name ||
      rawName ||
      sym
    ).trim();
    const sector = (input.sector?.trim() || existingPos?.sector || autoProfile?.sector || "").trim();
    const tPlusRule: 0 | 1 =
      input.tPlusRule !== undefined
        ? input.tPlusRule
        : existingPos
          ? Number(existingPos.t_plus_rule) === 0
            ? 0
            : 1
          : 1;

    // Enforce T+1 sellability check on real-time same-day sells unless explicitly overridden / T+0.
    if (input.side === "sell" && !input.allowOverSell) {
      const todayCST = shanghaiDateString(nowMs);
      if (existingPos && tradeDate === todayCST) {
        const todayBuyRow = await one<{ qty: number | null }>(
          "SELECT SUM(quantity) AS qty FROM pulse_portfolio_trades WHERE track_id=? AND symbol=? AND side='buy' AND trade_date=?",
          track.id,
          sym,
          todayCST,
        );
        const todayBought = tPlusRule === 0 ? 0 : Number(todayBuyRow?.qty || 0);
        const sellable = Math.max(0, round4(Number(existingPos.total_qty || 0) - todayBought));
        if (input.quantity > sellable + 0.0001) {
          throw new HttpError(
            400,
            ct(
              `T+1-Sperre: Maximal ${sellable} Stück heute verkaufbar (${todayBought} heute gekauft).`,
              `T+1 limit: only ${sellable} shares sellable today (${todayBought} bought today). Toggle T+0 or override if applicable.`,
            ),
          );
        }
      }
    }

    let fee = 0;
    let amount = 0;
    if (input.side === "buy" || input.side === "sell") {
      const gross = round2(input.quantity * input.price);
      fee =
        input.fee !== undefined && input.fee !== null
          ? round2(input.fee)
          : estimateAShareTradeFee({
              side: input.side,
              symbol: sym,
              vehicle,
              amount: gross,
              commissionRate: acc.commissionRate,
              minCommission: acc.minCommission,
              etfWaiveMinFee: acc.etfWaiveMinFee,
              stampDutyRate: acc.stampDutyRate,
              transferFeeRate: acc.transferFeeRate,
            });
      amount = input.side === "buy" ? round2(-(gross + fee)) : round2(gross - fee);
    } else if (input.side === "deposit" || input.side === "dividend") {
      const val = round2(Math.abs(input.amount ?? input.price));
      amount = val;
    } else if (input.side === "withdraw") {
      const val = round2(Math.abs(input.amount ?? input.price));
      amount = -val;
    } else if (input.side === "calibrate_cash") {
      amount = round2(input.price);
    }

    tradeId = id();
    await run(
      `INSERT INTO pulse_portfolio_trades(
         id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
         quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      tradeId,
      track.id,
      track.workspace_id,
      tradeDate,
      executedAt,
      input.side,
      sym,
      name,
      vehicle,
      sector,
      round4(input.quantity),
      round4(input.price),
      fee,
      amount,
      tPlusRule,
      input.stopLoss ?? null,
      input.takeProfit ?? null,
      input.signalKey || "",
      input.notes || "",
      actorId,
      nowMs,
    );

    await recomputePortfolioInTx(track.id, track.workspace_id, nowMs);

    // If user explicitly provided stopLoss / takeProfit / tPlusRule on buy/calibrate, apply directly.
    if (sym && (input.side === "buy" || input.side === "calibrate_position")) {
      const sets: string[] = [];
      const params: (string | number | null)[] = [];
      if (input.stopLoss !== undefined) {
        sets.push("stop_loss=?");
        params.push(input.stopLoss);
      }
      if (input.takeProfit !== undefined) {
        sets.push("take_profit=?");
        params.push(input.takeProfit);
      }
      if (input.tPlusRule !== undefined) {
        sets.push("t_plus_rule=?");
        params.push(input.tPlusRule);
      }
      if (sets.length > 0) {
        sets.push("updated_at=?");
        params.push(nowMs, track.id, sym);
        await run(`UPDATE pulse_portfolio_positions SET ${sets.join(",")} WHERE track_id=? AND symbol=?`, ...params);
      }
    }

    // Auto-mark matching watchlist entry as executed when a buy is recorded,
    // or when a sell closes out a holding (total_qty <= 0) for sell_timing watches.
    if (sym && input.side === "buy") {
      await run(
        `UPDATE pulse_portfolio_watches
         SET status='executed', updated_at=?
         WHERE track_id=? AND symbol=? AND kind IN ('buy_dip','rotate_in') AND status IN ('watching','triggered')`,
        nowMs,
        track.id,
        sym,
      );
    } else if (sym && input.side === "sell") {
      const posAfter = await one<{ total_qty: number }>(
        "SELECT total_qty FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?",
        track.id,
        sym,
      );
      if (!posAfter || Number(posAfter.total_qty || 0) <= 0.0001) {
        await run(
          `UPDATE pulse_portfolio_watches
           SET status='executed', updated_at=?
           WHERE track_id=? AND symbol=? AND kind IN ('sell_timing','stop_loss','take_profit') AND status IN ('watching','triggered')`,
          nowMs,
          track.id,
          sym,
        );
      }
    }
  });

  const savedRow = (await one<TradeRow>("SELECT * FROM pulse_portfolio_trades WHERE id=?", tradeId))!;
  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  const snapshot = await buildSnapshotForTrack(freshTrack);
  return { trade: rowToTrade(savedRow), snapshot };
}

export async function deletePulsePortfolioTrade(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = z
    .object({
      workspaceId: uuid.optional(),
      trackId: uuid.optional(),
      slug: z.string().trim().min(1).max(64).optional(),
      tradeId: uuid,
    })
    .parse(rawInput);
  const { track } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();

  await transaction(async () => {
    const row = await one<TradeRow>(
      "SELECT * FROM pulse_portfolio_trades WHERE id=? AND track_id=?",
      input.tradeId,
      track.id,
    );
    if (!row) throw new HttpError(404, ct("Transaktion nicht gefunden.", "Trade not found."));
    await run("DELETE FROM pulse_portfolio_trades WHERE id=? AND track_id=?", input.tradeId, track.id);
    await recomputePortfolioInTx(track.id, track.workspace_id, nowMs);
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const updatePositionSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  symbol: z.string().trim().min(1).max(20),
  name: z.string().trim().max(60).optional(),
  vehicle: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(40).optional(),
  tPlusRule: z.union([z.literal(0), z.literal(1)]).optional(),
  stopLoss: z.number().finite().positive().max(1e6).nullable().optional(),
  takeProfit: z.number().finite().positive().max(1e6).nullable().optional(),
  trailingStopPct: z.number().finite().min(0.5).max(50).nullable().optional(),
  watchEnabled: z.boolean().optional(),
  locked: z.boolean().optional(),
  notes: z.string().trim().max(400).optional(),
  // Optional direct broker reconciliation: writes an auditable calibrate_position trade!
  calibrateQty: z.number().finite().min(0).max(1e9).optional(),
  calibrateAvgCost: z.number().finite().min(0).max(1e6).optional(),
  calibrateReason: z.string().trim().max(200).optional(),
});

export async function updatePulsePortfolioPosition(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = updatePositionSchema.parse(rawInput);
  const { track, actorId } = await resolveTrackForAuth(auth, input, "editor");
  const sym = normalizePortfolioSymbol(input.symbol);
  if (!sym) throw new HttpError(400, ct("Ungültiges Symbol.", "Invalid symbol."));
  const nowMs = Date.now();
  const todayCST = shanghaiDateString(nowMs);

  await transaction(async () => {
    await ensureAccountInTx(track.id, track.workspace_id, nowMs);
    await run("UPDATE pulse_tracks SET portfolio_enabled=1 WHERE id=?", track.id);
    const existing = await one<PositionRow>(
      "SELECT * FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?",
      track.id,
      sym,
    );

    if (input.calibrateQty !== undefined || input.calibrateAvgCost !== undefined) {
      const targetQty = input.calibrateQty ?? Number(existing?.total_qty || 0);
      const targetCost = input.calibrateAvgCost ?? Number(existing?.avg_cost || 0);
      const vehicle = (input.vehicle || existing?.vehicle || (isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股")).trim();
      const name = (input.name || existing?.name || sym).trim();
      const sector = (input.sector || existing?.sector || "").trim();
      await run(
        `INSERT INTO pulse_portfolio_trades(
           id,track_id,workspace_id,trade_date,executed_at,side,symbol,name,vehicle,sector,
           quantity,price,fee,amount,t_plus_rule,stop_loss,take_profit,signal_key,notes,created_by,created_at
         ) VALUES(?,?,?,?,?,'calibrate_position',?,?,?,?,?,?,0,0,?,?,?,'',?,?,?)`,
        id(),
        track.id,
        track.workspace_id,
        todayCST,
        nowMs,
        sym,
        name,
        vehicle,
        sector,
        round4(targetQty),
        round4(targetCost),
        input.tPlusRule ?? (existing ? (Number(existing.t_plus_rule) === 0 ? 0 : 1) : 1),
        input.stopLoss ?? existing?.stop_loss ?? null,
        input.takeProfit ?? existing?.take_profit ?? null,
        input.calibrateReason || "实盘持仓对账校准",
        actorId,
        nowMs,
      );
      await recomputePortfolioInTx(track.id, track.workspace_id, nowMs);
      if (targetQty <= 0.0001) {
        await run(
          `UPDATE pulse_portfolio_watches
           SET status='executed', updated_at=?
           WHERE track_id=? AND symbol=? AND kind IN ('sell_timing','stop_loss','take_profit') AND status IN ('watching','triggered')`,
          nowMs,
          track.id,
          sym,
        );
      }
    } else if (!existing) {
      throw new HttpError(404, ct("Position nicht gefunden.", "Position not found."));
    }

    const rowNow = await one<PositionRow>(
      "SELECT * FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?",
      track.id,
      sym,
    );
    if (rowNow) {
      await run(
        `UPDATE pulse_portfolio_positions
         SET name=?, vehicle=?, sector=?, t_plus_rule=?, stop_loss=?, take_profit=?,
             trailing_stop_pct=?, watch_enabled=?, locked=?, notes=?, updated_at=?
         WHERE track_id=? AND symbol=?`,
        input.name ?? rowNow.name,
        input.vehicle ?? rowNow.vehicle,
        input.sector ?? rowNow.sector,
        input.tPlusRule ?? rowNow.t_plus_rule,
        input.stopLoss === undefined ? rowNow.stop_loss : input.stopLoss,
        input.takeProfit === undefined ? rowNow.take_profit : input.takeProfit,
        input.trailingStopPct === undefined ? rowNow.trailing_stop_pct : input.trailingStopPct,
        input.watchEnabled === undefined ? rowNow.watch_enabled : input.watchEnabled ? 1 : 0,
        input.locked === undefined ? rowNow.locked : input.locked ? 1 : 0,
        input.notes ?? rowNow.notes,
        nowMs,
        track.id,
        sym,
      );
    }
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const watchTimingConfigSchema = z
  .object({
    watchKind: z.string().trim().max(32).optional(),
    triggerLow: z.number().finite().positive().max(1e6).nullable().optional(),
    triggerHigh: z.number().finite().positive().max(1e6).nullable().optional(),
    confirmMode: z.string().trim().max(32).optional(),
    confirmPct: z.number().finite().min(0).max(50).nullable().optional(),
    requireVwap: z.string().trim().max(16).optional(),
    maxGapUpPct: z.number().finite().min(0).max(50).nullable().optional(),
    maxDropBlockPct: z.number().finite().min(0).max(50).nullable().optional(),
    notBeforeTime: z.string().trim().max(10).optional(),
    fallbackTime: z.string().trim().max(10).optional(),
    sellRatioPct: z.number().finite().min(0).max(100).nullable().optional(),
    note: z.string().trim().max(240).optional(),
  })
  .nullable()
  .optional();

const watchItemSchema = z.object({
  symbol: z.string().trim().min(1).max(20),
  name: z.string().trim().max(60).optional(),
  vehicle: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(40).optional(),
  kind: z.enum(PULSE_PORTFOLIO_WATCH_KINDS).default("buy_dip"),
  source: z.enum(["ic", "manual"]).default("manual"),
  status: z.enum(PULSE_PORTFOLIO_WATCH_STATUSES).optional(),
  priority: z.number().int().min(1).max(100).default(50),
  buyLow: z.number().finite().positive().max(1e6).nullable().optional(),
  buyHigh: z.number().finite().positive().max(1e6).nullable().optional(),
  maxGapUpPct: z.number().finite().min(0).max(50).default(0),
  stopLoss: z.number().finite().positive().max(1e6).nullable().optional(),
  takeProfit: z.number().finite().positive().max(1e6).nullable().optional(),
  timingConfig: watchTimingConfigSchema,
  targetPositionPct: z.number().finite().min(0).max(100).default(0),
  rotateFromSymbol: z.string().trim().max(20).optional(),
  rotateFromName: z.string().trim().max(60).optional(),
  reason: z.string().trim().max(300).optional(),
});

const upsertWatchesSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  replaceIcList: z.boolean().optional(),
  watches: z.array(watchItemSchema).max(60),
});

export async function upsertPulsePortfolioWatches(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = upsertWatchesSchema.parse(rawInput);
  const { track } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();
  const todayCST = shanghaiDateString(nowMs);

  await transaction(async () => {
    await ensureAccountInTx(track.id, track.workspace_id, nowMs);
    await run("UPDATE pulse_tracks SET portfolio_enabled=1 WHERE id=?", track.id);

    const existingRows = await all<WatchRow>("SELECT * FROM pulse_portfolio_watches WHERE track_id=?", track.id);
    const existingByKey = new Map<string, WatchRow>();
    for (const r of existingRows) existingByKey.set(`${r.symbol}|${r.kind}`, r);

    const incomingIcKeys = new Set<string>();

    for (const item of input.watches) {
      const sym = normalizePortfolioSymbol(item.symbol);
      if (!sym) continue;
      const key = `${sym}|${item.kind}`;
      if (item.source === "ic") incomingIcKeys.add(key);

      const prev = existingByKey.get(key);
      // IC sync never overwrites a user's manual watch rule for the same symbol+kind.
      if (item.source === "ic" && prev && prev.source === "manual") {
        continue;
      }

      const rotSym = item.rotateFromSymbol ? normalizePortfolioSymbol(item.rotateFromSymbol) : "";
      const vehicle = (item.vehicle || prev?.vehicle || (isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股")).trim();
      const name = (item.name || prev?.name || sym).trim();
      const sector = (item.sector || prev?.sector || "").trim();

      let nextStatus: PulsePortfolioWatchStatus = item.status || "watching";
      let ignoredDate = "";
      if (prev && item.source === "ic") {
        if (prev.status === "paused") {
          nextStatus = "paused";
        } else if (prev.status === "ignored_today" && prev.ignored_date === todayCST) {
          nextStatus = "ignored_today";
          ignoredDate = prev.ignored_date;
        }
      } else if (prev && item.status === undefined) {
        nextStatus = prev.status as PulsePortfolioWatchStatus;
        ignoredDate = prev.ignored_date || "";
      }

      const timingJson =
        item.timingConfig !== undefined
          ? JSON.stringify(item.timingConfig || {})
          : prev?.timing_config_json || "{}";

      if (!prev) {
        await run(
          `INSERT INTO pulse_portfolio_watches(
             id,track_id,workspace_id,symbol,name,vehicle,sector,kind,source,status,priority,
             buy_low,buy_high,max_gap_up_pct,stop_loss,take_profit,timing_config_json,target_position_pct,
             rotate_from_symbol,rotate_from_name,reason,ignored_date,
             last_triggered_at,last_trigger_price,trigger_count_today,trigger_date,created_at,updated_at
           ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,'',?,?)`,
          id(),
          track.id,
          track.workspace_id,
          sym,
          name,
          vehicle,
          sector,
          item.kind,
          item.source,
          nextStatus,
          item.priority,
          item.buyLow ?? null,
          item.buyHigh ?? null,
          item.maxGapUpPct,
          item.stopLoss ?? null,
          item.takeProfit ?? null,
          timingJson,
          item.targetPositionPct,
          rotSym,
          (item.rotateFromName || "").trim(),
          (item.reason || "").trim(),
          ignoredDate,
          nowMs,
          nowMs,
        );
      } else {
        await run(
          `UPDATE pulse_portfolio_watches
           SET name=?, vehicle=?, sector=?, source=?, status=?, priority=?,
               buy_low=?, buy_high=?, max_gap_up_pct=?, stop_loss=?, take_profit=?, timing_config_json=?, target_position_pct=?,
               rotate_from_symbol=?, rotate_from_name=?, reason=?, ignored_date=?, updated_at=?
           WHERE id=?`,
          name,
          vehicle,
          sector,
          item.source,
          nextStatus,
          item.priority,
          item.buyLow === undefined ? prev.buy_low : item.buyLow,
          item.buyHigh === undefined ? prev.buy_high : item.buyHigh,
          item.maxGapUpPct,
          item.stopLoss === undefined ? prev.stop_loss : item.stopLoss,
          item.takeProfit === undefined ? prev.take_profit : item.takeProfit,
          timingJson,
          item.targetPositionPct,
          rotSym,
          (item.rotateFromName || "").trim(),
          item.reason ?? prev.reason,
          ignoredDate,
          nowMs,
          prev.id,
        );
      }
    }

    if (input.replaceIcList) {
      for (const prev of existingRows) {
        if (prev.source !== "ic") continue;
        const key = `${prev.symbol}|${prev.kind}`;
        if (!incomingIcKeys.has(key) && (prev.status === "watching" || prev.status === "triggered")) {
          await run("UPDATE pulse_portfolio_watches SET status='expired', updated_at=? WHERE id=?", nowMs, prev.id);
        }
      }
    }
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const watchActionSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  watchId: uuid.optional(),
  symbol: z.string().trim().max(20).optional(),
  action: z.enum(["ignore_today", "resume", "pause", "delete", "mark_triggered", "mark_expired", "clear_history"]),
  triggerPrice: z.number().finite().positive().optional(),
});

export async function actOnPulsePortfolioWatch(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<PulsePortfolioSnapshot> {
  const input = watchActionSchema.parse(rawInput);
  const { track } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();
  const todayCST = shanghaiDateString(nowMs);

  await transaction(async () => {
    if (input.action === "clear_history") {
      await run(
        "DELETE FROM pulse_portfolio_watches WHERE track_id=? AND status IN ('executed','expired')",
        track.id,
      );
      return;
    }

    let targets: WatchRow[] = [];
    if (input.watchId) {
      const row = await one<WatchRow>(
        "SELECT * FROM pulse_portfolio_watches WHERE id=? AND track_id=?",
        input.watchId,
        track.id,
      );
      if (row) targets = [row];
    } else if (input.symbol) {
      const sym = normalizePortfolioSymbol(input.symbol);
      targets = await all<WatchRow>(
        "SELECT * FROM pulse_portfolio_watches WHERE track_id=? AND symbol=?",
        track.id,
        sym,
      );
      // If ignoring from an ActionOrder card that isn't yet in watches, create an ignored_today placeholder so watch daemon skips it today!
      if (targets.length === 0 && input.action === "ignore_today" && sym) {
        await run(
          `INSERT INTO pulse_portfolio_watches(
             id,track_id,workspace_id,symbol,name,vehicle,sector,kind,source,status,priority,
             buy_low,buy_high,max_gap_up_pct,stop_loss,take_profit,timing_config_json,target_position_pct,
             rotate_from_symbol,rotate_from_name,reason,ignored_date,
             last_triggered_at,last_trigger_price,trigger_count_today,trigger_date,created_at,updated_at
           ) VALUES(?,?,?,?,?,?,'','buy_dip','manual','ignored_today',50,NULL,NULL,0,NULL,NULL,'{}',0,'','','用户标记今日忽略',?,0,0,0,'',?,?)`,
          id(),
          track.id,
          track.workspace_id,
          sym,
          sym,
          isAShareEtfSymbol(sym) ? "行业ETF" : "主板个股",
          todayCST,
          nowMs,
          nowMs,
        );
        return;
      }
    }

    for (const w of targets) {
      if (input.action === "delete") {
        await run("DELETE FROM pulse_portfolio_watches WHERE id=? AND track_id=?", w.id, track.id);
      } else if (input.action === "ignore_today") {
        await run(
          "UPDATE pulse_portfolio_watches SET status='ignored_today', ignored_date=?, updated_at=? WHERE id=?",
          todayCST,
          nowMs,
          w.id,
        );
      } else if (input.action === "pause") {
        await run("UPDATE pulse_portfolio_watches SET status='paused', updated_at=? WHERE id=?", nowMs, w.id);
      } else if (input.action === "resume") {
        await run(
          "UPDATE pulse_portfolio_watches SET status='watching', ignored_date='', updated_at=? WHERE id=?",
          nowMs,
          w.id,
        );
      } else if (input.action === "mark_expired") {
        await run("UPDATE pulse_portfolio_watches SET status='expired', updated_at=? WHERE id=?", nowMs, w.id);
      } else if (input.action === "mark_triggered") {
        const prevCount = w.trigger_date === todayCST ? Number(w.trigger_count_today || 0) : 0;
        await run(
          `UPDATE pulse_portfolio_watches
           SET status='triggered', last_triggered_at=?, last_trigger_price=?,
               trigger_count_today=?, trigger_date=?, updated_at=?
           WHERE id=?`,
          nowMs,
          input.triggerPrice ?? w.last_trigger_price,
          prevCount + 1,
          todayCST,
          nowMs,
          w.id,
        );
      }
    }
  });

  const freshTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", track.id))!;
  return buildSnapshotForTrack(freshTrack);
}

const syncQuotesSchema = z.object({
  workspaceId: uuid.optional(),
  trackId: uuid.optional(),
  slug: z.string().trim().min(1).max(64).optional(),
  quotes: z
    .array(
      z.object({
        symbol: z.string().trim().min(1).max(20),
        name: z.string().trim().max(60).optional(),
        lastPrice: z.number().finite().positive().max(1e6),
        changePct: z.number().finite().min(-100).max(500).optional(),
        highPrice: z.number().finite().positive().max(1e6).optional(),
      }),
    )
    .max(200),
});

export async function syncPulsePortfolioQuotes(
  auth: PulsePortfolioAuth,
  rawInput: unknown,
): Promise<{ updated: number }> {
  const input = syncQuotesSchema.parse(rawInput);
  const { track } = await resolveTrackForAuth(auth, input, "editor");
  const nowMs = Date.now();
  let updated = 0;

  await transaction(async () => {
    for (const q of input.quotes) {
      const sym = normalizePortfolioSymbol(q.symbol);
      if (!sym) continue;
      const pos = await one<PositionRow>(
        "SELECT * FROM pulse_portfolio_positions WHERE track_id=? AND symbol=?",
        track.id,
        sym,
      );
      if (!pos) continue;
      const candidateHigh = Math.max(Number(pos.high_water_price || 0), q.lastPrice, q.highPrice || 0);
      const nextHigh = Number(pos.total_qty || 0) > 0 ? candidateHigh : Number(pos.high_water_price || 0);
      const nextName = pos.name && pos.name !== sym ? pos.name : q.name || pos.name || sym;
      await run(
        `UPDATE pulse_portfolio_positions
         SET name=?, last_price=?, last_change_pct=?, high_water_price=?, quote_updated_at=?
         WHERE track_id=? AND symbol=?`,
        nextName,
        q.lastPrice,
        round2(q.changePct ?? 0),
        nextHigh,
        nowMs,
        track.id,
        sym,
      );
      updated += 1;
    }
  });

  return { updated };
}

// ---- Optional Local Phantom-Stock Control API Proxy (loopback-only) ----

function controlConfig(): { baseUrl: string; token: string } | null {
  const baseUrl = (process.env.PHANTOM_STOCK_CONTROL_URL || "").trim().replace(/\/+$/, "");
  if (!baseUrl) return null;
  const token = (process.env.PHANTOM_STOCK_CONTROL_TOKEN || "").trim();
  return { baseUrl, token };
}

async function callControlApi<T>(
  method: "GET" | "POST",
  pathWithQuery: string,
  timeoutMs = 25_000,
  jsonBody?: unknown,
): Promise<{ ok: true; data: T } | { ok: false; reason: string; status?: number }> {
  const cfg = controlConfig();
  if (!cfg) {
    return {
      ok: false,
      reason: ct(
        "Lokaler Strategie-Daemon nicht konfiguriert (PHANTOM_STOCK_CONTROL_URL).",
        "Local phantom-stock control API is not configured (PHANTOM_STOCK_CONTROL_URL).",
      ),
    };
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
    if (jsonBody !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${cfg.baseUrl}${pathWithQuery}`, {
      method,
      headers,
      body: jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined,
      signal: ac.signal,
      cache: "no-store",
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === "object" && "error" in parsed && typeof (parsed as { error?: unknown }).error === "string"
          ? String((parsed as { error: string }).error)
          : `HTTP ${res.status}`;
      return { ok: false, reason: errMsg, status: res.status };
    }
    return { ok: true, data: parsed as T };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Control API unreachable",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function inspectPulseStock(
  user: Identity,
  rawInput: { workspaceId: string; symbol: string; days?: number },
): Promise<PulseStockInspectionResponse> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const sym = normalizePortfolioSymbol(rawInput.symbol || "");
  if (sym.length !== 6) {
    throw new HttpError(400, ct("Bitte 6-stelligen A-Share-Code angeben.", "Please enter a valid 6-digit A-share symbol."));
  }
  const days = Number.isFinite(rawInput.days) ? Math.max(0, Math.min(3650, Math.trunc(Number(rawInput.days)))) : 90;
  const res = await callControlApi<Omit<PulseStockInspectionResponse, "available">>(
    "GET",
    `/api/internal/inspect?symbol=${encodeURIComponent(sym)}&days=${days}`,
    35_000,
  );
  if (!res.ok) {
    if (res.status === 400) throw new HttpError(400, res.reason);
    return { available: false, reason: res.reason };
  }
  return { available: true, ...res.data };
}

export async function refreshPulsePortfolioQuotesLive(
  user: Identity,
  rawInput: { workspaceId: string },
): Promise<{ available: boolean; updated?: number; positions?: number; asOf?: string; reason?: string }> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "editor");
  const res = await callControlApi<{ updated: number; positions: number; asOf?: string }>(
    "POST",
    "/api/internal/refresh-quotes",
    25_000,
  );
  if (!res.ok) return { available: false, reason: res.reason };
  return { available: true, ...res.data };
}

export async function searchPulseNews(
  user: Identity,
  rawInput: {
    workspaceId: string;
    q?: string;
    symbol?: string;
    sector?: string;
    days?: number;
    risk?: boolean;
    sort?: string;
    limit?: number;
  },
): Promise<PulseNewsSearchResponse> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const params = new URLSearchParams();
  if (rawInput.q?.trim()) params.set("q", rawInput.q.trim());
  if (rawInput.symbol?.trim()) params.set("symbol", normalizePortfolioSymbol(rawInput.symbol));
  if (rawInput.sector?.trim()) params.set("sector", rawInput.sector.trim());
  if (rawInput.days !== undefined && Number.isFinite(rawInput.days)) {
    params.set("days", String(Math.max(0, Math.min(3650, Math.trunc(rawInput.days)))));
  }
  if (rawInput.risk) params.set("risk", "1");
  if (rawInput.sort === "recent" || rawInput.sort === "relevance") params.set("sort", rawInput.sort);
  const limit = Number.isFinite(rawInput.limit) ? Math.max(1, Math.min(50, Math.trunc(Number(rawInput.limit)))) : 20;
  params.set("limit", String(limit));

  const res = await callControlApi<Omit<PulseNewsSearchResponse, "available">>(
    "GET",
    `/api/internal/news/search?${params.toString()}`,
    25_000,
  );
  if (!res.ok) {
    return {
      available: false,
      reason: res.reason,
      query: rawInput.q || "",
      days: rawInput.days ?? 0,
      sort: rawInput.sort || "relevance",
      vectorUsed: false,
      totalHits: 0,
      items: [],
    };
  }
  return { available: true, ...res.data };
}

export async function getPulseNewsStats(
  user: Identity,
  rawInput: { workspaceId: string },
): Promise<PulseNewsStatsResponse> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const res = await callControlApi<Omit<PulseNewsStatsResponse, "available">>(
    "GET",
    "/api/internal/news/stats",
    15_000,
  );
  if (!res.ok) return { available: false, reason: res.reason };
  return { available: true, ...res.data };
}

async function fetchSymbolProfilesInternal(symbols: string[]): Promise<Map<string, PulseSymbolProfile>> {
  const out = new Map<string, PulseSymbolProfile>();
  const uniq = [...new Set(symbols.map((s) => normalizePortfolioSymbol(s)).filter((s) => s.length === 6))].slice(0, 50);
  if (uniq.length === 0) return out;
  const res = await callControlApi<{ items?: PulseSymbolProfile[] }>(
    "GET",
    `/api/internal/lookup?symbols=${encodeURIComponent(uniq.join(","))}`,
    10_000,
  );
  if (!res.ok || !Array.isArray(res.data?.items)) return out;
  for (const item of res.data.items) {
    if (item && item.symbol) out.set(item.symbol, item);
  }
  return out;
}

export async function lookupPulseSymbols(
  user: Identity,
  rawInput: { workspaceId: string; symbols: string },
): Promise<PulseSymbolLookupResponse> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const parts = (rawInput.symbols || "")
    .split(/[\s,;]+/)
    .map((s) => normalizePortfolioSymbol(s))
    .filter((s) => s.length === 6);
  const uniq = [...new Set(parts)].slice(0, 50);
  if (uniq.length === 0) return { available: true, items: [] };
  const res = await callControlApi<{ items?: PulseSymbolProfile[] }>(
    "GET",
    `/api/internal/lookup?symbols=${encodeURIComponent(uniq.join(","))}`,
    15_000,
  );
  if (!res.ok) return { available: false, reason: res.reason, items: [] };
  return { available: true, items: Array.isArray(res.data?.items) ? res.data.items : [] };
}

type RawDaemonReevalStatus = {
  running?: boolean;
  trigger?: string;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  lastError?: string;
  autoCountToday?: number;
  autoDate?: string;
};

export async function triggerPulseIntradayReeval(
  user: Identity,
  rawInput: { workspaceId: string; reason?: string },
): Promise<PulseIntradayReevalStatus> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "editor");
  const res = await callControlApi<{ started?: boolean; status?: RawDaemonReevalStatus }>(
    "POST",
    "/api/internal/reeval",
    15_000,
    { reason: (rawInput.reason || "").trim() },
  );
  if (!res.ok) return { available: false, running: false, reason: res.reason };
  const st = res.data?.status || {};
  return {
    available: true,
    started: Boolean(res.data?.started),
    running: Boolean(st.running),
    trigger: st.trigger,
    reevalReason: st.reason,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    lastError: st.lastError,
    autoCountToday: st.autoCountToday ?? 0,
    autoDate: st.autoDate,
  };
}

export async function getPulseIntradayReevalStatus(
  user: Identity,
  rawInput: { workspaceId: string },
): Promise<PulseIntradayReevalStatus> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const res = await callControlApi<RawDaemonReevalStatus>("GET", "/api/internal/reeval/status", 10_000);
  if (!res.ok) return { available: false, running: false, reason: res.reason };
  const st = res.data || {};
  return {
    available: true,
    running: Boolean(st.running),
    trigger: st.trigger,
    reevalReason: st.reason,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    lastError: st.lastError,
    autoCountToday: st.autoCountToday ?? 0,
    autoDate: st.autoDate,
  };
}

type ReviewRow = {
  id: string;
  track_id: string;
  workspace_id: string;
  kind: string;
  review_date: string;
  period: string;
  title: string;
  summary: string;
  market_tone: string;
  execution_score: number | null;
  total_equity: number;
  day_pnl: number;
  position_pct: number;
  tags_json: string;
  metrics_json: string;
  details_json: string;
  report_markdown: string;
  created_at: number;
  updated_at: number;
};

function rowToReviewSummary(row: ReviewRow): PulseReviewSummary {
  const kind: PulseReviewKind = row.kind === "weekly" ? "weekly" : "daily";
  return {
    id: row.id,
    trackId: row.track_id,
    kind,
    reviewDate: row.review_date,
    period: row.period || row.review_date,
    title: row.title || "",
    summary: row.summary || "",
    marketTone: row.market_tone || "",
    executionScore:
      row.execution_score === null || row.execution_score === undefined ? null : Number(row.execution_score),
    totalEquity: round2(Number(row.total_equity || 0)),
    dayPnl: round2(Number(row.day_pnl || 0)),
    positionPct: round2(Number(row.position_pct || 0)),
    tags: parseJson<string[]>(row.tags_json, []),
    metrics: parseJson<PulseMetric[]>(row.metrics_json, []),
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

function rowToReviewDetail(row: ReviewRow): PulseReviewDetail {
  return {
    ...rowToReviewSummary(row),
    details: parseJson<Record<string, unknown>>(row.details_json, {}),
    reportMarkdown: row.report_markdown || "",
  };
}

const reviewUpsertSchema = z.object({
  workspaceId: z.string().optional(),
  trackId: z.string().optional(),
  slug: z.string().optional(),
  kind: z.enum(PULSE_REVIEW_KINDS).default("daily"),
  reviewDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  period: z.string().trim().max(80).optional().default(""),
  title: z.string().trim().min(1).max(240),
  summary: z.string().trim().max(1200).optional().default(""),
  marketTone: z.string().trim().max(60).optional().default(""),
  executionScore: z.number().int().min(1).max(10).nullable().optional(),
  totalEquity: z.number().finite().optional().default(0),
  dayPnl: z.number().finite().optional().default(0),
  positionPct: z.number().finite().optional().default(0),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional().default([]),
  metrics: z
    .array(
      z.object({
        key: z.string().max(60).optional(),
        label: z.string().max(60),
        value: z.string().max(80),
        delta: z.string().max(60).optional(),
        numeric: z.number().finite().nullable().optional(),
        tone: z.enum(["neutral", "ok", "warn", "error", "accent"]).optional(),
        sparkline: z.boolean().optional(),
      }),
    )
    .max(8)
    .optional()
    .default([]),
  details: z.record(z.string(), z.unknown()).optional().default({}),
  reportMarkdown: z.string().max(180_000).optional().default(""),
});

export async function upsertPulsePortfolioReview(
  auth: PulsePortfolioAuth,
  rawBody: unknown,
): Promise<PulseReviewDetail> {
  const input = reviewUpsertSchema.parse(rawBody);
  const { track } = await resolveTrackForAuth(
    auth,
    { workspaceId: input.workspaceId, trackId: input.trackId, slug: input.slug },
    "editor",
  );
  const nowMs = Date.now();
  const tagsJson = JSON.stringify(input.tags);
  const metricsJson = JSON.stringify(input.metrics);
  const detailsJson = JSON.stringify(input.details || {});
  const scoreVal =
    input.executionScore === undefined || input.executionScore === null ? null : Math.round(input.executionScore);

  const saved = await transaction(async () => {
    const existing = await one<ReviewRow>(
      "SELECT * FROM pulse_portfolio_reviews WHERE track_id=? AND kind=? AND review_date=?",
      track.id,
      input.kind,
      input.reviewDate,
    );
    if (existing) {
      await run(
        `UPDATE pulse_portfolio_reviews
         SET period=?, title=?, summary=?, market_tone=?, execution_score=?,
             total_equity=?, day_pnl=?, position_pct=?, tags_json=?, metrics_json=?,
             details_json=?, report_markdown=?, updated_at=?
         WHERE id=?`,
        input.period || input.reviewDate,
        input.title,
        input.summary,
        input.marketTone,
        scoreVal,
        round2(input.totalEquity),
        round2(input.dayPnl),
        round2(input.positionPct),
        tagsJson,
        metricsJson,
        detailsJson,
        input.reportMarkdown,
        nowMs,
        existing.id,
      );
      return (await one<ReviewRow>("SELECT * FROM pulse_portfolio_reviews WHERE id=?", existing.id))!;
    }
    const reviewId = id();
    await run(
      `INSERT INTO pulse_portfolio_reviews(
         id,track_id,workspace_id,kind,review_date,period,title,summary,market_tone,
         execution_score,total_equity,day_pnl,position_pct,tags_json,metrics_json,
         details_json,report_markdown,created_at,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      reviewId,
      track.id,
      track.workspace_id,
      input.kind,
      input.reviewDate,
      input.period || input.reviewDate,
      input.title,
      input.summary,
      input.marketTone,
      scoreVal,
      round2(input.totalEquity),
      round2(input.dayPnl),
      round2(input.positionPct),
      tagsJson,
      metricsJson,
      detailsJson,
      input.reportMarkdown,
      nowMs,
      nowMs,
    );
    return (await one<ReviewRow>("SELECT * FROM pulse_portfolio_reviews WHERE id=?", reviewId))!;
  });

  return rowToReviewDetail(saved);
}

export async function listPulsePortfolioReviews(
  user: Identity,
  params: {
    workspaceId: string;
    trackId?: string;
    slug?: string;
    kind?: string;
    q?: string;
    limit?: number;
  },
): Promise<PulseReviewListResponse> {
  const { track } = await resolveTrackForAuth(
    { kind: "user", user },
    { workspaceId: params.workspaceId, trackId: params.trackId, slug: params.slug },
    "viewer",
  );
  const limit = Math.max(1, Math.min(200, Math.round(Number(params.limit || 60))));
  const kindFilter = params.kind === "daily" || params.kind === "weekly" ? params.kind : "";
  const q = (params.q || "").trim();

  const whereParts = ["track_id=?"];
  const args: (string | number)[] = [track.id];
  if (kindFilter) {
    whereParts.push("kind=?");
    args.push(kindFilter);
  }
  if (q) {
    const like = `%${q}%`;
    whereParts.push("(review_date LIKE ? OR period LIKE ? OR title LIKE ? OR summary LIKE ? OR tags_json LIKE ? OR report_markdown LIKE ?)");
    args.push(like, like, like, like, like, like);
  }

  const rows = await all<ReviewRow>(
    `SELECT id,track_id,workspace_id,kind,review_date,period,title,summary,market_tone,
            execution_score,total_equity,day_pnl,position_pct,tags_json,metrics_json,
            '{}' AS details_json,'' AS report_markdown,created_at,updated_at
     FROM pulse_portfolio_reviews
     WHERE ${whereParts.join(" AND ")}
     ORDER BY review_date DESC, created_at DESC
     LIMIT ?`,
    ...args,
    limit,
  );
  const totalRow = await one<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM pulse_portfolio_reviews WHERE ${whereParts.join(" AND ")}`,
    ...args,
  );
  return {
    trackId: track.id,
    total: Number(totalRow?.cnt ?? rows.length),
    items: rows.map(rowToReviewSummary),
  };
}

export async function getPulsePortfolioReviewDetail(
  user: Identity,
  params: { workspaceId: string; reviewId: string },
): Promise<PulseReviewDetail> {
  const wid = uuid.parse(params.workspaceId);
  const rid = uuid.parse(params.reviewId);
  await requireMember(user, wid, "viewer");
  const row = await one<ReviewRow>(
    "SELECT * FROM pulse_portfolio_reviews WHERE id=? AND workspace_id=?",
    rid,
    wid,
  );
  if (!row) throw new HttpError(404, ct("Rückblick nicht gefunden.", "Review not found."));
  return rowToReviewDetail(row);
}

export async function deletePulsePortfolioReview(
  auth: PulsePortfolioAuth,
  rawBody: unknown,
): Promise<{ deleted: boolean; id: string }> {
  const schema = z.object({
    workspaceId: z.string(),
    reviewId: z.string(),
  });
  const input = schema.parse(rawBody);
  const wid = uuid.parse(input.workspaceId);
  const rid = uuid.parse(input.reviewId);
  if (auth.kind === "pulse_token") {
    if (auth.auth.workspaceId !== wid) throw new HttpError(403, "Forbidden");
  } else {
    await requireMember(auth.user, wid, "editor");
  }
  await run("DELETE FROM pulse_portfolio_reviews WHERE id=? AND workspace_id=?", rid, wid);
  return { deleted: true, id: rid };
}

export async function triggerPulseDailyReview(
  user: Identity,
  rawInput: { workspaceId: string; reason?: string },
): Promise<PulseReviewTriggerStatus> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "editor");
  const res = await callControlApi<{ started?: boolean; status?: RawDaemonReevalStatus }>(
    "POST",
    "/api/internal/review",
    15_000,
    { reason: (rawInput.reason || "").trim() },
  );
  if (!res.ok) return { available: false, running: false, reason: res.reason };
  const st = res.data?.status || {};
  return {
    available: true,
    started: Boolean(res.data?.started),
    running: Boolean(st.running),
    trigger: st.trigger,
    reevalReason: st.reason,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    lastError: st.lastError,
  };
}

export async function getPulseDailyReviewStatus(
  user: Identity,
  rawInput: { workspaceId: string },
): Promise<PulseReviewTriggerStatus> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const res = await callControlApi<RawDaemonReevalStatus>("GET", "/api/internal/review/status", 10_000);
  if (!res.ok) return { available: false, running: false, reason: res.reason };
  const st = res.data || {};
  return {
    available: true,
    running: Boolean(st.running),
    trigger: st.trigger,
    reevalReason: st.reason,
    startedAt: st.startedAt,
    finishedAt: st.finishedAt,
    lastError: st.lastError,
  };
}

type RawBenchmarkEntry = {
  symbol?: unknown;
  name?: unknown;
  close?: unknown;
  ret1Pct?: unknown;
};

const BENCHMARK_META: Record<PulsePerformanceBenchmarkKey, { symbol: string; name: string }> = {
  hs300: { symbol: "000300", name: "沪深300" },
  sh: { symbol: "000001", name: "上证指数" },
  cyb: { symbol: "399006", name: "创业板指" },
  kc50: { symbol: "000688", name: "科创50" },
  zz1000: { symbol: "000852", name: "中证1000" },
};

const BENCHMARK_KEYS: readonly PulsePerformanceBenchmarkKey[] = ["hs300", "sh", "cyb", "kc50", "zz1000"];

function matchBenchmarkKey(entry: RawBenchmarkEntry): PulsePerformanceBenchmarkKey | null {
  const sym = normalizePortfolioSymbol(String(entry.symbol || ""));
  const name = String(entry.name || "").trim();
  if (sym === "000300" || name.includes("沪深300")) return "hs300";
  if (sym === "000001" || name.includes("上证指数")) return "sh";
  if (sym === "399006" || name.includes("创业板")) return "cyb";
  if (sym === "000688" || name.includes("科创50")) return "kc50";
  if (sym === "000852" || name.includes("中证1000")) return "zz1000";
  return null;
}

function extractBenchmarksFromReviewDetails(
  detailsJson: string | null | undefined,
): Partial<Record<PulsePerformanceBenchmarkKey, { close: number; dayPct: number | null }>> {
  const out: Partial<Record<PulsePerformanceBenchmarkKey, { close: number; dayPct: number | null }>> = {};
  const details = parseJson<Record<string, unknown>>(detailsJson, {});
  const rawList = Array.isArray(details.benchmarks) ? (details.benchmarks as RawBenchmarkEntry[]) : [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const key = matchBenchmarkKey(item);
    if (!key) continue;
    const close = Number(item.close);
    if (!Number.isFinite(close) || close <= 0) continue;
    const ret1 = item.ret1Pct === null || item.ret1Pct === undefined ? null : Number(item.ret1Pct);
    out[key] = {
      close: round2(close),
      dayPct: ret1 !== null && Number.isFinite(ret1) ? round2(ret1) : null,
    };
  }
  return out;
}

export async function getPulsePortfolioPerformance(
  user: Identity,
  params: {
    workspaceId: string;
    trackId?: string;
    slug?: string;
    days?: number;
  },
): Promise<PulsePortfolioPerformanceResponse> {
  const { track } = await resolveTrackForAuth(
    { kind: "user", user },
    { workspaceId: params.workspaceId, trackId: params.trackId, slug: params.slug },
    "viewer",
  );

  const [snapshot, reviewRows, tradeRows, posRows] = await Promise.all([
    buildSnapshotForTrack(track),
    all<ReviewRow>(
      `SELECT id,track_id,workspace_id,kind,review_date,period,title,summary,market_tone,
              execution_score,total_equity,day_pnl,position_pct,tags_json,metrics_json,
              details_json,'' AS report_markdown,created_at,updated_at
       FROM pulse_portfolio_reviews
       WHERE track_id=? AND kind='daily'
       ORDER BY review_date ASC, updated_at ASC`,
      track.id,
    ),
    all<TradeRow>(
      `SELECT * FROM pulse_portfolio_trades
       WHERE track_id=?
       ORDER BY trade_date ASC, executed_at ASC, created_at ASC`,
      track.id,
    ),
    all<PositionRow>(
      `SELECT * FROM pulse_portfolio_positions
       WHERE track_id=?
       ORDER BY total_qty DESC, updated_at DESC`,
      track.id,
    ),
  ]);

  // Deduplicate daily reviews by review_date (latest update wins)
  const dailyByDate = new Map<string, ReviewRow>();
  for (const r of reviewRows) {
    if (!r.review_date || Number(r.total_equity || 0) <= 0) continue;
    dailyByDate.set(r.review_date, r);
  }
  const orderedReviews = [...dailyByDate.values()].sort((a, b) => a.review_date.localeCompare(b.review_date));

  // Aggregate trade counts, fees, external flows, and per-symbol stats
  const tradesCountByDate = new Map<string, number>();
  const externalFlowByDate = new Map<string, number>();
  let totalTrades = 0;
  let totalFees = 0;
  let latestTradeDate = "";

  type SymTradeAgg = {
    hasCalibrate: boolean;
    legacyCostBasis: number;
    buyCount: number;
    sellCount: number;
    buyCost: number;
    fees: number;
    firstDate: string;
    lastDate: string;
    name: string;
    vehicle: string;
    sector: string;
  };
  const symAgg = new Map<string, SymTradeAgg>();

  for (const tr of tradeRows) {
    const dt = tr.trade_date || "";
    if (dt && dt > latestTradeDate) latestTradeDate = dt;
    const fee = Math.max(0, Number(tr.fee || 0));
    const amt = Number(tr.amount || 0);
    if (tr.side === "deposit") {
      const flow = Math.abs(amt || Number(tr.price || 0));
      externalFlowByDate.set(dt, round2((externalFlowByDate.get(dt) || 0) + flow));
      continue;
    }
    if (tr.side === "withdraw") {
      const flow = Math.abs(amt || Number(tr.price || 0));
      externalFlowByDate.set(dt, round2((externalFlowByDate.get(dt) || 0) - flow));
      continue;
    }
    if (tr.side === "buy" || tr.side === "sell") {
      totalTrades += 1;
      totalFees = round2(totalFees + fee);
      if (dt) tradesCountByDate.set(dt, (tradesCountByDate.get(dt) || 0) + 1);
    }
    const sym = (tr.symbol || "").trim();
    if (!sym) continue;
    let agg = symAgg.get(sym);
    if (!agg) {
      agg = {
        hasCalibrate: false,
        legacyCostBasis: 0,
        buyCount: 0,
        sellCount: 0,
        buyCost: 0,
        fees: 0,
        firstDate: dt,
        lastDate: dt,
        name: tr.name || sym,
        vehicle: tr.vehicle || "",
        sector: tr.sector || "",
      };
      symAgg.set(sym, agg);
    }
    if (tr.name) agg.name = tr.name;
    if (tr.vehicle) agg.vehicle = tr.vehicle;
    if (tr.sector) agg.sector = tr.sector;
    if (dt && (!agg.firstDate || dt < agg.firstDate)) agg.firstDate = dt;
    if (dt && (!agg.lastDate || dt > agg.lastDate)) agg.lastDate = dt;
    agg.fees = round2(agg.fees + fee);

    if (tr.side === "calibrate_position") {
      agg.hasCalibrate = true;
      agg.legacyCostBasis = round2(Number(tr.quantity || 0) * Number(tr.price || 0));
    } else if (tr.side === "buy") {
      agg.buyCount += 1;
      const gross = Math.abs(amt) > 0 ? Math.abs(amt) : Number(tr.quantity || 0) * Number(tr.price || 0) + fee;
      agg.buyCost = round2(agg.buyCost + gross);
    } else if (tr.side === "sell") {
      agg.sellCount += 1;
    }
  }

  // Raw chronological equity nodes (daily reviews + optional live today point)
  type RawPoint = {
    date: string;
    totalEquity: number;
    positionPct: number;
    cashBalance: number | null;
    marketValue: number | null;
    isLive: boolean;
    reviewId: string | null;
    reviewTitle: string;
    marketTone: string;
    executionScore: number | null;
    rawBenchmarks: Partial<Record<PulsePerformanceBenchmarkKey, { close: number; dayPct: number | null }>>;
  };

  const rawPoints: RawPoint[] = orderedReviews.map((r) => ({
    date: r.review_date,
    totalEquity: round2(Number(r.total_equity || 0)),
    positionPct: round2(Number(r.position_pct || 0)),
    cashBalance: null,
    marketValue: null,
    isLive: false,
    reviewId: r.id,
    reviewTitle: r.title || "",
    marketTone: r.market_tone || "",
    executionScore: r.execution_score === null || r.execution_score === undefined ? null : Number(r.execution_score),
    rawBenchmarks: extractBenchmarksFromReviewDetails(r.details_json),
  }));

  const todayCST = snapshot.summary.todayDate;
  const liveEquity = round2(snapshot.summary.totalEquity);
  let latestQuoteDate = "";
  for (const pos of snapshot.positions) {
    if (pos.quoteUpdatedAt > 0) {
      const qd = shanghaiDateString(pos.quoteUpdatedAt);
      if (qd > latestQuoteDate) latestQuoteDate = qd;
    }
  }

  const lastRev = rawPoints[rawPoints.length - 1];
  if (!lastRev) {
    if (liveEquity > 0) {
      rawPoints.push({
        date: todayCST,
        totalEquity: liveEquity,
        positionPct: round2(snapshot.summary.positionPct),
        cashBalance: round2(snapshot.summary.cashBalance),
        marketValue: round2(snapshot.summary.marketValue),
        isLive: true,
        reviewId: null,
        reviewTitle: "",
        marketTone: "",
        executionScore: null,
        rawBenchmarks: {},
      });
    }
  } else if (todayCST > lastRev.date && liveEquity > 0) {
    const hasActivityAfterLastReview =
      latestTradeDate > lastRev.date ||
      latestQuoteDate > lastRev.date ||
      Math.abs(liveEquity - lastRev.totalEquity) >= 0.01;
    if (hasActivityAfterLastReview) {
      rawPoints.push({
        date: todayCST,
        totalEquity: liveEquity,
        positionPct: round2(snapshot.summary.positionPct),
        cashBalance: round2(snapshot.summary.cashBalance),
        marketValue: round2(snapshot.summary.marketValue),
        isLive: true,
        reviewId: null,
        reviewTitle: "",
        marketTone: "",
        executionScore: null,
        rawBenchmarks: {},
      });
    }
  } else if (lastRev && todayCST === lastRev.date) {
    lastRev.cashBalance = round2(snapshot.summary.cashBalance);
    lastRev.marketValue = round2(snapshot.summary.marketValue);
  }

  // Optional window slice (days > 0 filters calendar window relative to latest point, keeping at least 2 points if available)
  const reqDays = Number.isFinite(params.days) ? Math.max(0, Math.min(3650, Math.trunc(Number(params.days)))) : 0;
  let scopedRaw = rawPoints;
  if (reqDays > 0 && rawPoints.length > 2) {
    const latestMs = Date.parse(`${rawPoints[rawPoints.length - 1].date}T00:00:00+08:00`);
    const cutoffMs = latestMs - reqDays * 86_400_000;
    const filtered = rawPoints.filter((p) => Date.parse(`${p.date}T00:00:00+08:00`) >= cutoffMs);
    scopedRaw = filtered.length >= 2 ? filtered : rawPoints.slice(-2);
  }

  // Compute time-weighted NAV, drawdown, flows, and normalized benchmarks
  const benchBaseClose: Partial<Record<PulsePerformanceBenchmarkKey, number>> = {};
  for (const p of scopedRaw) {
    for (const k of BENCHMARK_KEYS) {
      if (benchBaseClose[k] === undefined && p.rawBenchmarks[k]?.close) {
        benchBaseClose[k] = p.rawBenchmarks[k]!.close;
      }
    }
  }

  const points: PulsePerformancePoint[] = [];
  let nav = 1;
  let peakNav = 1;
  let peakDate = scopedRaw[0]?.date || todayCST;
  let maxDrawdownPct = 0;
  let maxDrawdownStart: string | null = null;
  let maxDrawdownEnd: string | null = null;
  let cumPnl = 0;
  let netExternalFlow = 0;
  let winDays = 0;
  let lossDays = 0;
  let flatDays = 0;
  let bestDay: { date: string; pnl: number; pct: number } | null = null;
  let worstDay: { date: string; pnl: number; pct: number } | null = null;

  for (let i = 0; i < scopedRaw.length; i += 1) {
    const cur = scopedRaw[i];
    let flow = 0;
    let dayPnl = 0;
    let dayReturnPct = 0;

    if (i > 0) {
      const prev = scopedRaw[i - 1];
      for (const [fDate, fAmt] of externalFlowByDate.entries()) {
        if (fDate > prev.date && fDate <= cur.date) {
          flow = round2(flow + fAmt);
        }
      }
      netExternalFlow = round2(netExternalFlow + flow);
      dayPnl = round2(cur.totalEquity - prev.totalEquity - flow);
      const denom = prev.totalEquity + Math.max(0, flow);
      const r = denom > 0 ? dayPnl / denom : 0;
      nav = nav * (1 + r);
      cumPnl = round2(cumPnl + dayPnl);
      dayReturnPct = round2(r * 100);

      if (dayPnl > 0.005) winDays += 1;
      else if (dayPnl < -0.005) lossDays += 1;
      else flatDays += 1;

      if (!bestDay || dayReturnPct > bestDay.pct || (dayReturnPct === bestDay.pct && dayPnl > bestDay.pnl)) {
        bestDay = { date: cur.date, pnl: dayPnl, pct: dayReturnPct };
      }
      if (!worstDay || dayReturnPct < worstDay.pct || (dayReturnPct === worstDay.pct && dayPnl < worstDay.pnl)) {
        worstDay = { date: cur.date, pnl: dayPnl, pct: dayReturnPct };
      }
    }

    if (nav >= peakNav) {
      peakNav = nav;
      peakDate = cur.date;
    }
    const drawdownPct = peakNav > 0 ? round2(((nav - peakNav) / peakNav) * 100) : 0;
    if (drawdownPct < maxDrawdownPct) {
      maxDrawdownPct = drawdownPct;
      maxDrawdownStart = peakDate;
      maxDrawdownEnd = cur.date;
    }

    const benchmarks: Partial<Record<PulsePerformanceBenchmarkKey, PulsePerformanceBenchmarkPoint>> = {};
    for (const k of BENCHMARK_KEYS) {
      const rawB = cur.rawBenchmarks[k];
      const base = benchBaseClose[k];
      if (rawB && base && base > 0) {
        benchmarks[k] = {
          close: rawB.close,
          dayPct: rawB.dayPct,
          cumPct: round2(((rawB.close - base) / base) * 100),
        };
      }
    }

    points.push({
      date: cur.date,
      totalEquity: cur.totalEquity,
      positionPct: cur.positionPct,
      cashBalance: cur.cashBalance,
      marketValue: cur.marketValue,
      netFlow: flow,
      dayPnl,
      dayReturnPct,
      cumPnl,
      cumReturnPct: round2((nav - 1) * 100),
      drawdownPct,
      tradesCount: tradesCountByDate.get(cur.date) || 0,
      isLive: cur.isLive,
      reviewId: cur.reviewId,
      reviewTitle: cur.reviewTitle,
      marketTone: cur.marketTone,
      executionScore: cur.executionScore,
      benchmarks,
    });
  }

  // Benchmark summary cards (apples-to-apples alpha on each benchmark's latest available date)
  const benchmarksSummary: PulsePerformanceBenchmarkSeries[] = [];
  for (const k of BENCHMARK_KEYS) {
    let lastPt: PulsePerformancePoint | null = null;
    for (let i = points.length - 1; i >= 0; i -= 1) {
      if (points[i].benchmarks[k]) {
        lastPt = points[i];
        break;
      }
    }
    if (!lastPt || !lastPt.benchmarks[k]) continue;
    const bp = lastPt.benchmarks[k]!;
    benchmarksSummary.push({
      key: k,
      symbol: BENCHMARK_META[k].symbol,
      name: BENCHMARK_META[k].name,
      latestDate: lastPt.date,
      latestClose: bp.close,
      cumReturnPct: bp.cumPct,
      excessReturnPct: round2(lastPt.cumReturnPct - bp.cumPct),
    });
  }

  // Per-symbol P&L attribution (separating pre-strategy calibrated legacy holdings vs active strategy trades)
  const symbols: PulsePerformanceSymbolRow[] = [];
  let legacyRealizedPnl = 0;
  let strategyRealizedPnl = 0;
  let strategyUnrealizedPnl = 0;
  let strategyClosedWins = 0;
  let strategyClosedLosses = 0;

  for (const pos of posRows) {
    const agg = symAgg.get(pos.symbol);
    const totalQty = Number(pos.total_qty || 0);
    const isOpen = totalQty > 0.0001;
    const avgCost = Number(pos.avg_cost || 0);
    const lastPrice = Number(pos.last_price || 0) > 0 ? Number(pos.last_price) : avgCost;
    const marketValue = isOpen ? round2(totalQty * lastPrice) : 0;
    const realizedPnl = round2(Number(pos.realized_pnl || 0));
    const unrealizedPnl = isOpen ? round2(marketValue - totalQty * avgCost) : 0;
    const totalPnl = round2(realizedPnl + unrealizedPnl);
    const buyCount = agg?.buyCount || 0;
    const sellCount = agg?.sellCount || 0;
    const isLegacy = Boolean(agg?.hasCalibrate && buyCount === 0);

    let returnPct: number | null = null;
    if (agg && agg.buyCost > 0) {
      returnPct = round2((totalPnl / agg.buyCost) * 100);
    } else if (isOpen && avgCost > 0) {
      returnPct = round2(((lastPrice - avgCost) / avgCost) * 100);
    } else if (agg && agg.legacyCostBasis > 0) {
      returnPct = round2((totalPnl / agg.legacyCostBasis) * 100);
    }

    if (isLegacy) {
      legacyRealizedPnl = round2(legacyRealizedPnl + realizedPnl);
    } else {
      strategyRealizedPnl = round2(strategyRealizedPnl + realizedPnl);
      strategyUnrealizedPnl = round2(strategyUnrealizedPnl + unrealizedPnl);
      if (!isOpen && sellCount > 0) {
        if (realizedPnl > 0.005) strategyClosedWins += 1;
        else strategyClosedLosses += 1;
      }
    }

    symbols.push({
      symbol: pos.symbol,
      name: pos.name || agg?.name || pos.symbol,
      vehicle: pos.vehicle || agg?.vehicle || (isAShareEtfSymbol(pos.symbol) ? "行业ETF" : "主板个股"),
      sector: pos.sector || agg?.sector || "",
      isLegacy,
      isOpen,
      totalQty,
      avgCost: round4(avgCost),
      lastPrice: round4(lastPrice),
      marketValue,
      realizedPnl,
      unrealizedPnl,
      totalPnl,
      returnPct,
      totalFees: agg?.fees || 0,
      buyCount,
      sellCount,
      firstDate: agg?.firstDate || pos.first_buy_date || "",
      lastDate: agg?.lastDate || pos.last_buy_date || "",
    });
  }

  symbols.sort((a, b) => {
    if (a.isLegacy !== b.isLegacy) return a.isLegacy ? 1 : -1;
    if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
    return b.totalPnl - a.totalPnl;
  });

  const avgPositionPct =
    points.length > 0 ? round2(points.reduce((acc, p) => acc + p.positionPct, 0) / points.length) : snapshot.summary.positionPct;
  const firstPt = points[0];
  const lastPt = points[points.length - 1];

  return {
    trackId: track.id,
    slug: track.slug,
    currency: snapshot.account.currency || "CNY",
    asOfDate: lastPt?.date || todayCST,
    startDate: firstPt?.date || todayCST,
    startEquity: firstPt?.totalEquity ?? liveEquity,
    latestEquity: lastPt?.totalEquity ?? liveEquity,
    latestPositionPct: lastPt?.positionPct ?? snapshot.summary.positionPct,
    netExternalFlow,
    totalPnl: lastPt?.cumPnl ?? 0,
    totalReturnPct: lastPt?.cumReturnPct ?? 0,
    maxDrawdownPct,
    maxDrawdownStart,
    maxDrawdownEnd,
    winDays,
    lossDays,
    flatDays,
    bestDay,
    worstDay,
    avgPositionPct,
    totalTrades,
    totalFees,
    realizedPnl: snapshot.summary.realizedPnl,
    unrealizedPnl: snapshot.summary.unrealizedPnl,
    legacyRealizedPnl,
    strategyRealizedPnl,
    strategyUnrealizedPnl,
    strategyTotalPnl: round2(strategyRealizedPnl + strategyUnrealizedPnl),
    strategyClosedWins,
    strategyClosedLosses,
    benchmarks: benchmarksSummary,
    points,
    symbols,
  };
}
