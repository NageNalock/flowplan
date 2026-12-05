import { copyFileSync, existsSync, linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { all, audit, id, nowText, one, onTransactionRollback, run, transaction } from "./db";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import { enforceQuota } from "./instance-ops";
import { enforceUserStorage } from "./user-limits";
import { publishUpload, unpublishUpload, uploadPath, uploadsDir } from "./storage";
import { ct } from "./content-locale";
import { command } from "./api";
import { markdownToHtml } from "./markdown-import";
import { cleanHtml, htmlState } from "./document-server";
import { indexPageTasks } from "./doc-tasks";
import {
  AGENT_EFFORTS,
  AGENT_KINDS,
  AGENT_NODE_ONLINE_TTL_MS,
  AGENT_SCENES,
  isImageMimeOrName,
  type AgentAttachment,
  type AgentEffort,
  type AgentKind,
  type AgentNodeCapabilities,
  type AgentNodeStatus,
  type AgentNodeSummary,
  type AgentOverviewPayload,
  type AgentScene,
  type AgentTaskDetailPayload,
  type AgentTaskStatus,
  type AgentTaskSummary,
  type AgentTurn,
  type AgentTurnSummaryMeta,
} from "./agents-shared";
import type { Identity } from "./types";

const uuid = z.uuid();
const agentKindSchema = z.enum(AGENT_KINDS);
const agentSceneSchema = z.enum(AGENT_SCENES);
const agentEffortSchema = z.enum(AGENT_EFFORTS);
const nodeStatusSchema = z.enum(["idle", "busy", "error", "paused"]);

const MAX_PROMPT_CHARS = 120_000;
const MAX_PROGRESS_CHARS = 32_000;
const MAX_RESPONSE_CHARS = 300_000;
const MAX_ERROR_CHARS = 8_000;
const MAX_TITLE_CHARS = 200;
const MAX_UPLOAD_MB = 50;

export function agentMaxUploadMb(): number {
  const env = Number(process.env.FLOWPLAN_AGENT_MAX_MB || "");
  if (Number.isFinite(env) && env >= 5 && env <= 500) return Math.floor(env);
  return MAX_UPLOAD_MB;
}

function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
}

function cleanMultiline(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, max);
}

function parseJsonObject<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function clampTimeout(raw: unknown, fallback = 1200): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(60, Math.min(7200, Math.round(n)));
}

function deriveTitle(title: string | undefined, prompt: string): string {
  const explicit = cleanText(title, MAX_TITLE_CHARS);
  if (explicit) return explicit;
  const firstLine = prompt
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find(Boolean);
  if (firstLine) return firstLine.slice(0, 96);
  return ct("Agent-Aufgabe", "Agent Task");
}

type NodeRow = {
  id: string;
  workspace_id: string;
  owner_id: string;
  name: string;
  platform: string;
  app_version: string;
  status: string;
  active_task_id: string | null;
  active_task_title: string | null;
  capabilities_json: string;
  last_heartbeat_at: number;
  created_at: string;
  updated_at: string;
};

type TaskRow = {
  id: string;
  workspace_id: string;
  owner_id: string;
  node_id: string | null;
  title: string;
  agent_kind: string;
  scene: string;
  model: string;
  effort: string;
  workdir: string;
  timeout_sec: number;
  status: string;
  session_id: string;
  saved_page_id: string | null;
  error: string;
  created_at: string;
  updated_at: string;
  started_at: number | null;
  finished_at: number | null;
  node_name?: string | null;
  turn_count?: number;
  output_image_count?: number;
  last_prompt?: string | null;
};

type TurnRow = {
  id: string;
  task_id: string;
  seq: number;
  prompt: string;
  agent_kind: string;
  model: string;
  effort: string;
  status: string;
  progress_text: string;
  response_markdown: string;
  summary_json: string;
  error: string;
  claimed_by_node: string | null;
  claimed_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: string;
  updated_at: string;
};

type AttachmentRow = {
  id: string;
  task_id: string | null;
  turn_id: string | null;
  workspace_id: string;
  owner_id: string;
  direction: "input" | "output";
  file_id: string;
  name: string;
  mime: string;
  size: number;
  created_at: string;
};

function toIsoUtc(ts: string | null | undefined): string {
  if (!ts) return "";
  const s = String(ts).trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) return `${s.replace(" ", "T")}Z`;
  return s;
}

function toNode(row: NodeRow, now = Date.now()): AgentNodeSummary {
  const last = Number(row.last_heartbeat_at || 0);
  const online = last > 0 && now - last <= AGENT_NODE_ONLINE_TTL_MS;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    platform: row.platform || "",
    appVersion: row.app_version || "",
    status: (nodeStatusSchema.safeParse(row.status).success ? row.status : "idle") as AgentNodeStatus,
    online,
    activeTaskId: row.active_task_id || null,
    activeTaskTitle: row.active_task_title || null,
    capabilities: parseJsonObject<AgentNodeCapabilities>(row.capabilities_json, {}),
    lastHeartbeatAt: last,
    createdAt: toIsoUtc(row.created_at),
    updatedAt: toIsoUtc(row.updated_at),
  };
}

function toAttachment(row: AttachmentRow): AgentAttachment {
  const mime = row.mime || "application/octet-stream";
  return {
    id: row.id,
    taskId: row.task_id,
    turnId: row.turn_id,
    fileId: row.file_id,
    direction: row.direction === "output" ? "output" : "input",
    name: row.name,
    mime,
    size: Number(row.size || 0),
    url: `/api/files/${row.file_id}`,
    downloadUrl: `/api/files/${row.file_id}?download=1`,
    isImage: isImageMimeOrName(mime, row.name),
    createdAt: toIsoUtc(row.created_at),
  };
}

function toTaskSummary(row: TaskRow): AgentTaskSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    nodeId: row.node_id || null,
    nodeName: row.node_name ?? null,
    title: row.title,
    agentKind: (agentKindSchema.safeParse(row.agent_kind).success ? row.agent_kind : "codex") as AgentKind,
    scene: (agentSceneSchema.safeParse(row.scene).success ? row.scene : "research") as AgentScene,
    model: row.model || "",
    effort: (agentEffortSchema.safeParse(row.effort).success ? row.effort : "") as AgentEffort,
    workdir: row.workdir || "",
    timeoutSec: Number(row.timeout_sec || 1200),
    status: row.status as AgentTaskStatus,
    sessionId: row.session_id || "",
    savedPageId: row.saved_page_id || null,
    error: row.error || "",
    turnCount: Number(row.turn_count || 0),
    outputImageCount: Number(row.output_image_count || 0),
    lastPromptPreview: (row.last_prompt || "").replace(/\s+/g, " ").trim().slice(0, 140),
    createdAt: toIsoUtc(row.created_at),
    updatedAt: toIsoUtc(row.updated_at),
    startedAt: row.started_at ? Number(row.started_at) : null,
    finishedAt: row.finished_at ? Number(row.finished_at) : null,
  };
}

function toTurn(row: TurnRow, attachments: AgentAttachment[]): AgentTurn {
  return {
    id: row.id,
    taskId: row.task_id,
    seq: Number(row.seq || 1),
    prompt: row.prompt,
    agentKind: (row.agent_kind && agentKindSchema.safeParse(row.agent_kind).success ? row.agent_kind : "") as AgentKind | "",
    model: row.model || "",
    effort: (agentEffortSchema.safeParse(row.effort).success ? row.effort : "") as AgentEffort,
    status: row.status as AgentTaskStatus,
    progressText: row.progress_text || "",
    responseMarkdown: row.response_markdown || "",
    summary: parseJsonObject<AgentTurnSummaryMeta>(row.summary_json, {}),
    error: row.error || "",
    claimedByNode: row.claimed_by_node || null,
    claimedAt: row.claimed_at ? Number(row.claimed_at) : null,
    startedAt: row.started_at ? Number(row.started_at) : null,
    finishedAt: row.finished_at ? Number(row.finished_at) : null,
    createdAt: toIsoUtc(row.created_at),
    updatedAt: toIsoUtc(row.updated_at),
    attachments,
  };
}

async function requireOwnedTask(user: Identity, workspaceId: string, taskId: string): Promise<TaskRow> {
  const wid = uuid.parse(workspaceId);
  const tid = uuid.parse(taskId);
  await requireMember(user, wid, "editor");
  const task = await one<TaskRow>(
    `SELECT t.*, n.name AS node_name
     FROM agent_tasks t
     LEFT JOIN agent_nodes n ON n.id = t.node_id
     WHERE t.id=? AND t.workspace_id=? AND t.owner_id=?`,
    tid,
    wid,
    user.id,
  );
  if (!task) throw new HttpError(404, ct("Aufgabe nicht gefunden.", "Agent task not found."));
  return task;
}

export async function getAgentsOverview(
  user: Identity,
  input: { workspaceId: string; status?: string; limit?: number },
): Promise<AgentOverviewPayload> {
  const workspaceId = uuid.parse(input.workspaceId);
  await requireMember(user, workspaceId, "editor");
  const now = Date.now();
  const limit = Math.max(1, Math.min(200, Number(input.limit) || 100));

  const nodeRows = await all<NodeRow>(
    `SELECT * FROM agent_nodes
     WHERE workspace_id=? AND owner_id=?
     ORDER BY last_heartbeat_at DESC, name ASC`,
    workspaceId,
    user.id,
  );

  const statusFilter = input.status && ["queued", "running", "completed", "failed", "cancelling", "cancelled"].includes(input.status)
    ? input.status
    : null;

  const taskRows = statusFilter
    ? await all<TaskRow>(
        `SELECT t.*, n.name AS node_name,
                (SELECT COUNT(*) FROM agent_turns u WHERE u.task_id=t.id) AS turn_count,
                (SELECT COUNT(*) FROM agent_attachments a WHERE a.task_id=t.id AND a.direction='output' AND a.mime LIKE 'image/%') AS output_image_count,
                (SELECT u.prompt FROM agent_turns u WHERE u.task_id=t.id ORDER BY u.seq DESC LIMIT 1) AS last_prompt
         FROM agent_tasks t
         LEFT JOIN agent_nodes n ON n.id = t.node_id
         WHERE t.workspace_id=? AND t.owner_id=? AND t.status=?
         ORDER BY t.updated_at DESC, t.created_at DESC
         LIMIT ?`,
        workspaceId,
        user.id,
        statusFilter,
        limit,
      )
    : await all<TaskRow>(
        `SELECT t.*, n.name AS node_name,
                (SELECT COUNT(*) FROM agent_turns u WHERE u.task_id=t.id) AS turn_count,
                (SELECT COUNT(*) FROM agent_attachments a WHERE a.task_id=t.id AND a.direction='output' AND a.mime LIKE 'image/%') AS output_image_count,
                (SELECT u.prompt FROM agent_turns u WHERE u.task_id=t.id ORDER BY u.seq DESC LIMIT 1) AS last_prompt
         FROM agent_tasks t
         LEFT JOIN agent_nodes n ON n.id = t.node_id
         WHERE t.workspace_id=? AND t.owner_id=?
         ORDER BY CASE WHEN t.status IN ('running','cancelling','queued') THEN 0 ELSE 1 END, t.updated_at DESC, t.created_at DESC
         LIMIT ?`,
        workspaceId,
        user.id,
        limit,
      );

  return {
    nodes: nodeRows.map((row) => toNode(row, now)),
    tasks: taskRows.map(toTaskSummary),
    serverTime: now,
  };
}

export async function getAgentTaskDetail(
  user: Identity,
  input: { workspaceId: string; taskId: string },
): Promise<AgentTaskDetailPayload> {
  const task = await requireOwnedTask(user, input.workspaceId, input.taskId);
  const turnRows = await all<TurnRow>(
    "SELECT * FROM agent_turns WHERE task_id=? ORDER BY seq ASC",
    task.id,
  );
  const attachmentRows = await all<AttachmentRow>(
    "SELECT * FROM agent_attachments WHERE task_id=? AND owner_id=? ORDER BY created_at ASC",
    task.id,
    user.id,
  );
  const byTurn = new Map<string, AgentAttachment[]>();
  for (const row of attachmentRows) {
    if (!row.turn_id) continue;
    const list = byTurn.get(row.turn_id) || [];
    list.push(toAttachment(row));
    byTurn.set(row.turn_id, list);
  }
  const turns = turnRows.map((row) => toTurn(row, byTurn.get(row.id) || []));
  const outputImageCount = attachmentRows.filter(
    (a) => a.direction === "output" && isImageMimeOrName(a.mime, a.name),
  ).length;
  const lastPrompt = turns.length ? turns[turns.length - 1].prompt : "";
  return {
    task: toTaskSummary({
      ...task,
      turn_count: turns.length,
      output_image_count: outputImageCount,
      last_prompt: lastPrompt,
    }),
    turns,
  };
}

async function bindAttachmentsToTurn(
  userId: string,
  workspaceId: string,
  taskId: string,
  turnId: string,
  direction: "input" | "output",
  fileIds: string[] | undefined,
): Promise<void> {
  if (!Array.isArray(fileIds) || !fileIds.length) return;
  const unique = [...new Set(fileIds.filter((f) => typeof f === "string" && uuid.safeParse(f).success))].slice(0, 32);
  for (const fileId of unique) {
    await run(
      `UPDATE agent_attachments
       SET task_id=?, turn_id=?, direction=?
       WHERE file_id=? AND workspace_id=? AND owner_id=? AND (task_id IS NULL OR task_id=?)`,
      taskId,
      turnId,
      direction,
      fileId,
      workspaceId,
      userId,
      taskId,
    );
  }
}

export async function createAgentTask(
  user: Identity,
  raw: {
    workspaceId: string;
    nodeId?: string | null;
    title?: string;
    prompt: string;
    agentKind?: AgentKind;
    scene?: AgentScene;
    model?: string;
    effort?: AgentEffort;
    workdir?: string;
    timeoutSec?: number;
    inputFileIds?: string[];
  },
): Promise<AgentTaskDetailPayload> {
  const workspaceId = uuid.parse(raw.workspaceId);
  await requireMember(user, workspaceId, "editor");

  const prompt = cleanMultiline(raw.prompt, MAX_PROMPT_CHARS).trim();
  if (!prompt) throw new HttpError(400, ct("Prompt fehlt.", "Prompt is required."));

  const agentKind = agentKindSchema.parse(raw.agentKind || "codex");
  const scene = agentSceneSchema.parse(raw.scene || "research");
  const model = cleanText(raw.model, 120);
  const effort = agentEffortSchema.parse(raw.effort || "");
  const workdir = cleanText(raw.workdir, 500);
  const timeoutSec = clampTimeout(raw.timeoutSec, 1200);
  const title = deriveTitle(raw.title, prompt);

  let nodeId: string | null = raw.nodeId ? cleanText(raw.nodeId, 120) : null;
  if (nodeId) {
    const ownedNode = await one<{ id: string }>(
      "SELECT id FROM agent_nodes WHERE id=? AND workspace_id=? AND owner_id=?",
      nodeId,
      workspaceId,
      user.id,
    );
    if (!ownedNode) nodeId = null;
  }

  const taskId = id();
  const turnId = id();
  const now = nowText();

  await transaction(async () => {
    await run(
      `INSERT INTO agent_tasks(
        id, workspace_id, owner_id, node_id, title, agent_kind, scene, model, effort, workdir,
        timeout_sec, status, session_id, saved_page_id, error, created_at, updated_at, started_at, finished_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,'queued','',NULL,'',?,?,NULL,NULL)`,
      taskId,
      workspaceId,
      user.id,
      nodeId,
      title,
      agentKind,
      scene,
      model,
      effort,
      workdir,
      timeoutSec,
      now,
      now,
    );
    await run(
      `INSERT INTO agent_turns(
        id, task_id, seq, prompt, agent_kind, model, effort, status,
        progress_text, response_markdown, summary_json, error,
        claimed_by_node, claimed_at, started_at, finished_at, created_at, updated_at
      ) VALUES(?,?,1,?,?,?,?,'queued','','','{}','',NULL,NULL,NULL,NULL,?,?)`,
      turnId,
      taskId,
      prompt,
      agentKind,
      model,
      effort,
      now,
      now,
    );
    await bindAttachmentsToTurn(user.id, workspaceId, taskId, turnId, "input", raw.inputFileIds);
    await audit(user.id, "agent.task.create", taskId, JSON.stringify({ agentKind, scene, nodeId }));
  });

  return await getAgentTaskDetail(user, { workspaceId, taskId });
}

export async function appendAgentTurn(
  user: Identity,
  raw: {
    workspaceId: string;
    taskId: string;
    prompt: string;
    agentKind?: AgentKind;
    model?: string;
    effort?: AgentEffort;
    inputFileIds?: string[];
  },
): Promise<AgentTaskDetailPayload> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  if (task.status === "queued" || task.status === "running" || task.status === "cancelling") {
    throw new HttpError(409, ct("Aufgabe läuft bereits.", "Task is already queued or running."));
  }
  const prompt = cleanMultiline(raw.prompt, MAX_PROMPT_CHARS).trim();
  if (!prompt) throw new HttpError(400, ct("Nachricht fehlt.", "Follow-up prompt is required."));

  const nextAgent = raw.agentKind ? agentKindSchema.parse(raw.agentKind) : (task.agent_kind as AgentKind);
  const nextModel = raw.model !== undefined ? cleanText(raw.model, 120) : task.model;
  const nextEffort = raw.effort !== undefined ? agentEffortSchema.parse(raw.effort) : (task.effort as AgentEffort);
  // If switching agent kind mid-thread, drop the previous vendor-specific session ID.
  const keepSession = nextAgent === task.agent_kind ? task.session_id : "";

  const turnId = id();
  const now = nowText();

  await transaction(async () => {
    const last = await one<{ max_seq: number | null }>(
      "SELECT MAX(seq) AS max_seq FROM agent_turns WHERE task_id=?",
      task.id,
    );
    const seq = Number(last?.max_seq || 0) + 1;
    await run(
      `INSERT INTO agent_turns(
        id, task_id, seq, prompt, agent_kind, model, effort, status,
        progress_text, response_markdown, summary_json, error,
        claimed_by_node, claimed_at, started_at, finished_at, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,'queued','','','{}','',NULL,NULL,NULL,NULL,?,?)`,
      turnId,
      task.id,
      seq,
      prompt,
      nextAgent,
      nextModel,
      nextEffort,
      now,
      now,
    );
    await run(
      `UPDATE agent_tasks
       SET agent_kind=?, model=?, effort=?, session_id=?, status='queued', error='', finished_at=NULL, updated_at=?
       WHERE id=?`,
      nextAgent,
      nextModel,
      nextEffort,
      keepSession,
      now,
      task.id,
    );
    await bindAttachmentsToTurn(user.id, task.workspace_id, task.id, turnId, "input", raw.inputFileIds);
  });

  return await getAgentTaskDetail(user, { workspaceId: task.workspace_id, taskId: task.id });
}

export async function cancelAgentTask(
  user: Identity,
  raw: { workspaceId: string; taskId: string; force?: boolean },
): Promise<AgentTaskDetailPayload> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  const now = nowText();
  const nowMs = Date.now();

  await transaction(async () => {
    if (task.status === "queued" || (task.status === "cancelling" && raw.force)) {
      await run(
        "UPDATE agent_turns SET status='cancelled', finished_at=?, updated_at=? WHERE task_id=? AND status IN ('queued','running','cancelling')",
        nowMs,
        now,
        task.id,
      );
      await run(
        "UPDATE agent_tasks SET status='cancelled', finished_at=?, updated_at=? WHERE id=?",
        nowMs,
        now,
        task.id,
      );
    } else if (task.status === "running") {
      await run(
        "UPDATE agent_turns SET status='cancelling', updated_at=? WHERE task_id=? AND status='running'",
        now,
        task.id,
      );
      await run(
        "UPDATE agent_tasks SET status='cancelling', updated_at=? WHERE id=?",
        now,
        task.id,
      );
    }
  });

  return await getAgentTaskDetail(user, { workspaceId: task.workspace_id, taskId: task.id });
}

export async function retryAgentTask(
  user: Identity,
  raw: { workspaceId: string; taskId: string },
): Promise<AgentTaskDetailPayload> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  if (task.status === "queued" || task.status === "running" || task.status === "cancelling") {
    throw new HttpError(409, ct("Aufgabe läuft bereits.", "Task is already active."));
  }
  const latest = await one<TurnRow>(
    "SELECT * FROM agent_turns WHERE task_id=? ORDER BY seq DESC LIMIT 1",
    task.id,
  );
  if (!latest) throw new HttpError(400, ct("Kein Schritt zum Wiederholen.", "No turn to retry."));
  const now = nowText();

  await transaction(async () => {
    await run(
      `UPDATE agent_turns
       SET status='queued', progress_text='', response_markdown='', summary_json='{}', error='',
           claimed_by_node=NULL, claimed_at=NULL, started_at=NULL, finished_at=NULL, updated_at=?
       WHERE id=?`,
      now,
      latest.id,
    );
    await run(
      `UPDATE agent_tasks
       SET status='queued', error='', finished_at=NULL, updated_at=?
       WHERE id=?`,
      now,
      task.id,
    );
  });

  return await getAgentTaskDetail(user, { workspaceId: task.workspace_id, taskId: task.id });
}

export async function deleteAgentTask(
  user: Identity,
  raw: { workspaceId: string; taskId: string },
): Promise<{ deleted: true }> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  const files = await all<{ file_id: string }>(
    "SELECT file_id FROM agent_attachments WHERE task_id=? AND owner_id=?",
    task.id,
    user.id,
  );
  await transaction(async () => {
    await run("DELETE FROM agent_tasks WHERE id=? AND owner_id=?", task.id, user.id);
    for (const f of files) {
      await run("DELETE FROM files WHERE id=? AND page_id IS NULL", f.file_id);
    }
  });
  for (const f of files) {
    rmSync(uploadPath(f.file_id), { force: true });
    await unpublishUpload(f.file_id).catch(() => {});
  }
  return { deleted: true };
}

export async function deleteAgentNode(
  user: Identity,
  raw: { workspaceId: string; nodeId: string },
): Promise<{ deleted: true }> {
  const workspaceId = uuid.parse(raw.workspaceId);
  await requireMember(user, workspaceId, "editor");
  const nodeId = cleanText(raw.nodeId, 120);
  if (!nodeId) throw new HttpError(400, "Node ID is required.");
  await run(
    "DELETE FROM agent_nodes WHERE id=? AND workspace_id=? AND owner_id=?",
    nodeId,
    workspaceId,
    user.id,
  );
  return { deleted: true };
}

export async function storeAgentUpload(
  user: Identity,
  input: {
    workspaceId: string;
    taskId?: string | null;
    turnId?: string | null;
    direction?: "input" | "output";
    file: { name: string; mime: string } & ({ path: string; size: number } | { content: Buffer });
  },
): Promise<AgentAttachment> {
  const workspaceId = uuid.parse(input.workspaceId);
  await requireMember(user, workspaceId, "editor");

  let taskId: string | null = null;
  let turnId: string | null = null;
  if (input.taskId) {
    const task = await requireOwnedTask(user, workspaceId, input.taskId);
    taskId = task.id;
    if (input.turnId) {
      const turn = await one<{ id: string }>(
        "SELECT id FROM agent_turns WHERE id=? AND task_id=?",
        uuid.parse(input.turnId),
        task.id,
      );
      if (!turn) throw new HttpError(404, ct("Schritt nicht gefunden.", "Turn not found."));
      turnId = turn.id;
    }
  }

  const size = "content" in input.file ? input.file.content.length : input.file.size;
  const maxBytes = agentMaxUploadMb() * 1024 * 1024;
  if (size > maxBytes) {
    throw new HttpError(
      413,
      ct(`Datei überschreitet das Limit von ${agentMaxUploadMb()} MB.`, `File exceeds the ${agentMaxUploadMb()} MB limit.`),
    );
  }

  const fileId = id();
  const attachmentId = id();
  const name = cleanText(input.file.name, 180) || "attachment";
  const mime = cleanText(input.file.mime, 120) || "application/octet-stream";
  const direction: "input" | "output" = input.direction === "output" ? "output" : "input";
  const targetDiskPath = uploadPath(fileId);

  mkdirSync(uploadsDir(), { recursive: true });
  if ("content" in input.file) {
    writeFileSync(targetDiskPath, input.file.content, { flag: "wx" });
  } else {
    linkSync(input.file.path, targetDiskPath);
    rmSync(input.file.path, { force: true });
  }

  async function discard() {
    rmSync(targetDiskPath, { force: true });
    await unpublishUpload(fileId).catch(() => {});
  }

  const now = nowText();
  try {
    await publishUpload(fileId);
    await transaction(async () => {
      await enforceQuota(workspaceId, size);
      await enforceUserStorage(user, size);
      await run(
        "INSERT INTO files(id,page_id,name,mime,size,created_by,created_at) VALUES(?,NULL,?,?,?,?,?)",
        fileId,
        name,
        mime,
        size,
        user.id,
        now,
      );
      await run(
        `INSERT INTO agent_attachments(
          id, task_id, turn_id, workspace_id, owner_id, direction, file_id, name, mime, size, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        attachmentId,
        taskId,
        turnId,
        workspaceId,
        user.id,
        direction,
        fileId,
        name,
        mime,
        size,
        now,
      );
      onTransactionRollback(() => {
        void discard();
      });
    });
  } catch (err) {
    await discard();
    throw err;
  }

  return toAttachment({
    id: attachmentId,
    task_id: taskId,
    turn_id: turnId,
    workspace_id: workspaceId,
    owner_id: user.id,
    direction,
    file_id: fileId,
    name,
    mime,
    size,
    created_at: now,
  });
}

export async function saveAgentTaskAsNote(
  user: Identity,
  raw: { workspaceId: string; taskId: string; spaceId?: string; title?: string },
): Promise<{ pageId: string; title: string }> {
  const detail = await getAgentTaskDetail(user, { workspaceId: raw.workspaceId, taskId: raw.taskId });
  const workspaceId = detail.task.workspaceId;

  let spaceId: string | null = raw.spaceId ? uuid.parse(raw.spaceId) : null;
  if (!spaceId) {
    const personal = await one<{ id: string }>(
      `SELECT id FROM spaces
       WHERE workspace_id=? AND owner_id=? AND visibility='private' AND deleted_at IS NULL
       ORDER BY seq ASC LIMIT 1`,
      workspaceId,
      user.id,
    );
    if (personal) {
      spaceId = personal.id;
    } else {
      const anySpace = await one<{ id: string }>(
        `SELECT id FROM spaces
         WHERE workspace_id=? AND deleted_at IS NULL AND (visibility='team' OR owner_id=?)
         ORDER BY seq ASC LIMIT 1`,
        workspaceId,
        user.id,
      );
      spaceId = anySpace?.id || null;
    }
  }
  if (!spaceId) throw new HttpError(400, ct("Kein Bereich verfügbar.", "No space available."));

  const title = cleanText(raw.title, MAX_TITLE_CHARS) || detail.task.title;
  const created = (await command(user, {
    action: "page.create",
    workspaceId,
    spaceId,
    title,
    kind: "document",
  })) as { id: string };

  // Clone attachments onto the new page so the saved note stays self-contained even if the task is deleted later.
  const fileIdMap = new Map<string, string>();
  const now = nowText();
  for (const turn of detail.turns) {
    for (const att of turn.attachments) {
      if (fileIdMap.has(att.fileId)) continue;
      const srcPath = uploadPath(att.fileId);
      if (!existsSync(srcPath)) continue;
      const newFileId = id();
      const dstPath = uploadPath(newFileId);
      try {
        copyFileSync(srcPath, dstPath);
        await publishUpload(newFileId);
        await run(
          "INSERT INTO files(id,page_id,name,mime,size,created_by,created_at) VALUES(?,?,?,?,?,?,?)",
          newFileId,
          created.id,
          att.name,
          att.mime,
          att.size,
          user.id,
          now,
        );
        fileIdMap.set(att.fileId, newFileId);
      } catch {
        rmSync(dstPath, { force: true });
      }
    }
  }

  const rewriteUrls = (md: string) =>
    md.replace(/\/api\/files\/([0-9a-f-]{36})/gi, (full, fid: string) => {
      const mapped = fileIdMap.get(fid);
      return mapped ? `/api/files/${mapped}` : full;
    });

  const sections: string[] = [];
  sections.push(
    `> **Agent**: \`${detail.task.agentKind}\` · **Scene**: \`${detail.task.scene}\`${detail.task.model ? ` · **Model**: \`${detail.task.model}\`` : ""}${detail.task.effort ? ` · **Effort**: \`${detail.task.effort}\`` : ""}${detail.task.workdir ? ` · **Workdir**: \`${detail.task.workdir}\`` : ""}`,
  );

  for (const turn of detail.turns) {
    sections.push(`## #${turn.seq}`);
    sections.push(`### Prompt\n\n${rewriteUrls(turn.prompt)}`);
    const inputImgs = turn.attachments.filter((a) => a.direction === "input" && a.isImage);
    if (inputImgs.length) {
      sections.push(
        inputImgs
          .map((img) => `![${img.name}](/api/files/${fileIdMap.get(img.fileId) || img.fileId})`)
          .join("\n\n"),
      );
    }
    if (turn.responseMarkdown.trim()) {
      sections.push(`### Response\n\n${rewriteUrls(turn.responseMarkdown)}`);
    } else if (turn.error) {
      sections.push(`### Error\n\n\`\`\`\n${turn.error}\n\`\`\``);
    }
    const outputImgs = turn.attachments.filter(
      (a) =>
        a.direction === "output" &&
        a.isImage &&
        !turn.responseMarkdown.includes(`/api/files/${a.fileId}`),
    );
    if (outputImgs.length) {
      sections.push(
        outputImgs
          .map((img) => `![${img.name}](/api/files/${fileIdMap.get(img.fileId) || img.fileId})`)
          .join("\n\n"),
      );
    }
  }

  const markdown = sections.join("\n\n");
  const html = cleanHtml(markdownToHtml(markdown));
  const state = htmlState(html);
  await run("UPDATE documents SET html=?, state=? WHERE page_id=?", html, state, created.id);
  await indexPageTasks(created.id);
  await run(
    "UPDATE agent_tasks SET saved_page_id=?, updated_at=? WHERE id=? AND owner_id=?",
    created.id,
    now,
    detail.task.id,
    user.id,
  );

  return { pageId: created.id, title };
}

// ============================================================================
// Desktop Runner Protocol (authenticated with the signed-in user's session)
// ============================================================================

export async function runnerHeartbeat(
  user: Identity,
  raw: {
    workspaceId: string;
    nodeId: string;
    name: string;
    platform?: string;
    appVersion?: string;
    status?: AgentNodeStatus;
    activeTaskId?: string | null;
    activeTaskTitle?: string | null;
    activeTurnId?: string | null;
    capabilities?: AgentNodeCapabilities;
    recoverStale?: boolean;
  },
): Promise<{ node: AgentNodeSummary; recovered: number; serverTime: number }> {
  const workspaceId = uuid.parse(raw.workspaceId);
  await requireMember(user, workspaceId, "editor");

  const nodeId = cleanText(raw.nodeId, 120);
  if (!nodeId) throw new HttpError(400, "nodeId is required.");
  const name = cleanText(raw.name, 100) || "Desktop Runner";
  const platform = cleanText(raw.platform, 60);
  const appVersion = cleanText(raw.appVersion, 40);
  const status = nodeStatusSchema.parse(raw.status || "idle");
  const activeTaskId = raw.activeTaskId && uuid.safeParse(raw.activeTaskId).success ? raw.activeTaskId : null;
  const activeTaskTitle = raw.activeTaskTitle ? cleanText(raw.activeTaskTitle, 200) : null;
  const capabilitiesJson = JSON.stringify(raw.capabilities || {}).slice(0, 64_000);
  const nowMs = Date.now();
  const now = nowText();

  let recovered = 0;

  await transaction(async () => {
    const existing = await one<{ id: string; owner_id: string }>(
      "SELECT id, owner_id FROM agent_nodes WHERE id=?",
      nodeId,
    );
    if (existing && existing.owner_id !== user.id) {
      throw new HttpError(403, "Node ID belongs to another account.");
    }
    if (existing) {
      await run(
        `UPDATE agent_nodes
         SET workspace_id=?, name=?, platform=?, app_version=?, status=?,
             active_task_id=?, active_task_title=?, capabilities_json=?,
             last_heartbeat_at=?, updated_at=?
         WHERE id=? AND owner_id=?`,
        workspaceId,
        name,
        platform,
        appVersion,
        status,
        activeTaskId,
        activeTaskTitle,
        capabilitiesJson,
        nowMs,
        now,
        nodeId,
        user.id,
      );
    } else {
      await run(
        `INSERT INTO agent_nodes(
          id, workspace_id, owner_id, name, platform, app_version, status,
          active_task_id, active_task_title, capabilities_json, last_heartbeat_at, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        nodeId,
        workspaceId,
        user.id,
        name,
        platform,
        appVersion,
        status,
        activeTaskId,
        activeTaskTitle,
        capabilitiesJson,
        nowMs,
        now,
        now,
      );
    }

    if (raw.recoverStale) {
      const stale = await all<{ id: string; task_id: string }>(
        `SELECT u.id, u.task_id
         FROM agent_turns u
         JOIN agent_tasks t ON t.id = u.task_id
         WHERE t.workspace_id=? AND t.owner_id=?
           AND u.claimed_by_node=?
           AND u.status IN ('running','cancelling')`,
        workspaceId,
        user.id,
        nodeId,
      );
      const keepTurn = raw.activeTurnId || "";
      const recoverMsg = "Runner restarted before completion (interrupted). Click Retry to run again.";
      for (const item of stale) {
        if (item.id === keepTurn) continue;
        await run(
          "UPDATE agent_turns SET status='failed', error=?, finished_at=?, updated_at=? WHERE id=?",
          recoverMsg,
          nowMs,
          now,
          item.id,
        );
        await run(
          "UPDATE agent_tasks SET status='failed', error=?, finished_at=?, updated_at=? WHERE id=?",
          recoverMsg,
          nowMs,
          now,
          item.task_id,
        );
        recovered++;
      }
    }
  });

  const row = await one<NodeRow>(
    "SELECT * FROM agent_nodes WHERE id=? AND owner_id=?",
    nodeId,
    user.id,
  );
  return { node: toNode(row!, nowMs), recovered, serverTime: nowMs };
}

export async function runnerClaimNextTurn(
  user: Identity,
  raw: { workspaceId: string; nodeId: string },
): Promise<{
  turn: AgentTurn | null;
  task: AgentTaskSummary | null;
  inputAttachments: AgentAttachment[];
}> {
  const workspaceId = uuid.parse(raw.workspaceId);
  await requireMember(user, workspaceId, "editor");
  const nodeId = cleanText(raw.nodeId, 120);
  if (!nodeId) throw new HttpError(400, "nodeId is required.");

  const nowMs = Date.now();
  const now = nowText();

  let claimedTurnId: string | null = null;
  let claimedTaskId: string | null = null;

  await transaction(async () => {
    await run(
      "UPDATE agent_nodes SET last_heartbeat_at=?, updated_at=? WHERE id=? AND workspace_id=? AND owner_id=?",
      nowMs,
      now,
      nodeId,
      workspaceId,
      user.id,
    );

    const candidate = await one<{ turn_id: string; task_id: string; task_title: string }>(
      `SELECT u.id AS turn_id, t.id AS task_id, t.title AS task_title
       FROM agent_turns u
       JOIN agent_tasks t ON t.id = u.task_id
       WHERE t.workspace_id=? AND t.owner_id=?
         AND u.status='queued'
         AND t.status='queued'
         AND (t.node_id IS NULL OR t.node_id=?)
       ORDER BY u.created_at ASC, u.seq ASC
       LIMIT 1`,
      workspaceId,
      user.id,
      nodeId,
    );
    if (!candidate) return;

    await run(
      `UPDATE agent_turns
       SET status='running', claimed_by_node=?, claimed_at=?, started_at=?, updated_at=?
       WHERE id=? AND status='queued'`,
      nodeId,
      nowMs,
      nowMs,
      now,
      candidate.turn_id,
    );
    await run(
      `UPDATE agent_tasks
       SET status='running', node_id=COALESCE(node_id, ?), started_at=COALESCE(started_at, ?), updated_at=?
       WHERE id=?`,
      nodeId,
      nowMs,
      now,
      candidate.task_id,
    );
    await run(
      `UPDATE agent_nodes
       SET status='busy', active_task_id=?, active_task_title=?, last_heartbeat_at=?, updated_at=?
       WHERE id=? AND owner_id=?`,
      candidate.task_id,
      candidate.task_title,
      nowMs,
      now,
      nodeId,
      user.id,
    );
    claimedTurnId = candidate.turn_id;
    claimedTaskId = candidate.task_id;
  });

  if (!claimedTurnId || !claimedTaskId) {
    return { turn: null, task: null, inputAttachments: [] };
  }

  const taskRow = await one<TaskRow>(
    `SELECT t.*, n.name AS node_name
     FROM agent_tasks t
     LEFT JOIN agent_nodes n ON n.id = t.node_id
     WHERE t.id=? AND t.owner_id=?`,
    claimedTaskId,
    user.id,
  );
  const turnRow = await one<TurnRow>("SELECT * FROM agent_turns WHERE id=?", claimedTurnId);
  const attRows = await all<AttachmentRow>(
    "SELECT * FROM agent_attachments WHERE turn_id=? AND direction='input' AND owner_id=? ORDER BY created_at ASC",
    claimedTurnId,
    user.id,
  );
  const inputAttachments = attRows.map(toAttachment);
  return {
    turn: turnRow ? toTurn(turnRow, inputAttachments) : null,
    task: taskRow ? toTaskSummary(taskRow) : null,
    inputAttachments,
  };
}

export async function runnerReportProgress(
  user: Identity,
  raw: {
    workspaceId: string;
    nodeId: string;
    taskId: string;
    turnId: string;
    progressText?: string;
    sessionId?: string;
  },
): Promise<{ shouldCancel: boolean }> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  const turnId = uuid.parse(raw.turnId);
  const nodeId = cleanText(raw.nodeId, 120);
  const nowMs = Date.now();
  const now = nowText();

  const turn = await one<{ id: string; status: string }>(
    "SELECT id, status FROM agent_turns WHERE id=? AND task_id=?",
    turnId,
    task.id,
  );
  if (!turn) throw new HttpError(404, "Turn not found.");

  const progress = raw.progressText !== undefined ? cleanMultiline(raw.progressText, MAX_PROGRESS_CHARS) : undefined;
  const sessionId = raw.sessionId ? cleanText(raw.sessionId, 200) : "";

  await transaction(async () => {
    if (progress !== undefined) {
      await run(
        "UPDATE agent_turns SET progress_text=?, updated_at=? WHERE id=?",
        progress,
        now,
        turn.id,
      );
    }
    if (sessionId && sessionId !== task.session_id) {
      await run(
        "UPDATE agent_tasks SET session_id=?, updated_at=? WHERE id=?",
        sessionId,
        now,
        task.id,
      );
    }
    if (nodeId) {
      await run(
        "UPDATE agent_nodes SET last_heartbeat_at=?, updated_at=? WHERE id=? AND owner_id=?",
        nowMs,
        now,
        nodeId,
        user.id,
      );
    }
  });

  const shouldCancel =
    turn.status === "cancelling" ||
    turn.status === "cancelled" ||
    task.status === "cancelling" ||
    task.status === "cancelled";

  return { shouldCancel };
}

export async function runnerCompleteTurn(
  user: Identity,
  raw: {
    workspaceId: string;
    nodeId: string;
    taskId: string;
    turnId: string;
    status: "completed" | "failed" | "cancelled";
    responseMarkdown?: string;
    progressText?: string;
    sessionId?: string;
    summary?: AgentTurnSummaryMeta;
    error?: string;
    outputFileIds?: string[];
  },
): Promise<{ ok: true }> {
  const task = await requireOwnedTask(user, raw.workspaceId, raw.taskId);
  const turnId = uuid.parse(raw.turnId);
  const nodeId = cleanText(raw.nodeId, 120);
  const finalStatus = z.enum(["completed", "failed", "cancelled"]).parse(raw.status);
  const responseMarkdown = cleanMultiline(raw.responseMarkdown || "", MAX_RESPONSE_CHARS);
  const progressText = raw.progressText !== undefined ? cleanMultiline(raw.progressText, MAX_PROGRESS_CHARS) : undefined;
  const sessionId = raw.sessionId ? cleanText(raw.sessionId, 200) : "";
  const errorText = cleanMultiline(raw.error || "", MAX_ERROR_CHARS);
  const summaryJson = JSON.stringify(raw.summary || {}).slice(0, 16_000);
  const nowMs = Date.now();
  const now = nowText();

  await transaction(async () => {
    await run(
      `UPDATE agent_turns
       SET status=?, response_markdown=?,
           progress_text=COALESCE(?, progress_text),
           summary_json=?, error=?, finished_at=?, updated_at=?
       WHERE id=? AND task_id=?`,
      finalStatus,
      responseMarkdown,
      progressText ?? null,
      summaryJson,
      errorText,
      nowMs,
      now,
      turnId,
      task.id,
    );
    await run(
      `UPDATE agent_tasks
       SET status=?,
           session_id=CASE WHEN ?!='' THEN ? ELSE session_id END,
           error=?, finished_at=?, updated_at=?
       WHERE id=?`,
      finalStatus,
      sessionId,
      sessionId,
      errorText,
      nowMs,
      now,
      task.id,
    );
    await bindAttachmentsToTurn(user.id, task.workspace_id, task.id, turnId, "output", raw.outputFileIds);
    if (nodeId) {
      await run(
        `UPDATE agent_nodes
         SET status='idle', active_task_id=NULL, active_task_title=NULL, last_heartbeat_at=?, updated_at=?
         WHERE id=? AND owner_id=?`,
        nowMs,
        now,
        nodeId,
        user.id,
      );
    }
  });

  return { ok: true };
}
