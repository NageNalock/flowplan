import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { all, id, lockFor, nowText, one, run, transaction } from "./db";
import { db } from "./db-driver";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import { securityEvent } from "./security-events";
import { ct } from "./content-locale";
import { homeLayout, saveHomeLayout, type HomeState } from "./home-layout";
import { makeWidget } from "./home-layout-schema";
import { openSecret, sealSecret } from "./secret-box";
import { mailConfig } from "./mail";
import {
  dispatchPulseEmailsForIngest,
  mergePulseEmailConfig,
  normalizePulseEmailConfig,
  pulseEmailPatchSchema,
  sendDirectPulseTestEmail,
} from "./pulse-mail";
import type { Identity } from "./types";
import {
  comparePulseTracks,
  PULSE_ALERT_SEVERITIES,
  PULSE_METRIC_TONES,
  PULSE_SOURCE_MODES,
  PULSE_STATUSES,
  pulseSeverityRank,
  pulseStatusRank,
  type PulseActionOrder,
  type PulseAlertRecord,
  type PulseAlertSeverity,
  type PulseAlertView,
  type PulseHttpExtractConfig,
  type PulseLink,
  type PulseMetric,
  type PulseNextAction,
  type PulseOverviewCounts,
  type PulseOverviewPayload,
  type PulseRunSummary,
  type PulseSectorHeatItem,
  type PulseSourceMode,
  type PulseSourceView,
  type PulseSparklineSeries,
  type PulseStatus,
  type PulseTokenSummary,
  type PulseTrackDetailPayload,
  type PulseTrackSummary,
} from "./pulse-shared";

const uuid = z.uuid();
const MAX_TOKENS_PER_WORKSPACE = 20;
const MAX_RUNS_PER_TRACK = 500;
const MAX_REPORTS_KEPT = 30;
const MAX_RUN_AGE_MS = 90 * 86_400_000;
const MAX_MARKDOWN_CHARS = 200_000;
const TOKEN_LAST_USED_STEP_MS = 5 * 60_000;

const safeHttpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => /^https?:\/\/[^\s]+$/i.test(value), "Invalid URL.");

const metricSchema = z.object({
  key: z.string().trim().min(1).max(60).optional(),
  label: z.string().trim().min(1).max(40),
  value: z.string().trim().min(1).max(60),
  delta: z.string().trim().max(32).optional(),
  numeric: z.number().finite().nullable().optional(),
  tone: z.enum(PULSE_METRIC_TONES).optional(),
  sparkline: z.boolean().optional(),
});

const linkSchema = z.object({
  label: z.string().trim().min(1).max(48),
  url: safeHttpUrl,
});

const nextActionSchema = z.object({
  key: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(160),
  detail: z.string().trim().max(500).optional(),
  dueAt: z
    .string()
    .trim()
    .refine((v) => Number.isFinite(Date.parse(v)), "Invalid ISO timestamp for nextAction.dueAt"),
});

const alertInputSchema = z.object({
  key: z.string().trim().min(1).max(120),
  severity: z.enum(PULSE_ALERT_SEVERITIES).default("warn"),
  title: z.string().trim().min(1).max(200),
  detail: z.string().trim().max(1000).optional(),
  url: safeHttpUrl.optional(),
  fingerprint: z.string().trim().max(128).optional(),
});

const actionOrderSchema = z.object({
  key: z.string().trim().min(1).max(120),
  action: z.string().trim().min(1).max(32),
  side: z.enum(["buy", "sell", "rotate", "hold", "avoid"]).optional(),
  symbol: z.string().trim().min(1).max(20),
  name: z.string().trim().min(1).max(60),
  vehicle: z.string().trim().max(32).optional(),
  sector: z.string().trim().max(40).optional(),
  currentPrice: z.number().finite().min(0).max(1e6).optional(),
  changePct: z.number().finite().min(-100).max(500).optional(),
  orderPrice: z.string().trim().max(120).optional(),
  suggestedPrice: z.number().finite().min(0).max(1e6).optional(),
  suggestedQty: z.number().finite().min(0).max(1e9).optional(),
  suggestedAmount: z.number().finite().min(0).max(1e11).optional(),
  targetPositionPct: z.number().finite().min(0).max(100).optional(),
  sellableQty: z.number().finite().min(0).max(1e9).optional(),
  todayLockedQty: z.number().finite().min(0).max(1e9).optional(),
  stopLoss: z.number().finite().min(0).max(1e6).optional(),
  takeProfit: z.number().finite().min(0).max(1e6).optional(),
  timingRule: z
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
    .optional(),
  rotateFromSymbol: z.string().trim().max(20).optional(),
  rotateFromName: z.string().trim().max(60).optional(),
  rotateFromQty: z.number().finite().min(0).max(1e9).optional(),
  rotateFromPrice: z.number().finite().min(0).max(1e6).optional(),
  plainReason: z.string().trim().max(300).optional(),
  urgent: z.boolean().optional(),
});

const sectorHeatItemSchema = z.object({
  sector: z.string().trim().min(1).max(40),
  signal: z.string().trim().min(1).max(20),
  driver: z.string().trim().max(240).optional(),
  representativeEtf: z.string().trim().max(20).optional(),
});

const ingestSchema = z.object({
  workspaceId: uuid.optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Slug must be 1–64 lowercase letters, digits, ., _, or -."),
  name: z.string().trim().min(1).max(80).optional(),
  shortName: z.string().trim().max(32).optional(),
  group: z.string().trim().max(60).optional(),
  status: z.enum(PULSE_STATUSES).default("ok"),
  expectedIntervalSec: z.number().int().min(60).max(30 * 86_400).nullable().optional(),
  headline: z.string().trim().max(240).default(""),
  primaryMetric: metricSchema.nullable().optional(),
  metrics: z.array(metricSchema).max(12).optional(),
  links: z.array(linkSchema).max(12).optional(),
  nextAction: nextActionSchema.nullable().optional(),
  alerts: z.array(alertInputSchema).max(50).optional(),
  actionOrders: z.array(actionOrderSchema).max(30).optional(),
  sectorHeat: z.array(sectorHeatItemSchema).max(24).optional(),
  portfolioEnabled: z.boolean().optional(),
  reportMarkdown: z.string().max(MAX_MARKDOWN_CHARS).optional(),
  changed: z.boolean().optional(),
});

export const COLLECTOR_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}\.(py|mjs|js|sh)$/i;

const httpExtractMetricSchema = z.object({
  key: z.string().trim().min(1).max(60).optional(),
  label: z.string().trim().min(1).max(40),
  path: z.string().trim().min(1).max(200),
  prefix: z.string().max(16).optional(),
  suffix: z.string().max(16).optional(),
  sparkline: z.boolean().optional(),
});

const httpExtractSchema = z.object({
  nativePulse: z.boolean().optional(),
  headlineTemplate: z.string().max(240).optional(),
  primaryLabel: z.string().trim().max(40).optional(),
  primaryPath: z.string().trim().max(200).optional(),
  primaryPrefix: z.string().max(16).optional(),
  primarySuffix: z.string().max(16).optional(),
  metrics: z.array(httpExtractMetricSchema).max(10).optional(),
});

const sourcePatchSchema = z.object({
  mode: z.enum(PULSE_SOURCE_MODES).optional(),
  intervalSec: z.number().int().min(60).max(7 * 86_400).nullable().optional(),
  url: safeHttpUrl.optional(),
  method: z.enum(["GET", "POST"]).optional(),
  body: z.string().max(32_000).optional(),
  extract: httpExtractSchema.optional(),
  collector: z.string().trim().regex(COLLECTOR_NAME_RE, "Invalid collector filename.").optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  setSecrets: z.record(z.string().trim().min(1).max(80), z.string().max(4096)).optional(),
  removeSecretKeys: z.array(z.string().trim().min(1).max(80)).max(32).optional(),
});

export type StoredSourceConfig = {
  url?: string;
  method?: "GET" | "POST";
  body?: string;
  extract?: PulseHttpExtractConfig;
  collector?: string;
  params?: Record<string, unknown>;
};

export type TrackRow = {
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  short_name: string;
  group_name: string;
  status: string;
  headline: string;
  primary_metric_json: string;
  metrics_json: string;
  links_json: string;
  next_action_json: string;
  active_alerts_json: string;
  expected_interval_sec: number | null;
  pinned: number;
  muted: number;
  archived: number;
  sort_order: number;
  source_mode: string;
  source_config_json: string;
  source_secrets_sealed: string;
  pull_interval_sec: number | null;
  last_pull_at: number;
  last_pull_error: string;
  email_config_json: string;
  portfolio_enabled?: number;
  action_orders_json?: string;
  sector_heat_json?: string;
  last_run_id: string | null;
  last_run_at: number;
  last_changed_at: number;
  created_at: string;
  updated_at: string;
};

type RunRow = {
  id: string;
  track_id: string;
  workspace_id: string;
  status: string;
  headline: string;
  primary_metric_json: string;
  metrics_json: string;
  alerts_json: string;
  action_orders_json?: string;
  sector_heat_json?: string;
  report_markdown: string;
  has_changes: number;
  created_at: number;
};

type AlertStateRow = {
  track_id: string;
  alert_key: string;
  state: "acked" | "snoozed";
  fingerprint: string;
  ack_until: number | null;
  updated_by: string | null;
  updated_at: number;
};

type TokenRow = {
  id: string;
  workspace_id: string;
  created_by: string;
  name: string;
  prefix: string;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
};

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function alertFingerprint(severity: string, title: string, detail: string): string {
  return createHash("sha256")
    .update(`${severity}\n${title.trim()}\n${detail.trim()}`)
    .digest("hex")
    .slice(0, 16);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed === undefined ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

function normalizeStatus(raw: string): PulseStatus {
  return (PULSE_STATUSES as readonly string[]).includes(raw) ? (raw as PulseStatus) : "ok";
}

function normalizeSourceMode(raw: string | null | undefined): PulseSourceMode {
  return raw && (PULSE_SOURCE_MODES as readonly string[]).includes(raw) ? (raw as PulseSourceMode) : "push";
}

const sourceSecretAad = (trackId: string) => `pulse-source:${trackId}`;

export function sealPulseSourceSecrets(trackId: string, secrets: Record<string, string>): string {
  const entries = Object.entries(secrets).filter(([k, v]) => k.trim() && v !== "");
  if (entries.length === 0) return "";
  return sealSecret(JSON.stringify(Object.fromEntries(entries)), sourceSecretAad(trackId));
}

export function openPulseSourceSecrets(trackId: string, sealed: string | null | undefined): Record<string, string> {
  if (!sealed) return {};
  try {
    const raw = sealed.startsWith("fps1:") ? openSecret(sealed, sourceSecretAad(trackId)) : sealed;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function formatOverdueDuration(sec: number): string {
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))}m`;
  if (sec < 48 * 3600) return `${(sec / 3600).toFixed(sec < 10 * 3600 ? 1 : 0)}h`;
  return `${Math.round(sec / 86_400)}d`;
}

function severityToStatus(severity: PulseAlertSeverity): PulseStatus {
  switch (severity) {
    case "error":
      return "error";
    case "warn":
      return "warn";
    case "action":
      return "attention";
    case "info":
      return "ok";
  }
}

function buildTrackView(
  row: TrackRow,
  stateRows: AlertStateRow[],
  nowMs: number,
  emailLastSentAt = 0,
): { summary: PulseTrackSummary; allAlerts: PulseAlertView[] } {
  const baseStatus = normalizeStatus(row.status);
  const primaryMetric = parseJson<PulseMetric | null>(row.primary_metric_json, null);
  const metrics = parseJson<PulseMetric[]>(row.metrics_json, []);
  const links = parseJson<PulseLink[]>(row.links_json, []);
  const nextAction = parseJson<PulseNextAction | null>(row.next_action_json, null);
  const reportedAlerts = parseJson<PulseAlertRecord[]>(row.active_alerts_json, []);
  const muted = !!row.muted;
  const pinned = !!row.pinned;
  const archived = !!row.archived;

  const stateMap = new Map<string, AlertStateRow>();
  for (const s of stateRows) stateMap.set(s.alert_key, s);

  const candidates: Array<{
    key: string;
    severity: PulseAlertSeverity;
    title: string;
    detail: string;
    url: string;
    fingerprint: string;
    source: "report" | "next_action" | "stale" | "pull_error";
    dueAt?: string | null;
  }> = [];
  const seenKeys = new Set<string>();

  for (const a of reportedAlerts) {
    if (!a || !a.key || seenKeys.has(a.key)) continue;
    seenKeys.add(a.key);
    const detail = (a.detail || "").trim();
    const fp = a.fingerprint || alertFingerprint(a.severity, a.title, detail);
    candidates.push({
      key: a.key,
      severity: a.severity,
      title: a.title,
      detail,
      url: a.url || "",
      fingerprint: fp,
      source: "report",
    });
  }

  let nextActionDue = false;
  if (nextAction) {
    const dueMs = Date.parse(nextAction.dueAt);
    if (Number.isFinite(dueMs) && dueMs <= nowMs) {
      nextActionDue = true;
      if (!seenKeys.has(nextAction.key)) {
        seenKeys.add(nextAction.key);
        const detail = (nextAction.detail || "").trim();
        candidates.push({
          key: nextAction.key,
          severity: "action",
          title: nextAction.title,
          detail,
          url: "",
          fingerprint: alertFingerprint("action", nextAction.title, `${nextAction.dueAt}\n${detail}`),
          source: "next_action",
          dueAt: nextAction.dueAt,
        });
      }
    }
  }

  let stale = false;
  let staleForSec: number | null = null;
  const expectedIntervalSec = row.expected_interval_sec ? Number(row.expected_interval_sec) : null;
  if (!muted && !archived && expectedIntervalSec && row.last_run_at > 0) {
    const elapsedSec = Math.floor((nowMs - Number(row.last_run_at)) / 1000);
    if (elapsedSec > expectedIntervalSec) {
      stale = true;
      staleForSec = elapsedSec;
      const staleKey = "system:stale";
      if (!seenKeys.has(staleKey)) {
        seenKeys.add(staleKey);
        candidates.push({
          key: staleKey,
          severity: "error",
          title: ct(
            `Kein Bericht seit ${formatOverdueDuration(elapsedSec)}`,
            `No report for ${formatOverdueDuration(elapsedSec)}`,
          ),
          detail: ct(
            `Erwartetes Intervall: alle ${formatOverdueDuration(expectedIntervalSec)}.`,
            `Expected interval: every ${formatOverdueDuration(expectedIntervalSec)}.`,
          ),
          url: "",
          // Tie stale fingerprint to the last_run_at so any new run resets stale state cleanly.
          fingerprint: `stale:${row.last_run_at}`,
          source: "stale",
        });
      }
    }
  }

  if (!muted && !archived && row.last_pull_error) {
    const pullErrKey = "system:pull-error";
    if (!seenKeys.has(pullErrKey)) {
      seenKeys.add(pullErrKey);
      candidates.push({
        key: pullErrKey,
        severity: "error",
        title: ct("Abruf fehlgeschlagen", "Live pull failed"),
        detail: row.last_pull_error,
        url: "",
        fingerprint: alertFingerprint("error", "pull-error", row.last_pull_error),
        source: "pull_error",
      });
    }
  }

  const allAlerts: PulseAlertView[] = candidates.map((c) => {
    const st = stateMap.get(c.key);
    let state: "active" | "acked" | "snoozed" = "active";
    let ackUntil: number | null = null;
    if (st && st.fingerprint === c.fingerprint) {
      if (st.state === "acked") {
        state = "acked";
      } else if (st.state === "snoozed" && st.ack_until && Number(st.ack_until) > nowMs) {
        state = "snoozed";
        ackUntil = Number(st.ack_until);
      }
    }
    return {
      key: c.key,
      severity: c.severity,
      title: c.title,
      detail: c.detail,
      url: c.url,
      fingerprint: c.fingerprint,
      source: c.source,
      state,
      ackUntil,
      ...(c.dueAt ? { dueAt: c.dueAt } : {}),
    };
  });

  allAlerts.sort((a, b) => {
    const sa = a.state === "active" ? 1 : 0;
    const sb = b.state === "active" ? 1 : 0;
    if (sa !== sb) return sb - sa;
    return pulseSeverityRank(b.severity) - pulseSeverityRank(a.severity);
  });

  const activeAlerts = muted ? [] : allAlerts.filter((a) => a.state === "active");
  const mutedAlertsCount = allAlerts.filter((a) => a.state !== "active").length;

  // If stale alert was explicitly acked/snoozed, don't force top-level stale red banner.
  const activeStale = activeAlerts.some((a) => a.source === "stale");

  let effectiveStatus: PulseStatus = muted ? "ok" : baseStatus;
  if (!muted) {
    for (const a of activeAlerts) {
      const fromAlert = severityToStatus(a.severity);
      if (pulseStatusRank(fromAlert) > pulseStatusRank(effectiveStatus)) {
        effectiveStatus = fromAlert;
      }
    }
    // If all reported alerts were acked and baseStatus was warn/error solely because of them,
    // keep warn/error only if there are zero reported alerts (script explicitly set status) OR active alerts exist.
    if (
      activeAlerts.length === 0 &&
      reportedAlerts.length > 0 &&
      (baseStatus === "warn" || baseStatus === "error" || baseStatus === "attention")
    ) {
      effectiveStatus = "ok";
    }
  }

  const sourceMode = normalizeSourceMode(row.source_mode);
  const sourceCfg = parseJson<StoredSourceConfig>(row.source_config_json, {});
  const secretKeys = Object.keys(openPulseSourceSecrets(row.id, row.source_secrets_sealed)).sort();
  const source: PulseSourceView = {
    mode: sourceMode,
    intervalSec: row.pull_interval_sec ? Number(row.pull_interval_sec) : null,
    ...(sourceMode === "http_json"
      ? {
          url: sourceCfg.url || "",
          method: sourceCfg.method || "GET",
          ...(sourceCfg.body ? { body: sourceCfg.body } : {}),
          ...(sourceCfg.extract ? { extract: sourceCfg.extract } : {}),
        }
      : {}),
    ...(sourceMode === "collector"
      ? {
          collector: sourceCfg.collector || "",
          params: sourceCfg.params || {},
        }
      : {}),
    secretKeys,
    lastPullAt: Number(row.last_pull_at || 0),
    lastPullError: row.last_pull_error || "",
  };

  const summary: PulseTrackSummary = {
    id: row.id,
    workspaceId: row.workspace_id,
    slug: row.slug,
    name: row.name,
    shortName: row.short_name || row.name,
    group: row.group_name || "",
    status: baseStatus,
    effectiveStatus,
    headline: row.headline || "",
    primaryMetric,
    metrics,
    links,
    nextAction,
    nextActionDue: nextActionDue && !muted,
    expectedIntervalSec,
    stale: activeStale,
    staleForSec: activeStale ? staleForSec : null,
    pinned,
    muted,
    archived,
    sortOrder: Number(row.sort_order || 0),
    activeAlerts,
    mutedAlertsCount,
    lastRunId: row.last_run_id,
    lastRunAt: Number(row.last_run_at || 0),
    lastChangedAt: Number(row.last_changed_at || 0),
    source,
    email: normalizePulseEmailConfig(row.email_config_json),
    emailLastSentAt,
    portfolioEnabled: Number(row.portfolio_enabled || 0) !== 0,
    actionOrders: parseJson<PulseActionOrder[]>(row.action_orders_json, []),
    sectorHeat: parseJson<PulseSectorHeatItem[]>(row.sector_heat_json, []),
  };

  return { summary, allAlerts };
}

// ---- Narrow-Scope Pulse Ingest Tokens (fpp_…) ----

export async function createPulseToken(user: Identity, rawInput: unknown): Promise<{ token: string; record: PulseTokenSummary }> {
  if (user.demo) throw new HttpError(403, ct("In der Demo nicht verfügbar.", "Not available in demo."));
  if (user.apiScope) throw new HttpError(403, ct("API-Tokens können keine weiteren Tokens anlegen.", "API tokens cannot create other tokens."));
  const input = z
    .object({
      workspaceId: uuid,
      name: z.string().trim().min(1).max(80),
      days: z.number().int().min(1).max(3650).nullable().optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");
  await lockFor(`pulse-tokens:${input.workspaceId}`);

  const count = Number(
    (await one<{ n: number }>("SELECT COUNT(*) n FROM pulse_tokens WHERE workspace_id=?", input.workspaceId))?.n || 0,
  );
  if (count >= MAX_TOKENS_PER_WORKSPACE) {
    throw new HttpError(409, ct(`Höchstens ${MAX_TOKENS_PER_WORKSPACE} Pulse-Tokens pro Arbeitsbereich.`, `At most ${MAX_TOKENS_PER_WORKSPACE} pulse tokens per workspace.`));
  }

  const token = `fpp_${randomBytes(30).toString("base64url")}`;
  const tokenId = id();
  const createdAt = Date.now();
  const expiresAt = input.days ? createdAt + input.days * 86_400_000 : null;
  const prefix = token.slice(0, 11);

  await run(
    `INSERT INTO pulse_tokens(id,workspace_id,created_by,name,token_hash,prefix,created_at,last_used_at,expires_at)
     VALUES(?,?,?,?,?,?,?,NULL,?)`,
    tokenId,
    input.workspaceId,
    user.id,
    input.name,
    hashToken(token),
    prefix,
    createdAt,
    expiresAt,
  );
  securityEvent("account.token_created", { actorId: user.id, detail: `pulse ${prefix} ${input.name}` });

  return {
    token,
    record: {
      id: tokenId,
      name: input.name,
      prefix,
      createdAt,
      lastUsedAt: null,
      expiresAt,
    },
  };
}

export async function listPulseTokens(user: Identity, workspaceId: string): Promise<{ tokens: PulseTokenSummary[] }> {
  const wid = uuid.parse(workspaceId);
  await requireMember(user, wid, "editor");
  const rows = await all<TokenRow>(
    "SELECT id,workspace_id,created_by,name,prefix,created_at,last_used_at,expires_at FROM pulse_tokens WHERE workspace_id=? ORDER BY created_at DESC",
    wid,
  );
  return {
    tokens: rows.map((r) => ({
      id: r.id,
      name: r.name,
      prefix: r.prefix,
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at ? Number(r.last_used_at) : null,
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
    })),
  };
}

export async function revokePulseToken(user: Identity, rawInput: unknown): Promise<{ ok: true }> {
  if (user.apiScope) throw new HttpError(403, ct("API-Tokens können keine Tokens widerrufen.", "API tokens cannot revoke tokens."));
  const input = z.object({ workspaceId: uuid, tokenId: uuid }).parse(rawInput);
  await requireMember(user, input.workspaceId, "editor");
  const res = await run("DELETE FROM pulse_tokens WHERE id=? AND workspace_id=?", input.tokenId, input.workspaceId);
  if (res.changes) securityEvent("account.token_revoked", { actorId: user.id, detail: `pulse ${input.tokenId}` });
  return { ok: true };
}

export type PulseTokenAuth = {
  workspaceId: string;
  tokenId: string;
  tokenName: string;
  createdBy: string;
};

export async function authenticatePulseToken(authHeader: string | null): Promise<PulseTokenAuth | null> {
  const match = authHeader?.match(/^Bearer\s+(fpp_[A-Za-z0-9_-]{20,80})$/);
  if (!match) return null;
  const row = await db.one<TokenRow>(
    `SELECT t.id,t.workspace_id,t.created_by,t.name,t.prefix,t.created_at,t.last_used_at,t.expires_at
     FROM pulse_tokens t
     JOIN users u ON u.id=t.created_by
     WHERE t.token_hash=? AND u.disabled=0 AND (t.expires_at IS NULL OR t.expires_at>?)`,
    hashToken(match[1]),
    Date.now(),
  );
  if (!row) return null;
  const now = Date.now();
  if (!row.last_used_at || now - Number(row.last_used_at) > TOKEN_LAST_USED_STEP_MS) {
    await db.run("UPDATE pulse_tokens SET last_used_at=? WHERE id=?", now, row.id);
  }
  return {
    workspaceId: row.workspace_id,
    tokenId: row.id,
    tokenName: row.name,
    createdBy: row.created_by,
  };
}

// ---- Ingest ----

export type PulseIngestActor =
  | { kind: "pulse_token"; auth: PulseTokenAuth }
  | { kind: "user"; user: Identity }
  | { kind: "internal"; workspaceId: string };

export async function ingestPulseReport(
  actor: PulseIngestActor,
  rawInput: unknown,
): Promise<{ track: PulseTrackSummary; runId: string; created: boolean; hasChanges: boolean }> {
  const input = ingestSchema.parse(rawInput);

  let workspaceId: string;
  if (actor.kind === "internal") {
    workspaceId = actor.workspaceId;
  } else if (actor.kind === "pulse_token") {
    if (input.workspaceId && input.workspaceId !== actor.auth.workspaceId) {
      throw new HttpError(403, ct("Token gehört zu einem anderen Arbeitsbereich.", "Token belongs to a different workspace."));
    }
    workspaceId = actor.auth.workspaceId;
  } else {
    if (!input.workspaceId) {
      throw new HttpError(400, ct("workspaceId fehlt.", "workspaceId is required."));
    }
    if (actor.user.apiScope && actor.user.apiScope !== "write") {
      throw new HttpError(403, ct("Schreibberechtigung erforderlich.", "Write scope required."));
    }
    await requireMember(actor.user, input.workspaceId, "editor");
    workspaceId = input.workspaceId;
  }

  const normalizedAlerts: PulseAlertRecord[] = (input.alerts || []).map((a) => {
    const detail = (a.detail || "").trim();
    return {
      key: a.key,
      severity: a.severity,
      title: a.title,
      ...(detail ? { detail } : {}),
      ...(a.url ? { url: a.url } : {}),
      fingerprint: a.fingerprint || alertFingerprint(a.severity, a.title, detail),
    };
  });

  const primaryMetric: PulseMetric | null =
    input.primaryMetric !== undefined
      ? input.primaryMetric
      : input.metrics && input.metrics.length > 0
        ? input.metrics[0]
        : null;
  const metrics = input.metrics || (primaryMetric ? [primaryMetric] : []);
  const links = input.links || [];
  const nextAction = input.nextAction ?? null;
  const reportMarkdown = (input.reportMarkdown || "").replace(/\r\n?/g, "\n");
  const nowMs = Date.now();
  const nowStr = nowText();

  const result = await transaction(async () => {
    const existing = await one<TrackRow>(
      "SELECT * FROM pulse_tracks WHERE workspace_id=? AND slug=?",
      workspaceId,
      input.slug,
    );

    const trackId = existing ? existing.id : id();
    const runId = id();
    const created = !existing;

    const primaryJson = JSON.stringify(primaryMetric);
    const metricsJson = JSON.stringify(metrics);
    const linksJson = JSON.stringify(links);
    const nextActionJson = JSON.stringify(nextAction);
    const alertsJson = JSON.stringify(normalizedAlerts);
    const hasIncomingOrders = input.actionOrders !== undefined;
    const nextActionOrders: PulseActionOrder[] = hasIncomingOrders
      ? (input.actionOrders || [])
      : parseJson<PulseActionOrder[]>(existing?.action_orders_json, []);
    const actionOrdersJson = JSON.stringify(nextActionOrders);
    const hasIncomingSectorHeat = input.sectorHeat !== undefined && input.sectorHeat.length > 0;
    const nextSectorHeat: PulseSectorHeatItem[] = hasIncomingSectorHeat
      ? input.sectorHeat!
      : parseJson<PulseSectorHeatItem[]>(existing?.sector_heat_json, []);
    const sectorHeatJson = JSON.stringify(nextSectorHeat);
    const nextPortfolioEnabled =
      input.portfolioEnabled !== undefined
        ? input.portfolioEnabled
          ? 1
          : 0
        : existing && Number(existing.portfolio_enabled || 0) !== 0
          ? 1
          : nextActionOrders.length > 0
            ? 1
            : 0;

    let hasChanges: boolean;
    if (typeof input.changed === "boolean") {
      hasChanges = input.changed;
    } else if (!existing) {
      hasChanges = true;
    } else {
      const prevPrimary = parseJson<PulseMetric | null>(existing.primary_metric_json, null);
      const prevAlerts = parseJson<PulseAlertRecord[]>(existing.active_alerts_json, []);
      const prevAlertSig = prevAlerts.map((a) => `${a.key}:${a.fingerprint}`).sort().join("|");
      const nextAlertSig = normalizedAlerts.map((a) => `${a.key}:${a.fingerprint}`).sort().join("|");
      hasChanges =
        existing.status !== input.status ||
        existing.headline !== input.headline ||
        (prevPrimary?.value || "") !== (primaryMetric?.value || "") ||
        (prevPrimary?.delta || "") !== (primaryMetric?.delta || "") ||
        prevAlertSig !== nextAlertSig;
    }

    const lastChangedAt = hasChanges || !existing ? nowMs : Number(existing.last_changed_at || nowMs);

    if (!existing) {
      const displayName = input.name || input.slug;
      const shortName = input.shortName || displayName.slice(0, 24);
      const groupName = input.group || "";
      await run(
        `INSERT INTO pulse_tracks(
           id,workspace_id,slug,name,short_name,group_name,status,headline,
           primary_metric_json,metrics_json,links_json,next_action_json,active_alerts_json,
           expected_interval_sec,pinned,muted,archived,sort_order,
           portfolio_enabled,action_orders_json,sector_heat_json,
           last_run_id,last_run_at,last_changed_at,created_at,updated_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,0,?,?,?,?,?,?,?,?)`,
        trackId,
        workspaceId,
        input.slug,
        displayName,
        shortName,
        groupName,
        input.status,
        input.headline,
        primaryJson,
        metricsJson,
        linksJson,
        nextActionJson,
        alertsJson,
        input.expectedIntervalSec ?? null,
        nextPortfolioEnabled,
        actionOrdersJson,
        sectorHeatJson,
        runId,
        nowMs,
        lastChangedAt,
        nowStr,
        nowStr,
      );
    } else {
      // Preserve user-customized display names / group / interval unless currently blank.
      const nextName = existing.name || input.name || input.slug;
      const nextShort = existing.short_name || input.shortName || nextName.slice(0, 24);
      const nextGroup = existing.group_name || input.group || "";
      const nextInterval =
        existing.expected_interval_sec !== null && existing.expected_interval_sec !== undefined
          ? existing.expected_interval_sec
          : (input.expectedIntervalSec ?? null);

      await run(
        `UPDATE pulse_tracks
         SET name=?, short_name=?, group_name=?, status=?, headline=?,
             primary_metric_json=?, metrics_json=?, links_json=?, next_action_json=?, active_alerts_json=?,
             expected_interval_sec=?, last_pull_error='',
             portfolio_enabled=?, action_orders_json=?, sector_heat_json=?,
             last_run_id=?, last_run_at=?, last_changed_at=?, updated_at=?
         WHERE id=?`,
        nextName,
        nextShort,
        nextGroup,
        input.status,
        input.headline,
        primaryJson,
        metricsJson,
        linksJson,
        nextActionJson,
        alertsJson,
        nextInterval,
        nextPortfolioEnabled,
        actionOrdersJson,
        sectorHeatJson,
        runId,
        nowMs,
        lastChangedAt,
        nowStr,
        trackId,
      );
    }

    await run(
      `INSERT INTO pulse_runs(
         id,track_id,workspace_id,status,headline,primary_metric_json,metrics_json,alerts_json,action_orders_json,sector_heat_json,report_markdown,has_changes,created_at
       ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      runId,
      trackId,
      workspaceId,
      input.status,
      input.headline,
      primaryJson,
      metricsJson,
      alertsJson,
      actionOrdersJson,
      sectorHeatJson,
      reportMarkdown,
      hasChanges ? 1 : 0,
      nowMs,
    );

    // Auto-resolve alert states for keys that are no longer reported (plus stale heartbeat).
    const activeKeySet = new Set(normalizedAlerts.map((a) => a.key));
    if (nextAction) activeKeySet.add(nextAction.key);
    const existingStates = await all<AlertStateRow>(
      "SELECT * FROM pulse_alert_states WHERE track_id=?",
      trackId,
    );
    for (const st of existingStates) {
      if (st.alert_key === "system:stale" || st.alert_key === "system:pull-error" || !activeKeySet.has(st.alert_key)) {
        await run("DELETE FROM pulse_alert_states WHERE track_id=? AND alert_key=?", trackId, st.alert_key);
      }
    }

    // Retention cleanup: keep 90 days / 500 runs max; trim markdown body beyond latest 30 runs.
    const cutoff = nowMs - MAX_RUN_AGE_MS;
    await run("DELETE FROM pulse_runs WHERE track_id=? AND created_at<?", trackId, cutoff);

    const recentRuns = await all<{ id: string }>(
      "SELECT id FROM pulse_runs WHERE track_id=? ORDER BY created_at DESC LIMIT ?",
      trackId,
      MAX_RUNS_PER_TRACK + 1,
    );
    if (recentRuns.length > MAX_RUNS_PER_TRACK) {
      const oldestKeep = await one<{ created_at: number }>(
        "SELECT created_at FROM pulse_runs WHERE id=?",
        recentRuns[MAX_RUNS_PER_TRACK - 1].id,
      );
      if (oldestKeep) {
        await run("DELETE FROM pulse_runs WHERE track_id=? AND created_at<?", trackId, oldestKeep.created_at);
      }
    }

    if (recentRuns.length > MAX_REPORTS_KEPT) {
      const keepIds = new Set(recentRuns.slice(0, MAX_REPORTS_KEPT).map((r) => r.id));
      const oldWithMd = await all<{ id: string }>(
        "SELECT id FROM pulse_runs WHERE track_id=? AND report_markdown != '' ORDER BY created_at DESC",
        trackId,
      );
      for (const r of oldWithMd) {
        if (!keepIds.has(r.id)) {
          await run("UPDATE pulse_runs SET report_markdown='' WHERE id=?", r.id);
        }
      }
    }

    const updatedTrack = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", trackId))!;
    const remainingStates = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", trackId);
    const { summary } = buildTrackView(updatedTrack, remainingStates, nowMs);
    return { track: summary, runId, created, hasChanges };
  });

  // Trigger per-track e-mail notifications asynchronously after transaction commit
  // so ingest never fails because of SMTP or e-mail rendering issues.
  try {
    const mailRes = await dispatchPulseEmailsForIngest({
      track: result.track,
      runId: result.runId,
      hasChanges: result.hasChanges,
      reportMarkdown,
    });
    if (mailRes.queued > 0) {
      result.track.emailLastSentAt = Date.now();
    }
  } catch (err) {
    console.error("Pulse e-mail dispatch failed", err);
  }

  return result;
}

// ---- Queries & UI Actions ----

export async function getPulseOverview(
  user: Identity,
  rawInput: { workspaceId: string; includeArchived?: boolean },
): Promise<PulseOverviewPayload> {
  const wid = uuid.parse(rawInput.workspaceId);
  await requireMember(user, wid, "viewer");
  const nowMs = Date.now();

  const rows = await all<TrackRow>(
    rawInput.includeArchived
      ? "SELECT * FROM pulse_tracks WHERE workspace_id=?"
      : "SELECT * FROM pulse_tracks WHERE workspace_id=? AND archived=0",
    wid,
  );
  const stateRows = rows.length
    ? await all<AlertStateRow>(
        `SELECT s.* FROM pulse_alert_states s
         JOIN pulse_tracks t ON t.id=s.track_id
         WHERE t.workspace_id=?`,
        wid,
      )
    : [];

  const statesByTrack = new Map<string, AlertStateRow[]>();
  for (const s of stateRows) {
    const list = statesByTrack.get(s.track_id);
    if (list) list.push(s);
    else statesByTrack.set(s.track_id, [s]);
  }

  const mailSentRows = rows.length
    ? await all<{ track_id: string; last_sent_at: number }>(
        `SELECT d.track_id, MAX(d.sent_at) AS last_sent_at
         FROM pulse_mail_deliveries d
         JOIN pulse_tracks t ON t.id=d.track_id
         WHERE t.workspace_id=?
         GROUP BY d.track_id`,
        wid,
      )
    : [];
  const lastMailByTrack = new Map<string, number>();
  for (const m of mailSentRows) lastMailByTrack.set(m.track_id, Number(m.last_sent_at || 0));

  const tracks = rows.map((r) => buildTrackView(r, statesByTrack.get(r.id) || [], nowMs, lastMailByTrack.get(r.id) || 0).summary);
  tracks.sort(comparePulseTracks);

  const groupSet = new Set<string>();
  const counts: PulseOverviewCounts = {
    total: 0,
    ok: 0,
    pending: 0,
    attention: 0,
    warn: 0,
    error: 0,
    stale: 0,
    activeAlerts: 0,
    actionAlerts: 0,
  };

  for (const tr of tracks) {
    if (tr.group) groupSet.add(tr.group);
    if (tr.archived) continue;
    counts.total += 1;
    counts[tr.effectiveStatus] += 1;
    if (tr.stale) counts.stale += 1;
    counts.activeAlerts += tr.activeAlerts.length;
    counts.actionAlerts += tr.activeAlerts.filter((a) => a.severity === "action").length;
  }

  return {
    workspaceId: wid,
    generatedAt: nowMs,
    tracks,
    groups: [...groupSet].sort((a, b) => a.localeCompare(b)),
    counts,
    mailConfigured: Boolean(mailConfig()),
  };
}

export async function getPulseTrackDetail(
  user: Identity,
  rawInput: { workspaceId: string; trackId: string; onlyChanged?: boolean; runId?: string },
): Promise<PulseTrackDetailPayload> {
  const wid = uuid.parse(rawInput.workspaceId);
  const tid = uuid.parse(rawInput.trackId);
  await requireMember(user, wid, "viewer");
  const nowMs = Date.now();

  const row = await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=?", tid, wid);
  if (!row) throw new HttpError(404, ct("Eintrag nicht gefunden.", "Pulse track not found."));

  const stateRows = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", tid);
  const lastMailRow = await one<{ last_sent_at: number | null }>(
    "SELECT MAX(sent_at) AS last_sent_at FROM pulse_mail_deliveries WHERE track_id=?",
    tid,
  );
  const { summary, allAlerts } = buildTrackView(row, stateRows, nowMs, Number(lastMailRow?.last_sent_at || 0));

  const runRows = await all<RunRow>(
    rawInput.onlyChanged
      ? "SELECT * FROM pulse_runs WHERE track_id=? AND has_changes=1 ORDER BY created_at DESC LIMIT 60"
      : "SELECT * FROM pulse_runs WHERE track_id=? ORDER BY created_at DESC LIMIT 60",
    tid,
  );

  // Build sparklines from the last 30 chronological runs (unfiltered so trends are smooth).
  const trendRows = await all<{ primary_metric_json: string; metrics_json: string; created_at: number }>(
    "SELECT primary_metric_json,metrics_json,created_at FROM pulse_runs WHERE track_id=? ORDER BY created_at DESC LIMIT 30",
    tid,
  );
  const sparkMap = new Map<string, PulseSparklineSeries>();
  for (const tr of [...trendRows].reverse()) {
    const ts = Number(tr.created_at);
    const pm = parseJson<PulseMetric | null>(tr.primary_metric_json, null);
    const ms = parseJson<PulseMetric[]>(tr.metrics_json, []);
    const seen = new Set<string>();
    for (const m of ms) {
      if (!m || typeof m.numeric !== "number" || !Number.isFinite(m.numeric)) continue;
      if (!m.sparkline && m !== ms[0]) continue;
      const key = m.key || m.label;
      if (seen.has(key)) continue;
      seen.add(key);
      let s = sparkMap.get(key);
      if (!s) {
        s = { key, label: m.label, points: [] };
        sparkMap.set(key, s);
      }
      s.points.push({ ts, value: m.numeric });
    }
    if (pm && typeof pm.numeric === "number" && Number.isFinite(pm.numeric)) {
      const key = pm.key || pm.label;
      if (!seen.has(key)) {
        let s = sparkMap.get(key);
        if (!s) {
          s = { key, label: pm.label, points: [] };
          sparkMap.set(key, s);
        }
        s.points.push({ ts, value: pm.numeric });
      }
    }
  }
  const sparklines = [...sparkMap.values()].filter((s) => s.points.length >= 2);

  let selectedRun: RunRow | null = null;
  if (rawInput.runId) {
    const rid = uuid.parse(rawInput.runId);
    selectedRun = (await one<RunRow>("SELECT * FROM pulse_runs WHERE id=? AND track_id=?", rid, tid)) || null;
  } else if (row.last_run_id) {
    selectedRun = (await one<RunRow>("SELECT * FROM pulse_runs WHERE id=? AND track_id=?", row.last_run_id, tid)) || null;
  }
  if (!selectedRun && runRows.length > 0) selectedRun = runRows[0];

  const runs: PulseRunSummary[] = runRows.map((r) => ({
    id: r.id,
    status: normalizeStatus(r.status),
    headline: r.headline || "",
    primaryMetric: parseJson<PulseMetric | null>(r.primary_metric_json, null),
    metrics: parseJson<PulseMetric[]>(r.metrics_json, []),
    alertCount: parseJson<PulseAlertRecord[]>(r.alerts_json, []).length,
    hasChanges: !!r.has_changes,
    hasReport: !!r.report_markdown,
    createdAt: Number(r.created_at),
  }));

  return {
    track: summary,
    allAlerts,
    selectedRunId: selectedRun?.id ?? null,
    reportMarkdown: selectedRun?.report_markdown || "",
    actionOrders: selectedRun
      ? parseJson<PulseActionOrder[]>(selectedRun.action_orders_json, summary.actionOrders)
      : summary.actionOrders,
    sectorHeat: selectedRun
      ? (() => {
          const parsed = parseJson<PulseSectorHeatItem[]>(selectedRun.sector_heat_json, []);
          return parsed.length > 0 ? parsed : summary.sectorHeat;
        })()
      : summary.sectorHeat,
    sparklines,
    runs,
    mailConfigured: Boolean(mailConfig()),
  };
}

export async function actOnPulseAlert(
  user: Identity,
  rawInput: unknown,
): Promise<{ track: PulseTrackSummary; allAlerts: PulseAlertView[] }> {
  const input = z
    .object({
      workspaceId: uuid,
      trackId: uuid,
      alertKey: z.string().trim().min(1).max(120),
      action: z.enum(["ack", "unack", "snooze"]),
      fingerprint: z.string().trim().max(128).optional(),
      snoozeUntil: z.number().int().positive().optional(),
      snoozeHours: z.number().min(1).max(24 * 30).optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");
  const row = await one<TrackRow>(
    "SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=?",
    input.trackId,
    input.workspaceId,
  );
  if (!row) throw new HttpError(404, ct("Eintrag nicht gefunden.", "Pulse track not found."));

  const nowMs = Date.now();
  const prevStates = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", row.id);
  const { allAlerts: beforeAlerts } = buildTrackView(row, prevStates, nowMs);
  const matched = beforeAlerts.find((a) => a.key === input.alertKey);
  const fp = input.fingerprint || matched?.fingerprint || "";

  if (input.action === "unack") {
    await run("DELETE FROM pulse_alert_states WHERE track_id=? AND alert_key=?", row.id, input.alertKey);
  } else {
    const state = input.action === "snooze" ? "snoozed" : "acked";
    const ackUntil =
      state === "snoozed"
        ? input.snoozeUntil && input.snoozeUntil > nowMs
          ? input.snoozeUntil
          : nowMs + Math.round((input.snoozeHours ?? 24) * 3_600_000)
        : null;
    await run(
      `INSERT INTO pulse_alert_states(track_id,alert_key,state,fingerprint,ack_until,updated_by,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(track_id,alert_key) DO UPDATE SET
         state=excluded.state,
         fingerprint=excluded.fingerprint,
         ack_until=excluded.ack_until,
         updated_by=excluded.updated_by,
         updated_at=excluded.updated_at`,
      row.id,
      input.alertKey,
      state,
      fp,
      ackUntil,
      user.id,
      nowMs,
    );
  }

  const nextStates = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", row.id);
  const { summary, allAlerts } = buildTrackView(row, nextStates, nowMs);
  return { track: summary, allAlerts };
}

export async function createPulseTrack(
  user: Identity,
  rawInput: unknown,
): Promise<{ track: PulseTrackSummary }> {
  const input = z
    .object({
      workspaceId: uuid,
      slug: z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Slug must be 1–64 lowercase letters, digits, ., _, or -."),
      name: z.string().trim().min(1).max(80),
      shortName: z.string().trim().max(32).optional(),
      group: z.string().trim().max(60).optional(),
      expectedIntervalSec: z.number().int().min(60).max(30 * 86_400).nullable().optional(),
      source: sourcePatchSchema,
      email: pulseEmailPatchSchema.optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");
  const mode = input.source.mode || "http_json";
  if (mode === "collector" && !user.isAdmin) {
    throw new HttpError(403, ct("Nur Administratoren können lokale Collector-Skripte verbinden.", "Only administrators can bind local collector scripts."));
  }
  if (mode === "http_json" && !input.source.url) {
    throw new HttpError(400, ct("URL für HTTP-Abruf fehlt.", "URL is required for HTTP JSON pull source."));
  }
  if (mode === "collector" && !input.source.collector) {
    throw new HttpError(400, ct("Collector-Skript fehlt.", "Collector script filename is required."));
  }

  const existing = await one<{ id: string }>(
    "SELECT id FROM pulse_tracks WHERE workspace_id=? AND slug=?",
    input.workspaceId,
    input.slug,
  );
  if (existing) {
    throw new HttpError(409, ct("Ein Track mit dieser Kennung existiert bereits.", "A track with this slug already exists."));
  }

  const trackId = id();
  const cfg: StoredSourceConfig =
    mode === "http_json"
      ? {
          url: input.source.url,
          method: input.source.method || "GET",
          ...(input.source.body ? { body: input.source.body } : {}),
          ...(input.source.extract ? { extract: input.source.extract } : {}),
        }
      : mode === "collector"
        ? {
            collector: input.source.collector,
            params: input.source.params || {},
          }
        : {};
  const sealed = input.source.setSecrets ? sealPulseSourceSecrets(trackId, input.source.setSecrets) : "";
  const pullInterval = mode === "push" ? null : (input.source.intervalSec ?? 1800);
  const expectedInterval =
    input.expectedIntervalSec !== undefined
      ? input.expectedIntervalSec
      : pullInterval
        ? Math.max(pullInterval * 3, pullInterval + 900)
        : null;
  const nowStr = nowText();
  const emailCfg = input.email ? mergePulseEmailConfig(normalizePulseEmailConfig({}), input.email) : normalizePulseEmailConfig({});

  await run(
    `INSERT INTO pulse_tracks(
       id,workspace_id,slug,name,short_name,group_name,status,headline,
       primary_metric_json,metrics_json,links_json,next_action_json,active_alerts_json,
       expected_interval_sec,pinned,muted,archived,sort_order,
       source_mode,source_config_json,source_secrets_sealed,pull_interval_sec,last_pull_at,last_pull_error,
       email_config_json,
       last_run_id,last_run_at,last_changed_at,created_at,updated_at
     ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,0,?,?,?,?,0,'',?,NULL,0,0,?,?)`,
    trackId,
    input.workspaceId,
    input.slug,
    input.name,
    input.shortName || input.name.slice(0, 24),
    input.group || "",
    "pending",
    ct("Wartet auf ersten Abruf…", "Waiting for first sync…"),
    "null",
    "[]",
    "[]",
    "null",
    "[]",
    expectedInterval,
    mode,
    JSON.stringify(cfg),
    sealed,
    pullInterval,
    JSON.stringify(emailCfg),
    nowStr,
    nowStr,
  );

  const row = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", trackId))!;
  return { track: buildTrackView(row, [], Date.now()).summary };
}

export async function updatePulseTrack(
  user: Identity,
  rawInput: unknown,
): Promise<{ deleted?: boolean; track?: PulseTrackSummary }> {
  const input = z
    .object({
      workspaceId: uuid,
      trackId: uuid,
      name: z.string().trim().min(1).max(80).optional(),
      shortName: z.string().trim().max(32).optional(),
      group: z.string().trim().max(60).optional(),
      pinned: z.boolean().optional(),
      muted: z.boolean().optional(),
      archived: z.boolean().optional(),
      sortOrder: z.number().int().min(-1000).max(1000).optional(),
      expectedIntervalSec: z.number().int().min(60).max(30 * 86_400).nullable().optional(),
      source: sourcePatchSchema.optional(),
      email: pulseEmailPatchSchema.optional(),
      portfolioEnabled: z.boolean().optional(),
      delete: z.boolean().optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");
  const row = await one<TrackRow>(
    "SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=?",
    input.trackId,
    input.workspaceId,
  );
  if (!row) throw new HttpError(404, ct("Eintrag nicht gefunden.", "Pulse track not found."));

  if (input.delete) {
    await run("DELETE FROM pulse_tracks WHERE id=? AND workspace_id=?", row.id, input.workspaceId);
    return { deleted: true };
  }

  let nextMode = normalizeSourceMode(row.source_mode);
  let nextCfg = parseJson<StoredSourceConfig>(row.source_config_json, {});
  let nextSealed = row.source_secrets_sealed || "";
  let nextPullInterval = row.pull_interval_sec;
  let nextPullError = row.last_pull_error || "";

  if (input.source) {
    const sp = input.source;
    if (sp.mode !== undefined) nextMode = sp.mode;
    if (nextMode === "collector" && !user.isAdmin) {
      throw new HttpError(403, ct("Nur Administratoren können lokale Collector-Skripte verbinden.", "Only administrators can bind local collector scripts."));
    }
    if (sp.intervalSec !== undefined) nextPullInterval = sp.intervalSec;
    if (nextMode === "push") {
      nextCfg = {};
      nextPullInterval = null;
      nextPullError = "";
    } else if (nextMode === "http_json") {
      nextCfg = {
        url: sp.url !== undefined ? sp.url : nextCfg.url,
        method: sp.method !== undefined ? sp.method : (nextCfg.method || "GET"),
        ...(sp.body !== undefined ? (sp.body ? { body: sp.body } : {}) : nextCfg.body ? { body: nextCfg.body } : {}),
        ...(sp.extract !== undefined ? { extract: sp.extract } : nextCfg.extract ? { extract: nextCfg.extract } : {}),
      };
      if (!nextCfg.url) throw new HttpError(400, ct("URL für HTTP-Abruf fehlt.", "URL is required for HTTP JSON pull source."));
    } else if (nextMode === "collector") {
      nextCfg = {
        collector: sp.collector !== undefined ? sp.collector : nextCfg.collector,
        params: sp.params !== undefined ? sp.params : (nextCfg.params || {}),
      };
      if (!nextCfg.collector) throw new HttpError(400, ct("Collector-Skript fehlt.", "Collector script filename is required."));
    }

    if (sp.setSecrets || sp.removeSecretKeys) {
      const merged = openPulseSourceSecrets(row.id, nextSealed);
      for (const rk of sp.removeSecretKeys || []) delete merged[rk];
      for (const [k, v] of Object.entries(sp.setSecrets || {})) {
        if (v === "") delete merged[k];
        else merged[k] = v;
      }
      nextSealed = sealPulseSourceSecrets(row.id, merged);
    }
  }

  const nextEmailCfg = input.email
    ? mergePulseEmailConfig(normalizePulseEmailConfig(row.email_config_json), input.email)
    : normalizePulseEmailConfig(row.email_config_json);

  await run(
    `UPDATE pulse_tracks
     SET name=?, short_name=?, group_name=?, pinned=?, muted=?, archived=?, sort_order=?, expected_interval_sec=?,
         source_mode=?, source_config_json=?, source_secrets_sealed=?, pull_interval_sec=?, last_pull_error=?,
         email_config_json=?, portfolio_enabled=?, updated_at=?
     WHERE id=?`,
    input.name ?? row.name,
    input.shortName !== undefined ? input.shortName : row.short_name,
    input.group !== undefined ? input.group : row.group_name,
    input.pinned !== undefined ? (input.pinned ? 1 : 0) : row.pinned,
    input.muted !== undefined ? (input.muted ? 1 : 0) : row.muted,
    input.archived !== undefined ? (input.archived ? 1 : 0) : row.archived,
    input.sortOrder !== undefined ? input.sortOrder : row.sort_order,
    input.expectedIntervalSec !== undefined ? input.expectedIntervalSec : row.expected_interval_sec,
    nextMode,
    JSON.stringify(nextCfg),
    nextSealed,
    nextPullInterval,
    nextPullError,
    JSON.stringify(nextEmailCfg),
    input.portfolioEnabled !== undefined ? (input.portfolioEnabled ? 1 : 0) : Number(row.portfolio_enabled || 0),
    nowText(),
    row.id,
  );

  const updated = (await one<TrackRow>("SELECT * FROM pulse_tracks WHERE id=?", row.id))!;
  const stateRows = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", row.id);
  const lastMailRow = await one<{ last_sent_at: number | null }>(
    "SELECT MAX(sent_at) AS last_sent_at FROM pulse_mail_deliveries WHERE track_id=?",
    row.id,
  );
  const { summary } = buildTrackView(updated, stateRows, Date.now(), Number(lastMailRow?.last_sent_at || 0));
  return { track: summary };
}

export async function sendPulseTrackTestEmail(
  user: Identity,
  rawInput: unknown,
): Promise<{ ok: true; sent: number; recipients: string[]; subject: string }> {
  if (user.demo) throw new HttpError(403, ct("In der Demo nicht verfügbar.", "Not available in demo."));
  const input = z
    .object({
      workspaceId: uuid,
      trackId: uuid,
      recipients: z.array(z.string().trim().max(254)).max(10).optional(),
      includeReport: z.boolean().optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");
  const row = await one<TrackRow>(
    "SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=?",
    input.trackId,
    input.workspaceId,
  );
  if (!row) throw new HttpError(404, ct("Eintrag nicht gefunden.", "Pulse track not found."));

  const stateRows = await all<AlertStateRow>("SELECT * FROM pulse_alert_states WHERE track_id=?", row.id);
  const { summary } = buildTrackView(row, stateRows, Date.now());
  const latestRun = row.last_run_id
    ? await one<{ report_markdown: string }>("SELECT report_markdown FROM pulse_runs WHERE id=? AND track_id=?", row.last_run_id, row.id)
    : await one<{ report_markdown: string }>("SELECT report_markdown FROM pulse_runs WHERE track_id=? ORDER BY created_at DESC LIMIT 1", row.id);

  const recipients = input.recipients && input.recipients.length > 0 ? input.recipients : summary.email.recipients;
  const includeReport = input.includeReport !== undefined ? input.includeReport : summary.email.includeReport;

  return await sendDirectPulseTestEmail({
    track: summary,
    recipients,
    reportMarkdown: latestRun?.report_markdown || "",
    includeReport,
  });
}

/**
 * Places a full-width `pulseStrip` widget at the top of the user's Home layout
 * (right below `greeting`, or at index 0) if not already present.
 */
export async function bindPulseStripToHome(
  user: Identity,
  rawInput: unknown,
): Promise<{ home: HomeState; added: boolean }> {
  const input = z
    .object({
      workspaceId: uuid,
      title: z.string().trim().max(60).optional(),
      group: z.string().trim().max(60).optional(),
      maxPills: z.number().int().min(2).max(8).optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "viewer");
  const current = await homeLayout(user, input.workspaceId);
  const existing = current.layout.widgets.find((w) => w.kind === "pulseStrip");
  if (existing) {
    return { home: current, added: false };
  }

  const widget = makeWidget(
    "pulseStrip",
    "pulse-strip",
    {
      ...(input.title ? { title: input.title } : {}),
      ...(input.group ? { group: input.group } : {}),
      ...(input.maxPills ? { maxPills: input.maxPills } : {}),
    },
    "full",
  );
  const greetIdx = current.layout.widgets.findIndex((w) => w.kind === "greeting");
  const insertAt = greetIdx >= 0 ? greetIdx + 1 : 0;
  const nextLayout = {
    ...current.layout,
    widgets: [
      ...current.layout.widgets.slice(0, insertAt),
      widget,
      ...current.layout.widgets.slice(insertAt),
    ],
  };
  const saved = await saveHomeLayout(user, {
    workspaceId: input.workspaceId,
    scope: "workspace",
    layout: nextLayout,
  });
  return { home: saved, added: true };
}
