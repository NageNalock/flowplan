import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { allow } from "./action-limits";
import { HttpError } from "./auth";
import { one } from "./db";
import { DUMMY_HASH, verifyPassword } from "./local-auth";
import { requireMember } from "./permissions";
import type { Identity } from "./types";

const verifySchema = z.object({
  workspaceId: z.uuid(),
  password: z.string().min(1, "请输入密码").max(200, "密码过长"),
});

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a.normalize("NFKC"), "utf8");
  const bufB = Buffer.from(b.normalize("NFKC"), "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies the owner's password before unlocking in-memory "隐私能力" (Private Capabilities).
 * Zero persistence: writes nothing to SQLite or disk, returns { ok: true } only.
 */
export async function verifyPrivacyAccess(
  user: Identity,
  rawBody: unknown,
): Promise<{ ok: true }> {
  if (user.demo) {
    throw new HttpError(403, "演示账户无法使用隐私能力。");
  }
  if (user.apiScope) {
    throw new HttpError(403, "API Token 无法解锁隐私能力，请使用网页或客户端会话。");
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

  // Optional independent passcode via env; otherwise verify against the owner's Flowplan login password.
  const customPasscode = (process.env.FLOWPLAN_PRIVACY_PASSWORD || "").trim();
  if (customPasscode) {
    if (!timingSafeStringEqual(password, customPasscode)) {
      throw new HttpError(403, "密码错误，请重试。");
    }
    return { ok: true };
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

  return { ok: true };
}
