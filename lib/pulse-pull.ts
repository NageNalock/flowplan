import { execFile } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import { all, one, run } from "./db";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import { safeFetch } from "./safe-fetch";
import { leaderDuty } from "./cluster/leader";
import { workersPaused } from "./instance-read-only";
import { ct } from "./content-locale";
import type { Identity } from "./types";
import {
  COLLECTOR_NAME_RE,
  getPulseOverview,
  ingestPulseReport,
  openPulseSourceSecrets,
  type StoredSourceConfig,
  type TrackRow,
} from "./pulse";
import type { PulseHttpExtractConfig, PulseMetric, PulseRefreshResult } from "./pulse-shared";

const uuid = z.uuid();
const POLL_TICK_MS = 60_000;
const MANUAL_COOLDOWN_MS = 20_000;
const COLLECTOR_TIMEOUT_MS = 25_000;
const COLLECTOR_MAX_BUFFER = 2 * 1024 * 1024;
const HTTP_TIMEOUT_MS = 15_000;

const runtime = globalThis as {
  flowplanPulsePullTimer?: ReturnType<typeof setInterval>;
  flowplanPulseInFlight?: Map<string, Promise<{ ok: boolean; error?: string }>>;
};

const inFlight = (runtime.flowplanPulseInFlight ??= new Map());

export function pulseCollectorsDir(): string {
  const base = resolve(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data");
  return join(base, "pulse-collectors");
}

export function listPulseCollectors(user: Identity): { collectors: string[]; dir: string } {
  if (!user.isAdmin) return { collectors: [], dir: "" };
  const dir = pulseCollectorsDir();
  if (!existsSync(dir)) return { collectors: [], dir };
  try {
    const entries = readdirSync(dir)
      .filter((name) => COLLECTOR_NAME_RE.test(name))
      .filter((name) => {
        try {
          return statSync(join(dir, name)).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.localeCompare(b));
    return { collectors: entries, dir };
  } catch {
    return { collectors: [], dir };
  }
}

function getByPath(root: unknown, dotPath: string): unknown {
  if (!dotPath) return undefined;
  const parts = dotPath.split(".").filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (typeof cur === "object") {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

function stringifyVal(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : Number(v.toFixed(4)).toString();
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

function toNumeric(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const cleaned = v.replace(/,/g, "").trim();
    if (/^-?\d+(\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function interpolateTemplate(tpl: string, data: unknown): string {
  return tpl.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, path: string) => stringifyVal(getByPath(data, path)));
}

function isNativePulsePayload(obj: unknown): obj is Record<string, unknown> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const rec = obj as Record<string, unknown>;
  return typeof rec.headline === "string" && (typeof rec.status === "string" || Array.isArray(rec.metrics) || rec.primaryMetric !== undefined);
}

function buildPayloadFromHttpJson(
  row: TrackRow,
  parsed: unknown,
  extract: PulseHttpExtractConfig | undefined,
): Record<string, unknown> {
  if ((extract?.nativePulse || (!extract?.primaryPath && !extract?.metrics?.length && !extract?.headlineTemplate)) && isNativePulsePayload(parsed)) {
    return {
      slug: row.slug,
      name: row.name,
      shortName: row.short_name || undefined,
      group: row.group_name || undefined,
      ...parsed,
    };
  }

  const metrics: PulseMetric[] = [];
  let primaryMetric: PulseMetric | null = null;

  if (extract?.primaryPath) {
    const raw = getByPath(parsed, extract.primaryPath);
    const num = toNumeric(raw);
    const formatted = `${extract.primaryPrefix || ""}${stringifyVal(raw)}${extract.primarySuffix || ""}`;
    primaryMetric = {
      key: "primary",
      label: extract.primaryLabel || "Value",
      value: formatted.slice(0, 60),
      ...(num !== null ? { numeric: num } : {}),
      sparkline: num !== null,
    };
  }

  for (const m of extract?.metrics || []) {
    const raw = getByPath(parsed, m.path);
    const num = toNumeric(raw);
    const formatted = `${m.prefix || ""}${stringifyVal(raw)}${m.suffix || ""}`;
    metrics.push({
      key: m.key || m.label,
      label: m.label,
      value: formatted.slice(0, 60),
      ...(num !== null ? { numeric: num } : {}),
      ...(m.sparkline ? { sparkline: true } : {}),
    });
  }

  if (!primaryMetric && metrics.length > 0) primaryMetric = metrics[0];
  if (primaryMetric && metrics.length === 0) metrics.push(primaryMetric);

  const headline = extract?.headlineTemplate
    ? interpolateTemplate(extract.headlineTemplate, parsed).slice(0, 240)
    : primaryMetric
      ? `${primaryMetric.label}: ${primaryMetric.value}`
      : ct("HTTP-Abruf erfolgreich", "HTTP fetch succeeded");

  const previewJson = JSON.stringify(parsed, null, 2);
  const clipped = previewJson.length > 16_000 ? `${previewJson.slice(0, 16_000)}\n…` : previewJson;

  return {
    slug: row.slug,
    name: row.name,
    shortName: row.short_name || undefined,
    group: row.group_name || undefined,
    status: "ok",
    headline,
    primaryMetric,
    metrics,
    reportMarkdown: `### JSON Snapshot\n\n\`\`\`json\n${clipped}\n\`\`\`\n`,
  };
}

function runCollectorProcess(
  scriptPath: string,
  stdinPayload: string,
  extraEnv: Record<string, string>,
): Promise<string> {
  const lower = scriptPath.toLowerCase();
  const cmd = lower.endsWith(".py")
    ? "python3"
    : lower.endsWith(".sh")
      ? "/bin/bash"
      : process.execPath;

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV || "production",
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || "/tmp",
    LANG: process.env.LANG || "C.UTF-8",
    PYTHONUNBUFFERED: "1",
    FLOWPLAN_DATA_DIR: resolve(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data"),
    ...extraEnv,
  };

  return new Promise((resolveOut, rejectOut) => {
    const child = execFile(
      cmd,
      [scriptPath],
      {
        cwd: pulseCollectorsDir(),
        env,
        timeout: COLLECTOR_TIMEOUT_MS,
        maxBuffer: COLLECTOR_MAX_BUFFER,
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message || "Collector failed").trim().slice(0, 400);
          rejectOut(new Error(detail));
          return;
        }
        resolveOut(stdout);
      },
    );
    if (child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(stdinPayload, "utf8");
    }
  });
}

async function runSinglePull(
  row: TrackRow,
  options: { allowPrivateHttp?: boolean } = {},
): Promise<{ ok: boolean; error?: string }> {
  const nowMs = Date.now();
  await run("UPDATE pulse_tracks SET last_pull_at=? WHERE id=?", nowMs, row.id);

  let cfg: StoredSourceConfig = {};
  try {
    cfg = JSON.parse(row.source_config_json || "{}") as StoredSourceConfig;
  } catch {
    cfg = {};
  }
  const secrets = openPulseSourceSecrets(row.id, row.source_secrets_sealed);

  try {
    let payloads: Record<string, unknown>[] = [];

    if (row.source_mode === "http_json") {
      if (!cfg.url) throw new Error("Missing pull URL.");
      const res = await safeFetch(cfg.url, {
        method: cfg.method || "GET",
        headers: {
          Accept: "application/json",
          "User-Agent": "Flowplan-Pulse/1.0",
          ...secrets,
        },
        ...(cfg.method === "POST" && cfg.body ? { body: cfg.body } : {}),
        timeout: HTTP_TIMEOUT_MS,
        maxBytes: 2_000_000,
        allowPrivate: !!options.allowPrivateHttp,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status}: ${res.body.slice(0, 200)}`);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(res.body);
      } catch {
        throw new Error("Response is not valid JSON.");
      }
      if (Array.isArray(parsed) && parsed.length > 0 && isNativePulsePayload(parsed[0])) {
        payloads = parsed as Record<string, unknown>[];
      } else {
        payloads = [buildPayloadFromHttpJson(row, parsed, cfg.extract)];
      }
    } else if (row.source_mode === "collector") {
      const name = (cfg.collector || "").trim();
      if (!COLLECTOR_NAME_RE.test(name)) throw new Error("Invalid collector script name.");
      const dir = pulseCollectorsDir();
      const scriptPath = resolve(dir, name);
      const rel = relative(dir, scriptPath);
      if (rel.startsWith("..") || rel.includes("/") || rel.includes("\\") || !existsSync(scriptPath)) {
        throw new Error(`Collector not found: ${name}`);
      }

      const previousSnapshot = {
        status: row.status,
        headline: row.headline,
        lastRunAt: Number(row.last_run_at || 0),
        primaryMetric: (() => {
          try {
            return JSON.parse(row.primary_metric_json || "null");
          } catch {
            return null;
          }
        })(),
        metrics: (() => {
          try {
            return JSON.parse(row.metrics_json || "[]");
          } catch {
            return [];
          }
        })(),
      };
      const stdinPayload = JSON.stringify({
        slug: row.slug,
        workspaceId: row.workspace_id,
        params: cfg.params || {},
        previous: previousSnapshot,
      });
      const stdout = await runCollectorProcess(scriptPath, stdinPayload, {
        PULSE_TRACK_SLUG: row.slug,
        PULSE_PARAMS_JSON: JSON.stringify(cfg.params || {}),
        ...secrets,
      });

      let parsed: unknown;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        throw new Error(`Collector output is not valid JSON: ${stdout.trim().slice(0, 160)}`);
      }
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of list) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = { ...(item as Record<string, unknown>) };
        if (!rec.slug) rec.slug = row.slug;
        payloads.push(rec);
      }
      if (payloads.length === 0) throw new Error("Collector returned empty payload.");
    } else {
      return { ok: true };
    }

    for (const pl of payloads) {
      await ingestPulseReport({ kind: "internal", workspaceId: row.workspace_id }, pl);
    }
    await run("UPDATE pulse_tracks SET last_pull_at=?, last_pull_error='' WHERE id=?", Date.now(), row.id);
    return { ok: true };
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").trim().slice(0, 500);
    await run("UPDATE pulse_tracks SET last_pull_at=?, last_pull_error=? WHERE id=?", Date.now(), msg, row.id);
    return { ok: false, error: msg };
  }
}

export function executePulseTrackPull(
  row: TrackRow,
  options: { allowPrivateHttp?: boolean } = {},
): Promise<{ ok: boolean; error?: string }> {
  const running = inFlight.get(row.id);
  if (running) return running;
  const p = runSinglePull(row, options).finally(() => {
    inFlight.delete(row.id);
  });
  inFlight.set(row.id, p);
  return p;
}

async function runWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await fn(items[idx]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return out;
}

export async function refreshPulseTracks(
  user: Identity,
  rawInput: unknown,
  options: { allowPrivateHttp?: boolean } = {},
): Promise<PulseRefreshResult> {
  const input = z
    .object({
      workspaceId: uuid,
      trackId: uuid.optional(),
      force: z.boolean().optional(),
    })
    .parse(rawInput);

  await requireMember(user, input.workspaceId, "editor");

  const rows = input.trackId
    ? await all<TrackRow>(
        "SELECT * FROM pulse_tracks WHERE id=? AND workspace_id=? AND archived=0",
        input.trackId,
        input.workspaceId,
      )
    : await all<TrackRow>(
        "SELECT * FROM pulse_tracks WHERE workspace_id=? AND archived=0 AND muted=0 AND source_mode IN ('http_json','collector')",
        input.workspaceId,
      );

  if (input.trackId && rows.length === 0) {
    throw new HttpError(404, ct("Eintrag nicht gefunden.", "Pulse track not found."));
  }

  const nowMs = Date.now();
  const pullable = rows.filter((r) => r.source_mode === "http_json" || r.source_mode === "collector");

  const results = await runWithConcurrency(pullable, 4, async (r) => {
    const withinCooldown = !input.force && !r.last_pull_error && r.last_pull_at > 0 && nowMs - Number(r.last_pull_at) < MANUAL_COOLDOWN_MS;
    if (withinCooldown) {
      return { trackId: r.id, slug: r.slug, ok: true, skipped: true };
    }
    const res = await executePulseTrackPull(r, options);
    return { trackId: r.id, slug: r.slug, ok: res.ok, ...(res.error ? { error: res.error } : {}) };
  });

  const refreshed = results.filter((r) => r.ok && !r.skipped).length;
  const skipped = results.filter((r) => r.skipped).length;
  const failed = results.filter((r) => !r.ok).length;
  const overview = await getPulseOverview(user, { workspaceId: input.workspaceId });

  return { refreshed, skipped, failed, results, overview };
}

export async function pollDuePulseTracks(): Promise<number> {
  const nowMs = Date.now();
  const rows = await all<TrackRow>(
    `SELECT * FROM pulse_tracks
     WHERE archived=0 AND muted=0
       AND source_mode IN ('http_json','collector')
       AND pull_interval_sec IS NOT NULL
       AND pull_interval_sec >= 60`,
  );
  const due = rows.filter((r) => {
    const intervalMs = Number(r.pull_interval_sec) * 1000;
    const last = Number(r.last_pull_at || 0);
    return last === 0 || nowMs - last >= intervalMs;
  });
  if (due.length === 0) return 0;
  await runWithConcurrency(due, 3, (r) => executePulseTrackPull(r));
  return due.length;
}

export function startPulseWorker() {
  if (runtime.flowplanPulsePullTimer) return;
  const tick = () =>
    void leaderDuty("pulse-pull", async () => {
      if (await workersPaused()) return;
      await pollDuePulseTracks();
    }).catch((err) => console.error("Pulse pull worker failed:", err instanceof Error ? err.message : err));
  runtime.flowplanPulsePullTimer = setInterval(tick, POLL_TICK_MS);
  runtime.flowplanPulsePullTimer.unref?.();
  setTimeout(tick, 20_000).unref?.();
}
