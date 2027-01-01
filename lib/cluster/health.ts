// Single-node readiness check (SQLite + opening steps).
import { one } from "../db";
import { shuttingDown } from "./runtime";

export type Check = { ok: boolean; ms: number; error?: string };

async function timed(fn: () => Promise<unknown>, timeoutMs = 3000): Promise<Check> {
  const start = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
      }),
    ]);
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch (error) {
    return { ok: false, ms: Math.round(performance.now() - start), error: String((error as Error)?.message || error).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

export const checkDatabase = () => timed(() => one("SELECT 1"));

export async function checkOpening(): Promise<Check> {
  const start = performance.now();
  const ms = () => Math.round(performance.now() - start);
  const { openingState, startOpening } = await import("../db-driver");
  let opening = openingState();
  if (opening.state === "pending") {
    await Promise.race([startOpening(), new Promise((r) => setTimeout(r, 2000).unref?.())]);
    opening = openingState();
  }
  if (opening.state === "pending" || opening.state === "running") return { ok: false, ms: ms(), error: "opening steps still running" };
  if (opening.state === "failed") return { ok: false, ms: ms(), error: `opening steps failed: ${opening.error}` };
  return { ok: true, ms: ms() };
}

export async function readiness() {
  const checks: Record<string, Check> = {};
  checks.opening = await checkOpening().catch((error) => ({ ok: false, ms: 0, error: String((error as Error)?.message || error).slice(0, 200) }));
  const { openingState } = await import("../db-driver");
  if (openingState().state === "done" || openingState().state === "failed") checks.database = await checkDatabase();
  const stopping = shuttingDown();
  const ready = !stopping && !!checks.database && checks.database.ok && checks.opening.ok;
  return { ready, stopping, checks };
}
