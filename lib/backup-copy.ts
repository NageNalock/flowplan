// Shared SQLite scheduled backup copy helper.
import { snapshotDatabase } from "./db-snapshot";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { id } from "./db";
import { encryptionEnabled, seal } from "./encryption";

const dataDir = () => resolve(/* turbopackIgnore: true */ process.env.FLOWPLAN_DATA_DIR || "./data");
export const BACKUP_FILE = /^flowplan-[\d-]+\.sqlite(\.enc)?$/;
export type BackupFormat = "sqlite";
export const backupName = (now: number, encrypted: boolean, _format: BackupFormat = "sqlite") =>
  `flowplan-${new Date(now).toISOString().slice(0, 16).replace(/[:T]/g, "-")}.sqlite${encrypted ? ".enc" : ""}`;
export async function backupFormat(): Promise<BackupFormat> {
  return "sqlite";
}

export function beyondKeep(names: string[], keep: number) {
  const sorted = [...names].sort();
  return sorted.slice(0, Math.max(0, sorted.length - Math.max(1, keep)));
}

export function copyPath() {
  const tmp = resolve(dataDir(), "tmp");
  mkdirSync(tmp, { recursive: true });
  return resolve(tmp, `backup-${id()}.sqlite`);
}

export async function databaseCopy(now: number, copy: string) {
  const encrypted = encryptionEnabled();
  await snapshotDatabase(copy);
  if (encrypted) writeFileSync(copy, seal(readFileSync(copy)));
  return { copy, name: backupName(now, encrypted, "sqlite"), encrypted, format: "sqlite" as const, bytes: statSync(copy).size };
}
