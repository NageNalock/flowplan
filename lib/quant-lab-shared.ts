// Shared types and hash routing for the standalone Quant Lab (#quant-lab) module.
// Strictly isolated from #ic (A-share Investment Desk) and #schwab (Schwab Live).

export type QuantLabMode = "paper" | "backtest";
export type QuantLabTab = "overview" | "datasets" | "backtests" | "config";
export type QuantLabPaperTab = "desk" | "compare" | "monitor";

export const QUANT_LAB_TABS: readonly QuantLabTab[] = [
  "overview",
  "datasets",
  "backtests",
  "config",
] as const;

export const QUANT_LAB_PAPER_TABS: readonly QuantLabPaperTab[] = [
  "desk",
  "compare",
  "monitor",
] as const;

export type QuantLabPlace = {
  mode?: QuantLabMode;
  tab?: QuantLabTab;
  run?: string;
  paperTab?: QuantLabPaperTab;
  strategy?: string;
};

export function parseQuantLabHash(fragment: string): QuantLabPlace | null {
  const clean = (fragment || "").replace(/^#/, "");
  if (clean === "quant-lab") return {};
  if (!clean.startsWith("quant-lab?")) return null;
  const params = new URLSearchParams(clean.slice("quant-lab?".length));
  const rawMode = params.get("mode")?.trim().toLowerCase() || "";
  const mode: QuantLabMode | undefined =
    rawMode === "paper" || rawMode === "backtest" ? rawMode : undefined;
  const rawTab = params.get("tab")?.trim().toLowerCase() || "";
  const tab: QuantLabTab | undefined =
    rawTab === "overview" || rawTab === "datasets" || rawTab === "backtests" || rawTab === "config"
      ? rawTab
      : rawTab === "data"
        ? "datasets"
        : rawTab === "runs"
          ? "backtests"
          : rawTab === "settings"
            ? "config"
            : undefined;
  const rawRun = params.get("run")?.trim() || "";
  const run = rawRun && /^[A-Za-z0-9._-]{1,80}$/.test(rawRun) ? rawRun : undefined;
  const rawPaperTab = params.get("paper")?.trim().toLowerCase() || "";
  const paperTab: QuantLabPaperTab | undefined =
    rawPaperTab === "desk" || rawPaperTab === "compare" || rawPaperTab === "monitor"
      ? rawPaperTab
      : rawPaperTab === "login"
        ? "monitor"
        : undefined;
  const rawStrategy = params.get("strategy")?.trim().toUpperCase() || "";
  const strategy = rawStrategy && /^[A-Z0-9_-]{1,24}$/.test(rawStrategy) ? rawStrategy : undefined;
  const out: QuantLabPlace = {};
  if (mode) out.mode = mode;
  if (tab) out.tab = tab;
  if (run) out.run = run;
  if (paperTab) out.paperTab = paperTab;
  if (strategy) out.strategy = strategy;
  return out;
}

export function quantLabHashUrl(place?: QuantLabPlace): string {
  if (!place) return "quant-lab";
  const params = new URLSearchParams();
  if (place.mode) params.set("mode", place.mode);
  if (place.tab && place.tab !== "overview") params.set("tab", place.tab);
  if (place.run) params.set("run", place.run);
  if (place.paperTab && place.paperTab !== "desk") params.set("paper", place.paperTab);
  if (place.strategy) params.set("strategy", place.strategy);
  const qs = params.toString();
  return qs ? `quant-lab?${qs}` : "quant-lab";
}

export function resolveQuantLabMode(place: QuantLabPlace | null | undefined): QuantLabMode {
  if (place?.mode === "paper" || place?.mode === "backtest") return place.mode;
  if (place?.tab || place?.run) return "backtest";
  return "paper";
}

export type DatasetFreshnessLevel = "fresh" | "lagging" | "stale" | "missing";

export interface QuantLabDatasetFeedInfo {
  months: number;
  first_date: string | null;
  last_date: string | null;
  bytes: number;
  freshness: DatasetFreshnessLevel;
  calendar_days_behind: number | null;
}

export interface QuantLabSymbolDataset {
  symbol: string;
  equity_1m: QuantLabDatasetFeedInfo;
  options_0dte_1m: QuantLabDatasetFeedInfo;
  databento_spend_usd: number;
  downloaded_option_days: number;
}

export interface QuantLabManifestFile {
  path: string;
  bytes: number;
  sha256: string;
  mtime_utc: string;
}

export interface QuantLabUpdaterStatus {
  symbol?: string;
  last_run_utc: string | null;
  target_latest_session: string | null;
  missing_before?: number;
  new_days_added?: number;
  status: "ok" | "up_to_date" | "running" | "error" | "unknown";
  message: string;
}

export interface QuantLabDatasetsOverview {
  available: boolean;
  data_dir_label: string;
  schema_version: number;
  updated_at_utc: string | null;
  total_bytes: number;
  file_count: number;
  credit_budget_usd: number;
  total_databento_spend_usd: number;
  symbols: Record<string, QuantLabSymbolDataset>;
  updater: QuantLabUpdaterStatus | null;
}

export interface QuantLabSecretsStatus {
  databento_configured: boolean;
  databento_hint: string;
  alpaca_configured: boolean;
  alpaca_key_hint: string;
  alpaca_base_url: string;
  sync_token_configured: boolean;
  sync_token_updated_at: string | null;
  encryption_source: "encryption-key" | "secrets-key" | "file";
  updated_at_utc: string | null;
}

export interface QuantLabEnvSpec {
  python_version: string;
  pyproject_toml: string;
  pip_index_url: string;
  no_proxy_for_mirror: boolean;
  default_local_dir: string;
}

export interface QuantLabCurvePoint {
  date: string;
  equity: number;
  pnl: number;
}

export interface QuantLabYearlyStats {
  year: string;
  trades: number;
  wins: number;
  losses: number;
  win_rate: number | null;
  net_pnl: number;
  profit_factor: number | null;
  start_equity: number;
  end_equity: number;
  ret_pct: number;
  max_dd_pct: number;
  call_trades?: number;
  call_pnl?: number;
  put_trades?: number;
  put_pnl?: number;
}

export interface QuantLabParityBadge {
  qc_run_id?: string;
  qc_final_equity?: number | null;
  qc_max_dd_pct?: number | null;
  qc_trades?: number | null;
  overlap_days?: number | null;
  same_contract_days?: number | null;
  mean_abs_entry_diff?: number | null;
  mean_abs_exit_diff?: number | null;
  note?: string;
}

export interface QuantLabRunSummary {
  id: string;
  name: string;
  strategy_id: string;
  data_source: string;
  created_at_utc: string;
  elapsed_ms: number | null;
  pinned: boolean;
  tags: string[];
  notes: string;
  summary: {
    initial_cash: number;
    final_equity: number;
    total_ret_pct: number;
    cagr_pct: number;
    max_dd_pct: number;
    sharpe: number;
    trades: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    net_pnl: number;
    profit_factor: number | null;
    total_fees: number;
    sessions: number;
    traded_sessions: number;
    start_date: string | null;
    end_date: string | null;
  };
  by_side?: {
    CALL?: { trades: number; wins: number; win_rate: number | null; net_pnl: number; profit_factor: number | null };
    PUT?: { trades: number; wins: number; win_rate: number | null; net_pnl: number; profit_factor: number | null };
  };
  yearly: QuantLabYearlyStats[];
  parity_vs_qc?: QuantLabParityBadge | null;
  equity_curve: QuantLabCurvePoint[];
}

export interface QuantLabTrade {
  date: string;
  dir: "CALL" | "PUT" | string;
  symbol: string;
  strike: number;
  qty: number;
  entry_submitted?: string;
  entry_time?: string;
  entry_price?: number;
  exit_submitted?: string;
  exit_time?: string;
  exit_price?: number;
  exit_reason?: string;
  fees?: number;
  pnl: number;
  iv?: number;
}

export interface QuantLabRunDetail extends QuantLabRunSummary {
  params: Record<string, unknown>;
  skips: Record<string, number>;
  exits: Record<string, number>;
  trades: QuantLabTrade[];
}

export interface QuantLabOverviewResponse {
  datasets: QuantLabDatasetsOverview;
  secrets: QuantLabSecretsStatus;
  envSpec: QuantLabEnvSpec;
  runs: QuantLabRunSummary[];
  server_time_utc: string;
}

export interface DesktopQuantLabStatus {
  supported: boolean;
  localDir: string;
  dirExists: boolean;
  envPresent: boolean;
  venvPresent: boolean;
  pyprojectPresent: boolean;
  uvAvailable: boolean;
  localFiles: number;
  localBytes: number;
  localManifestUpdatedAt: string | null;
  syncing: boolean;
}

export interface DesktopQuantLabProgress {
  phase: "starting" | "secrets" | "env" | "datasets" | "done" | "error";
  message: string;
  current?: number;
  total?: number;
  bytesDone?: number;
  bytesTotal?: number;
}

// ---------- Forward Paper Trading Simulator (schwab-paper proxy) ----------

export interface PaperUpcomingEvent {
  date_ny: string;
  days_away: number;
  tags: string[];
  early_close: boolean;
}

export interface PaperGlobalCalendar {
  date_ny: string;
  is_trading_day: boolean;
  early_close: boolean;
  is_fomc: boolean;
  is_cpi: boolean;
  upcoming_events: PaperUpcomingEvent[];
  arrangement: string;
  open_at?: string | null;
  close_at?: string | null;
  next_open_at?: string | null;
  next_prepare_at?: string | null;
  next_half_day_ny?: string | null;
  next_half_day_close_at?: string | null;
  calendar_valid_through?: string | null;
  calendar_update_required: boolean;
  skip_half_day: boolean;
}

export interface PaperGlobalHeader {
  strategy_count: number;
  running_count: number;
  error_count: number;
  positions_strategies_count: number;
  today_fills_total: number;
  total_fills_all: number;
  login: {
    tone: "good" | "warn" | "info" | "neutral";
    label: string;
    detail: string;
    server_browser_running: boolean;
    last_verified_at?: string | null;
  };
  calendar: PaperGlobalCalendar;
  monitor_1h: {
    total: number;
    failed: number;
    success_rate: number | null;
    p95_ms: number | null;
  };
}

export interface PaperFinancialMetrics {
  account_initial_cash: number | null;
  opening_cash: number | null;
  equity: number | null;
  cash: number | null;
  realized_pnl: number | null;
  daily_pnl: number | null;
  daily_return_pct: number | null;
  cumulative_pnl: number | null;
  cumulative_return_pct: number | null;
  fees: number | null;
  cumulative_fees: number | null;
  valuation_stale: boolean;
}

export interface PaperMacroProfile {
  macro_skip_mode: string;
  skips_fomc: boolean;
  skips_cpi: boolean;
  skips_half_day: boolean;
  skips_today: boolean;
  skips_today_reason: string | null;
}

export interface PaperSparkPoint {
  date_ny: string;
  equity: number;
  return_pct: number;
}

export interface PaperPositionItem {
  symbol: string;
  side?: "CALL" | "PUT" | null;
  quantity: number;
  entry_price?: number | null;
  average_price?: number | null;
  mark?: number | null;
  mark_stale?: boolean;
}

export interface PaperStrategyCard {
  id: string;
  version?: string | null;
  description: string;
  tags: string[];
  immediate_fill?: boolean;
  execution_timing?: string;
  group: "5k" | "1k";
  is_new: boolean;
  run_state: string;
  run_state_label: string;
  account_pending: boolean;
  start_date_ny?: string | null;
  heartbeat_at?: string | null;
  last_bar_end?: string | null;
  financial: PaperFinancialMetrics;
  max_drawdown_pct: number | null;
  win_days: number;
  loss_days: number;
  sessions_count: number;
  sparkline: PaperSparkPoint[];
  positions_count: number;
  positions: PaperPositionItem[];
  open_orders_count: number;
  today_fills_count: number;
  total_fills_count: number;
  daily_target_budget: number | null;
  put_weight_percent?: number | null;
  put_budget?: number | null;
  macro: PaperMacroProfile;
  has_error: boolean;
  last_error?: string | null;
  automation?: {
    state?: string | null;
    message?: string | null;
    next_open_at?: string | null;
    next_prepare_at?: string | null;
  } | null;
}

export interface PaperOverviewResponse {
  paper_only: true;
  generated_at: string;
  global: PaperGlobalHeader;
  strategies: PaperStrategyCard[];
}

export interface PaperEquityPoint {
  date_ny: string;
  equity: number;
  initial_cash: number | null;
  daily_pnl: number;
  cumulative_pnl: number;
  return_pct: number;
  drawdown_pct: number;
  fills_count: number;
  fees: number;
  run_state?: string | null;
}

export interface PaperFillRow {
  date_ny: string | null;
  timestamp: number | null;
  displayed_bj: string;
  direction: string;
  action: "BUY" | "SELL";
  side: "CALL" | "PUT" | null;
  symbol: string;
  quantity: number;
  signed_quantity: number;
  price: number | null;
  fee: number | null;
  execution_basis?: string | null;
  basis_label: string;
  is_historical: boolean;
  supplemental_put: boolean;
}

export interface PaperSessionRow {
  date_ny: string;
  run_state?: string | null;
  run_state_label?: string | null;
  initial_cash: number | null;
  cash: number | null;
  realized_pnl: number | null;
  fees: number | null;
  fills_count: number;
}

export interface PaperNoticeItem {
  level: "info" | "warn" | "error";
  code: string;
  title: string;
  body: string;
  action_route?: string;
  action_label?: string;
}

export interface PaperStrategyNavItem {
  id: string;
  description: string;
  tags: string[];
  group: "5k" | "1k";
  run_state: string;
  run_state_label: string;
  equity: number | null;
  daily_pnl: number | null;
  cumulative_pnl: number | null;
  cumulative_return_pct: number | null;
  positions_count: number;
  has_error: boolean;
}

export interface PaperStrategyDetailResponse {
  paper_only: true;
  generated_at: string;
  strategy_id: string;
  immediate_fill?: boolean;
  execution_timing?: string;
  global: PaperGlobalHeader;
  meta: {
    id: string;
    version?: string | null;
    source_sha256?: string | null;
    description: string;
    tags: string[];
    immediate_fill?: boolean;
    execution_timing?: string;
    macro: PaperMacroProfile;
    primary_symbol: string;
  };
  run_state: string;
  run_state_label: string;
  account_pending: boolean;
  start_date_ny?: string | null;
  started_at?: string | null;
  heartbeat_at?: string | null;
  last_bar_end?: string | null;
  financial: PaperFinancialMetrics;
  performance: {
    max_drawdown_pct: number | null;
    win_days: number;
    loss_days: number;
    flat_days: number;
    total_fees: number | null;
    total_fills: number;
    sessions_count: number;
  };
  equity_curve: PaperEquityPoint[];
  budget: {
    daily_target_budget: number | null;
    lane_budget_limits: Record<string, number | null>;
    put_weight_percent?: number | null;
    put_budget?: number | null;
    supplemental_put_limit?: number | null;
    supplemental_put_net?: number | null;
    weekly_entry_limit?: number | null;
    weekly_entry_used?: boolean | null;
    monthly_entry_limit?: number | null;
    monthly_entries_used?: number | null;
    monthly_entry_period?: string | null;
  };
  market: {
    primary_symbol: string;
    last_close: number | null;
    or_low: number | null;
    or_high: number | null;
    vwap: number | null;
    minute_samples: number;
    processed_minutes: number;
    expected_minutes?: number | null;
    replayed_minutes: number;
    coverage_complete: boolean;
    signals_since_start: number;
    historical_signals_skipped: number;
    lanes?: Record<
      string,
      {
        ticker?: string;
        signals: number;
        gate_allowed: number;
        entries: number;
        last_failure?: string | null;
        last_close?: number | string | null;
        or_low?: number | string | null;
        or_high?: number | string | null;
        vwap?: number | string | null;
        minute_samples?: number;
      }
    > | null;
    rebound?: {
      state?: string;
      date_ny?: string;
      open?: number | string;
      high?: number | string;
      high_day?: string;
      low?: number | string;
      low_day?: string;
    } | null;
  };
  positions: PaperPositionItem[];
  open_orders: Array<{
    id?: string;
    symbol?: string;
    quantity?: number;
    status?: string;
    submitted_time?: string;
  }>;
  fills: PaperFillRow[];
  sessions: PaperSessionRow[];
  history_complete: boolean;
  warnings: string[];
  backfill?: {
    accounting?: string;
    start_date_ny: string;
    end_date_ny: string;
    forward_start_date_ny?: string;
    trading_days: number;
    processed_minutes: number;
    data_source: string;
    ending_cash: string | number;
    net_pnl: string | number;
    trades: number;
    days: Array<{
      date_ny: string;
      minutes: number;
      call_signals: number;
      put_signals: number;
      weight_pct?: number;
      trades: number;
      realized_pnl: string | number;
      reason: string;
    }>;
  } | null;
  continuation?: {
    previous_session_date?: string;
    account_initial_cash?: string | number;
    skipped_sessions?: string[];
    skipped_half_days?: string[];
    prior_includes_approximate_replay?: boolean;
  } | null;
  replay?: {
    mode?: string;
    live_handoff_at?: string | null;
  } | null;
  automation?: Record<string, unknown> | null;
  notices: PaperNoticeItem[];
  strategies_nav: PaperStrategyNavItem[];
}

export interface PaperCurvesBatchResponse {
  paper_only: true;
  curves: Array<{
    id: string;
    name: string;
    initial_cash: number;
    equity: number | null;
    cumulative_pnl: number | null;
    cumulative_return_pct: number | null;
    daily_pnl: number | null;
    max_drawdown_pct: number | null;
    sessions_count: number;
    total_fills: number;
    win_days: number;
    loss_days: number;
    equity_curve: PaperEquityPoint[];
  }>;
}

export interface PaperMonitorRequestRow {
  id: string;
  operation_id: string;
  started: number;
  finished?: number | null;
  duration_ms?: number | null;
  kind: string;
  method: string;
  route: string;
  status?: number | null;
  outcome: string;
  error: string;
  purpose: string;
  source: string;
  attempt: number;
  bytes?: number | null;
  pid?: number | null;
}

export interface PaperMonitorResponse {
  at: number;
  retention_days: number;
  filters: Record<string, string>;
  error?: string | null;
  summary: {
    total: number;
    operations: number;
    success: number;
    failed: number;
    pending: number;
    p50_ms?: number | null;
    p95_ms?: number | null;
    max_ms?: number | null;
    retries: number;
    rate_limited: number;
  };
  requests: PaperMonitorRequestRow[];
  breakdown: Array<{
    kind: string;
    total: number;
    failed: number;
    mean_ms?: number | null;
    p95_ms?: number | null;
    max_ms?: number | null;
  }>;
  trend: Array<{
    bucket: number;
    total: number;
    failed: number;
    mean_ms?: number | null;
  }>;
  trend_start: number;
  trend_bucket_seconds: number;
  events: Array<{ at: number; payload: { reason: string } }>;
  login_events: Array<{ at: number; payload: Record<string, unknown> }>;
  writers: Array<{ pid: number; at: number; dropped: number; failed: number; queue_size: number }>;
  session?: {
    at: number;
    payload: {
      login_validated?: boolean;
      imported_at?: number;
      server_clock_offset_seconds?: number | null;
      scopes?: Record<string, { expires_at: number; refresh_available?: boolean }>;
    };
  } | null;
  issue?: { at: number; payload: { reason: string } } | null;
  meta: {
    recording_started_at?: number | null;
    last_cleanup_at?: number | null;
  };
  page: number;
  pages: number;
  runtime: {
    state: string;
    pid?: number | null;
    process_alive: boolean;
    active: boolean;
    heartbeat_at?: number | null;
    heartbeat_age_seconds?: number | null;
    bar_at?: number | null;
    bar_age_seconds?: number | null;
    minute_samples: number;
  };
  automation?: Record<string, unknown> | null;
  login_control?: Record<string, unknown> | null;
  labels: {
    kinds: Record<string, string>;
    outcomes: Record<string, string>;
    errors: Record<string, string>;
    sources: Record<string, string>;
  };
  global: PaperGlobalHeader;
}

export interface PaperLoginResponse {
  paper_only: true;
  mode: "server" | "server_readonly" | "local" | "disabled";
  can_trigger: boolean;
  public_login_url: string;
  public_vnc_url: string | null;
  snapshot: Record<string, unknown> | null;
  global: PaperGlobalHeader;
}
