// Slim no-op runtime metrics shim.
export const runtimeMetricsOn = false;
export function startRuntimeMetrics() {}
export function noteTransaction(_start: number) {}
export function noteStatement(_start: number) {}
export function transactionTimes(): { maxSeconds: number; meanSeconds: number } | null {
  return null;
}
export function runtimeMetricLines(_walBytes: number, _own: Record<string, string> = {}): string[] {
  return [];
}
