// Compact no-op E2EE shim (replaced by custom #privacy owner vault).
import { HttpError } from "./auth";
import type { Identity, Page, Space } from "./types";

export const ENCRYPTED_TITLE = "Verschlüsselte Seite";
export const PLAINTEXT_REFUSED = "Für verschlüsselte Seiten nicht verfügbar.";
export const E2EE_GENERATION = "e2ee";

export type SpaceFlags = Space & { encrypted?: number; key_version?: number; encrypt_titles?: number; rotate_pending?: number };

export async function encryptedSpace(_spaceId: string | null | undefined): Promise<SpaceFlags | null> {
  return null;
}
export async function isEncryptedPage(_page: Pick<Page, "space_id"> | null | undefined): Promise<boolean> {
  return false;
}
export async function requirePlaintext(_page: Pick<Page, "space_id"> | null | undefined): Promise<void> {}
export async function requirePlaintextSpace(_space: Pick<Space, "id"> | null | undefined): Promise<void> {}
export async function encryptedPageIds(_workspaceId: string): Promise<Set<string>> {
  return new Set();
}
export async function metadataOnly<T extends Record<string, unknown> & { pageId?: string }>(data: T): Promise<T> {
  return data;
}
export async function guardEncryptedCommand(_action: string, _b: Record<string, unknown>): Promise<void> {}
export async function identityOf(_userId: string) {
  return null;
}
export async function makeSpaceEncrypted(_user: Identity, _spaceId: string, _input: unknown): Promise<void> {
  throw new HttpError(400, "Verschlüsselte Bereiche sind deaktiviert.");
}
export async function afterEncryptedPageCreate(_pageId: string, _input: Record<string, unknown>): Promise<void> {}
export async function spaceKeys(_user: Identity, _spaceId: string) {
  throw new HttpError(404, "Bereich nicht gefunden.");
}
export async function documentLog(_user: Identity, _pageId: string, _after: number) {
  throw new HttpError(404, "Keine verschlüsselte Seite.");
}
export async function e2eeCommand(_user: Identity, _action: string, _b: Record<string, unknown>, _afterCommit: (() => void)[]): Promise<unknown> {
  throw new HttpError(400, "Verschlüsselte Bereiche sind deaktiviert.");
}
export async function encryptedPageData(_user: Identity, page: Page) {
  return {
    page,
    role: "owner" as const,
    encrypted: null,
    images: [],
    files: [],
    publication: null,
    shareLinks: [],
    comments: [],
    snapshots: [],
    present: [],
    backlinks: [],
    html: "",
    state: null,
    generation: E2EE_GENERATION,
  };
}
export async function encryptedArchive(_user: Identity, _spaceId: string) {
  throw new HttpError(404, "Bereich nicht gefunden.");
}
