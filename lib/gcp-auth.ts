import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

interface ServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface CachedToken {
  token: string;
  expiresAt: number;
}

const tokenCache = new Map<string, CachedToken>();
let cachedCreds: { key: string; creds: ServiceAccountCreds } | null = null;

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

export function getStudioGcpConfig() {
  return {
    gpuUrl: (process.env.FLOWPLAN_STUDIO_GPU_URL || "").trim().replace(/\/+$/, ""),
    helperUrl: (process.env.FLOWPLAN_STUDIO_HELPER_URL || "").trim().replace(/\/+$/, ""),
    bucket: (process.env.FLOWPLAN_STUDIO_GCS_BUCKET || "nekodeck-studio-models-683716661563").trim(),
    saFile: (process.env.FLOWPLAN_STUDIO_GCP_SA_FILE || "").trim(),
    saJson: (process.env.FLOWPLAN_STUDIO_GCP_SA_JSON || "").trim(),
  };
}

export function isStudioGcpConfigured(): boolean {
  const cfg = getStudioGcpConfig();
  return Boolean(cfg.gpuUrl && (cfg.saFile || cfg.saJson));
}

function loadServiceAccount(): ServiceAccountCreds {
  const cfg = getStudioGcpConfig();
  const cacheKey = cfg.saFile || (cfg.saJson ? `inline:${cfg.saJson.length}` : "");
  if (cachedCreds && cachedCreds.key === cacheKey) return cachedCreds.creds;

  let raw = cfg.saJson;
  if (!raw && cfg.saFile) {
    raw = readFileSync(/*turbopackIgnore: true*/ cfg.saFile, "utf8");
  }
  if (!raw) {
    throw new Error("未配置 GCP 服务账号凭证（FLOWPLAN_STUDIO_GCP_SA_FILE 或 FLOWPLAN_STUDIO_GCP_SA_JSON）。");
  }
  const parsed = JSON.parse(raw) as Partial<ServiceAccountCreds>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error("GCP 服务账号 JSON 缺少 client_email 或 private_key。");
  }
  const creds: ServiceAccountCreds = {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || "https://oauth2.googleapis.com/token",
  };
  cachedCreds = { key: cacheKey, creds };
  return creds;
}

function signJwtAssertion(creds: ServiceAccountCreds, extraClaims: Record<string, string>): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: creds.client_email,
      sub: creds.client_email,
      aud: creds.token_uri || "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
      ...extraClaims,
    }),
  );
  const data = `${header}.${payload}`;
  const signer = createSign("RSA-SHA256");
  signer.update(data);
  signer.end();
  const sig = signer.sign(creds.private_key).toString("base64url");
  return `${data}.${sig}`;
}

export async function getCloudRunIdToken(audienceUrl: string): Promise<string> {
  const aud = audienceUrl.trim().replace(/\/+$/, "");
  const cacheKey = `id:${aud}`;
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() + 120_000) return hit.token;

  const creds = loadServiceAccount();
  const assertion = signJwtAssertion(creds, { target_audience: aud });
  const resp = await fetch(creds.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });
  if (!resp.ok) {
    const text = (await resp.text()).slice(0, 300);
    throw new Error(`获取 GCP Cloud Run ID Token 失败 (${resp.status}): ${text}`);
  }
  const data = (await resp.json()) as { id_token?: string };
  if (!data.id_token) {
    throw new Error("GCP OAuth 返回中缺少 id_token");
  }
  tokenCache.set(cacheKey, { token: data.id_token, expiresAt: Date.now() + 50 * 60_000 });
  return data.id_token;
}

export async function getGcsAccessToken(): Promise<string> {
  const cacheKey = "gcs:rw";
  const hit = tokenCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() + 120_000) return hit.token;

  const creds = loadServiceAccount();
  const assertion = signJwtAssertion(creds, {
    scope: "https://www.googleapis.com/auth/devstorage.read_write",
  });
  const resp = await fetch(creds.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    cache: "no-store",
  });
  if (!resp.ok) {
    const text = (await resp.text()).slice(0, 300);
    throw new Error(`获取 GCS Access Token 失败 (${resp.status}): ${text}`);
  }
  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error("GCP OAuth 返回中缺少 access_token");
  }
  const ttlMs = Math.max(600, (data.expires_in || 3600) - 300) * 1000;
  tokenCache.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + ttlMs });
  return data.access_token;
}

export async function cloudRunFetch(
  serviceBaseUrl: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const base = serviceBaseUrl.trim().replace(/\/+$/, "");
  if (!base) {
    throw new Error("Cloud Run 服务地址尚未配置。");
  }
  const token = await getCloudRunIdToken(base);
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(`${base}${path}`, {
    ...init,
    headers,
    cache: "no-store",
  });
}
