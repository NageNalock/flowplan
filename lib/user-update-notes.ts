// Release-notes popup disabled for personal control center.
import type { Identity } from "./types";
import type { UpdateNotesBoot, UpdateNotesLevel } from "./update-notes-pref";

export async function userUpdateNotes(_user: Identity, _options: Record<string, unknown> = {}): Promise<UpdateNotesBoot> {
  return { level: "never" };
}
export async function setUserUpdateNotes(_user: Identity, _input: unknown): Promise<{ level: UpdateNotesLevel }> {
  return { level: "never" };
}
export async function adminSetUpdateNotes(_input: unknown): Promise<{ level: UpdateNotesLevel | null }> {
  return { level: "never" };
}
export function recentReleaseNotes(_options?: unknown) {
  return { notes: [], changelog: "" };
}
export async function markSeen(_userId: string, _version?: string) {}
