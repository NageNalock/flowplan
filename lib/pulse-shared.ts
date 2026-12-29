export type PulseStatus = "ok" | "pending" | "attention" | "warn" | "error";

export type PulseSourceMode = "push" | "http_json" | "collector";

export type PulseAlertSeverity = "info" | "action" | "warn" | "error";

export type PulseMetricTone = "neutral" | "ok" | "warn" | "error" | "accent";

export type PulseEmailMode = "every_change" | "alerts_only" | "all_runs";

export const PULSE_STATUSES: readonly PulseStatus[] = ["ok", "pending", "attention", "warn", "error"] as const;
export const PULSE_SOURCE_MODES: readonly PulseSourceMode[] = ["push", "http_json", "collector"] as const;
export const PULSE_ALERT_SEVERITIES: readonly PulseAlertSeverity[] = ["info", "action", "warn", "error"] as const;
export const PULSE_METRIC_TONES: readonly PulseMetricTone[] = ["neutral", "ok", "warn", "error", "accent"] as const;
export const PULSE_EMAIL_MODES: readonly PulseEmailMode[] = ["every_change", "alerts_only", "all_runs"] as const;

export type PulseEmailConfig = {
  enabled: boolean;
  recipients: string[];
  mode: PulseEmailMode;
  minSeverity: PulseAlertSeverity;
  cooldownSec: number;
  includeReport: boolean;
};

export const DEFAULT_PULSE_EMAIL_CONFIG: PulseEmailConfig = {
  enabled: false,
  recipients: [],
  mode: "every_change",
  minSeverity: "action",
  cooldownSec: 0,
  includeReport: true,
};

export type PulseHttpExtractMetric = {
  key?: string;
  label: string;
  path: string;
  prefix?: string;
  suffix?: string;
  sparkline?: boolean;
};

export type PulseHttpExtractConfig = {
  nativePulse?: boolean;
  headlineTemplate?: string;
  primaryLabel?: string;
  primaryPath?: string;
  primaryPrefix?: string;
  primarySuffix?: string;
  metrics?: PulseHttpExtractMetric[];
};

export type PulseSourceView = {
  mode: PulseSourceMode;
  intervalSec: number | null;
  url?: string;
  method?: "GET" | "POST";
  body?: string;
  extract?: PulseHttpExtractConfig;
  collector?: string;
  params?: Record<string, unknown>;
  secretKeys: string[];
  lastPullAt: number;
  lastPullError: string;
};

export type PulseMetric = {
  key?: string;
  label: string;
  value: string;
  delta?: string;
  numeric?: number | null;
  tone?: PulseMetricTone;
  sparkline?: boolean;
};

export type PulseLink = {
  label: string;
  url: string;
};

export type PulseNextAction = {
  key: string;
  title: string;
  detail?: string;
  dueAt: string;
};

export type PulseAlertRecord = {
  key: string;
  severity: PulseAlertSeverity;
  title: string;
  detail?: string;
  url?: string;
  fingerprint: string;
};

export type PulseAlertView = {
  key: string;
  severity: PulseAlertSeverity;
  title: string;
  detail: string;
  url: string;
  fingerprint: string;
  source: "report" | "next_action" | "stale" | "pull_error";
  state: "active" | "acked" | "snoozed";
  ackUntil: number | null;
  dueAt?: string | null;
};

export type PulseActionOrderSide = "buy" | "sell" | "rotate" | "hold" | "avoid";

export type PulseWatchTimingConfig = {
  watchKind?: string;
  triggerLow?: number | null;
  triggerHigh?: number | null;
  confirmMode?: "reversal" | "vwap_hold" | "breakout" | "touch" | string;
  confirmPct?: number | null;
  requireVwap?: "above" | "below" | "none" | string;
  maxGapUpPct?: number | null;
  maxDropBlockPct?: number | null;
  notBeforeTime?: string;
  fallbackTime?: string;
  sellRatioPct?: number | null;
  note?: string;
};

export type PulseIntradayReevalStatus = {
  available: boolean;
  reason?: string;
  started?: boolean;
  running: boolean;
  trigger?: string;
  reevalReason?: string;
  startedAt?: string;
  finishedAt?: string;
  lastError?: string;
  autoCountToday?: number;
  autoDate?: string;
};

export type PulseReviewKind = "daily" | "weekly";

export const PULSE_REVIEW_KINDS: readonly PulseReviewKind[] = ["daily", "weekly"] as const;

export type PulseReviewSummary = {
  id: string;
  trackId: string;
  kind: PulseReviewKind;
  reviewDate: string;
  period: string;
  title: string;
  summary: string;
  marketTone: string;
  executionScore: number | null;
  totalEquity: number;
  dayPnl: number;
  positionPct: number;
  tags: string[];
  metrics: PulseMetric[];
  createdAt: number;
  updatedAt: number;
};

export type PulseReviewDetail = PulseReviewSummary & {
  details: Record<string, unknown>;
  reportMarkdown: string;
};

export type PulseReviewListResponse = {
  trackId: string;
  total: number;
  items: PulseReviewSummary[];
};

export type PulseReviewTriggerStatus = PulseIntradayReevalStatus;

export type PulseActionOrder = {
  key: string;
  action: string;
  side?: PulseActionOrderSide;
  symbol: string;
  name: string;
  vehicle?: string;
  sector?: string;
  currentPrice?: number;
  changePct?: number;
  orderPrice?: string;
  suggestedPrice?: number;
  suggestedQty?: number;
  suggestedAmount?: number;
  targetPositionPct?: number;
  sellableQty?: number;
  todayLockedQty?: number;
  stopLoss?: number;
  takeProfit?: number;
  timingRule?: PulseWatchTimingConfig | null;
  rotateFromSymbol?: string;
  rotateFromName?: string;
  rotateFromQty?: number;
  rotateFromPrice?: number;
  plainReason?: string;
  urgent?: boolean;
};

export type PulseSectorHeatItem = {
  sector: string;
  signal: string;
  driver?: string;
  representativeEtf?: string;
};

export type PulseSymbolProfile = {
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  industry?: string;
  lastPrice: number;
  changePct: number;
  highPrice?: number;
  vwap?: number;
  volumeRatio?: number;
  defaultStopLoss?: number;
  defaultTakeProfit?: number;
  found: boolean;
};

export type PulseSymbolLookupResponse = {
  available: boolean;
  reason?: string;
  items: PulseSymbolProfile[];
};

export type PulseNewsHit = {
  id: number;
  publishedAt: number;
  publishedDate: string;
  source: string;
  sourceCount: number;
  level: string;
  title: string;
  snippet: string;
  url?: string;
  sectors?: string[];
  symbols?: string[];
  tags?: string[];
  isRisk: boolean;
  score?: number;
  matchMode?: string;
};

export type PulseNewsSearchResponse = {
  available: boolean;
  reason?: string;
  query: string;
  days: number;
  sort: string;
  vectorUsed: boolean;
  totalHits: number;
  items: PulseNewsHit[];
};

export type PulseNewsStatsResponse = {
  available: boolean;
  reason?: string;
  totalItems?: number;
  canonicalClusters?: number;
  vectorCount?: number;
  embeddingEnabled?: boolean;
  embeddingModel?: string;
  riskItems?: number;
  earliestDate?: string;
  latestDate?: string;
  fileSizeBytes?: number;
  bySource?: Record<string, number>;
  bySector?: Record<string, number>;
};

export type PulseStockInspectionResponse = {
  available: boolean;
  reason?: string;
  symbol?: string;
  name?: string;
  instrumentType?: string;
  sector?: string;
  suggestedStopLoss?: number;
  suggestedBuyLow?: number;
  suggestedBuyHigh?: number;
  hydratedNotices?: number;
  report?: {
    symbol: string;
    name?: string;
    instrumentType: string;
    group?: string;
    tradeDate: string;
    close: number;
    ret1Pct: number;
    ret5Pct: number;
    ret20Pct: number;
    ret60Pct: number;
    ma20: number;
    ma60: number;
    aboveMa20: boolean;
    aboveMa60: boolean;
    atr14Pct: number;
    cmf20: number;
    pricePos250Pct?: number;
    pricePos750Pct?: number;
    highVolumeStall?: boolean;
    gateStatus: string;
    gateReasons?: string[];
    valuation?: {
      lastPrice: number;
      pctChange: number;
      pe?: number;
      pb?: number;
      turnoverRate?: number;
      totalMarketCapYi?: number;
    };
    fundFlow?: {
      available: boolean;
      net1Yi: number;
      net5Yi: number;
      net20Yi: number;
      ratio20Pct: number;
      positiveDays20: number;
    };
    riskAlertCount?: number;
  };
  newsTimeline?: {
    symbol: string;
    name?: string;
    sector?: string;
    days: number;
    totalCount: number;
    riskCount: number;
    items: PulseNewsHit[];
  };
};

export type PulsePortfolioTradeSide =
  | "buy"
  | "sell"
  | "deposit"
  | "withdraw"
  | "dividend"
  | "split"
  | "calibrate_position"
  | "calibrate_cash";

export const PULSE_PORTFOLIO_TRADE_SIDES: readonly PulsePortfolioTradeSide[] = [
  "buy",
  "sell",
  "deposit",
  "withdraw",
  "dividend",
  "split",
  "calibrate_position",
  "calibrate_cash",
] as const;

export type PulsePortfolioWatchKind = "buy_dip" | "rotate_in" | "sell_timing" | "stop_loss" | "take_profit" | "custom";
export type PulsePortfolioWatchStatus = "watching" | "triggered" | "ignored_today" | "paused" | "executed" | "expired";

export const PULSE_PORTFOLIO_WATCH_KINDS: readonly PulsePortfolioWatchKind[] = [
  "buy_dip",
  "rotate_in",
  "sell_timing",
  "stop_loss",
  "take_profit",
  "custom",
] as const;

export const PULSE_PORTFOLIO_WATCH_STATUSES: readonly PulsePortfolioWatchStatus[] = [
  "watching",
  "triggered",
  "ignored_today",
  "paused",
  "executed",
  "expired",
] as const;

export type PulsePortfolioAccount = {
  trackId: string;
  workspaceId: string;
  currency: string;
  cashBalance: number;
  cashReserve: number;
  maxPositionPct: number;
  maxSinglePct: number;
  maxSectorPct: number;
  commissionRate: number;
  minCommission: number;
  etfWaiveMinFee: boolean;
  stampDutyRate: number;
  transferFeeRate: number;
  rotationMinHoldDays: number;
  trailingActivatePct: number;
  trailingDrawdownPct: number;
  updatedAt: number;
};

export type PulsePortfolioPosition = {
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  totalQty: number;
  todayBoughtQty: number;
  sellableQty: number;
  avgCost: number;
  lastPrice: number;
  lastChangePct: number;
  quoteUpdatedAt: number;
  marketValue: number;
  weightPct: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  realizedPnl: number;
  firstBuyDate: string;
  lastBuyDate: string;
  holdDays: number;
  highWaterPrice: number;
  drawdownFromHighPct: number;
  tPlusRule: 0 | 1;
  stopLoss: number | null;
  takeProfit: number | null;
  trailingStopPct: number | null;
  watchEnabled: boolean;
  locked: boolean;
  notes: string;
  updatedAt: number;
};

export type PulsePortfolioTrade = {
  id: string;
  tradeDate: string;
  executedAt: number;
  side: PulsePortfolioTradeSide;
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  quantity: number;
  price: number;
  fee: number;
  amount: number;
  tPlusRule: 0 | 1;
  stopLoss: number | null;
  takeProfit: number | null;
  signalKey: string;
  notes: string;
  createdBy: string;
  createdAt: number;
};

export type PulsePortfolioWatch = {
  id: string;
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  kind: PulsePortfolioWatchKind;
  source: "ic" | "manual";
  status: PulsePortfolioWatchStatus;
  priority: number;
  buyLow: number | null;
  buyHigh: number | null;
  maxGapUpPct: number;
  stopLoss: number | null;
  takeProfit: number | null;
  timingConfig?: PulseWatchTimingConfig | null;
  targetPositionPct: number;
  rotateFromSymbol: string;
  rotateFromName: string;
  reason: string;
  ignoredDate: string;
  lastTriggeredAt: number;
  lastTriggerPrice: number;
  triggerCountToday: number;
  triggerDate: string;
  createdAt: number;
  updatedAt: number;
};

export type PulsePortfolioSummary = {
  todayDate: string;
  totalEquity: number;
  marketValue: number;
  cashBalance: number;
  availableCash: number;
  positionPct: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
  realizedPnl: number;
  openPositionsCount: number;
  t1LockedPositionsCount: number;
  activeWatchesCount: number;
  sectorWeights: { sector: string; marketValue: number; weightPct: number }[];
};

export type PulsePortfolioSnapshot = {
  trackId: string;
  slug: string;
  portfolioEnabled: boolean;
  account: PulsePortfolioAccount;
  summary: PulsePortfolioSummary;
  positions: PulsePortfolioPosition[];
  watches: PulsePortfolioWatch[];
  recentTrades: PulsePortfolioTrade[];
  actionOrders: PulseActionOrder[];
  executedSignalKeysToday: string[];
};

export type PulsePerformanceBenchmarkKey = "hs300" | "sh" | "cyb" | "kc50" | "zz1000";

export type PulsePerformanceBenchmarkPoint = {
  close: number;
  dayPct: number | null;
  cumPct: number;
};

export type PulsePerformancePoint = {
  date: string;
  totalEquity: number;
  positionPct: number;
  cashBalance: number | null;
  marketValue: number | null;
  netFlow: number;
  dayPnl: number;
  dayReturnPct: number;
  cumPnl: number;
  cumReturnPct: number;
  drawdownPct: number;
  tradesCount: number;
  isLive: boolean;
  reviewId: string | null;
  reviewTitle: string;
  marketTone: string;
  executionScore: number | null;
  benchmarks: Partial<Record<PulsePerformanceBenchmarkKey, PulsePerformanceBenchmarkPoint>>;
};

export type PulsePerformanceBenchmarkSeries = {
  key: PulsePerformanceBenchmarkKey;
  symbol: string;
  name: string;
  latestDate: string;
  latestClose: number;
  cumReturnPct: number;
  excessReturnPct: number;
};

export type PulsePerformanceSymbolRow = {
  symbol: string;
  name: string;
  vehicle: string;
  sector: string;
  isLegacy: boolean;
  isOpen: boolean;
  totalQty: number;
  avgCost: number;
  lastPrice: number;
  marketValue: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  returnPct: number | null;
  totalFees: number;
  buyCount: number;
  sellCount: number;
  firstDate: string;
  lastDate: string;
};

export type PulsePortfolioPerformanceResponse = {
  trackId: string;
  slug: string;
  currency: string;
  asOfDate: string;
  startDate: string;
  startEquity: number;
  latestEquity: number;
  latestPositionPct: number;
  netExternalFlow: number;
  totalPnl: number;
  totalReturnPct: number;
  maxDrawdownPct: number;
  maxDrawdownStart: string | null;
  maxDrawdownEnd: string | null;
  winDays: number;
  lossDays: number;
  flatDays: number;
  bestDay: { date: string; pnl: number; pct: number } | null;
  worstDay: { date: string; pnl: number; pct: number } | null;
  avgPositionPct: number;
  totalTrades: number;
  totalFees: number;
  realizedPnl: number;
  unrealizedPnl: number;
  legacyRealizedPnl: number;
  strategyRealizedPnl: number;
  strategyUnrealizedPnl: number;
  strategyTotalPnl: number;
  strategyClosedWins: number;
  strategyClosedLosses: number;
  benchmarks: PulsePerformanceBenchmarkSeries[];
  points: PulsePerformancePoint[];
  symbols: PulsePerformanceSymbolRow[];
};

export function isAShareEtfSymbol(symbol: string, vehicle = ""): boolean {
  const v = vehicle.trim().toUpperCase();
  if (v.includes("ETF") || v.includes("基金")) return true;
  const s = symbol.trim().replace(/^(SH|SZ|BJ)/i, "");
  if (s.length !== 6) return false;
  return s.startsWith("51") || s.startsWith("56") || s.startsWith("58") || s.startsWith("159");
}

export function estimateAShareTradeFee(input: {
  side: "buy" | "sell";
  symbol: string;
  vehicle?: string;
  amount: number;
  commissionRate?: number;
  minCommission?: number;
  etfWaiveMinFee?: boolean;
  stampDutyRate?: number;
  transferFeeRate?: number;
}): number {
  const amt = Math.max(0, Number(input.amount) || 0);
  if (amt <= 0) return 0;
  const isEtf = isAShareEtfSymbol(input.symbol, input.vehicle || "");
  const commRate = input.commissionRate ?? 0.00025;
  const minComm = input.minCommission ?? 5;
  const waiveMin = isEtf && (input.etfWaiveMinFee ?? true);
  let commission = amt * commRate;
  if (!waiveMin && commission < minComm) commission = minComm;
  const transferFee = isEtf ? 0 : amt * (input.transferFeeRate ?? 0.00001);
  const stampDuty = input.side === "sell" && !isEtf ? amt * (input.stampDutyRate ?? 0.0005) : 0;
  return Math.round((commission + transferFee + stampDuty) * 100) / 100;
}

export type PulseTrackSummary = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  shortName: string;
  group: string;
  status: PulseStatus;
  effectiveStatus: PulseStatus;
  headline: string;
  primaryMetric: PulseMetric | null;
  metrics: PulseMetric[];
  links: PulseLink[];
  nextAction: PulseNextAction | null;
  nextActionDue: boolean;
  expectedIntervalSec: number | null;
  stale: boolean;
  staleForSec: number | null;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  sortOrder: number;
  activeAlerts: PulseAlertView[];
  mutedAlertsCount: number;
  lastRunId: string | null;
  lastRunAt: number;
  lastChangedAt: number;
  source: PulseSourceView;
  email: PulseEmailConfig;
  emailLastSentAt: number;
  portfolioEnabled: boolean;
  actionOrders: PulseActionOrder[];
  sectorHeat: PulseSectorHeatItem[];
};

export type PulseRunSummary = {
  id: string;
  status: PulseStatus;
  headline: string;
  primaryMetric: PulseMetric | null;
  metrics: PulseMetric[];
  alertCount: number;
  hasChanges: boolean;
  hasReport: boolean;
  createdAt: number;
};

export type PulseSparklineSeries = {
  key: string;
  label: string;
  points: { ts: number; value: number }[];
};

export type PulseTrackDetailPayload = {
  track: PulseTrackSummary;
  allAlerts: PulseAlertView[];
  selectedRunId: string | null;
  reportMarkdown: string;
  actionOrders: PulseActionOrder[];
  sectorHeat: PulseSectorHeatItem[];
  sparklines: PulseSparklineSeries[];
  runs: PulseRunSummary[];
  mailConfigured: boolean;
};

export type PulseOverviewCounts = {
  total: number;
  ok: number;
  pending: number;
  attention: number;
  warn: number;
  error: number;
  stale: number;
  activeAlerts: number;
  actionAlerts: number;
};

export type PulseOverviewPayload = {
  workspaceId: string;
  generatedAt: number;
  tracks: PulseTrackSummary[];
  groups: string[];
  counts: PulseOverviewCounts;
  mailConfigured: boolean;
};

export type PulseTokenSummary = {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
};

export type PulseRefreshResult = {
  refreshed: number;
  skipped: number;
  failed: number;
  results: { trackId: string; slug: string; ok: boolean; skipped?: boolean; error?: string }[];
  overview: PulseOverviewPayload;
};

export function pulseSeverityRank(severity: PulseAlertSeverity): number {
  switch (severity) {
    case "error":
      return 4;
    case "warn":
      return 3;
    case "action":
      return 2;
    case "info":
      return 1;
  }
}

export function pulseStatusRank(status: PulseStatus): number {
  switch (status) {
    case "error":
      return 4;
    case "warn":
      return 3;
    case "attention":
      return 2;
    case "pending":
      return 1;
    case "ok":
      return 0;
  }
}

/**
 * Deterministic ordering for the single-row top status strip:
 * error/stale > warn > action/attention > pinned > pending > normal,
 * with muted tracks pushed to the end.
 */
export function pulsePriorityScore(track: Pick<PulseTrackSummary, "muted" | "stale" | "effectiveStatus" | "activeAlerts" | "pinned">): number {
  if (track.muted) return -100;
  let score = 0;
  if (track.stale || track.effectiveStatus === "error") score = 1000;
  else if (track.effectiveStatus === "warn") score = 800;
  else if (track.effectiveStatus === "attention") score = 600;
  else if (track.effectiveStatus === "pending") score = 300;
  else score = 100;

  if (track.activeAlerts.length > 0) {
    const topAlert = Math.max(...track.activeAlerts.map((a) => pulseSeverityRank(a.severity)));
    score += topAlert * 20;
  }
  if (track.pinned) score += 150;
  return score;
}

export function comparePulseTracks(a: PulseTrackSummary, b: PulseTrackSummary): number {
  const pa = pulsePriorityScore(a);
  const pb = pulsePriorityScore(b);
  if (pa !== pb) return pb - pa;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  if (a.lastRunAt !== b.lastRunAt) return b.lastRunAt - a.lastRunAt;
  return a.name.localeCompare(b.name);
}
