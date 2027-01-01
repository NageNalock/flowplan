import { timingSafeEqual } from "node:crypto";
import { all, databaseBytes, lockFor, one, run } from "./db";
import { HttpError } from "./auth";
import { retentionDays } from "./version-history";
import { instanceSettings } from "./instance-settings";
import { mapAsync } from "./each-async";

export async function defaultQuotaMb() {
  const stored = (await instanceSettings()).defaultQuotaMb;
  if (stored !== null) return stored;
  const value = Number(process.env.FLOWPLAN_WORKSPACE_QUOTA_MB || 0);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export async function workspaceBytes(workspaceId: string) {
  return (
    Number((await one<{ n: number | null }>("SELECT SUM(f.size) n FROM files f JOIN pages p ON p.id=f.page_id WHERE p.workspace_id=?", workspaceId))?.n || 0) +
    Number((await one<{ n: number | null }>("SELECT SUM(length(tf.data)) n FROM template_files tf JOIN templates t ON t.id=tf.template_id WHERE t.workspace_id=?", workspaceId))?.n || 0) +
    Number((await one<{ n: number | null }>("SELECT SUM(length(data)) n FROM workspace_fonts WHERE workspace_id=?", workspaceId))?.n || 0)
  );
}

export async function workspaceQuotaMb(workspaceId: string) {
  const own = (await one<{ quota_mb: number | null }>("SELECT quota_mb FROM workspaces WHERE id=?", workspaceId))?.quota_mb;
  return own ?? (await defaultQuotaMb());
}

export async function enforceQuota(workspaceId: string, addBytes: number) {
  const quota = await workspaceQuotaMb(workspaceId);
  if (!quota) return;
  await lockFor(`quota:${workspaceId}`);
  const used = await workspaceBytes(workspaceId);
  if (used + addBytes > quota * 1024 * 1024)
    throw new HttpError(413, `Speicherkontingent des Arbeitsbereichs erschöpft (${formatMb(used)} von ${quota} MB belegt).`);
}

export async function quotaCheckpoint(workspaceId: string) {
  if (await workspaceQuotaMb(workspaceId)) await lockFor(`quota:${workspaceId}`);
  const before = await workspaceBytes(workspaceId);
  return async () => {
    const quota = await workspaceQuotaMb(workspaceId);
    if (!quota) return;
    const after = await workspaceBytes(workspaceId);
    if (after > before && after > quota * 1024 * 1024)
      throw new HttpError(
        413,
        `Speicherkontingent des Arbeitsbereichs reicht nicht (${formatMb(before)} von ${quota} MB belegt, benötigt zusätzlich ${formatMb(after - before)}).`,
      );
  };
}

const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toLocaleString("de-DE", { maximumFractionDigits: 1 })} MB`;

export async function instanceMetrics(_options: { shared?: boolean } = {}) {
  const count = async (sql: string, ...args: (string | number)[]) => Number((await one<{ n: number }>(sql, ...args))?.n || 0);
  return {
    databaseBytes: await databaseBytes(),
    uploadBytes: (await count("SELECT COALESCE(SUM(size),0) n FROM files")) + (await count("SELECT COALESCE(SUM(length(data)),0) n FROM template_files")),
    files: await count("SELECT COUNT(*) n FROM files"),
    pages: await count("SELECT COUNT(*) n FROM pages WHERE deleted_at IS NULL"),
    journalDays: 0,
    trashedPages: await count("SELECT COUNT(*) n FROM pages WHERE deleted_at IS NOT NULL"),
    rows: await count("SELECT COUNT(*) n FROM rows"),
    snapshots: (await count("SELECT COUNT(*) n FROM snapshots")) + (await count("SELECT COUNT(*) n FROM row_snapshots")),
    pushPending: await count("SELECT COUNT(*) n FROM push_deliveries WHERE delivered_at IS NULL AND attempts<5"),
    pushFailed: await count("SELECT COUNT(*) n FROM push_deliveries WHERE delivered_at IS NULL AND attempts>=5"),
    searchBacklog: await count("SELECT COUNT(*) n FROM search_dirty"),
    reminders: await count("SELECT COUNT(*) n FROM date_reminders"),
    demosActive: 0,
    demosStarted: 0,
    retentionDays: await retentionDays(),
    defaultQuotaMb: await defaultQuotaMb(),
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
  };
}

export async function workspaceUsage() {
  return await mapAsync(await all<{ id: string; quota_mb: number | null }>("SELECT id,quota_mb FROM workspaces"), async (w) => ({
    id: w.id,
    bytes: await workspaceBytes(w.id),
    quotaMb: w.quota_mb,
    effectiveQuotaMb: w.quota_mb ?? (await defaultQuotaMb()),
  }));
}

export async function setWorkspaceQuota(workspaceId: string, quotaMb: number | null) {
  if (!(await run("UPDATE workspaces SET quota_mb=? WHERE id=?", quotaMb, workspaceId)).changes)
    throw new HttpError(404, "Arbeitsbereich nicht gefunden.");
}

export function metricsAuthorized(header: string | null) {
  const token = process.env.FLOWPLAN_METRICS_TOKEN || "";
  if (token.length < 16) return null;
  const given = Buffer.from(/^Bearer (.+)$/.exec(header || "")?.[1] || ""),
    expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
