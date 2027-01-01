import { existsSync, readFileSync } from "node:fs";
import { buildInfo } from "./build-info";
import { releaseChannel } from "./about";
import { backendLine, cleanInstallMethod, type BackendDiagnostics } from "./diagnostics-text";

type Env = Record<string, string | undefined>;

export type Probe = {
  exists: (path: string) => boolean;
  read: (path: string) => string | null;
  databaseKind: () => "sqlite" | "postgres";
  postgresMajor: () => Promise<number | null>;
  storage: () => "local" | "s3";
  cluster: () => boolean;
};

const readText = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const defaultProbe: Probe = {
  exists: (path) => {
    try {
      return existsSync(path);
    } catch {
      return false;
    }
  },
  read: readText,
  databaseKind: () => "sqlite",
  postgresMajor: async () => null,
  storage: () => (process.env.S3_BUCKET?.trim() ? "s3" : "local"),
  cluster: () => false,
};

export function detectInstallMethod(env: Env = process.env, probe: Pick<Probe, "exists" | "read"> = defaultProbe): string {
  if (env.KUBERNETES_SERVICE_HOST) return "kubernetes";
  if (probe.exists("/run/.containerenv")) return "podman";
  if (probe.exists("/.dockerenv")) return "docker";
  const cgroup = probe.read("/proc/1/cgroup") || "";
  if (/kubepods/.test(cgroup)) return "kubernetes";
  if (/docker|containerd/.test(cgroup)) return "docker";
  if (/libpod/.test(cgroup)) return "podman";
  return "no container";
}

export function installMethod(env: Env = process.env, probe: Pick<Probe, "exists" | "read"> = defaultProbe): { method: string; source: "setting" | "detected" } {
  const set = cleanInstallMethod(env.FLOWPLAN_INSTALL_METHOD);
  return set ? { method: set, source: "setting" } : { method: detectInstallMethod(env, probe), source: "detected" };
}

export async function backendDiagnostics(user: { isAdmin: boolean }, env: Env = process.env, probe: Probe = defaultProbe): Promise<BackendDiagnostics> {
  const build = buildInfo();
  const base = {
    version: build.version,
    channel: releaseChannel(env.FLOWPLAN_CHANNEL ?? process.env.FLOWPLAN_CHANNEL),
    commit: build.commit.slice(0, 7),
    builtAt: build.builtAt,
  };
  if (!user.isAdmin) return { scope: "member", ...base, text: backendLine(base) };
  const database = probe.databaseKind();
  const install = installMethod(env, probe);
  const full = {
    ...base,
    node: process.version,
    database,
    databaseVersion: null,
    storage: probe.storage(),
    mode: "single" as const,
    installMethod: install.method,
    installMethodSource: install.source,
  };
  return { scope: "admin", ...full, text: backendLine(full) };
}
