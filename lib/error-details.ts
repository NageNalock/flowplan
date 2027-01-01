// Slim no-op error telemetry shim.
export function captureError(_input: Record<string, unknown>) {}
export function captureUpstream(_input: Record<string, unknown>) {}
export function captureHandledError(_error: unknown, _action?: string) {}
export function captureWorkerError(_name: string, _error: unknown) {}
export function captureJobError(_kind: string, _error: unknown) {}
