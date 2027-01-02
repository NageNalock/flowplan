import { HttpError } from "./auth";
import type {
  PaperCurvesBatchResponse,
  PaperLoginResponse,
  PaperMonitorResponse,
  PaperOverviewResponse,
  PaperStrategyDetailResponse,
} from "./quant-lab-shared";

const STRATEGY_RE = /^[A-Z0-9_-]{1,24}$/;
const ALLOWED_LOGIN_ACTIONS = new Set(["login", "check", "cancel"]);
const ALLOWED_MONITOR_WINDOWS = new Set(["15m", "1h", "6h", "24h", "7d"]);

function paperBaseUrl(): string {
  return (process.env.SCHWAB_PAPER_URL || "http://127.0.0.1:62592").trim().replace(/\/+$/, "");
}

function paperPublicOrigin(): string {
  return (process.env.SCHWAB_PAPER_PUBLIC_URL || "https://43.155.134.182:1126").trim().replace(/\/+$/, "");
}

async function fetchPaperJson<T>(upstreamPath: string, timeoutMs = 10_000): Promise<T> {
  const base = paperBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${upstreamPath}`, {
      method: "GET",
      headers: { Accept: "application/json" },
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
      const msg = typeof parsed.error === "string" && parsed.error ? parsed.error : `schwab-paper 返回 HTTP ${res.status}`;
      throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, msg);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    const isAbort = err instanceof Error && err.name === "AbortError";
    throw new HttpError(
      502,
      isAbort ? "连接本地 schwab-paper 模拟盘超时，请稍后重试。" : "无法连接本地 schwab-paper 服务（127.0.0.1:62592），请确认服务已启动。",
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function getPaperOverview(): Promise<PaperOverviewResponse> {
  return await fetchPaperJson<PaperOverviewResponse>("/api/v1/overview");
}

export async function getPaperStrategy(strategyId: string): Promise<PaperStrategyDetailResponse> {
  const sid = (strategyId || "").trim().toUpperCase();
  if (!STRATEGY_RE.test(sid)) {
    throw new HttpError(400, "无效的模拟盘策略编号。");
  }
  return await fetchPaperJson<PaperStrategyDetailResponse>(`/api/v1/strategy?strategy=${encodeURIComponent(sid)}`);
}

export async function getPaperCurvesBatch(idsRaw: string): Promise<PaperCurvesBatchResponse> {
  const ids = idsRaw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => STRATEGY_RE.test(s))
    .filter((s, idx, arr) => arr.indexOf(s) === idx)
    .slice(0, 6);
  if (ids.length === 0) {
    return { paper_only: true, curves: [] };
  }
  const results = await Promise.allSettled(ids.map((id) => getPaperStrategy(id)));
  const curves: PaperCurvesBatchResponse["curves"] = [];
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    const d = r.value;
    curves.push({
      id: d.strategy_id,
      name: `${d.strategy_id}`,
      initial_cash: d.financial.account_initial_cash ?? 5000,
      equity: d.financial.equity,
      cumulative_pnl: d.financial.cumulative_pnl,
      cumulative_return_pct: d.financial.cumulative_return_pct,
      daily_pnl: d.financial.daily_pnl,
      max_drawdown_pct: d.performance.max_drawdown_pct,
      sessions_count: d.performance.sessions_count,
      total_fills: d.performance.total_fills,
      win_days: d.performance.win_days,
      loss_days: d.performance.loss_days,
      equity_curve: d.equity_curve || [],
    });
  }
  return { paper_only: true, curves };
}

export async function getPaperMonitor(params: {
  window?: string;
  kind?: string;
  outcome?: string;
  source?: string;
  page?: string;
}): Promise<PaperMonitorResponse> {
  const qs = new URLSearchParams();
  const win = (params.window || "1h").trim();
  qs.set("window", ALLOWED_MONITOR_WINDOWS.has(win) ? win : "1h");
  for (const [k, v] of [
    ["kind", params.kind],
    ["outcome", params.outcome],
    ["source", params.source],
    ["page", params.page],
  ] as const) {
    if (v && /^[A-Za-z0-9_.-]{1,40}$/.test(v.trim())) {
      qs.set(k, v.trim());
    }
  }
  return await fetchPaperJson<PaperMonitorResponse>(`/api/v1/monitor?${qs.toString()}`);
}

export async function getPaperLogin(): Promise<PaperLoginResponse> {
  const raw = await fetchPaperJson<{
    paper_only: true;
    mode: "server" | "server_readonly" | "local" | "disabled";
    csrf: string | null;
    snapshot: Record<string, unknown> | null;
    vnc_url: string | null;
    global: PaperLoginResponse["global"];
  }>("/api/v1/login");
  const pub = paperPublicOrigin();
  return {
    paper_only: true,
    mode: raw.mode,
    can_trigger: Boolean(raw.csrf),
    public_login_url: `${pub}/login`,
    public_vnc_url: raw.vnc_url ? `${pub}${raw.vnc_url.startsWith("/") ? "" : "/"}${raw.vnc_url}` : null,
    snapshot: raw.snapshot,
    global: raw.global,
  };
}

export async function triggerPaperLoginAction(actionRaw: string): Promise<{
  ok: boolean;
  action: string;
  snapshot?: Record<string, unknown> | null;
  error?: string;
}> {
  const action = (actionRaw || "").trim().toLowerCase();
  if (!ALLOWED_LOGIN_ACTIONS.has(action)) {
    throw new HttpError(400, "轻量登录模式仅支持触发 login / check / cancel 操作。");
  }
  const base = paperBaseUrl();
  const loginMeta = await fetchPaperJson<{ csrf?: string | null }>("/api/v1/login");
  if (!loginMeta.csrf) {
    throw new HttpError(409, "当前模拟盘未启用服务器登录管理（仅只读状态）。");
  }
  const body = `csrf=${encodeURIComponent(loginMeta.csrf)}`;
  const origins = [paperPublicOrigin(), base];

  for (let i = 0; i < origins.length; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch(`${base}/login/${action}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
          Origin: origins[i],
        },
        body,
        cache: "no-store",
        signal: controller.signal,
      });
      if (res.status === 403 && i === 0) {
        continue;
      }
      const text = await res.text();
      let parsed: Record<string, unknown> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { ok: res.ok, error: text.slice(0, 200) };
        }
      }
      if (!res.ok) {
        const msg = typeof parsed.error === "string" && parsed.error ? parsed.error : `登录操作返回 HTTP ${res.status}`;
        throw new HttpError(res.status >= 400 && res.status < 600 ? res.status : 502, msg);
      }
      return {
        ok: parsed.ok !== false,
        action,
        snapshot: (parsed.snapshot as Record<string, unknown> | null | undefined) ?? null,
      };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      const isAbort = err instanceof Error && err.name === "AbortError";
      throw new HttpError(502, isAbort ? "触发嘉信登录操作超时。" : "无法连接本地 schwab-paper 登录控制接口。");
    } finally {
      clearTimeout(timer);
    }
  }
  throw new HttpError(502, "本地登录接口拒绝 Origin 校验。");
}
