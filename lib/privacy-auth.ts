import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { allow } from "./action-limits";
import { HttpError } from "./auth";
import { one, run } from "./db";
import { DUMMY_HASH, verifyPassword } from "./local-auth";
import { requireMember } from "./permissions";
import { openSecret, sealSecret, signValue, validSignature } from "./secret-box";
import type { Identity } from "./types";

const TOKEN_PURPOSE = "privacy-vault-token-v1";
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours in-memory session token
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024; // 4 MB max per capability payload

const capabilitySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_-]+$/, "无效的隐私能力标识");

const verifySchema = z.object({
  workspaceId: z.uuid(),
  password: z.string().min(1, "请输入密码").max(200, "密码过长"),
});

const saveVaultSchema = z.object({
  workspaceId: z.uuid(),
  capability: capabilitySchema,
  payload: z.unknown(),
});

const clearVaultSchema = z.object({
  workspaceId: z.uuid(),
  capability: capabilitySchema,
});

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a.normalize("NFKC"), "utf8");
  const bufB = Buffer.from(b.normalize("NFKC"), "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function vaultAad(workspaceId: string, userId: string, capability: string): string {
  return `privacy-vault:${workspaceId}:${userId}:${capability}`;
}

export function issuePrivacyToken(userId: string, workspaceId: string): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const body = Buffer.from(JSON.stringify({ uid: userId, wid: workspaceId, exp: expiresAt }), "utf8").toString("base64url");
  const sig = signValue(TOKEN_PURPOSE, body);
  return { token: `${body}.${sig}`, expiresAt };
}

export function validatePrivacyToken(
  rawToken: string | null | undefined,
  expectedUserId: string,
  expectedWorkspaceId: string,
): boolean {
  const token = (rawToken || "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!sig || !validSignature(TOKEN_PURPOSE, body, sig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as {
      uid?: string;
      wid?: string;
      exp?: number;
    };
    if (parsed.uid !== expectedUserId || parsed.wid !== expectedWorkspaceId) return false;
    if (typeof parsed.exp !== "number" || parsed.exp <= Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

async function authorizeInteractiveOwner(user: Identity, workspaceId: string) {
  if (user.demo) {
    throw new HttpError(403, "演示账户无法使用隐私能力。");
  }
  if (user.apiScope) {
    throw new HttpError(403, "API Token 无法访问隐私能力，请使用网页或客户端会话。");
  }
  await requireMember(user, workspaceId, "owner");
}

export async function requireUnlockedVault(
  user: Identity,
  workspaceId: string,
  token: string | null | undefined,
) {
  await authorizeInteractiveOwner(user, workspaceId);
  if (!validatePrivacyToken(token, user.id, workspaceId)) {
    throw new HttpError(403, "隐私能力未解锁或解锁会话已过期，请重新输入密码解锁。");
  }
}

/**
 * Verifies the owner's password before unlocking in-memory "隐私能力" (Private Capabilities).
 * Returns a short-lived HMAC-signed token bound to (userId, workspaceId) for encrypted online sync.
 */
export async function verifyPrivacyAccess(
  user: Identity,
  rawBody: unknown,
): Promise<{ ok: true; token: string; expiresAt: number }> {
  if (user.demo) {
    throw new HttpError(403, "演示账户无法使用隐私能力。");
  }
  if (user.apiScope) {
    throw new HttpError(403, "API Token 无法访问隐私能力，请使用网页或客户端会话。");
  }

  const parsed = verifySchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message || "请求参数无效。");
  }

  const { workspaceId, password } = parsed.data;
  await requireMember(user, workspaceId, "owner");

  if (!allow(`privacy-verify:${user.id}`, 10, 10 * 60_000)) {
    throw new HttpError(429, "密码尝试过于频繁，请 10 分钟后再试。");
  }

  const customPasscode = (process.env.FLOWPLAN_PRIVACY_PASSWORD || "").trim();
  if (customPasscode) {
    if (!timingSafeStringEqual(password, customPasscode)) {
      throw new HttpError(403, "密码错误，请重试。");
    }
    const issued = issuePrivacyToken(user.id, workspaceId);
    return { ok: true, ...issued };
  }

  const account = await one<{ password_hash: string }>(
    "SELECT password_hash FROM local_accounts WHERE user_id = ?",
    user.id,
  );
  if (!account?.password_hash) {
    await verifyPassword(password, DUMMY_HASH);
    throw new HttpError(
      400,
      "当前账号未设置本地登录密码，请在服务器环境变量配置 FLOWPLAN_PRIVACY_PASSWORD 或先设置账号密码。",
    );
  }

  const valid = await verifyPassword(password, account.password_hash);
  if (!valid) {
    throw new HttpError(403, "密码错误，请重试。");
  }

  const issued = issuePrivacyToken(user.id, workspaceId);
  return { ok: true, ...issued };
}

export async function getPrivacyVaultItem(
  user: Identity,
  params: { workspaceId: string; capability: string; token: string | null },
): Promise<{ exists: boolean; payload: unknown; revision: number; updatedAt: number }> {
  const wid = z.uuid().safeParse(params.workspaceId);
  const cap = capabilitySchema.safeParse(params.capability);
  if (!wid.success || !cap.success) {
    throw new HttpError(400, "缺少有效的 workspaceId 或 capability 参数。");
  }

  await requireUnlockedVault(user, wid.data, params.token);

  const row = await one<{ payload_enc: string; revision: number; updated_at: number }>(
    "SELECT payload_enc, revision, updated_at FROM privacy_vault_items WHERE workspace_id = ? AND user_id = ? AND capability = ?",
    wid.data,
    user.id,
    cap.data,
  );

  if (!row) {
    return { exists: false, payload: null, revision: 0, updatedAt: 0 };
  }

  const rawJson = openSecret(row.payload_enc, vaultAad(wid.data, user.id, cap.data));
  return {
    exists: true,
    payload: JSON.parse(rawJson),
    revision: Number(row.revision) || 1,
    updatedAt: Number(row.updated_at) || 0,
  };
}

export async function savePrivacyVaultItem(
  user: Identity,
  rawBody: unknown,
  token: string | null,
): Promise<{ ok: true; revision: number; updatedAt: number }> {
  const parsed = saveVaultSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message || "请求参数无效。");
  }
  const { workspaceId, capability, payload } = parsed.data;
  await requireUnlockedVault(user, workspaceId, token);

  const json = JSON.stringify(payload ?? null);
  if (Buffer.byteLength(json, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new HttpError(413, "同步数据体积过大（单能力上限 4 MB），请压缩头像或清理冗余副本。");
  }

  const sealed = sealSecret(json, vaultAad(workspaceId, user.id, capability));
  const now = Date.now();

  await run(
    `INSERT INTO privacy_vault_items(workspace_id, user_id, capability, payload_enc, revision, updated_at)
     VALUES(?, ?, ?, ?, 1, ?)
     ON CONFLICT(workspace_id, user_id, capability)
     DO UPDATE SET payload_enc = excluded.payload_enc, revision = privacy_vault_items.revision + 1, updated_at = excluded.updated_at`,
    workspaceId,
    user.id,
    capability,
    sealed,
    now,
  );

  const updated = await one<{ revision: number; updated_at: number }>(
    "SELECT revision, updated_at FROM privacy_vault_items WHERE workspace_id = ? AND user_id = ? AND capability = ?",
    workspaceId,
    user.id,
    capability,
  );

  return {
    ok: true,
    revision: Number(updated?.revision) || 1,
    updatedAt: Number(updated?.updated_at) || now,
  };
}

export async function clearPrivacyVaultItem(
  user: Identity,
  rawBody: unknown,
  token: string | null,
): Promise<{ ok: true }> {
  const parsed = clearVaultSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new HttpError(400, parsed.error.issues[0]?.message || "请求参数无效。");
  }
  const { workspaceId, capability } = parsed.data;
  await requireUnlockedVault(user, workspaceId, token);

  await run(
    "DELETE FROM privacy_vault_items WHERE workspace_id = ? AND user_id = ? AND capability = ?",
    workspaceId,
    user.id,
    capability,
  );
  return { ok: true };
}
