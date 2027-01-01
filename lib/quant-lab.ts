import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import { keyHint, openSecret, sealSecret, secretsKeySource } from "./ai/secrets";
import type { Identity } from "./types";
import type {
  DatasetFreshnessLevel,
  QuantLabDatasetFeedInfo,
  QuantLabDatasetsOverview,
  QuantLabEnvSpec,
  QuantLabManifestFile,
  QuantLabOverviewResponse,
  QuantLabRunDetail,
  QuantLabRunSummary,
  QuantLabSecretsStatus,
  QuantLabSymbolDataset,
  QuantLabUpdaterStatus,
} from "./quant-lab-shared";

const uuid = z.uuid();
const RUN_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;

export const DEFAULT_PYPROJECT_TOML = `[project]
name = "local-backtest"
version = "0.1.0"
requires-python = ">=3.11"
dependencies = [
    "databento>=0.52.0",
    "exchange-calendars>=4.5.0",
    "numpy>=2.0.0",
    "pandas>=2.2.0",
    "pyarrow>=17.0.0",
    "requests>=2.32.0",
    "zstandard>=0.23.0",
]
`;

const DEFAULT_ENV_SPEC: QuantLabEnvSpec = {
  python_version: "3.12",
  pyproject_toml: DEFAULT_PYPROJECT_TOML,
  pip_index_url: "https://mirrors.aliyun.com/pypi/simple/",
  no_proxy_for_mirror: true,
  default_local_dir: "~/quant-lab",
};

interface StoredQuantLabConfig {
  databento_api_key: string;
  alpaca_api_key: string;
  alpaca_api_secret: string;
  alpaca_base_url: string;
  credit_budget_usd: number;
  envSpec: QuantLabEnvSpec;
  sync_token_hash: string | null;
  sync_token_salt: string | null;
  sync_token_updated_at: string | null;
  updated_at_utc: string | null;
}

const EMPTY_CONFIG: StoredQuantLabConfig = {
  databento_api_key: "",
  alpaca_api_key: "",
  alpaca_api_secret: "",
  alpaca_base_url: "https://paper-api.alpaca.markets/v2",
  credit_budget_usd: 125,
  envSpec: { ...DEFAULT_ENV_SPEC },
  sync_token_hash: null,
  sync_token_salt: null,
  sync_token_updated_at: null,
  updated_at_utc: null,
};

function flowplanDataDir(): string {
  return resolve(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data");
}

function workspaceRoot(workspaceId: string): string {
  const wid = uuid.parse(workspaceId);
  return resolve(flowplanDataDir(), "quant-lab", "workspaces", wid);
}

function configPath(workspaceId: string): string {
  return resolve(workspaceRoot(workspaceId), "config.enc");
}

function runsDir(workspaceId: string): string {
  return resolve(workspaceRoot(workspaceId), "runs");
}

export function datasetsRootDir(): string {
  const configured = (process.env.QUANT_LAB_DATA_DIR || "").trim();
  if (configured) return resolve(/* turbopackIgnore: true */ configured);
  const serverDefault = "/var/lib/quant-lab/datasets";
  if (existsSync(serverDefault)) return serverDefault;
  return resolve(flowplanDataDir(), "quant-lab", "datasets");
}

function aadFor(workspaceId: string): string {
  return `quant-lab:${uuid.parse(workspaceId)}`;
}

function atomicWritePrivate(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, filePath);
}

function loadConfig(workspaceId: string): StoredQuantLabConfig {
  const p = configPath(workspaceId);
  if (!existsSync(p)) return { ...EMPTY_CONFIG, envSpec: { ...DEFAULT_ENV_SPEC } };
  const raw = readFileSync(p, "utf8").trim();
  if (!raw) return { ...EMPTY_CONFIG, envSpec: { ...DEFAULT_ENV_SPEC } };
  const plain = openSecret(raw, aadFor(workspaceId));
  const parsed = JSON.parse(plain) as Partial<StoredQuantLabConfig>;
  return {
    ...EMPTY_CONFIG,
    ...parsed,
    credit_budget_usd:
      typeof parsed.credit_budget_usd === "number" && Number.isFinite(parsed.credit_budget_usd) && parsed.credit_budget_usd > 0
        ? parsed.credit_budget_usd
        : 125,
    envSpec: {
      ...DEFAULT_ENV_SPEC,
      ...(parsed.envSpec || {}),
    },
  };
}

function saveConfigRaw(workspaceId: string, cfg: StoredQuantLabConfig): void {
  const sealed = sealSecret(JSON.stringify(cfg), aadFor(workspaceId));
  atomicWritePrivate(configPath(workspaceId), sealed + "\n");
}

export async function authorizeQuantLabOwner(user: Identity, workspaceId: string | null | undefined): Promise<string> {
  if (user.demo) {
    throw new HttpError(403, "演示账户禁止访问 Quant Lab 接口。");
  }
  if (user.apiScope) {
    throw new HttpError(403, "个人 API Token 禁止访问 Quant Lab，请使用客户端/网页登录会话或专用 Sync Token。");
  }
  const wid = (workspaceId || "").trim();
  if (!wid) throw new HttpError(400, "缺少 workspaceId 参数。");
  const parsedWid = uuid.parse(wid);
  await requireMember(user, parsedWid, "owner");
  return parsedWid;
}

function hashSyncToken(token: string, salt: string): string {
  return createHash("sha256").update(`quant-lab-sync:${salt}:${token}`).digest("hex");
}

export function verifyQuantLabSyncToken(workspaceId: string, rawToken: string | null | undefined): string | null {
  const token = (rawToken || "").trim();
  if (!token || !token.startsWith("ql_") || token.length < 24) return null;
  let parsedWid: string;
  try {
    parsedWid = uuid.parse((workspaceId || "").trim());
  } catch {
    return null;
  }
  let cfg: StoredQuantLabConfig;
  try {
    cfg = loadConfig(parsedWid);
  } catch {
    return null;
  }
  if (!cfg.sync_token_hash || !cfg.sync_token_salt) return null;
  const candidate = Buffer.from(hashSyncToken(token, cfg.sync_token_salt), "utf8");
  const expected = Buffer.from(cfg.sync_token_hash, "utf8");
  if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return null;
  return parsedWid;
}

function maskSecrets(cfg: StoredQuantLabConfig): QuantLabSecretsStatus {
  return {
    databento_configured: Boolean(cfg.databento_api_key),
    databento_hint: cfg.databento_api_key ? `...${keyHint(cfg.databento_api_key)}` : "",
    alpaca_configured: Boolean(cfg.alpaca_api_key && cfg.alpaca_api_secret),
    alpaca_key_hint: cfg.alpaca_api_key ? `...${keyHint(cfg.alpaca_api_key)}` : "",
    alpaca_base_url: cfg.alpaca_base_url || "https://paper-api.alpaca.markets/v2",
    sync_token_configured: Boolean(cfg.sync_token_hash),
    sync_token_updated_at: cfg.sync_token_updated_at,
    encryption_source: secretsKeySource(),
    updated_at_utc: cfg.updated_at_utc,
  };
}

function nyTodayIso(): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date());
}

function computeFreshness(lastDate: string | null): { freshness: DatasetFreshnessLevel; calendar_days_behind: number | null } {
  if (!lastDate || !/^\d{4}-\d{2}-\d{2}$/.test(lastDate)) {
    return { freshness: "missing", calendar_days_behind: null };
  }
  const today = new Date(`${nyTodayIso()}T00:00:00Z`).getTime();
  const last = new Date(`${lastDate}T00:00:00Z`).getTime();
  const diffDays = Math.max(0, Math.round((today - last) / 86_400_000));
  if (diffDays <= 4) return { freshness: "fresh", calendar_days_behind: diffDays };
  if (diffDays <= 10) return { freshness: "lagging", calendar_days_behind: diffDays };
  return { freshness: "stale", calendar_days_behind: diffDays };
}

interface RawManifest {
  schema_version?: number;
  updated_at_utc?: string;
  total_bytes?: number;
  file_count?: number;
  symbols?: Record<
    string,
    {
      symbol?: string;
      equity_1m?: { months?: number; first_date?: string | null; last_date?: string | null; bytes?: number };
      options_0dte_1m?: { months?: number; first_date?: string | null; last_date?: string | null; bytes?: number };
      databento_spend_usd?: number;
      downloaded_option_days?: number;
    }
  >;
  files?: QuantLabManifestFile[];
}

export function readRawManifest(): RawManifest | null {
  const root = datasetsRootDir();
  const manifestPath = resolve(root, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8")) as RawManifest;
  } catch {
    return null;
  }
}

function readUpdaterStatus(): QuantLabUpdaterStatus | null {
  const p = resolve(datasetsRootDir(), "updater_status.json");
  if (!existsSync(p)) return null;
  try {
    const raw = JSON.parse(readFileSync(p, "utf8")) as Partial<QuantLabUpdaterStatus>;
    const st = raw.status;
    return {
      symbol: typeof raw.symbol === "string" ? raw.symbol : undefined,
      last_run_utc: typeof raw.last_run_utc === "string" ? raw.last_run_utc : null,
      target_latest_session: typeof raw.target_latest_session === "string" ? raw.target_latest_session : null,
      missing_before: typeof raw.missing_before === "number" ? raw.missing_before : undefined,
      new_days_added: typeof raw.new_days_added === "number" ? raw.new_days_added : undefined,
      status: st === "ok" || st === "up_to_date" || st === "running" || st === "error" ? st : "unknown",
      message: typeof raw.message === "string" ? raw.message : "",
    };
  } catch {
    return null;
  }
}

function buildDatasetsOverview(creditBudgetUsd: number): QuantLabDatasetsOverview {
  const root = datasetsRootDir();
  const raw = readRawManifest();
  const updater = readUpdaterStatus();
  if (!raw) {
    return {
      available: false,
      data_dir_label: root,
      schema_version: 1,
      updated_at_utc: null,
      total_bytes: 0,
      file_count: 0,
      credit_budget_usd: creditBudgetUsd,
      total_databento_spend_usd: 0,
      symbols: {},
      updater,
    };
  }

  const symbols: Record<string, QuantLabSymbolDataset> = {};
  let totalSpend = 0;

  for (const [sym, info] of Object.entries(raw.symbols || {})) {
    const eq = info?.equity_1m || {};
    const opt = info?.options_0dte_1m || {};
    const eqFresh = computeFreshness(eq.last_date ?? null);
    const optFresh = computeFreshness(opt.last_date ?? null);
    const spend = Number(info?.databento_spend_usd || 0);
    totalSpend += spend;

    const eqFeed: QuantLabDatasetFeedInfo = {
      months: Number(eq.months || 0),
      first_date: eq.first_date ?? null,
      last_date: eq.last_date ?? null,
      bytes: Number(eq.bytes || 0),
      ...eqFresh,
    };
    const optFeed: QuantLabDatasetFeedInfo = {
      months: Number(opt.months || 0),
      first_date: opt.first_date ?? null,
      last_date: opt.last_date ?? null,
      bytes: Number(opt.bytes || 0),
      ...optFresh,
    };
    symbols[sym] = {
      symbol: sym,
      equity_1m: eqFeed,
      options_0dte_1m: optFeed,
      databento_spend_usd: Math.round(spend * 10000) / 10000,
      downloaded_option_days: Number(info?.downloaded_option_days || 0),
    };
  }

  return {
    available: true,
    data_dir_label: root,
    schema_version: Number(raw.schema_version || 1),
    updated_at_utc: raw.updated_at_utc || null,
    total_bytes: Number(raw.total_bytes || 0),
    file_count: Number(raw.file_count || (raw.files?.length ?? 0)),
    credit_budget_usd: creditBudgetUsd,
    total_databento_spend_usd: Math.round(totalSpend * 10000) / 10000,
    symbols,
    updater,
  };
}

function downsampleCurve<T>(pts: T[], maxPoints = 320): T[] {
  if (pts.length <= maxPoints) return pts;
  const out: T[] = [];
  const step = (pts.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(pts[Math.round(i * step)]);
  }
  return out;
}

function toRunSummary(run: QuantLabRunDetail): QuantLabRunSummary {
  return {
    id: run.id,
    name: run.name,
    strategy_id: run.strategy_id,
    data_source: run.data_source,
    created_at_utc: run.created_at_utc,
    elapsed_ms: run.elapsed_ms,
    pinned: Boolean(run.pinned),
    tags: Array.isArray(run.tags) ? run.tags : [],
    notes: typeof run.notes === "string" ? run.notes : "",
    summary: run.summary,
    by_side: run.by_side,
    yearly: Array.isArray(run.yearly) ? run.yearly : [],
    parity_vs_qc: run.parity_vs_qc ?? null,
    equity_curve: downsampleCurve(Array.isArray(run.equity_curve) ? run.equity_curve : [], 320),
  };
}

function listRunsInternal(workspaceId: string): QuantLabRunSummary[] {
  const dir = runsDir(workspaceId);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const items: QuantLabRunSummary[] = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(resolve(dir, file), "utf8")) as QuantLabRunDetail;
      if (parsed && typeof parsed.id === "string" && parsed.summary) {
        items.push(toRunSummary(parsed));
      }
    } catch {}
  }
  items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.created_at_utc || "").localeCompare(a.created_at_utc || "");
  });
  return items;
}

export function getQuantLabOverview(workspaceId: string): QuantLabOverviewResponse {
  const wid = uuid.parse(workspaceId);
  const cfg = loadConfig(wid);
  return {
    datasets: buildDatasetsOverview(cfg.credit_budget_usd),
    secrets: maskSecrets(cfg),
    envSpec: cfg.envSpec,
    runs: listRunsInternal(wid),
    server_time_utc: new Date().toISOString(),
  };
}

export function getQuantLabRun(workspaceId: string, runId: string): QuantLabRunDetail {
  const wid = uuid.parse(workspaceId);
  if (!RUN_ID_RE.test(runId)) throw new HttpError(400, "无效的回测 ID。");
  const p = resolve(runsDir(wid), `${runId}.json`);
  if (!existsSync(p)) throw new HttpError(404, "未找到该回测记录。");
  return JSON.parse(readFileSync(p, "utf8")) as QuantLabRunDetail;
}

const RunUploadSchema = z.object({
  id: z.string().regex(RUN_ID_RE).optional(),
  name: z.string().trim().min(1).max(160),
  strategy_id: z.string().trim().min(1).max(80).default("custom"),
  data_source: z.string().trim().max(120).default("local_alpaca_sip_databento_opra_cbbo1m"),
  created_at_utc: z.string().optional(),
  elapsed_ms: z.number().nullable().optional(),
  pinned: z.boolean().optional(),
  tags: z.array(z.string().trim().max(40)).max(12).optional(),
  notes: z.string().max(4000).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  summary: z.object({
    initial_cash: z.number(),
    final_equity: z.number(),
    total_ret_pct: z.number(),
    cagr_pct: z.number().default(0),
    max_dd_pct: z.number(),
    sharpe: z.number().default(0),
    trades: z.number().int().nonnegative(),
    wins: z.number().int().nonnegative().default(0),
    losses: z.number().int().nonnegative().default(0),
    win_rate: z.number().nullable().default(null),
    net_pnl: z.number().default(0),
    profit_factor: z.number().nullable().default(null),
    total_fees: z.number().default(0),
    sessions: z.number().int().nonnegative().default(0),
    traded_sessions: z.number().int().nonnegative().default(0),
    start_date: z.string().nullable().default(null),
    end_date: z.string().nullable().default(null),
  }),
  by_side: z.record(z.string(), z.unknown()).optional(),
  yearly: z.array(z.record(z.string(), z.unknown())).optional(),
  parity_vs_qc: z.record(z.string(), z.unknown()).nullable().optional(),
  skips: z.record(z.string(), z.number()).optional(),
  exits: z.record(z.string(), z.number()).optional(),
  equity_curve: z.array(z.object({ date: z.string(), equity: z.number(), pnl: z.number() })).max(5000).default([]),
  trades: z.array(z.record(z.string(), z.unknown())).max(10000).default([]),
});

export function saveQuantLabRun(workspaceId: string, body: unknown): QuantLabRunSummary {
  const wid = uuid.parse(workspaceId);
  const parsed = RunUploadSchema.parse(body);
  const id = parsed.id || `run-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  const detail: QuantLabRunDetail = {
    id,
    name: parsed.name,
    strategy_id: parsed.strategy_id,
    data_source: parsed.data_source,
    created_at_utc: parsed.created_at_utc || new Date().toISOString(),
    elapsed_ms: parsed.elapsed_ms ?? null,
    pinned: Boolean(parsed.pinned),
    tags: parsed.tags || [],
    notes: parsed.notes || "",
    params: parsed.params || {},
    summary: parsed.summary,
    by_side: parsed.by_side as QuantLabRunSummary["by_side"],
    yearly: (parsed.yearly || []) as unknown as QuantLabRunSummary["yearly"],
    parity_vs_qc: (parsed.parity_vs_qc || null) as QuantLabRunSummary["parity_vs_qc"],
    skips: parsed.skips || {},
    exits: parsed.exits || {},
    equity_curve: parsed.equity_curve,
    trades: parsed.trades as unknown as QuantLabRunDetail["trades"],
  };
  const p = resolve(runsDir(wid), `${id}.json`);
  atomicWritePrivate(p, JSON.stringify(detail));
  return toRunSummary(detail);
}

const RunPatchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  pinned: z.boolean().optional(),
  notes: z.string().max(4000).optional(),
  tags: z.array(z.string().trim().max(40)).max(12).optional(),
});

export function patchQuantLabRun(workspaceId: string, runId: string, body: unknown): QuantLabRunSummary {
  const wid = uuid.parse(workspaceId);
  const current = getQuantLabRun(wid, runId);
  const patch = RunPatchSchema.parse(body);
  const updated: QuantLabRunDetail = {
    ...current,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
  };
  atomicWritePrivate(resolve(runsDir(wid), `${runId}.json`), JSON.stringify(updated));
  return toRunSummary(updated);
}

export function deleteQuantLabRun(workspaceId: string, runId: string): { deleted: boolean; id: string } {
  const wid = uuid.parse(workspaceId);
  if (!RUN_ID_RE.test(runId)) throw new HttpError(400, "无效的回测 ID。");
  const p = resolve(runsDir(wid), `${runId}.json`);
  if (!existsSync(p)) throw new HttpError(404, "未找到该回测记录。");
  unlinkSync(p);
  return { deleted: true, id: runId };
}

const ConfigUpdateSchema = z.object({
  databento_api_key: z.string().max(256).optional(),
  alpaca_api_key: z.string().max(256).optional(),
  alpaca_api_secret: z.string().max(256).optional(),
  alpaca_base_url: z.string().url().max(256).optional(),
  credit_budget_usd: z.number().positive().max(100000).optional(),
  clear_databento: z.boolean().optional(),
  clear_alpaca: z.boolean().optional(),
  envSpec: z
    .object({
      python_version: z.string().trim().min(3).max(20).optional(),
      pyproject_toml: z.string().min(10).max(20000).optional(),
      pip_index_url: z.string().max(300).optional(),
      no_proxy_for_mirror: z.boolean().optional(),
      default_local_dir: z.string().trim().min(1).max(300).optional(),
    })
    .optional(),
});

export function updateQuantLabConfig(workspaceId: string, body: unknown): { secrets: QuantLabSecretsStatus; envSpec: QuantLabEnvSpec; credit_budget_usd: number } {
  const wid = uuid.parse(workspaceId);
  const input = ConfigUpdateSchema.parse(body);
  const cur = loadConfig(wid);

  if (input.clear_databento) cur.databento_api_key = "";
  else if (typeof input.databento_api_key === "string" && input.databento_api_key.trim()) {
    cur.databento_api_key = input.databento_api_key.trim();
  }

  if (input.clear_alpaca) {
    cur.alpaca_api_key = "";
    cur.alpaca_api_secret = "";
  } else {
    if (typeof input.alpaca_api_key === "string" && input.alpaca_api_key.trim()) {
      cur.alpaca_api_key = input.alpaca_api_key.trim();
    }
    if (typeof input.alpaca_api_secret === "string" && input.alpaca_api_secret.trim()) {
      cur.alpaca_api_secret = input.alpaca_api_secret.trim();
    }
  }

  if (input.alpaca_base_url) cur.alpaca_base_url = input.alpaca_base_url.trim();
  if (input.credit_budget_usd !== undefined) cur.credit_budget_usd = input.credit_budget_usd;
  if (input.envSpec) {
    cur.envSpec = {
      ...cur.envSpec,
      ...(input.envSpec.python_version !== undefined ? { python_version: input.envSpec.python_version } : {}),
      ...(input.envSpec.pyproject_toml !== undefined ? { pyproject_toml: input.envSpec.pyproject_toml } : {}),
      ...(input.envSpec.pip_index_url !== undefined ? { pip_index_url: input.envSpec.pip_index_url } : {}),
      ...(input.envSpec.no_proxy_for_mirror !== undefined ? { no_proxy_for_mirror: input.envSpec.no_proxy_for_mirror } : {}),
      ...(input.envSpec.default_local_dir !== undefined ? { default_local_dir: input.envSpec.default_local_dir } : {}),
    };
  }
  cur.updated_at_utc = new Date().toISOString();
  saveConfigRaw(wid, cur);

  return {
    secrets: maskSecrets(cur),
    envSpec: cur.envSpec,
    credit_budget_usd: cur.credit_budget_usd,
  };
}

export function rotateQuantLabSyncToken(workspaceId: string, revoke = false): { token: string | null; secrets: QuantLabSecretsStatus } {
  const wid = uuid.parse(workspaceId);
  const cur = loadConfig(wid);
  if (revoke) {
    cur.sync_token_hash = null;
    cur.sync_token_salt = null;
    cur.sync_token_updated_at = null;
    cur.updated_at_utc = new Date().toISOString();
    saveConfigRaw(wid, cur);
    return { token: null, secrets: maskSecrets(cur) };
  }
  const token = `ql_${randomBytes(24).toString("base64url")}`;
  const salt = randomBytes(16).toString("hex");
  cur.sync_token_salt = salt;
  cur.sync_token_hash = hashSyncToken(token, salt);
  cur.sync_token_updated_at = new Date().toISOString();
  cur.updated_at_utc = cur.sync_token_updated_at;
  saveConfigRaw(wid, cur);
  return { token, secrets: maskSecrets(cur) };
}

export function getQuantLabSyncBundle(workspaceId: string): {
  env: Record<string, string>;
  envSpec: QuantLabEnvSpec;
  manifest_summary: { available: boolean; file_count: number; total_bytes: number; updated_at_utc: string | null };
} {
  const wid = uuid.parse(workspaceId);
  const cur = loadConfig(wid);
  const env: Record<string, string> = {};
  if (cur.databento_api_key) env.DATABENTO_API_KEY = cur.databento_api_key;
  if (cur.alpaca_base_url) env.ALPACA_BASE_URL = cur.alpaca_base_url;
  if (cur.alpaca_api_key) env.ALPACA_API_KEY = cur.alpaca_api_key;
  if (cur.alpaca_api_secret) env.ALPACA_API_SECRET = cur.alpaca_api_secret;
  const raw = readRawManifest();
  return {
    env,
    envSpec: cur.envSpec,
    manifest_summary: {
      available: Boolean(raw),
      file_count: Number(raw?.file_count || raw?.files?.length || 0),
      total_bytes: Number(raw?.total_bytes || 0),
      updated_at_utc: raw?.updated_at_utc || null,
    },
  };
}

export function getQuantLabManifest(): {
  schema_version: number;
  updated_at_utc: string | null;
  total_bytes: number;
  file_count: number;
  files: QuantLabManifestFile[];
} {
  const raw = readRawManifest();
  if (!raw) {
    return {
      schema_version: 1,
      updated_at_utc: null,
      total_bytes: 0,
      file_count: 0,
      files: [],
    };
  }
  const files = Array.isArray(raw.files) ? raw.files : [];
  return {
    schema_version: Number(raw.schema_version || 1),
    updated_at_utc: raw.updated_at_utc || null,
    total_bytes: Number(raw.total_bytes || 0),
    file_count: files.length,
    files,
  };
}

export function openQuantLabDatasetFile(relPath: string): {
  stream: ReturnType<typeof createReadStream>;
  bytes: number;
  sha256: string;
  filename: string;
} {
  const clean = (relPath || "").trim();
  if (!clean || clean.includes("\\") || clean.startsWith("/") || clean.includes("..")) {
    throw new HttpError(400, "非法的数据文件路径。");
  }
  const raw = readRawManifest();
  const entry = (raw?.files || []).find((f) => f.path === clean);
  if (!entry) {
    throw new HttpError(404, "数据文件不在 manifest 清单中。");
  }
  const root = resolve(/* turbopackIgnore: true */ datasetsRootDir());
  const full = resolve(/* turbopackIgnore: true */ root, clean);
  const rel = relative(root, full);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new HttpError(400, "数据路径越界。");
  }
  if (!existsSync(/* turbopackIgnore: true */ full)) {
    throw new HttpError(404, "数据文件不存在。");
  }
  const st = statSync(/* turbopackIgnore: true */ full);
  if (!st.isFile()) {
    throw new HttpError(400, "目标不是普通文件。");
  }
  return {
    stream: createReadStream(/* turbopackIgnore: true */ full),
    bytes: st.size,
    sha256: entry.sha256,
    filename: clean.split("/").pop() || "dataset.parquet",
  };
}
