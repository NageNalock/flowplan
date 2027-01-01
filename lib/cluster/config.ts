// Single-node configuration shim (cluster mode removed).
export function clusterMode(_env?: Record<string, string | undefined>): boolean {
  return false;
}
export function clusterConfigProblems(_env?: Record<string, string | undefined>): string[] {
  return [];
}
export function requireClusterConfig(_env?: Record<string, string | undefined>): boolean {
  return false;
}
export function instanceId(): string {
  return "local";
}
export function redisPrefix(_env?: Record<string, string | undefined>): string {
  return "flowplan:";
}
