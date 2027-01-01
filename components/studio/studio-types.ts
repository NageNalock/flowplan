export type StudioArch = "qwen21" | "sdxl" | "flux" | "flux_kontext" | "chroma" | "llm";
export type StudioModelKind = "checkpoint" | "lora" | "vae" | "component" | "llm";
export type StudioTab = "canvas" | "batch" | "gallery" | "models";

export interface StudioCollection {
  id: string;
  name: string;
  sortOrder: number;
  itemCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface StudioModel {
  id: string;
  kind: StudioModelKind;
  architecture: StudioArch;
  subdir: string;
  filename: string;
  displayName: string;
  sizeBytes: number;
  sha256: string | null;
  sourceUrl: string | null;
  triggerWords: string[];
  defaults: Record<string, unknown>;
  isDefault: boolean;
  status: "ready" | "pulling" | "error";
  pullProgress: number;
  pullSpeedMbps: number;
  pullMessage?: string;
  pullError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface StudioLoraRef {
  name: string;
  strength: number;
}

export interface StudioJob {
  id: string;
  collectionId: string;
  batchId: string | null;
  parentJobId: string | null;
  mode: "t2i" | "i2i";
  architecture: StudioArch;
  modelId: string | null;
  modelFilename: string;
  modelName: string;
  prompt: string;
  negativePrompt: string;
  params: {
    width?: number;
    height?: number;
    steps?: number;
    cfg?: number;
    sampler?: string;
    scheduler?: string;
    seed?: number;
    denoise?: number;
    loras?: StudioLoraRef[];
  };
  refFiles: string[];
  status: "queued" | "running" | "done" | "error" | "canceled";
  stage: string;
  progressPct: number;
  progressMsg: string;
  errorMsg: string | null;
  hasImage: boolean;
  hasThumb: boolean;
  width: number;
  height: number;
  actualSeed: number | null;
  starred: boolean;
  elapsedMs: number;
  gpuSeconds: number;
  estCostUsd: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface StudioDraftItem {
  id: string;
  mode: "t2i" | "i2i";
  prompt: string;
  negativePrompt?: string;
  refFiles: string[];
  count?: number;
  overrides?: {
    modelId?: string;
    ratio?: string;
    steps?: number;
    cfg?: number;
    seed?: number;
    denoise?: number;
    loras?: StudioLoraRef[];
  };
}

export interface StudioQuotaSummary {
  configured: boolean;
  bucket: string;
  worker: {
    status: "sleeping" | "waking" | "warm" | "busy";
    gpuName: string;
    lastModel: string | null;
    warmLeftSec: number;
    activeJobId: string | null;
    lastError: string | null;
  };
  queue: {
    queued: number;
    running: number;
    failed: number;
  };
  today: {
    day: string;
    images: number;
    gpuSec: number;
    translates: number;
    pulls: number;
    computeUsd: number;
    estHkd: number;
  };
  month: {
    month: string;
    images: number;
    gpuSec: number;
    translates: number;
    pulls: number;
    computeUsd: number;
    gcsGb: number;
    gcsModelCount: number;
    gcsMonthlyUsd: number;
    totalEstUsd: number;
    totalEstHkd: number;
  };
  budget: {
    monthlyBudgetUsd: number;
    hardStopBudgetUsd: number;
    pctUsed: number;
    gcpCreditSnapshotUsd: number | null;
    gcpWelcomeCreditUsd: number | null;
    gcpCreditNote: string;
    gcpCreditSyncedAt: number | null;
  };
}

export interface StudioClientConfig {
  hasHfToken: boolean;
  hasCivitaiKey: boolean;
  monthlyBudgetUsd: number;
  hardStopBudgetUsd: number;
  gcpCreditSnapshotUsd: number | null;
  gcpWelcomeCreditUsd: number | null;
  gcpCreditNote: string;
  gcpCreditSyncedAt: number | null;
  autoLockMinutes: number;
  blurByDefault: boolean;
  batchCommon: Record<string, unknown>;
}

export const ASPECT_RATIOS: ReadonlyArray<{ label: string; value: string; width: number; height: number }> = [
  { label: "3:4 竖图", value: "3:4", width: 832, height: 1120 },
  { label: "9:16 竖屏", value: "9:16", width: 768, height: 1344 },
  { label: "1:1 方图", value: "1:1", width: 1024, height: 1024 },
  { label: "4:3 横图", value: "4:3", width: 1120, height: 832 },
  { label: "16:9 宽屏", value: "16:9", width: 1344, height: 768 },
];

export const ARCH_LABELS: Record<string, string> = {
  qwen21: "Qwen 2.1",
  sdxl: "SDXL / Pony / IL",
  flux: "FLUX",
  flux_kontext: "FLUX Kontext",
  chroma: "Chroma",
  llm: "提示词 LLM",
};

export function loraCompatibleWithArch(loraArch: StudioArch, ckptArch: StudioArch): boolean {
  if (loraArch === ckptArch) return true;
  if ((ckptArch === "flux" || ckptArch === "flux_kontext" || ckptArch === "chroma") && loraArch === "flux") return true;
  return false;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "—";
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m${s}s`;
}

export class StudioApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function studioFetchJson<T>(
  path: string,
  privacyToken: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers || {});
  headers.set("X-Privacy-Token", privacyToken);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(`/api/privacy/studio${path}`, {
    ...init,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {}
  if (!resp.ok) {
    throw new StudioApiError(resp.status, String(parsed.error || text || `HTTP ${resp.status}`));
  }
  return parsed as T;
}

/**
 * Pure in-memory Blob URL pool for zero-disk-cache private media rendering.
 * Never exposes `/api/privacy/studio/media/...` directly in `<img src>`.
 * Calling `revokeAll()` immediately frees every object URL from RAM.
 */
export class MemoryBlobPool {
  private map = new Map<string, string>();
  private inflight = new Map<string, Promise<string | null>>();

  get(key: string): string | undefined {
    return this.map.get(key);
  }

  async load(
    key: string,
    workspaceId: string,
    privacyToken: string,
    kind: "thumb" | "image" | "ref",
    idOrName: string,
  ): Promise<string | null> {
    const cached = this.map.get(key);
    if (cached) return cached;
    const pending = this.inflight.get(key);
    if (pending) return pending;

    const p = (async () => {
      try {
        const qs = new URLSearchParams({ workspaceId });
        const resp = await fetch(
          `/api/privacy/studio/media/${kind}/${encodeURIComponent(idOrName)}?${qs}`,
          {
            method: "GET",
            headers: { "X-Privacy-Token": privacyToken },
            credentials: "same-origin",
            cache: "no-store",
          },
        );
        if (!resp.ok) return null;
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        this.map.set(key, url);
        return url;
      } catch {
        return null;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, p);
    return p;
  }

  revoke(key: string) {
    const url = this.map.get(key);
    if (url) {
      URL.revokeObjectURL(url);
      this.map.delete(key);
    }
  }

  revokeAll() {
    for (const url of this.map.values()) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
    this.map.clear();
    this.inflight.clear();
  }
}
