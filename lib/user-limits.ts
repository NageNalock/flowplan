// Single-owner personal instance: no multi-tenant per-user/per-group quotas.
import { z } from "zod";
import { one } from "./db";
import type { Identity } from "./types";

const nullableLimit = z.number().int().min(0).max(1_000_000).nullable().optional();
export const userLimitsSchema = z.object({
  storageMb: nullableLimit,
  workspaces: nullableLimit,
  uploadMb: nullableLimit,
});
export type UserLimits = z.infer<typeof userLimitsSchema>;
export const STORAGE_MODES = ["limit", "add"] as const;
export type StorageMode = (typeof STORAGE_MODES)[number];
export const groupLimitsSchema = userLimitsSchema.extend({ storageMode: z.enum(STORAGE_MODES).nullable().optional() });
export type GroupLimits = z.infer<typeof groupLimitsSchema>;
export const USER_LIMIT_FIELDS = ["storageMb", "workspaces", "uploadMb"] as const;
export type UserLimitField = (typeof USER_LIMIT_FIELDS)[number];
export type EffectiveLimits = Record<UserLimitField, number>;
export type LimitAddon = { group: string; mb: number };
export type LimitSource = { from: "user" | "group" | "default"; group: string | null; base?: number; addons?: LimitAddon[]; ignoredAddons?: LimitAddon[] };
export type GroupLimitRule = { target: string; limits: GroupLimits };

const UNLIMITED_UPLOAD_MB = 10_240;

export async function storedUserLimits(_userId: string): Promise<UserLimits> {
  return { storageMb: null, workspaces: null, uploadMb: null };
}
export async function groupLimitRules(): Promise<GroupLimitRule[]> {
  return [];
}
export function resolveUserLimits() {
  const effective: EffectiveLimits = { storageMb: 0, workspaces: 0, uploadMb: UNLIMITED_UPLOAD_MB };
  const sources: Record<UserLimitField, LimitSource> = {
    storageMb: { from: "default", group: null },
    workspaces: { from: "default", group: null },
    uploadMb: { from: "default", group: null },
  };
  return { effective, sources };
}
export async function userLimitDetails(_userId: string) {
  const r = resolveUserLimits();
  return { own: { storageMb: null, workspaces: null, uploadMb: null }, values: r.effective, ...r };
}
export async function effectiveUserLimits(_userId: string): Promise<EffectiveLimits> {
  return { storageMb: 0, workspaces: 0, uploadMb: UNLIMITED_UPLOAD_MB };
}
export async function setUserLimits(_userId: string, _input: unknown) {
  return { storageMb: null, workspaces: null, uploadMb: null };
}
export const userBytes = async (userId: string) =>
  Number((await one<{ total: number }>("SELECT COALESCE(sum(size),0) total FROM files WHERE uploaded_by=?", userId))?.total || 0);
export const ownedWorkspaces = async (userId: string) =>
  Number((await one<{ n: number }>("SELECT count(*) n FROM members WHERE user_id=? AND role='owner'", userId))?.n || 0);
export async function maxUploadMbFor(_user: Pick<Identity, "id" | "isAdmin">) {
  return UNLIMITED_UPLOAD_MB;
}
export async function enforceUserStorage(_user: Pick<Identity, "id" | "isAdmin">, _addBytes: number) {}
export async function userStorageCheckpoint(_user: Pick<Identity, "id" | "isAdmin">) {
  return async () => {};
}
export async function assertMayCreateWorkspace(_user: Pick<Identity, "id" | "isAdmin">) {}
export async function usersUsage() {
  return new Map<string, { bytes: number; workspaces: number }>();
}
export async function setGroupLimits(_actorId: string, _raw: unknown) {
  return [] as GroupLimitRule[];
}
export async function groupLimitsView() {
  return { groups: [] as { key: string; name: string; source: string; members: number }[], rules: [] as GroupLimitRule[] };
}
export type GroupLimitsView = Awaited<ReturnType<typeof groupLimitsView>>;
export async function limitGroupNames(_keys: string[]) {
  return new Map<string, string>();
}
