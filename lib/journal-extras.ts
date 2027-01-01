// Compact no-op journal shim (built-in Journal replaced by custom #home daily control center).
import { z } from "zod";
import type { Identity, Page } from "./types";

export const trackerSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().trim().min(1).max(40),
  kind: z.enum(["mood", "scale", "number", "check"]),
  unit: z.string().trim().max(12).optional(),
});
export type Tracker = z.infer<typeof trackerSchema>;
export const defaultTrackers = (): Tracker[] => [];
export const TEMPLATE_LIMIT = 50_000;

export const journalOptionsSchema = z.object({
  place: z.boolean().default(true),
  events: z.boolean().default(true),
  completed: z.boolean().default(true),
  keepCompleted: z.boolean().default(false),
  create: z.enum(["auto", "write"]).default("auto"),
  sidebar: z.string().default("months"),
  carried: z.enum(["top", "end", "heading"]).default("top"),
  carriedHeading: z.string().trim().max(200).default(""),
  carry: z.enum(["move", "copy"]).default("move"),
  dayTitleFormat: z.string().default("long"),
  dayTitleCustom: z.string().trim().max(120).default(""),
});
export type JournalOptions = z.infer<typeof journalOptionsSchema>;
export type EntryData = { values: Record<string, number | boolean>; place: string; lat: number | null; lon: number | null };

export const LOCKED_NOTICE = "Dieses Journal ist gesperrt.";
export const PIN_JOURNAL_NOT_SHARED = "Ein Journal mit PIN lässt sich nicht freigeben oder veröffentlichen.";
export const JOURNAL_RESET_STEP_UP = "Bitte bestätige das Zurücksetzen der PIN zur Sicherheit noch einmal.";

export async function journalSettings(_journalId: string) {
  return {
    template: "",
    trackers: [] as Tracker[],
    locked: false,
    icsUrl: "",
    options: journalOptionsSchema.parse({}),
  };
}
export async function journalSidebarModes(_workspaceId: string): Promise<Record<string, string>> {
  return {};
}
export async function journalDayTitleFormats(_workspaceId: string) {
  return { formats: {} as Record<string, string>, patterns: {} as Record<string, string> };
}
export const journalDayTitlePattern = async (_journalId: string) => "";
export async function journalOf(_page: Page): Promise<Page | null> {
  return null;
}
export async function dayEntry(_dayId: string): Promise<EntryData> {
  return { values: {}, place: "", lat: null, lon: null };
}
export async function hasEntryData(_dayId: string) {
  return false;
}
export function plainText(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;|&#39;/g, " ").replace(/\s+/g, " ").trim();
}
export async function inPinJournal(_page: Pick<Page, "id">) {
  return false;
}
export async function pinJournalPageIds(_workspaceId: string): Promise<Set<string>> {
  return new Set();
}
export async function lockingJournal(_user: Identity, _page: Page): Promise<string | null> {
  return null;
}
export async function journalLocked(_user: Identity, _page: Page) {
  return false;
}
export async function requireUnlocked(_user: Identity, _page: Page) {}
export async function lockedNotification() {
  return async (_n: { user_id?: string; page_id: string | null; kind: string | null }, _userId?: string) => false;
}
export async function lockedPageIds(_user: Identity, _workspaceId: string): Promise<Set<string>> {
  return new Set();
}
export const pinAttemptKey = (user: Pick<Identity, "id">, journalId: string) => `pin:${user.id}:${journalId}`;
