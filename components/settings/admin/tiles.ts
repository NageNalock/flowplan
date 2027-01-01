import type { TileSummary } from "../shell";

type T = (de: string, en: string) => string;

export function adminTiles(_s: unknown, _t: T): Record<string, TileSummary> {
  return {};
}
