// Single-node bus shim (Redis pub/sub & multi-process IPC removed).
type Handler = (payload: unknown, origin: string) => void;

export function redis(): {
  command: (...args: unknown[]) => Promise<unknown>;
  eval: (script: string, keys: string[], args: (string | number)[]) => Promise<unknown>;
  close: () => Promise<void>;
} {
  throw new Error("Redis is not used in single-node mode");
}
export function startBus(): Promise<unknown> {
  return Promise.resolve();
}
export function startLocalBus() {}
export function onBus(_topic: string, _handler: Handler) {
  return () => {};
}
export function publish(_topic: string, _payload: unknown) {}
export function busStats() {
  return { transport: null, connected: false, subscribed: false, published: 0, received: 0, failed: 0, lastError: null };
}
export async function closeBus() {}
