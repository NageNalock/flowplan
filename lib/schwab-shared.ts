export type SchwabTab = "desk" | "orders" | "reviews" | "system";

export const SCHWAB_TABS: readonly SchwabTab[] = ["desk", "orders", "reviews", "system"] as const;

export type SchwabPlace = {
  tab?: SchwabTab;
};

export function parseSchwabHash(fragment: string): SchwabPlace | null {
  const clean = (fragment || "").replace(/^#/, "");
  if (clean === "schwab") return {};
  if (!clean.startsWith("schwab?")) return null;
  const params = new URLSearchParams(clean.slice("schwab?".length));
  const rawTab = params.get("tab")?.trim().toLowerCase() || "";
  const tab: SchwabTab | undefined =
    rawTab === "desk" || rawTab === "orders" || rawTab === "reviews" || rawTab === "system"
      ? rawTab
      : rawTab === "review"
        ? "reviews"
        : rawTab === "events" || rawTab === "settings"
          ? "system"
          : undefined;
  return tab ? { tab } : {};
}

export function schwabHashUrl(place?: SchwabPlace): string {
  if (!place || !place.tab || place.tab === "desk") return "schwab";
  return `schwab?tab=${encodeURIComponent(place.tab)}`;
}

export function isPutDisabledByWeight(
  strategy?: { or_locked?: boolean; weight_step?: number | null } | null,
): boolean {
  return Boolean(
    strategy?.or_locked &&
      strategy.weight_step !== null &&
      strategy.weight_step !== undefined &&
      strategy.weight_step < 10,
  );
}

export function formatPutGateLabel(
  strategy?: { or_locked?: boolean; weight_step?: number | null; put_weight_pct?: number | null } | null,
): string {
  if (!strategy?.or_locked || strategy.weight_step === null || strategy.weight_step === undefined) {
    return "待锁定";
  }
  if (strategy.weight_step < 10) {
    return `Put 已停用 (档位 ${strategy.weight_step} < 10)`;
  }
  const pct = strategy.put_weight_pct && strategy.put_weight_pct > 0
    ? strategy.put_weight_pct
    : Math.max(75, strategy.weight_step * 5);
  return `${pct}% (档位 ${strategy.weight_step}/20)`;
}

export function formatFunnelStepDetail(
  step: SchwabFunnelStep,
  strategy?: { or_locked?: boolean; weight_step?: number | null } | null,
): string {
  if (!strategy || !isPutDisabledByWeight(strategy)) return step.detail;
  const tag = `Put 已停用 (档位 ${strategy.weight_step} < 10)`;
  if (step.id === "opening_range") {
    return step.detail.replace(/Put\s*权重\s*\d+%(?:\s*\([^)]*\))?/, tag);
  }
  if (step.id === "sizing") {
    return step.detail.replace(/Put\s*\$[\d,.]+/, tag);
  }
  return step.detail;
}

export type SchwabMode = "PAUSED" | "LIVE" | "HALTED";

export interface SchwabRiskConfig {
  entry_limit_slippage: string;
  max_option_spread: string;
  entry_order_timeout_sec: number;
  max_daily_loss_pct: string;
  exit_time_et?: string;
  alerts_enabled: boolean;
  alert_email: string;
}

export interface SchwabControlState {
  version: number;
  mode: SchwabMode;
  mode_updated_at: string;
  mode_reason: string;
  updated_by: string;
  halt_reason: string | null;
  halted_at: string | null;
  armed_at: string | null;
  risk: SchwabRiskConfig;
}

export interface SchwabFunnelStep {
  id: string;
  label: string;
  status: "pass" | "pending" | "blocked" | "error" | "armed" | "triggered" | "paused" | "live";
  detail: string;
}

export interface SchwabShadowDecision {
  status: string;
  symbol?: string;
  right?: string;
  strike?: number;
  bid?: number;
  ask?: number;
  spread?: number;
  iv_est?: number | null;
  qty?: number;
  used_floor?: boolean;
  sig_budget?: number;
  floor_budget?: number;
  est_cost?: number;
  limit_price?: number;
  reason?: string;
  mode_at_eval?: SchwabMode;
  at?: string;
}

export interface SchwabPositionView {
  trade_id: number;
  symbol: string;
  right: string | null;
  strike: number | null;
  qty: number;
  entry_price: number;
  entry_ask: number | null;
  entry_time: string;
  entry_fees: number;
  bid: number | null;
  ask: number | null;
  mark: number | null;
  stop_price: number;
  distance_to_stop_pct: number | null;
  unrealized_pnl: number;
  unrealized_pct: number;
  quote_updated_at: string | null;
  active_exit: {
    reason: string;
    stage: number;
    stage_name?: string;
    started_at: string;
  } | null;
}

export interface SchwabScopeHealth {
  cached_ttl_seconds: number;
  refresh_available: boolean;
}

export interface SchwabSessionHealth {
  checked_at_utc?: string;
  imported_at?: string;
  profiles?: string[];
  scopes?: Record<string, SchwabScopeHealth>;
  login_validated?: boolean;
  server_clock_offset_seconds?: number | null;
  server_clock_skew_seconds?: number | null;
}

export interface SchwabOverview {
  service: string;
  server_time_utc: string;
  server_time_ny: string;
  strategy_id: string;
  strategy_description: string;
  strategy_sha256: string;
  control: SchwabControlState;
  can_arm: boolean;
  arm_blockers: string[];
  account: {
    connected: boolean;
    account_masked: string;
    equity: number | null;
    opening_equity: number | null;
    cash: number | null;
    settled_cash: number | null;
    long_option_bp: number | null;
    intraday_bp: number | null;
    is_pdt: boolean | null;
    day_trade_count: number | null;
    broker_positions_count: number;
    synced_at: string | null;
    error: string | null;
  };
  session_health: SchwabSessionHealth | null;
  login_status: {
    available: boolean;
    state?: string;
    message?: string;
    busy?: boolean;
    paused?: boolean;
    browser_connected?: boolean;
    server_browser_running?: boolean;
    error?: string;
  };
  market: {
    day: string;
    is_trading_day: boolean;
    early_close: boolean;
    skip_half_day: boolean;
    skip_macro: boolean;
    phase: string;
    open_iso: string | null;
    close_iso: string | null;
    exit_at_iso: string | null;
    seconds_to_exit: number | null;
    spy_price: number | null;
    spy_prev_close: number | null;
    spy_change_pct: number | null;
    processed_bars: number;
    last_bar_end: string | null;
  };
  strategy: {
    prior_closes_loaded: boolean;
    prior_closes_error: string | null;
    vol_mult: number;
    above_sma20: boolean;
    trend_bps: number | null;
    opening_bps: number | null;
    weight_step: number | null;
    last_weight_step: number;
    put_enabled?: boolean | null;
    put_weight_pct: number | null;
    or_locked: boolean;
    or_high: number | null;
    or_low: number | null;
    or_mid: number | null;
    vwap: number | null;
    call_arm_at: string | null;
    daily_budget: number | null;
    put_budget: number | null;
    floor_budget: number | null;
    active_signal: {
      right: string;
      direction: string;
      spot: number;
      signal_time: string;
      deadline: string;
      budget: number;
      resolved: boolean;
    } | null;
    shadow_decision: SchwabShadowDecision | null;
    funnel_steps: SchwabFunnelStep[];
  };
  position: SchwabPositionView | null;
  reconcile: {
    checked: boolean;
    matches: boolean | null;
    local_checks_passed?: boolean;
    differences: Array<{ symbol: string; expected: string; actual: string }>;
    unresolved_submissions: string[];
    open_orders_count: number;
  };
  paper_comparison: {
    available: boolean;
    strategy_id: string;
    equity?: number | null;
    realized_pnl?: number | null;
    unrealized_pnl?: number | null;
    position?: unknown;
    last_failure?: string | null;
    put_weight_percent?: number | null;
    vol_mult?: number | null;
    above_sma20?: boolean | null;
    state?: string | null;
  };
  today: {
    realized_pnl: number;
    unrealized_pnl: number;
    total_pnl: number;
    fees: number;
    trades_count: number;
  };
  stats: {
    total_trades: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    net_pnl: number;
    total_fees: number;
    avg_entry_slippage: number | null;
    avg_exit_slippage: number | null;
    max_drawdown_pct: number;
    sessions_count: number;
  };
  alerts_configured: boolean;
}

export interface SchwabOrderRow {
  id: number;
  day: string;
  client_order_key: string;
  broker_order_id: string | null;
  symbol: string;
  display_symbol: string | null;
  instruction: string;
  order_type: string;
  requested_qty: number;
  limit_price: number | null;
  quote_bid: number | null;
  quote_ask: number | null;
  status: string;
  filled_qty: number;
  avg_fill_price: number | null;
  fees: number;
  slippage_per_share: number | null;
  reason: string | null;
  stage: string | null;
  created_at: string;
  updated_at: string;
}

export interface SchwabOrdersResponse {
  orders: SchwabOrderRow[];
  broker_open_orders: Array<{
    order_id: string;
    symbol: string;
    display_symbol?: string | null;
    status: string;
    quantity: string;
    filled_quantity: string;
    remaining_quantity: string;
    average_fill_price: string | null;
  }>;
}

export interface SchwabTradeRow {
  id: number;
  day: string;
  symbol: string;
  right: string | null;
  strike: number | null;
  qty: number;
  entry_time: string;
  entry_price: number;
  entry_ask: number | null;
  exit_time: string | null;
  exit_price: number | null;
  exit_bid: number | null;
  exit_reason: string | null;
  gross_pnl: number | null;
  fees: number;
  net_pnl: number | null;
  return_pct: number | null;
  entry_slippage: number | null;
  exit_slippage: number | null;
  paper_net_pnl: number | null;
  status: string;
}

export interface SchwabDailySessionRow {
  day: string;
  strategy_id: string;
  status: string;
  mode_summary: string;
  opening_equity: number | null;
  closing_equity: number | null;
  realized_pnl: number;
  fees: number;
  trades_count: number;
  skip_reason: string | null;
  vol_mult: number | null;
  above_sma20: number | null;
  trend_bps: number | null;
  opening_bps: number | null;
  weight_step: number | null;
  or_high: number | null;
  or_low: number | null;
  vwap: number | null;
  daily_budget: number | null;
  floor_budget: number | null;
  paper_pnl: number | null;
  paper_trades: number | null;
  updated_at: string;
}

export interface SchwabEquityPoint {
  day: string;
  equity: number;
  realized_pnl: number;
  paper_pnl: number | null;
  trades_count: number;
  drawdown_pct: number;
}

export interface SchwabIntradayPoint {
  id: number;
  ts: string;
  day: string;
  equity: number;
  cash: number | null;
  long_option_bp: number | null;
  unrealized_pnl: number;
  position_symbol: string | null;
  position_qty: number;
}

export interface SchwabReviewsResponse {
  summary: SchwabOverview["stats"];
  equity_curve: SchwabEquityPoint[];
  sessions: SchwabDailySessionRow[];
  trades: SchwabTradeRow[];
  intraday_equity: SchwabIntradayPoint[];
}

export interface SchwabEventRow {
  id: number;
  ts: string;
  day: string;
  level: string;
  category: string;
  code: string;
  message: string;
  detail: unknown;
}

export interface SchwabEventsResponse {
  events: SchwabEventRow[];
}
