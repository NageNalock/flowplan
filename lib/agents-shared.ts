export type AgentKind = "codex" | "hakimi" | "dsh" | "custom";

export type AgentScene = "research" | "draw" | "code_review" | "code_edit" | "ops";

export type AgentEffort = "" | "low" | "medium" | "high" | "xhigh" | "max";

export type AgentTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelling"
  | "cancelled";

export type AgentNodeStatus = "idle" | "busy" | "error" | "paused";

export const AGENT_KINDS: readonly AgentKind[] = ["codex", "hakimi", "dsh", "custom"] as const;

export const AGENT_SCENES: readonly AgentScene[] = [
  "research",
  "draw",
  "code_review",
  "code_edit",
  "ops",
] as const;

export const AGENT_EFFORTS: readonly AgentEffort[] = [
  "",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export const AGENT_STATUSES: readonly AgentTaskStatus[] = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelling",
  "cancelled",
] as const;

// A runner node is considered online if its last heartbeat is within 2 minutes.
export const AGENT_NODE_ONLINE_TTL_MS = 120_000;

export type AgentModelOption = {
  id: string;
  label: string;
};

export type AgentCliCapability = {
  kind: AgentKind;
  label: string;
  available: boolean;
  version?: string;
  defaultModel?: string;
  defaultEffort?: string;
  models: AgentModelOption[];
  efforts: AgentEffort[];
  supportsImages?: boolean;
  supportsResume?: boolean;
};

export type AgentWorkspacePreset = {
  id: string;
  label: string;
  path: string;
  accessible?: boolean;
};

export type AgentNodeCapabilities = {
  agents?: AgentCliCapability[];
  workspaces?: AgentWorkspacePreset[];
  proxy?: {
    mode: "auto" | "custom" | "off";
    active: boolean;
    label?: string;
  };
  hostname?: string;
};

export type AgentNodeSummary = {
  id: string;
  workspaceId: string;
  name: string;
  platform: string;
  appVersion: string;
  status: AgentNodeStatus;
  online: boolean;
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  capabilities: AgentNodeCapabilities;
  lastHeartbeatAt: number;
  createdAt: string;
  updatedAt: string;
};

export type AgentAttachment = {
  id: string;
  taskId: string | null;
  turnId: string | null;
  fileId: string;
  direction: "input" | "output";
  name: string;
  mime: string;
  size: number;
  url: string;
  downloadUrl: string;
  isImage: boolean;
  createdAt: string;
};

export type AgentTurnSummaryMeta = {
  durationMs?: number;
  exitCode?: number | null;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
  model?: string;
  effort?: string;
  gitBranch?: string;
  gitDiffStat?: string;
  worktreePath?: string;
  timedOut?: boolean;
  stalled?: boolean;
};

export type AgentTurn = {
  id: string;
  taskId: string;
  seq: number;
  prompt: string;
  agentKind: AgentKind | "";
  model: string;
  effort: AgentEffort;
  status: AgentTaskStatus;
  progressText: string;
  responseMarkdown: string;
  summary: AgentTurnSummaryMeta;
  error: string;
  claimedByNode: string | null;
  claimedAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  createdAt: string;
  updatedAt: string;
  attachments: AgentAttachment[];
};

export type AgentTaskSummary = {
  id: string;
  workspaceId: string;
  nodeId: string | null;
  nodeName: string | null;
  title: string;
  agentKind: AgentKind;
  scene: AgentScene;
  model: string;
  effort: AgentEffort;
  workdir: string;
  timeoutSec: number;
  status: AgentTaskStatus;
  sessionId: string;
  savedPageId: string | null;
  error: string;
  turnCount: number;
  outputImageCount: number;
  lastPromptPreview: string;
  createdAt: string;
  updatedAt: string;
  startedAt: number | null;
  finishedAt: number | null;
};

export type AgentTaskDetailPayload = {
  task: AgentTaskSummary;
  turns: AgentTurn[];
};

export type AgentOverviewPayload = {
  nodes: AgentNodeSummary[];
  tasks: AgentTaskSummary[];
  serverTime: number;
};

export type AgentsPlace = {
  taskId?: string;
};

export function parseAgentsHash(fragment: string): AgentsPlace | null {
  const clean = (fragment || "").replace(/^#/, "");
  if (clean === "agents") return {};
  if (!clean.startsWith("agents?")) return null;
  const params = new URLSearchParams(clean.slice("agents?".length));
  const taskId = params.get("task")?.trim() || undefined;
  return { taskId };
}

export function agentsHashUrl(place?: AgentsPlace): string {
  if (!place?.taskId) return "agents";
  const params = new URLSearchParams({ task: place.taskId });
  return `agents?${params.toString()}`;
}

export function isImageMimeOrName(mime: string, name: string): boolean {
  if (/^image\//i.test(mime || "")) return true;
  return /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i.test(name || "");
}
