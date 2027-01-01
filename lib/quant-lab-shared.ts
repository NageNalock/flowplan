// Shared types and hash routing for the standalone Quant Lab (#quant-lab) module.
// Strictly isolated from #ic (A-share Investment Desk) and #schwab (Schwab Live).

export type QuantLabTab = "overview" | "datasets" | "backtests" | "config";

export const QUANT_LAB_TABS: readonly QuantLabTab[] = [
  "overview",
  "datasets",
  "backtests",
  "config",
] as const;

export type QuantLabPlace = {
  tab?: QuantLabTab;
  run?: string;
};

export function parseQuantLabHash(fragment: string): QuantLabPlace | null {
  const clean = (fragment || "").replace(/^#/, "");
  if (clean === "quant-lab") return {};
  if (!clean.startsWith("quant-lab?")) return null;
  const params = new URLSearchParams(clean.slice("quant-lab?".length));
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
  const out: QuantLabPlace = {};
  if (tab) out.tab = tab;
  if (run) out.run = run;
  return out;
}

export function quantLabHashUrl(place?: QuantLabPlace): string {
  if (!place) return "quant-lab";
  const params = new URLSearchParams();
  if (place.tab && place.tab !== "overview") params.set("tab", place.tab);
  if (place.run) params.set("run", place.run);
  const qs = params.toString();
  return qs ? `quant-lab?${qs}` : "quant-lab";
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
