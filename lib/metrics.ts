// Slim no-op telemetry shim (enterprise monitoring dashboard removed).
import { resolve } from "node:path";

export type PushChannel = "relay" | "expo" | "web";
export type PushResult = "ok" | "gone" | "forbidden" | "invalid" | "rate_limited" | "error";
export const PUSH_CHANNELS: PushChannel[] = ["relay", "expo", "web"];
export const PUSH_RESULTS: PushResult[] = ["ok", "gone", "forbidden", "invalid", "rate_limited", "error"];
export type PushFailure = { channel: PushChannel; result: PushResult; code: string | null; at: number };
export type PushLast = { ok: Record<PushChannel, number | null>; error: PushFailure | null };
export type AiCall = {
  model: string;
  source: string;
  workspaceId?: string | null;
  userId?: string | null;
  feature: string;
  tokensIn: number;
  tokensOut: number;
  ms?: number | null;
  error?: boolean;
  timeout?: boolean;
  answered?: boolean;
  failure?: string | null;
};

export const COMMAND_ROUTE = "POST /api/command";
export const routeKey = (method: string | undefined, url: string | undefined): string =>
  `${method || "GET"} ${(url || "/").split("?")[0].slice(0, 80)}`;
export const estimateTokens = (chars: number) => Math.ceil(Math.max(0, chars) / 4);
export const dataDir = () => resolve(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data");
export function diskUsage(): { total: number; free: number } | null {
  return null;
}
export function noteCommand(_action: string, _ms: number, _failed: boolean, _now?: number) {}
export function noteActive(_userId: string, _now?: number) {}
export function noteAiCall(_call: AiCall, _now?: number) {}
export function noteAiUsage(_feature: string, _tokensIn: number, _tokensOut: number, _now?: number) {}
export async function notePushResult(_channel: PushChannel, _result: PushResult, _code: string | null = null, _now?: number) {}
export async function forgetAiPerson(_userId: string) {}
export async function liveNumbers(_now?: number) {
  return {
    requestsPerMinute: null as number | null,
    requestsHour: 0,
    activeNow: 0,
    errorRate: 0,
    p95: null as number | null,
    collecting: false,
  };
}
export async function pushDeliveries(_now = Date.now(), hours = 24) {
  const zero = (): Record<PushResult, number> => ({ ok: 0, gone: 0, forbidden: 0, invalid: 0, rate_limited: 0, error: 0 });
  return {
    collecting: false,
    hours,
    totals: { relay: zero(), expo: zero(), web: zero() } as Record<PushChannel, Record<PushResult, number>>,
    hourly: [] as { at: number; ok: number; failed: number }[],
    lastOk: { relay: null, expo: null, web: null } as Record<PushChannel, number | null>,
    lastError: null as PushFailure | null,
  };
}
export type PushDeliveries = Awaited<ReturnType<typeof pushDeliveries>>;
