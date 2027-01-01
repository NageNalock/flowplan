// Slim no-op server CPU area shim.
export const CPU_AREAS = ["api", "pages", "live", "ai", "workflows", "search", "jobs"] as const;
export type CpuArea = (typeof CPU_AREAS)[number];
const noop = () => {};
export function enterArea(_area: CpuArea): () => void {
  return noop;
}
export function shiftArea(_from: CpuArea, _to: CpuArea): () => void {
  return noop;
}
export async function inArea<T>(_area: CpuArea, work: () => Promise<T> | T): Promise<T> {
  return await work();
}
export function noteStream(_delta: 1 | -1) {}
