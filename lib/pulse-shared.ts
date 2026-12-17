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
