// Slim no-op ops events shim.
export const opsEventKinds = ["login_failure", "rate_limited", "anonymous_refused", "login_success"] as const;
export type OpsEventKind = (typeof opsEventKinds)[number];
export function recordOpsEvent(_kind: OpsEventKind, _at?: number) {}
export async function noteWorkerRun(_name: string, _error?: unknown, _at?: number) {}
export async function flushOpsEvents(): Promise<void> {}
