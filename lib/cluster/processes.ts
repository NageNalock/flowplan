// Single-process shim (multi-process supervisor removed).
type Env = Record<string, string | undefined>;

export function processIndex(_env?: Env): number {
  return 0;
}
export function processTotal(_env?: Env): number {
  return 1;
}
export function multiProcess(_env?: Env): boolean {
  return false;
}
export function primaryProcess(_env?: Env): boolean {
  return true;
}
export function respawnedProcess(_env?: Env): boolean {
  return false;
}
export function restoreAtThisStart(_env?: Env): boolean {
  return true;
}
export function hasPeers(): boolean {
  return false;
}
export function sendIpc(_message: Record<string, unknown>): boolean {
  return false;
}
export function onIpc(_fp: string, _handler: (message: Record<string, unknown>) => void) {
  return () => {};
}
export function callIpc<T>(_op: string, _args: unknown, _timeoutMs = 1000): Promise<T> {
  return Promise.reject(new Error("no supervisor channel"));
}
export async function askPeers<T>(_topic: string, _payload: unknown = null, _timeoutMs = 1000): Promise<T[]> {
  return [];
}
export function answerPeers(_topic: string, _fn: (payload: unknown) => unknown) {}
export function announceReady() {}

export type ProcessRow = {
  index: number;
  pid: number | null;
  role: "primary" | "worker" | "supervisor";
  running: boolean;
  startedAt: number | null;
  restarts: number;
  lastExit: string | null;
  rss: number | null;
  cpuSeconds: number | null;
};
export async function processTable(): Promise<ProcessRow[] | null> {
  return null;
}
export function ipcStats() {
  return { sent: 0, received: 0, failed: 0, pending: 0 };
}
