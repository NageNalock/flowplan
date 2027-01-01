import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { HttpError } from "./auth";
import { all, one, run } from "./db";
import { cloudRunFetch, getGcsAccessToken, getStudioGcpConfig, isStudioGcpConfigured } from "./gcp-auth";
import { getPrivacyVaultItem, requireUnlockedVault, savePrivacyVaultItem } from "./privacy-auth";
import { openSecret, sealSecret } from "./secret-box";
import type { Identity } from "./types";

// Pricing constants (GCP asia-southeast1, Cloud Run GPU L4 no-zonal-redundancy + 8 vCPU + 32GiB RAM)
const GPU_COST_PER_SEC_USD = 0.000325; // ~$1.17/hr (L4 $0.67/hr + 8vCPU/32GiB ~$0.50/hr)
const CPU_HELPER_COST_PER_SEC_USD = 0.00012; // ~$0.43/hr (4vCPU/8GiB)
const GCS_COST_PER_GB_MONTH_USD = 0.02;
const USD_TO_HKD = 7.82;
const WARM_WINDOW_MS = 5 * 60 * 1000; // Cloud Run typically keeps container warm ~5-15m

const STUDIO_CONFIG_CAPABILITY = "studio_config";

export type StudioArch = "qwen21" | "sdxl" | "flux" | "flux_kontext" | "chroma" | "llm";
export type StudioModelKind = "checkpoint" | "lora" | "vae" | "component" | "llm";

export interface StudioConfig {
  hfToken?: string;
  civitaiApiKey?: string;
  monthlyBudgetUsd: number;
  hardStopBudgetUsd: number;
  gcpCreditSnapshotUsd: number | null;
  gcpWelcomeCreditUsd: number | null;
  gcpCreditNote: string;
  gcpCreditSyncedAt: number | null;
  autoLockMinutes: number;
  blurByDefault: boolean;
  batchCommon: Record<string, unknown>;
}

const DEFAULT_STUDIO_CONFIG: StudioConfig = {
  monthlyBudgetUsd: 40,
  hardStopBudgetUsd: 0,
  gcpCreditSnapshotUsd: null,
  gcpWelcomeCreditUsd: 300,
  gcpCreditNote: "月度赠金 + US$300 迎新赠金（有效期至 2027-03-14）",
  gcpCreditSyncedAt: null,
  autoLockMinutes: 10,
  blurByDefault: false,
  batchCommon: {},
};

interface WorkerRuntimeState {
  status: "sleeping" | "waking" | "warm" | "busy";
  activeJobId: string | null;
  lastModel: string | null;
  lastActiveAt: number;
  gpuName: string | null;
  lastError: string | null;
  pumping: boolean;
  activePulls: Map<string, { progress: number; speedMbps: number; message: string }>;
}

const globalStudio = globalThis as unknown as {
  nekodeckStudioRuntime?: WorkerRuntimeState;
};

function runtimeState(): WorkerRuntimeState {
  if (!globalStudio.nekodeckStudioRuntime) {
    globalStudio.nekodeckStudioRuntime = {
      status: "sleeping",
      activeJobId: null,
      lastModel: null,
      lastActiveAt: 0,
      gpuName: "NVIDIA L4 24GB",
      lastError: null,
      pumping: false,
      activePulls: new Map(),
    };
  }
  return globalStudio.nekodeckStudioRuntime;
}

function getEffectiveWorkerStatus(): "sleeping" | "waking" | "warm" | "busy" {
  const st = runtimeState();
  if (st.activeJobId) return st.status === "waking" ? "waking" : "busy";
  if (st.lastActiveAt > 0 && Date.now() - st.lastActiveAt < WARM_WINDOW_MS) return "warm";
  return "sleeping";
}

function studioDataRoot(userId: string): string {
  const base = resolve(/*turbopackIgnore: true*/ process.env.FLOWPLAN_DATA_DIR || "./data");
  const safeUid = userId.replace(/[^A-Za-z0-9_-]/g, "");
  const dir = join(/*turbopackIgnore: true*/ base, "privacy-studio", safeUid);
  mkdirSync(join(/*turbopackIgnore: true*/ dir, "images"), { recursive: true, mode: 0o700 });
  mkdirSync(join(/*turbopackIgnore: true*/ dir, "thumbs"), { recursive: true, mode: 0o700 });
  mkdirSync(join(/*turbopackIgnore: true*/ dir, "refs"), { recursive: true, mode: 0o700 });
  return dir;
}

function shanghaiDates(now = Date.now()): { day: string; month: string } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(now));
  return { day: fmt, month: fmt.slice(0, 7) };
}

function promptAad(workspaceId: string, userId: string, jobId: string): string {
  return `privacy-studio:job:${workspaceId}:${userId}:${jobId}`;
}

function draftAad(workspaceId: string, userId: string, draftId: string): string {
  return `privacy-studio:draft:${workspaceId}:${userId}:${draftId}`;
}

function safeUnlink(filePath: string | null | undefined) {
  if (!filePath) return;
  try {
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {}
}

export async function loadStudioConfig(
  user: Identity,
  workspaceId: string,
  token: string | null,
): Promise<StudioConfig> {
  const item = await getPrivacyVaultItem(user, {
    workspaceId,
    capability: STUDIO_CONFIG_CAPABILITY,
    token,
  });
  if (!item.exists || !item.payload || typeof item.payload !== "object") {
    return { ...DEFAULT_STUDIO_CONFIG };
  }
  return { ...DEFAULT_STUDIO_CONFIG, ...(item.payload as Partial<StudioConfig>) };
}

export async function saveStudioConfig(
  user: Identity,
  workspaceId: string,
  token: string | null,
  patch: Partial<StudioConfig>,
): Promise<StudioConfig> {
  const cur = await loadStudioConfig(user, workspaceId, token);
  const next: StudioConfig = { ...cur, ...patch };
  // Never blank out tokens if caller omits them or passes undefined
  if (patch.hfToken === undefined) next.hfToken = cur.hfToken;
  if (patch.civitaiApiKey === undefined) next.civitaiApiKey = cur.civitaiApiKey;
  await savePrivacyVaultItem(
    user,
    { workspaceId, capability: STUDIO_CONFIG_CAPABILITY, payload: next },
    token,
  );
  return next;
}

export function maskConfigForClient(cfg: StudioConfig) {
  return {
    hasHfToken: Boolean(cfg.hfToken),
    hasCivitaiKey: Boolean(cfg.civitaiApiKey),
    monthlyBudgetUsd: cfg.monthlyBudgetUsd,
    hardStopBudgetUsd: cfg.hardStopBudgetUsd,
    gcpCreditSnapshotUsd: cfg.gcpCreditSnapshotUsd,
    gcpWelcomeCreditUsd: cfg.gcpWelcomeCreditUsd,
    gcpCreditNote: cfg.gcpCreditNote,
    gcpCreditSyncedAt: cfg.gcpCreditSyncedAt,
    autoLockMinutes: cfg.autoLockMinutes,
    blurByDefault: cfg.blurByDefault,
    batchCommon: cfg.batchCommon || {},
  };
}

// =========================================================================
// Collections
// =========================================================================

export async function ensureDefaultCollection(workspaceId: string, userId: string): Promise<string> {
  const existing = await one<{ id: string }>(
    "SELECT id FROM privacy_studio_collections WHERE workspace_id = ? AND user_id = ? ORDER BY sort_order ASC, created_at ASC LIMIT 1",
    workspaceId,
    userId,
  );
  if (existing) return existing.id;
  const id = randomUUID();
  const now = Date.now();
  await run(
    "INSERT INTO privacy_studio_collections(id, workspace_id, user_id, name, sort_order, created_at, updated_at) VALUES(?, ?, ?, ?, 0, ?, ?)",
    id,
    workspaceId,
    userId,
    "随手画",
    now,
    now,
  );
  return id;
}

export async function listCollections(user: Identity, workspaceId: string, token: string | null) {
  await requireUnlockedVault(user, workspaceId, token);
  await ensureDefaultCollection(workspaceId, user.id);
  const rows = await all<{
    id: string;
    name: string;
    sort_order: number;
    created_at: number;
    updated_at: number;
    item_count: number;
  }>(
    `SELECT c.id, c.name, c.sort_order, c.created_at, c.updated_at,
            (SELECT COUNT(*) FROM privacy_studio_jobs j
              WHERE j.collection_id = c.id AND j.status = 'done') AS item_count
       FROM privacy_studio_collections c
      WHERE c.workspace_id = ? AND c.user_id = ?
      ORDER BY c.sort_order ASC, c.created_at ASC`,
    workspaceId,
    user.id,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: Number(r.sort_order) || 0,
    itemCount: Number(r.item_count) || 0,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export async function createCollection(user: Identity, workspaceId: string, token: string | null, rawName: string) {
  await requireUnlockedVault(user, workspaceId, token);
  const name = z.string().trim().min(1, "图集名称不能为空").max(48, "图集名称过长").parse(rawName);
  const id = randomUUID();
  const now = Date.now();
  const maxOrder = await one<{ m: number }>(
    "SELECT COALESCE(MAX(sort_order), 0) AS m FROM privacy_studio_collections WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
    user.id,
  );
  await run(
    "INSERT INTO privacy_studio_collections(id, workspace_id, user_id, name, sort_order, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?)",
    id,
    workspaceId,
    user.id,
    name,
    Number(maxOrder?.m || 0) + 1,
    now,
    now,
  );
  return { id, name, itemCount: 0, createdAt: now, updatedAt: now };
}

export async function renameCollection(
  user: Identity,
  workspaceId: string,
  token: string | null,
  collectionId: string,
  rawName: string,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const name = z.string().trim().min(1).max(48).parse(rawName);
  await run(
    "UPDATE privacy_studio_collections SET name = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ?",
    name,
    Date.now(),
    collectionId,
    workspaceId,
    user.id,
  );
  return { ok: true, id: collectionId, name };
}

export async function deleteCollection(
  user: Identity,
  workspaceId: string,
  token: string | null,
  collectionId: string,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const cols = await listCollections(user, workspaceId, token);
  if (cols.length <= 1) throw new HttpError(400, "至少需要保留一个默认图集");
  const fallback = cols.find((c) => c.id !== collectionId);
  if (!fallback) throw new HttpError(404, "图集不存在");
  await run(
    "UPDATE privacy_studio_jobs SET collection_id = ? WHERE collection_id = ? AND workspace_id = ? AND user_id = ?",
    fallback.id,
    collectionId,
    workspaceId,
    user.id,
  );
  await run(
    "DELETE FROM privacy_studio_collections WHERE id = ? AND workspace_id = ? AND user_id = ?",
    collectionId,
    workspaceId,
    user.id,
  );
  return { ok: true, movedTo: fallback.id };
}

// =========================================================================
// Models & GCS Management
// =========================================================================

interface ModelRow {
  id: string;
  kind: string;
  architecture: string;
  subdir: string;
  filename: string;
  display_name: string;
  size_bytes: number;
  sha256: string | null;
  source_url: string | null;
  trigger_words: string;
  defaults_json: string;
  is_default: number;
  status: string;
  pull_progress: number;
  pull_speed_mbps: number;
  pull_error: string | null;
  created_at: number;
  updated_at: number;
}

function serializeModel(r: ModelRow) {
  const pullLive = runtimeState().activePulls.get(r.id);
  return {
    id: r.id,
    kind: r.kind as StudioModelKind,
    architecture: r.architecture as StudioArch,
    subdir: r.subdir,
    filename: r.filename,
    displayName: r.display_name,
    sizeBytes: Number(r.size_bytes) || 0,
    sha256: r.sha256,
    sourceUrl: r.source_url,
    triggerWords: JSON.parse(r.trigger_words || "[]") as string[],
    defaults: JSON.parse(r.defaults_json || "{}") as Record<string, unknown>,
    isDefault: Boolean(r.is_default),
    status: r.status as "ready" | "pulling" | "error",
    pullProgress: pullLive ? pullLive.progress : Number(r.pull_progress) || 0,
    pullSpeedMbps: pullLive ? pullLive.speedMbps : Number(r.pull_speed_mbps) || 0,
    pullMessage: pullLive?.message || "",
    pullError: r.pull_error,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function inferModelMeta(subdir: string, filename: string): {
  kind: StudioModelKind;
  architecture: StudioArch;
  displayName: string;
  defaults: Record<string, unknown>;
} {
  const lower = filename.toLowerCase();
  const stem = filename.replace(/\.(safetensors|gguf|ckpt|pt|pth|bin)$/i, "");
  if (subdir === "llm") {
    return { kind: "llm", architecture: "llm", displayName: stem, defaults: {} };
  }
  if (subdir === "vae") {
    const arch: StudioArch = lower.includes("qwen") ? "qwen21" : lower === "ae.safetensors" ? "flux" : "sdxl";
    return { kind: "vae", architecture: arch, displayName: stem, defaults: {} };
  }
  if (subdir === "text_encoders") {
    const arch: StudioArch = lower.includes("qwen") ? "qwen21" : "flux";
    return { kind: "component", architecture: arch, displayName: stem, defaults: {} };
  }
  if (subdir === "loras") {
    const arch: StudioArch = lower.includes("qwen")
      ? "qwen21"
      : lower.includes("chroma")
        ? "chroma"
        : lower.includes("flux") || lower.includes("kontext")
          ? "flux"
          : "sdxl";
    return { kind: "lora", architecture: arch, displayName: stem, defaults: { weight: 0.8 } };
  }
  if (subdir === "diffusion_models") {
    if (lower.includes("qwen")) {
      const turbo = lower.includes("turbo");
      return {
        kind: "checkpoint",
        architecture: "qwen21",
        displayName: turbo ? "Qwen Image 2.1 Turbo (INT8)" : stem,
        defaults: {
          steps: turbo ? 8 : 20,
          cfg: turbo ? 1.0 : 2.5,
          sampler: turbo ? "euler" : "euler_ancestral",
          scheduler: "simple",
          width: 832,
          height: 1216,
        },
      };
    }
    if (lower.includes("chroma")) {
      return {
        kind: "checkpoint",
        architecture: "chroma",
        displayName: stem,
        defaults: { steps: 24, cfg: 4.0, sampler: "euler", scheduler: "simple", width: 832, height: 1216 },
      };
    }
    const kontext = lower.includes("kontext");
    return {
      kind: "checkpoint",
      architecture: kontext ? "flux_kontext" : "flux",
      displayName: stem,
      defaults: { steps: 20, cfg: 1.0, sampler: "euler", scheduler: "simple", width: 832, height: 1216 },
    };
  }
  return {
    kind: "checkpoint",
    architecture: "sdxl",
    displayName: stem,
    defaults: { steps: 24, cfg: 6.0, sampler: "dpmpp_2m", scheduler: "karras", width: 832, height: 1216 },
  };
}

export async function listStudioModels(user: Identity, workspaceId: string, token: string | null) {
  await requireUnlockedVault(user, workspaceId, token);
  const rows = await all<ModelRow>(
    `SELECT * FROM privacy_studio_models
      WHERE workspace_id = ? AND user_id = ?
      ORDER BY is_default DESC, kind ASC, architecture ASC, created_at DESC`,
    workspaceId,
    user.id,
  );
  return rows.map(serializeModel);
}

export async function syncModelsFromGcs(user: Identity, workspaceId: string, token: string | null) {
  await requireUnlockedVault(user, workspaceId, token);
  const cfg = getStudioGcpConfig();
  if (!cfg.helperUrl) {
    return { ok: false, synced: 0, totalGb: 0, estimatedMonthlyUsd: 0, models: await listStudioModels(user, workspaceId, token) };
  }
  const resp = await cloudRunFetch(cfg.helperUrl, "/v1/list-gcs", { method: "POST" });
  if (!resp.ok) {
    throw new HttpError(502, `同步 GCS 模型列表失败 (${resp.status})`);
  }
  const data = (await resp.json()) as {
    items: Array<{ path: string; subdir: string; filename: string; sizeBytes: number }>;
    totalGb: number;
    estimatedMonthlyUsd: number;
  };
  const now = Date.now();
  const seen = new Set<string>();
  let synced = 0;

  for (const item of data.items || []) {
    if (!item.subdir || !item.filename) continue;
    const key = `${item.subdir}/${item.filename}`;
    seen.add(key);
    const existing = await one<{ id: string; status: string }>(
      "SELECT id, status FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND subdir = ? AND filename = ?",
      workspaceId,
      user.id,
      item.subdir,
      item.filename,
    );
    if (existing) {
      if (existing.status !== "pulling") {
        await run(
          "UPDATE privacy_studio_models SET size_bytes = ?, status = 'ready', pull_progress = 100, updated_at = ? WHERE id = ?",
          item.sizeBytes,
          now,
          existing.id,
        );
      }
    } else {
      const meta = inferModelMeta(item.subdir, item.filename);
      await run(
        `INSERT INTO privacy_studio_models(
          id, workspace_id, user_id, kind, architecture, subdir, filename, display_name,
          size_bytes, trigger_words, defaults_json, is_default, status, pull_progress, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 0, 'ready', 100, ?, ?)`,
        randomUUID(),
        workspaceId,
        user.id,
        meta.kind,
        meta.architecture,
        item.subdir,
        item.filename,
        meta.displayName,
        item.sizeBytes,
        JSON.stringify(meta.defaults),
        now,
        now,
      );
      synced += 1;
    }
  }

  // Reconcile stale ready rows removed externally from GCS
  if (seen.size > 0) {
    const existingRows = await all<{ id: string; subdir: string; filename: string; status: string }>(
      "SELECT id, subdir, filename, status FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND status = 'ready'",
      workspaceId,
      user.id,
    );
    for (const row of existingRows) {
      if (!seen.has(`${row.subdir}/${row.filename}`)) {
        await run("DELETE FROM privacy_studio_models WHERE id = ?", row.id);
      }
    }
  }

  // Ensure at least one checkpoint is marked default (prefer Qwen 2.1 Turbo if available)
  const hasDef = await one<{ id: string }>(
    "SELECT id FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND kind = 'checkpoint' AND is_default = 1 LIMIT 1",
    workspaceId,
    user.id,
  );
  if (!hasDef) {
    const firstCkpt = await one<{ id: string }>(
      `SELECT id FROM privacy_studio_models
        WHERE workspace_id = ? AND user_id = ? AND kind = 'checkpoint' AND status = 'ready'
        ORDER BY CASE WHEN architecture = 'qwen21' THEN 0 ELSE 1 END, created_at ASC
        LIMIT 1`,
      workspaceId,
      user.id,
    );
    if (firstCkpt) {
      await run("UPDATE privacy_studio_models SET is_default = 1 WHERE id = ?", firstCkpt.id);
    }
  }

  return {
    ok: true,
    synced,
    totalGb: data.totalGb,
    estimatedMonthlyUsd: data.estimatedMonthlyUsd,
    models: await listStudioModels(user, workspaceId, token),
  };
}

export async function probeModelUrl(
  user: Identity,
  workspaceId: string,
  token: string | null,
  rawUrl: string,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const cfg = getStudioGcpConfig();
  if (!cfg.helperUrl) throw new HttpError(503, "尚未配置 Cloud Run 辅助服务（FLOWPLAN_STUDIO_HELPER_URL）");
  const studioCfg = await loadStudioConfig(user, workspaceId, token);
  const resp = await cloudRunFetch(cfg.helperUrl, "/v1/probe-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url: rawUrl,
      hf_token: studioCfg.hfToken || undefined,
      civitai_api_key: studioCfg.civitaiApiKey || undefined,
    }),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { detail?: string }).detail || text;
    } catch {}
    throw new HttpError(resp.status >= 400 && resp.status < 500 ? 400 : 502, msg);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

const startPullSchema = z.object({
  downloadUrl: z.string().url(),
  filename: z.string().min(1).max(200),
  subdir: z.enum(["checkpoints", "diffusion_models", "text_encoders", "loras", "vae", "llm"]),
  kind: z.enum(["checkpoint", "lora", "vae", "component", "llm"]),
  architecture: z.enum(["qwen21", "sdxl", "flux", "flux_kontext", "chroma", "llm"]),
  displayName: z.string().min(1).max(120),
  sourceUrl: z.string().max(1000).optional(),
  expectedSha256: z.string().max(128).optional().nullable(),
  sizeBytes: z.number().int().nonnegative().optional(),
  triggerWords: z.array(z.string().max(120)).max(40).optional(),
  defaults: z.record(z.string(), z.unknown()).optional(),
});

export async function startModelPull(
  user: Identity,
  workspaceId: string,
  token: string | null,
  rawBody: unknown,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const cfg = getStudioGcpConfig();
  if (!cfg.helperUrl) throw new HttpError(503, "尚未配置 Cloud Run 辅助服务");
  const input = startPullSchema.parse(rawBody);
  const studioCfg = await loadStudioConfig(user, workspaceId, token);

  const safeFile = basename(input.filename).replace(/[^A-Za-z0-9._\-+() ]+/g, "_");
  const now = Date.now();
  const existing = await one<{ id: string }>(
    "SELECT id FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND subdir = ? AND filename = ?",
    workspaceId,
    user.id,
    input.subdir,
    safeFile,
  );
  const modelId = existing?.id || randomUUID();

  if (existing) {
    await run(
      `UPDATE privacy_studio_models
          SET kind = ?, architecture = ?, display_name = ?, source_url = ?, size_bytes = ?,
              trigger_words = ?, defaults_json = ?, status = 'pulling', pull_progress = 0,
              pull_speed_mbps = 0, pull_error = NULL, updated_at = ?
        WHERE id = ?`,
      input.kind,
      input.architecture,
      input.displayName,
      input.sourceUrl || input.downloadUrl,
      input.sizeBytes || 0,
      JSON.stringify(input.triggerWords || []),
      JSON.stringify(input.defaults || {}),
      now,
      modelId,
    );
  } else {
    await run(
      `INSERT INTO privacy_studio_models(
        id, workspace_id, user_id, kind, architecture, subdir, filename, display_name,
        size_bytes, source_url, trigger_words, defaults_json, is_default, status, pull_progress, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pulling', 0, ?, ?)`,
      modelId,
      workspaceId,
      user.id,
      input.kind,
      input.architecture,
      input.subdir,
      safeFile,
      input.displayName,
      input.sizeBytes || 0,
      input.sourceUrl || input.downloadUrl,
      JSON.stringify(input.triggerWords || []),
      JSON.stringify(input.defaults || {}),
      now,
      now,
    );
  }

  runtimeState().activePulls.set(modelId, { progress: 0, speedMbps: 0, message: "连接云端拉取服务..." });

  // Run streaming pull asynchronously in background
  void (async () => {
    const t0 = Date.now();
    try {
      const resp = await cloudRunFetch(cfg.helperUrl, "/v1/pull-model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          download_url: input.downloadUrl,
          subdir: input.subdir,
          filename: safeFile,
          expected_sha256: input.expectedSha256 || undefined,
          hf_token: studioCfg.hfToken || undefined,
          civitai_api_key: studioCfg.civitaiApiKey || undefined,
        }),
      });
      if (!resp.ok || !resp.body) {
        const msg = (await resp.text()).slice(0, 300);
        throw new Error(`云端拉取启动失败 (${resp.status}): ${msg}`);
      }
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finished = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf("\n");
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            const ev = JSON.parse(line) as Record<string, unknown>;
            if (ev.event === "stage") {
              runtimeState().activePulls.set(modelId, {
                progress: 1,
                speedMbps: 0,
                message: String(ev.message || "连接中..."),
              });
            } else if (ev.event === "progress") {
              const pct = Number(ev.pct || 0);
              const spd = Number(ev.speedMbps || 0);
              runtimeState().activePulls.set(modelId, {
                progress: pct,
                speedMbps: spd,
                message: `${pct}% · ${spd} MB/s`,
              });
              await run(
                "UPDATE privacy_studio_models SET pull_progress = ?, pull_speed_mbps = ?, size_bytes = COALESCE(NULLIF(?, 0), size_bytes), updated_at = ? WHERE id = ?",
                pct,
                spd,
                Number(ev.totalBytes || 0),
                Date.now(),
                modelId,
              );
            } else if (ev.event === "done") {
              finished = true;
              const sec = Math.max(1, (Date.now() - t0) / 1000);
              await run(
                `UPDATE privacy_studio_models
                    SET status = 'ready', pull_progress = 100, pull_speed_mbps = 0,
                        size_bytes = ?, sha256 = ?, pull_error = NULL, updated_at = ?
                  WHERE id = ?`,
                Number(ev.sizeBytes || input.sizeBytes || 0),
                String(ev.sha256 || "") || null,
                Date.now(),
                modelId,
              );
              await recordUsage(workspaceId, user.id, "cpu_pull", sec, sec * CPU_HELPER_COST_PER_SEC_USD, {
                filename: safeFile,
              });
            } else if (ev.event === "error") {
              throw new Error(String(ev.error || "拉取失败"));
            }
          }
          nl = buf.indexOf("\n");
        }
      }
      if (!finished) {
        throw new Error("拉取连接提前中断，请重试");
      }
    } catch (err) {
      await run(
        "UPDATE privacy_studio_models SET status = 'error', pull_error = ?, updated_at = ? WHERE id = ?",
        err instanceof Error ? err.message : String(err),
        Date.now(),
        modelId,
      );
    } finally {
      runtimeState().activePulls.delete(modelId);
    }
  })();

  const row = await one<ModelRow>("SELECT * FROM privacy_studio_models WHERE id = ?", modelId);
  return row ? serializeModel(row) : { id: modelId, status: "pulling" };
}

export async function uploadLocalModelToGcs(
  user: Identity,
  workspaceId: string,
  token: string | null,
  params: {
    filename: string;
    subdir: string;
    kind: StudioModelKind;
    architecture: StudioArch;
    displayName: string;
    triggerWords?: string[];
    defaults?: Record<string, unknown>;
    data: Uint8Array;
  },
) {
  await requireUnlockedVault(user, workspaceId, token);
  const cfg = getStudioGcpConfig();
  const safeFile = basename(params.filename).replace(/[^A-Za-z0-9._\-+() ]+/g, "_");
  const gcsPath = `${params.subdir}/${safeFile}`;
  const accessToken = await getGcsAccessToken();

  const uploadResp = await fetch(
    `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(cfg.bucket)}/o?uploadType=media&name=${encodeURIComponent(gcsPath)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/octet-stream",
      },
      body: Buffer.from(params.data),
      cache: "no-store",
    },
  );
  if (!uploadResp.ok) {
    const errText = (await uploadResp.text()).slice(0, 300);
    throw new HttpError(502, `上传到私有 GCS 失败 (${uploadResp.status}): ${errText}`);
  }

  const now = Date.now();
  const existing = await one<{ id: string }>(
    "SELECT id FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND subdir = ? AND filename = ?",
    workspaceId,
    user.id,
    params.subdir,
    safeFile,
  );
  const id = existing?.id || randomUUID();
  if (existing) {
    await run(
      `UPDATE privacy_studio_models
          SET kind = ?, architecture = ?, display_name = ?, size_bytes = ?,
              trigger_words = ?, defaults_json = ?, status = 'ready', pull_progress = 100, updated_at = ?
        WHERE id = ?`,
      params.kind,
      params.architecture,
      params.displayName,
      params.data.byteLength,
      JSON.stringify(params.triggerWords || []),
      JSON.stringify(params.defaults || {}),
      now,
      id,
    );
  } else {
    await run(
      `INSERT INTO privacy_studio_models(
        id, workspace_id, user_id, kind, architecture, subdir, filename, display_name,
        size_bytes, trigger_words, defaults_json, is_default, status, pull_progress, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'ready', 100, ?, ?)`,
      id,
      workspaceId,
      user.id,
      params.kind,
      params.architecture,
      params.subdir,
      safeFile,
      params.displayName,
      params.data.byteLength,
      JSON.stringify(params.triggerWords || []),
      JSON.stringify(params.defaults || {}),
      now,
      now,
    );
  }
  const row = await one<ModelRow>("SELECT * FROM privacy_studio_models WHERE id = ?", id);
  return row ? serializeModel(row) : { id };
}

export async function updateStudioModel(
  user: Identity,
  workspaceId: string,
  token: string | null,
  modelId: string,
  patch: {
    displayName?: string;
    architecture?: StudioArch;
    triggerWords?: string[];
    defaults?: Record<string, unknown>;
    isDefault?: boolean;
  },
) {
  await requireUnlockedVault(user, workspaceId, token);
  const row = await one<ModelRow>(
    "SELECT * FROM privacy_studio_models WHERE id = ? AND workspace_id = ? AND user_id = ?",
    modelId,
    workspaceId,
    user.id,
  );
  if (!row) throw new HttpError(404, "模型不存在");
  if (patch.isDefault && row.kind === "checkpoint") {
    await run(
      "UPDATE privacy_studio_models SET is_default = 0 WHERE workspace_id = ? AND user_id = ? AND kind = 'checkpoint'",
      workspaceId,
      user.id,
    );
  }
  await run(
    `UPDATE privacy_studio_models
        SET display_name = ?, architecture = ?, trigger_words = ?, defaults_json = ?, is_default = ?, updated_at = ?
      WHERE id = ?`,
    patch.displayName?.trim() || row.display_name,
    patch.architecture || row.architecture,
    patch.triggerWords ? JSON.stringify(patch.triggerWords) : row.trigger_words,
    patch.defaults ? JSON.stringify(patch.defaults) : row.defaults_json,
    patch.isDefault !== undefined ? (patch.isDefault ? 1 : 0) : row.is_default,
    Date.now(),
    modelId,
  );
  const next = await one<ModelRow>("SELECT * FROM privacy_studio_models WHERE id = ?", modelId);
  return next ? serializeModel(next) : null;
}

export async function deleteStudioModel(
  user: Identity,
  workspaceId: string,
  token: string | null,
  modelId: string,
  deleteFromGcs = true,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const row = await one<ModelRow>(
    "SELECT * FROM privacy_studio_models WHERE id = ? AND workspace_id = ? AND user_id = ?",
    modelId,
    workspaceId,
    user.id,
  );
  if (!row) throw new HttpError(404, "模型不存在");

  if (deleteFromGcs) {
    const cfg = getStudioGcpConfig();
    if (cfg.helperUrl) {
      await cloudRunFetch(cfg.helperUrl, "/v1/delete-gcs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gcs_path: `${row.subdir}/${row.filename}` }),
      }).catch(() => {});
    }
  }
  await run("DELETE FROM privacy_studio_models WHERE id = ?", modelId);
  return { ok: true, id: modelId };
}

// =========================================================================
// Reference Images (Private Server Storage Only, Zero EXIF)
// =========================================================================

export async function uploadStudioRefImage(
  user: Identity,
  workspaceId: string,
  token: string | null,
  rawBytes: Uint8Array,
) {
  await requireUnlockedVault(user, workspaceId, token);
  if (rawBytes.byteLength > 15 * 1024 * 1024) {
    throw new HttpError(413, "参考图大小不能超过 15 MB");
  }
  // Re-encode with sharp to strip EXIF and cap long edge at 1536px
  const processed = await sharp(Buffer.from(rawBytes))
    .rotate()
    .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
  const meta = await sharp(processed).metadata();
  const refId = `ref_${randomUUID().replace(/-/g, "").slice(0, 16)}.png`;
  const dir = studioDataRoot(user.id);
  writeFileSync(join(dir, "refs", refId), processed, { mode: 0o600 });
  return {
    refId,
    width: meta.width || 0,
    height: meta.height || 0,
    sizeBytes: processed.byteLength,
  };
}

// =========================================================================
// Jobs, Batch Queue & Smart Model-Grouped Execution Pump
// =========================================================================

interface JobRow {
  id: string;
  workspace_id: string;
  user_id: string;
  collection_id: string;
  batch_id: string | null;
  parent_job_id: string | null;
  mode: string;
  architecture: string;
  model_id: string | null;
  model_filename: string;
  model_name: string;
  prompt_enc: string;
  negative_prompt_enc: string;
  params_json: string;
  ref_files_json: string;
  status: string;
  stage: string;
  progress_pct: number;
  progress_msg: string;
  error_msg: string | null;
  image_relpath: string | null;
  thumb_relpath: string | null;
  width: number;
  height: number;
  actual_seed: number | null;
  starred: number;
  elapsed_ms: number;
  gpu_seconds: number;
  est_cost_usd: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

function serializeJob(r: JobRow) {
  let prompt = "";
  let negativePrompt = "";
  try {
    prompt = r.prompt_enc ? openSecret(r.prompt_enc, promptAad(r.workspace_id, r.user_id, r.id)) : "";
  } catch {
    prompt = "";
  }
  try {
    negativePrompt = r.negative_prompt_enc
      ? openSecret(r.negative_prompt_enc, `${promptAad(r.workspace_id, r.user_id, r.id)}:neg`)
      : "";
  } catch {
    negativePrompt = "";
  }
  return {
    id: r.id,
    collectionId: r.collection_id,
    batchId: r.batch_id,
    parentJobId: r.parent_job_id,
    mode: r.mode as "t2i" | "i2i",
    architecture: r.architecture as StudioArch,
    modelId: r.model_id,
    modelFilename: r.model_filename,
    modelName: r.model_name,
    prompt,
    negativePrompt,
    params: JSON.parse(r.params_json || "{}") as Record<string, unknown>,
    refFiles: JSON.parse(r.ref_files_json || "[]") as string[],
    status: r.status as "queued" | "running" | "done" | "error" | "canceled",
    stage: r.stage,
    progressPct: Number(r.progress_pct) || 0,
    progressMsg: r.progress_msg || "",
    errorMsg: r.error_msg,
    hasImage: Boolean(r.image_relpath),
    hasThumb: Boolean(r.thumb_relpath),
    width: Number(r.width) || 0,
    height: Number(r.height) || 0,
    actualSeed: r.actual_seed !== null && r.actual_seed !== undefined ? Number(r.actual_seed) : null,
    starred: Boolean(r.starred),
    elapsedMs: Number(r.elapsed_ms) || 0,
    gpuSeconds: Number(r.gpu_seconds) || 0,
    estCostUsd: Number(r.est_cost_usd) || 0,
    createdAt: Number(r.created_at),
    startedAt: r.started_at ? Number(r.started_at) : null,
    finishedAt: r.finished_at ? Number(r.finished_at) : null,
  };
}

const jobSpecSchema = z.object({
  collectionId: z.string().optional(),
  parentJobId: z.string().optional().nullable(),
  mode: z.enum(["t2i", "i2i"]).default("t2i"),
  modelId: z.string().optional().nullable(),
  modelFilename: z.string().optional(),
  architecture: z.enum(["qwen21", "sdxl", "flux", "flux_kontext", "chroma"]).optional(),
  prompt: z.string().min(1, "请输入画面描述").max(4000),
  negativePrompt: z.string().max(2000).optional().default(""),
  width: z.number().int().min(256).max(2048).optional(),
  height: z.number().int().min(256).max(2048).optional(),
  steps: z.number().int().min(1).max(80).optional(),
  cfg: z.number().min(0).max(20).optional(),
  sampler: z.string().max(64).optional(),
  scheduler: z.string().max(64).optional(),
  seed: z.number().int().min(-1).max(2147483647).optional(),
  denoise: z.number().min(0.05).max(1).optional(),
  loras: z
    .array(
      z.object({
        name: z.string().min(1),
        strength: z.number().min(-2).max(3).default(0.8),
      }),
    )
    .max(6)
    .optional(),
  refFiles: z.array(z.string().max(120)).max(3).optional(),
  count: z.number().int().min(1).max(8).optional().default(1),
});

const enqueueSchema = z.object({
  batch: z.boolean().optional().default(false),
  jobs: z.array(jobSpecSchema).min(1).max(60),
});

export async function enqueueStudioJobs(
  user: Identity,
  workspaceId: string,
  token: string | null,
  rawBody: unknown,
) {
  await requireUnlockedVault(user, workspaceId, token);
  if (!isStudioGcpConfigured()) {
    throw new HttpError(503, "Cloud Run GPU 尚未配置完成，请检查服务器环境变量。");
  }

  // Optional monthly hard budget stop check
  const cfg = await loadStudioConfig(user, workspaceId, token);
  if (cfg.hardStopBudgetUsd > 0) {
    const { month } = shanghaiDates();
    const spent = await one<{ total: number }>(
      "SELECT COALESCE(SUM(est_cost_usd), 0) AS total FROM privacy_studio_usage WHERE workspace_id = ? AND user_id = ? AND month = ?",
      workspaceId,
      user.id,
      month,
    );
    if (Number(spent?.total || 0) >= cfg.hardStopBudgetUsd) {
      throw new HttpError(
        429,
        `本月灵感画室已达自设硬停上限（US$${cfg.hardStopBudgetUsd}），如需继续请在额度面板调高上限。`,
      );
    }
  }

  const parsed = enqueueSchema.parse(rawBody);
  const defaultColId = await ensureDefaultCollection(workspaceId, user.id);
  const allModels = await all<ModelRow>(
    "SELECT * FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND status = 'ready'",
    workspaceId,
    user.id,
  );
  const byId = new Map(allModels.map((m) => [m.id, m]));
  const byFile = new Map(allModels.map((m) => [m.filename, m]));
  const defaultCkpt = allModels.find((m) => m.kind === "checkpoint" && m.is_default) || allModels.find((m) => m.kind === "checkpoint");

  const batchId = parsed.batch || parsed.jobs.length > 1 ? `batch_${randomUUID().slice(0, 8)}` : null;
  const createdIds: string[] = [];
  const baseNow = Date.now();
  let offset = 0;

  for (const spec of parsed.jobs) {
    const resolvedModel =
      (spec.modelId ? byId.get(spec.modelId) : undefined) ||
      (spec.modelFilename ? byFile.get(spec.modelFilename) : undefined) ||
      defaultCkpt;
    if (!resolvedModel && !spec.modelFilename) {
      throw new HttpError(400, "尚未安装任何可用底模，请先在「模型管理」拉取底模。");
    }

    const modelFilename = resolvedModel?.filename || spec.modelFilename!;
    const modelName = resolvedModel?.display_name || modelFilename;
    const arch = (spec.architecture || resolvedModel?.architecture || "sdxl") as StudioArch;
    const mDefaults = JSON.parse(resolvedModel?.defaults_json || "{}") as Record<string, unknown>;
    const refFiles = (spec.refFiles || []).map((f) => basename(f)).filter(Boolean);
    const mode: "t2i" | "i2i" = refFiles.length > 0 ? "i2i" : spec.mode;
    const collectionId = spec.collectionId || defaultColId;
    const count = spec.count || 1;

    for (let k = 0; k < count; k++) {
      const id = randomUUID();
      const createdAt = baseNow + offset++;
      const seedForCopy = spec.seed !== undefined && spec.seed >= 0 ? spec.seed + k : -1;

      const params = {
        width: spec.width ?? Number(mDefaults.width || 832),
        height: spec.height ?? Number(mDefaults.height || 1216),
        steps: spec.steps ?? (mDefaults.steps ? Number(mDefaults.steps) : undefined),
        cfg: spec.cfg ?? (mDefaults.cfg !== undefined ? Number(mDefaults.cfg) : undefined),
        sampler: spec.sampler ?? (mDefaults.sampler ? String(mDefaults.sampler) : undefined),
        scheduler: spec.scheduler ?? (mDefaults.scheduler ? String(mDefaults.scheduler) : undefined),
        seed: seedForCopy,
        denoise: spec.denoise ?? (mDefaults.denoise !== undefined ? Number(mDefaults.denoise) : undefined),
        loras: spec.loras || [],
        components: {
          clip_name: mDefaults.clip_name,
          clip_name_2: mDefaults.clip_name_2,
          vae_name: mDefaults.vae_name,
          sigmas: mDefaults.sigmas,
          clip_skip: mDefaults.clip_skip,
          weight_dtype: mDefaults.weight_dtype,
        },
      };

      const promptEnc = sealSecret(spec.prompt, promptAad(workspaceId, user.id, id));
      const negEnc = spec.negativePrompt
        ? sealSecret(spec.negativePrompt, `${promptAad(workspaceId, user.id, id)}:neg`)
        : "";

      await run(
        `INSERT INTO privacy_studio_jobs(
          id, workspace_id, user_id, collection_id, batch_id, parent_job_id, mode, architecture,
          model_id, model_filename, model_name, prompt_enc, negative_prompt_enc, params_json,
          ref_files_json, status, stage, progress_pct, progress_msg, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 'queued', 0, '排队等待中', ?)`,
        id,
        workspaceId,
        user.id,
        collectionId,
        batchId,
        spec.parentJobId || null,
        mode,
        arch,
        resolvedModel?.id || null,
        modelFilename,
        modelName,
        promptEnc,
        negEnc,
        JSON.stringify(params),
        JSON.stringify(refFiles),
        createdAt,
      );
      createdIds.push(id);
    }
  }

  kickStudioWorker();

  const placeholders = createdIds.map(() => "?").join(",");
  const rows = await all<JobRow>(
    `SELECT * FROM privacy_studio_jobs WHERE id IN (${placeholders}) ORDER BY created_at ASC`,
    ...createdIds,
  );
  return {
    ok: true,
    batchId,
    count: rows.length,
    jobs: rows.map(serializeJob),
  };
}

async function pickNextQueuedJob(): Promise<JobRow | null> {
  const st = runtimeState();
  // Prefer same model_filename as last run to minimize VRAM reload on L4!
  if (st.lastModel) {
    const sameModel = await one<JobRow>(
      "SELECT * FROM privacy_studio_jobs WHERE status = 'queued' AND model_filename = ? ORDER BY created_at ASC LIMIT 1",
      st.lastModel,
    );
    if (sameModel) return sameModel;
  }
  return (
    (await one<JobRow>(
      "SELECT * FROM privacy_studio_jobs WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1",
    )) || null
  );
}

async function executeOneJob(job: JobRow): Promise<void> {
  const st = runtimeState();
  const cfg = getStudioGcpConfig();
  const isCold = !(st.lastActiveAt > 0 && Date.now() - st.lastActiveAt < WARM_WINDOW_MS);
  const t0 = Date.now();

  st.activeJobId = job.id;
  st.status = isCold ? "waking" : "busy";
  st.lastError = null;

  await run(
    `UPDATE privacy_studio_jobs
        SET status = 'running', stage = ?, progress_pct = ?, progress_msg = ?, started_at = ?
      WHERE id = ?`,
    isCold ? "waking_gpu" : "loading_model",
    isCold ? 3 : 8,
    isCold ? "正在唤醒 L4 GPU 实例（冷启动约 35–75 秒）..." : "发送至热机 L4 渲染...",
    t0,
    job.id,
  );

  try {
    const prompt = openSecret(job.prompt_enc, promptAad(job.workspace_id, job.user_id, job.id));
    const negativePrompt = job.negative_prompt_enc
      ? openSecret(job.negative_prompt_enc, `${promptAad(job.workspace_id, job.user_id, job.id)}:neg`)
      : "";
    const params = JSON.parse(job.params_json || "{}") as Record<string, unknown>;
    const refFiles = JSON.parse(job.ref_files_json || "[]") as string[];
    const userDir = studioDataRoot(job.user_id);

    const refImages: Array<{ data_base64: string; mime: string }> = [];
    for (const fname of refFiles.slice(0, 3)) {
      const safe = basename(fname);
      let fullPath = join(userDir, "refs", safe);
      if (!existsSync(fullPath)) {
        fullPath = join(userDir, "images", safe);
      }
      if (existsSync(fullPath)) {
        refImages.push({
          data_base64: readFileSync(fullPath).toString("base64"),
          mime: "image/png",
        });
      }
    }

    const reqBody = {
      architecture: job.architecture,
      mode: job.mode,
      model: job.model_filename,
      prompt,
      negative_prompt: negativePrompt,
      width: params.width,
      height: params.height,
      steps: params.steps,
      cfg: params.cfg,
      sampler: params.sampler,
      scheduler: params.scheduler,
      seed: params.seed,
      denoise: params.denoise,
      loras: params.loras || [],
      components: params.components || {},
      ref_images: refImages,
      output_format: "png",
      stream: true,
    };

    const resp = await cloudRunFetch(cfg.gpuUrl, "/v1/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
    });

    if (!resp.ok || !resp.body) {
      const errTxt = (await resp.text()).slice(0, 500);
      throw new Error(`Cloud Run GPU 返回错误 (${resp.status}): ${errTxt}`);
    }

    st.status = "busy";
    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let doneEvent: Record<string, unknown> | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          const ev = JSON.parse(line) as Record<string, unknown>;
          if (ev.event === "stage") {
            const stage = String(ev.stage || "running");
            const msg = String(ev.message || "处理中...");
            const pct =
              stage === "decoding"
                ? 95
                : stage === "loading_model"
                  ? 14
                  : stage === "staging_model"
                    ? 9
                    : 6;
            await run(
              "UPDATE privacy_studio_jobs SET stage = ?, progress_pct = MAX(progress_pct, ?), progress_msg = ? WHERE id = ?",
              stage,
              pct,
              msg,
              job.id,
            );
          } else if (ev.event === "progress") {
            const pct = Math.min(94, Math.max(12, Math.round(12 + Number(ev.pct || 0) * 0.82)));
            await run(
              "UPDATE privacy_studio_jobs SET stage = 'sampling', progress_pct = ?, progress_msg = ? WHERE id = ?",
              pct,
              String(ev.message || `采样中 ${ev.step}/${ev.total}`),
              job.id,
            );
          } else if (ev.event === "done") {
            doneEvent = ev;
          } else if (ev.event === "error") {
            throw new Error(String(ev.error || "GPU 推理失败"));
          }
        }
        nl = buf.indexOf("\n");
      }
    }

    if (!doneEvent || typeof doneEvent.image_base64 !== "string") {
      throw new Error("GPU Worker 未返回图片数据");
    }

    const imgBuf = Buffer.from(doneEvent.image_base64, "base64");
    const imgName = `${job.id}.png`;
    const thumbName = `${job.id}.webp`;
    writeFileSync(join(userDir, "images", imgName), imgBuf, { mode: 0o600 });

    const thumbBuf = await sharp(imgBuf)
      .resize({ width: 440, height: 440, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    writeFileSync(join(userDir, "thumbs", thumbName), thumbBuf, { mode: 0o600 });

    const finishedAt = Date.now();
    const elapsedMs = finishedAt - t0;
    const gpuSeconds = Math.round((elapsedMs / 1000) * 10) / 10;
    const estCostUsd = Math.round(gpuSeconds * GPU_COST_PER_SEC_USD * 100000) / 100000;

    st.lastModel = job.model_filename;
    st.lastActiveAt = finishedAt;
    if (doneEvent.gpuName) st.gpuName = String(doneEvent.gpuName);

    await run(
      `UPDATE privacy_studio_jobs
          SET status = 'done', stage = 'done', progress_pct = 100, progress_msg = '已完成',
              error_msg = NULL, image_relpath = ?, thumb_relpath = ?, width = ?, height = ?,
              actual_seed = ?, elapsed_ms = ?, gpu_seconds = ?, est_cost_usd = ?, finished_at = ?
        WHERE id = ?`,
      imgName,
      thumbName,
      Number(doneEvent.width || 0),
      Number(doneEvent.height || 0),
      doneEvent.seed !== undefined ? Number(doneEvent.seed) : null,
      elapsedMs,
      gpuSeconds,
      estCostUsd,
      finishedAt,
      job.id,
    );

    await recordUsage(job.workspace_id, job.user_id, "gpu_generate", gpuSeconds, estCostUsd, {
      jobId: job.id,
      model: job.model_filename,
      architecture: job.architecture,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    st.lastError = msg;
    const finishedAt = Date.now();
    const elapsedMs = finishedAt - t0;
    await run(
      `UPDATE privacy_studio_jobs
          SET status = 'error', stage = 'error', progress_msg = '失败', error_msg = ?,
              elapsed_ms = ?, finished_at = ?
        WHERE id = ?`,
      msg.slice(0, 800),
      elapsedMs,
      finishedAt,
      job.id,
    );
  } finally {
    st.activeJobId = null;
    st.status = st.lastActiveAt > 0 && Date.now() - st.lastActiveAt < WARM_WINDOW_MS ? "warm" : "sleeping";
  }
}

export function kickStudioWorker(): void {
  const st = runtimeState();
  if (st.pumping) return;
  st.pumping = true;
  void (async () => {
    try {
      while (true) {
        const next = await pickNextQueuedJob();
        if (!next) break;
        await executeOneJob(next);
      }
    } catch (err) {
      console.error("[privacy-studio] worker pump error:", err);
    } finally {
      st.pumping = false;
      st.activeJobId = null;
    }
  })();
}

export async function listStudioJobs(
  user: Identity,
  workspaceId: string,
  token: string | null,
  opts: { collectionId?: string; starred?: boolean; batchId?: string; limit?: number } = {},
) {
  await requireUnlockedVault(user, workspaceId, token);
  const where = ["workspace_id = ?", "user_id = ?"];
  const args: (string | number)[] = [workspaceId, user.id];

  if (opts.collectionId && opts.collectionId !== "all") {
    where.push("collection_id = ?");
    args.push(opts.collectionId);
  }
  if (opts.starred) {
    where.push("starred = 1");
  }
  if (opts.batchId) {
    where.push("batch_id = ?");
    args.push(opts.batchId);
  }

  const limit = Math.min(200, Math.max(1, opts.limit || 120));
  const rows = await all<JobRow>(
    `SELECT * FROM privacy_studio_jobs
      WHERE ${where.join(" AND ")}
      ORDER BY created_at DESC
      LIMIT ?`,
    ...args,
    limit,
  );
  return rows.map(serializeJob);
}

export async function patchStudioJob(
  user: Identity,
  workspaceId: string,
  token: string | null,
  jobId: string,
  patch: { starred?: boolean; collectionId?: string },
) {
  await requireUnlockedVault(user, workspaceId, token);
  const row = await one<JobRow>(
    "SELECT * FROM privacy_studio_jobs WHERE id = ? AND workspace_id = ? AND user_id = ?",
    jobId,
    workspaceId,
    user.id,
  );
  if (!row) throw new HttpError(404, "记录不存在");
  await run(
    "UPDATE privacy_studio_jobs SET starred = ?, collection_id = ? WHERE id = ?",
    patch.starred !== undefined ? (patch.starred ? 1 : 0) : row.starred,
    patch.collectionId || row.collection_id,
    jobId,
  );
  const updated = await one<JobRow>("SELECT * FROM privacy_studio_jobs WHERE id = ?", jobId);
  return updated ? serializeJob(updated) : null;
}

export async function cancelStudioJob(user: Identity, workspaceId: string, token: string | null, jobId: string) {
  await requireUnlockedVault(user, workspaceId, token);
  await run(
    "UPDATE privacy_studio_jobs SET status = 'canceled', stage = 'canceled', progress_msg = '已取消', finished_at = ? WHERE id = ? AND workspace_id = ? AND user_id = ? AND status = 'queued'",
    Date.now(),
    jobId,
    workspaceId,
    user.id,
  );
  return { ok: true };
}

export async function retryFailedJobs(
  user: Identity,
  workspaceId: string,
  token: string | null,
  jobIds?: string[],
) {
  await requireUnlockedVault(user, workspaceId, token);
  if (jobIds && jobIds.length > 0) {
    const ph = jobIds.map(() => "?").join(",");
    await run(
      `UPDATE privacy_studio_jobs
          SET status = 'queued', stage = 'queued', progress_pct = 0, progress_msg = '重试排队中', error_msg = NULL
        WHERE id IN (${ph}) AND workspace_id = ? AND user_id = ? AND status IN ('error', 'canceled')`,
      ...jobIds,
      workspaceId,
      user.id,
    );
  } else {
    await run(
      `UPDATE privacy_studio_jobs
          SET status = 'queued', stage = 'queued', progress_pct = 0, progress_msg = '重试排队中', error_msg = NULL
        WHERE workspace_id = ? AND user_id = ? AND status = 'error'`,
      workspaceId,
      user.id,
    );
  }
  kickStudioWorker();
  return { ok: true };
}

export async function deleteStudioJobs(
  user: Identity,
  workspaceId: string,
  token: string | null,
  jobIds: string[],
) {
  await requireUnlockedVault(user, workspaceId, token);
  if (!jobIds.length) return { ok: true, deleted: 0 };
  const ph = jobIds.map(() => "?").join(",");
  const rows = await all<JobRow>(
    `SELECT * FROM privacy_studio_jobs WHERE id IN (${ph}) AND workspace_id = ? AND user_id = ?`,
    ...jobIds,
    workspaceId,
    user.id,
  );
  const dir = studioDataRoot(user.id);
  for (const r of rows) {
    if (r.image_relpath) safeUnlink(join(dir, "images", basename(r.image_relpath)));
    if (r.thumb_relpath) safeUnlink(join(dir, "thumbs", basename(r.thumb_relpath)));
  }
  await run(
    `DELETE FROM privacy_studio_jobs WHERE id IN (${ph}) AND workspace_id = ? AND user_id = ?`,
    ...jobIds,
    workspaceId,
    user.id,
  );
  return { ok: true, deleted: rows.length };
}

export async function readStudioMedia(
  user: Identity,
  workspaceId: string,
  token: string | null,
  kind: "image" | "thumb" | "ref",
  idOrName: string,
): Promise<{ data: Buffer; mime: string; filename: string }> {
  await requireUnlockedVault(user, workspaceId, token);
  const dir = studioDataRoot(user.id);
  if (kind === "ref") {
    const safe = basename(idOrName);
    let full = join(dir, "refs", safe);
    if (!existsSync(full)) full = join(dir, "images", safe);
    if (!existsSync(full)) throw new HttpError(404, "参考图不存在");
    return { data: readFileSync(full), mime: "image/png", filename: safe };
  }
  const row = await one<JobRow>(
    "SELECT * FROM privacy_studio_jobs WHERE id = ? AND workspace_id = ? AND user_id = ?",
    idOrName,
    workspaceId,
    user.id,
  );
  if (!row) throw new HttpError(404, "图片不存在");
  if (kind === "thumb" && row.thumb_relpath) {
    const full = join(dir, "thumbs", basename(row.thumb_relpath));
    if (existsSync(full)) {
      return { data: readFileSync(full), mime: "image/webp", filename: basename(full) };
    }
  }
  if (!row.image_relpath) throw new HttpError(404, "图片尚未生成");
  const full = join(dir, "images", basename(row.image_relpath));
  if (!existsSync(full)) throw new HttpError(404, "图片文件已缺失");
  return { data: readFileSync(full), mime: "image/png", filename: `studio-${row.id.slice(0, 8)}.png` };
}

// =========================================================================
// Server-side Encrypted Batch Drafts (Zero Client Disk Persistence)
// =========================================================================

export async function listStudioDrafts(user: Identity, workspaceId: string, token: string | null) {
  await requireUnlockedVault(user, workspaceId, token);
  const rows = await all<{ id: string; sort_order: number; payload_enc: string; updated_at: number }>(
    "SELECT id, sort_order, payload_enc, updated_at FROM privacy_studio_drafts WHERE workspace_id = ? AND user_id = ? ORDER BY sort_order ASC, updated_at ASC",
    workspaceId,
    user.id,
  );
  const items: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    try {
      const parsed = JSON.parse(openSecret(r.payload_enc, draftAad(workspaceId, user.id, r.id))) as Record<
        string,
        unknown
      >;
      items.push({ ...parsed, id: r.id, sortOrder: Number(r.sort_order), updatedAt: Number(r.updated_at) });
    } catch {}
  }
  return items;
}

export async function replaceStudioDrafts(
  user: Identity,
  workspaceId: string,
  token: string | null,
  drafts: Array<Record<string, unknown>>,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const capped = drafts.slice(0, 80);
  await run(
    "DELETE FROM privacy_studio_drafts WHERE workspace_id = ? AND user_id = ?",
    workspaceId,
    user.id,
  );
  const now = Date.now();
  for (let i = 0; i < capped.length; i++) {
    const item = capped[i];
    const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : randomUUID();
    const enc = sealSecret(JSON.stringify(item), draftAad(workspaceId, user.id, id));
    await run(
      "INSERT INTO privacy_studio_drafts(id, workspace_id, user_id, sort_order, payload_enc, updated_at) VALUES(?, ?, ?, ?, ?, ?)",
      id,
      workspaceId,
      user.id,
      i,
      enc,
      now,
    );
  }
  return { ok: true, count: capped.length };
}

// =========================================================================
// Quantized Uncensored Prompt Translator / Polisher (Cloud Run CPU)
// =========================================================================

export async function translateStudioPrompt(
  user: Identity,
  workspaceId: string,
  token: string | null,
  input: { prompt: string; architecture: string; forceEnglish?: boolean },
) {
  await requireUnlockedVault(user, workspaceId, token);
  const cfg = getStudioGcpConfig();
  if (!cfg.helperUrl) throw new HttpError(503, "尚未配置 Cloud Run 提示词翻译服务");
  const t0 = Date.now();
  const llmRow = await one<{ filename: string }>(
    "SELECT filename FROM privacy_studio_models WHERE workspace_id = ? AND user_id = ? AND kind = 'llm' AND status = 'ready' ORDER BY created_at DESC LIMIT 1",
    workspaceId,
    user.id,
  );

  const resp = await cloudRunFetch(cfg.helperUrl, "/v1/translate-prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt: input.prompt,
      architecture: input.architecture,
      force_english: Boolean(input.forceEnglish),
      llm_model: llmRow?.filename || undefined,
    }),
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { detail?: string }).detail || text;
    } catch {}
    throw new HttpError(resp.status >= 400 && resp.status < 500 ? resp.status : 502, msg);
  }
  const sec = Math.max(0.5, (Date.now() - t0) / 1000);
  await recordUsage(workspaceId, user.id, "cpu_translate", sec, sec * CPU_HELPER_COST_PER_SEC_USD, {
    architecture: input.architecture,
  });
  return JSON.parse(text) as {
    ok: true;
    prompt: string;
    negativePrompt: string;
    model: string;
    elapsedMs: number;
  };
}

// =========================================================================
// Usage & Quota Ledger (for NekoDeck Quota & Cost Panel)
// =========================================================================

async function recordUsage(
  workspaceId: string,
  userId: string,
  kind: "gpu_generate" | "cpu_translate" | "cpu_pull",
  durationSec: number,
  estCostUsd: number,
  meta: Record<string, unknown> = {},
) {
  const now = Date.now();
  const { day, month } = shanghaiDates(now);
  await run(
    `INSERT INTO privacy_studio_usage(id, workspace_id, user_id, day, month, kind, duration_sec, est_cost_usd, meta_json, created_at)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(),
    workspaceId,
    userId,
    day,
    month,
    kind,
    durationSec,
    estCostUsd,
    JSON.stringify(meta),
    now,
  );
}

export async function getStudioQuotaSummary(
  user: Identity,
  workspaceId: string,
  token: string | null,
) {
  await requireUnlockedVault(user, workspaceId, token);
  const { day, month } = shanghaiDates();
  const studioCfg = await loadStudioConfig(user, workspaceId, token);
  const gcpCfg = getStudioGcpConfig();

  const todayRows = await all<{ kind: string; cnt: number; sec: number; usd: number }>(
    `SELECT kind, COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS sec, COALESCE(SUM(est_cost_usd), 0) AS usd
       FROM privacy_studio_usage
      WHERE workspace_id = ? AND user_id = ? AND day = ?
      GROUP BY kind`,
    workspaceId,
    user.id,
    day,
  );

  const monthRows = await all<{ kind: string; cnt: number; sec: number; usd: number }>(
    `SELECT kind, COUNT(*) AS cnt, COALESCE(SUM(duration_sec), 0) AS sec, COALESCE(SUM(est_cost_usd), 0) AS usd
       FROM privacy_studio_usage
      WHERE workspace_id = ? AND user_id = ? AND month = ?
      GROUP BY kind`,
    workspaceId,
    user.id,
    month,
  );

  const storageRow = await one<{ total_bytes: number; model_cnt: number }>(
    `SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes, COUNT(*) AS model_cnt
       FROM privacy_studio_models
      WHERE workspace_id = ? AND user_id = ? AND status = 'ready'`,
    workspaceId,
    user.id,
  );

  const queueRow = await one<{ queued: number; running: number; failed: number }>(
    `SELECT
        SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS queued,
        SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed
       FROM privacy_studio_jobs
      WHERE workspace_id = ? AND user_id = ?`,
    workspaceId,
    user.id,
  );

  const summarize = (rows: Array<{ kind: string; cnt: number; sec: number; usd: number }>) => {
    const out = { images: 0, gpuSec: 0, translates: 0, pulls: 0, computeUsd: 0 };
    for (const r of rows) {
      if (r.kind === "gpu_generate") {
        out.images += Number(r.cnt || 0);
        out.gpuSec += Number(r.sec || 0);
      } else if (r.kind === "cpu_translate") {
        out.translates += Number(r.cnt || 0);
      } else if (r.kind === "cpu_pull") {
        out.pulls += Number(r.cnt || 0);
      }
      out.computeUsd += Number(r.usd || 0);
    }
    out.gpuSec = Math.round(out.gpuSec * 10) / 10;
    out.computeUsd = Math.round(out.computeUsd * 10000) / 10000;
    return out;
  };

  const today = summarize(todayRows);
  const monthSum = summarize(monthRows);
  const gcsGb = Math.round((Number(storageRow?.total_bytes || 0) / 1024 ** 3) * 100) / 100;
  const gcsMonthlyUsd = Math.round(gcsGb * GCS_COST_PER_GB_MONTH_USD * 100) / 100;
  const monthTotalEstUsd = Math.round((monthSum.computeUsd + gcsMonthlyUsd) * 1000) / 1000;
  const st = runtimeState();
  const workerStatus = getEffectiveWorkerStatus();
  const warmLeftSec =
    workerStatus === "warm"
      ? Math.max(0, Math.round((WARM_WINDOW_MS - (Date.now() - st.lastActiveAt)) / 1000))
      : 0;

  return {
    configured: isStudioGcpConfigured(),
    bucket: gcpCfg.bucket,
    worker: {
      status: workerStatus,
      gpuName: st.gpuName || "NVIDIA L4 24GB",
      lastModel: st.lastModel,
      warmLeftSec,
      activeJobId: st.activeJobId,
      lastError: st.lastError,
    },
    queue: {
      queued: Number(queueRow?.queued || 0),
      running: Number(queueRow?.running || 0),
      failed: Number(queueRow?.failed || 0),
    },
    today: {
      day,
      ...today,
      estHkd: Math.round(today.computeUsd * USD_TO_HKD * 100) / 100,
    },
    month: {
      month,
      ...monthSum,
      gcsGb,
      gcsModelCount: Number(storageRow?.model_cnt || 0),
      gcsMonthlyUsd,
      totalEstUsd: monthTotalEstUsd,
      totalEstHkd: Math.round(monthTotalEstUsd * USD_TO_HKD * 100) / 100,
    },
    budget: {
      monthlyBudgetUsd: studioCfg.monthlyBudgetUsd,
      hardStopBudgetUsd: studioCfg.hardStopBudgetUsd,
      pctUsed:
        studioCfg.monthlyBudgetUsd > 0
          ? Math.min(100, Math.round((monthTotalEstUsd / studioCfg.monthlyBudgetUsd) * 1000) / 10)
          : 0,
      gcpCreditSnapshotUsd: studioCfg.gcpCreditSnapshotUsd,
      gcpWelcomeCreditUsd: studioCfg.gcpWelcomeCreditUsd,
      gcpCreditNote: studioCfg.gcpCreditNote,
      gcpCreditSyncedAt: studioCfg.gcpCreditSyncedAt,
    },
  };
}
