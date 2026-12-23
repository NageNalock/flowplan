import { z } from "zod";
import { HttpError } from "./auth";
import { requireMember } from "./permissions";
import type { Identity } from "./types";

const uuid = z.uuid();

function schwabConfig(): { baseUrl: string; token: string } {
  const baseUrl = (process.env.SCHWAB_LIVE_CONTROL_URL || "").trim().replace(/\/+$/, "");
  const token = (process.env.SCHWAB_LIVE_CONTROL_TOKEN || "").trim();
  if (!baseUrl || !token) {
    throw new HttpError(
      503,
      "Schwab 实盘控制服务未配置（需要 SCHWAB_LIVE_CONTROL_URL 与 SCHWAB_LIVE_CONTROL_TOKEN）。",
    );
  }
  return { baseUrl, token };
}

async function authorize(user: Identity, workspaceId: string | null | undefined, minRole: "viewer" | "editor") {
  const wid = (workspaceId || "").trim();
  if (!wid) {
    throw new HttpError(400, "缺少 workspaceId 参数。");
  }
  await requireMember(user, uuid.parse(wid), minRole);
}

function actorOf(user: Identity): string {
  return (user.email || user.name || user.id || "flowplan").slice(0, 80);
}

async function proxySchwab<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PATCH",
  upstreamPath: string,
  body?: Record<string, unknown>,
  timeoutMs = 25_000,
): Promise<T> {
  const { baseUrl, token } = schwabConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${upstreamPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error: text.slice(0, 300) };
      }
    }
    if (!res.ok) {
      const msg = typeof parsed.error === "string" && parsed.error ? parsed.error : `schwab-live 返回 HTTP ${res.status}`;
      throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, msg);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const isAbort = err instanceof Error && err.name === "AbortError";
    throw new HttpError(
      502,
      isAbort ? "连接 schwab-live 超时，请稍后重试。" : "无法连接本地 schwab-live 实盘服务，请确认 systemd 服务已启动。",
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function getSchwabOverview(user: Identity, workspaceId: string) {
  await authorize(user, workspaceId, "viewer");
  return await proxySchwab("GET", "/api/overview");
}

export async function getSchwabOrders(user: Identity, params: { workspaceId: string; day?: string; limit?: number }) {
  await authorize(user, params.workspaceId, "viewer");
  const qs = new URLSearchParams();
  if (params.day) qs.set("day", params.day);
  if (params.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return await proxySchwab("GET", `/api/orders${suffix}`);
}

export async function getSchwabReviews(user: Identity, params: { workspaceId: string; limit?: number }) {
  await authorize(user, params.workspaceId, "viewer");
  const qs = params.limit ? `?limit=${encodeURIComponent(String(params.limit))}` : "";
  return await proxySchwab("GET", `/api/reviews${qs}`);
}

export async function getSchwabEvents(
  user: Identity,
  params: { workspaceId: string; limit?: number; day?: string; level?: string },
) {
  await authorize(user, params.workspaceId, "viewer");
  const qs = new URLSearchParams();
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.day) qs.set("day", params.day);
  if (params.level) qs.set("level", params.level);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return await proxySchwab("GET", `/api/events${suffix}`);
}

export async function postSchwabAction(
  user: Identity,
  action:
    | "pause"
    | "arm"
    | "emergency-flatten"
    | "close-position"
    | "reset-halt"
    | "refresh-broker"
    | "trigger-login"
    | "test-alert",
  body: Record<string, unknown>,
) {
  const workspaceId = typeof body?.workspaceId === "string" ? body.workspaceId : "";
  await authorize(user, workspaceId, "editor");
  const { workspaceId: _wid, ...rest } = body || {};
  const timeoutMs = action === "emergency-flatten" || action === "close-position" ? 60_000 : 25_000;
  return await proxySchwab("POST", `/api/${action}`, { ...rest, actor: actorOf(user) }, timeoutMs);
}

export async function updateSchwabRisk(user: Identity, body: Record<string, unknown>) {
  const workspaceId = typeof body?.workspaceId === "string" ? body.workspaceId : "";
  await authorize(user, workspaceId, "editor");
  const { workspaceId: _wid, ...rest } = body || {};
  return await proxySchwab("PATCH", "/api/risk", { ...rest, actor: actorOf(user) });
}
