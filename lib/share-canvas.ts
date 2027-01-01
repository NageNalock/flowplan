import { kindModule, requireModule } from "./instance-modules";
import { z } from "zod";
import { all, one, transaction, audit } from "./db";
import { HttpError } from "./auth";
import { publicPage } from "./publication";
import { isEncryptedPage } from "./e2ee-server";
import { limitLiveChanges, limitShareRequests } from "./shared-content";
import { GUEST_LIVE_MB, takeAnonymousBudget } from "./anonymous-budget";
import { pageInkDocs, pageInkState, writePageInk } from "./page-ink-store";
import { emptyInk, inkFiles } from "./ink/model";
import { createNotebook, notebookCommand, notebookOutline, notebookPaper, notebookSheets, type NotebookSheet } from "./notebook";
import type { Identity } from "./types";

type Kind = "whiteboard" | "notebook";

export async function canvasAccess(token: string, pageId: string, kind: Kind, write = false) {
  const context = await publicPage(token, pageId);
  if (context.role !== "editor") throw new HttpError(403, "Dieser Link erlaubt keine Live-Bearbeitung.");
  const page = context.page;
  if (page.kind !== kind) throw new HttpError(400, "Kein Notizbuch.");
  await requireModule(kindModule(kind));
  if (await isEncryptedPage(page)) throw new HttpError(409, "Für verschlüsselte Seiten nicht verfügbar.");
  if (write && page.locked) throw new HttpError(409, "Diese Seite ist gesperrt.");
  return { page, shared: new Set(context.pages.map((p) => p.id)) };
}

export async function guestName(token: string) {
  const link =
    (await one<{ name: string }>("SELECT name FROM share_links WHERE token=?", token)) ||
    (await one<{ name: string }>("SELECT name FROM record_shares WHERE token=?", token));
  return link?.name ? `Gast · ${link.name}`.slice(0, 100) : "Gast";
}

const sheetsForGuests = (sheets: NotebookSheet[], shared: Set<string>): NotebookSheet[] =>
  sheets.map((sheet) => {
    if (!sheet.links) return sheet;
    const links = sheet.links.filter((l) => "sheet" in l.target || shared.has(l.target.page));
    const { links: _all, ...rest } = sheet;
    return links.length ? { ...rest, links } : rest;
  });

export async function sharedNotebook(token: string, pageId: string) {
  const { page, shared } = await canvasAccess(token, pageId, "notebook");
  const inks = await pageInkDocs(page.id);
  const sheets = await notebookSheets(page.id);
  return {
    paper: await notebookPaper(page.id),
    sheets: sheetsForGuests(sheets, shared).map((sheet) => {
      const ink = inks.get(sheet.id);
      return { ...sheet, ink: ink?.doc ?? emptyInk(), version: ink?.version ?? 0 };
    }),
    canEdit: !page.locked,
    outline: await notebookOutline(page.id, sheets),
  };
}
export async function sharedInkVersions(token: string, pageId: string) {
  const { page } = await canvasAccess(token, pageId, "notebook");
  return Object.fromEntries((await all<{ surface: string; version: number }>("SELECT surface,version FROM page_ink WHERE page_id=?", page.id)).map((r) => [r.surface, r.version]));
}
export async function sharedInk(token: string, pageId: string, surface: string) {
  const { page } = await canvasAccess(token, pageId, "notebook");
  const state = await pageInkState(page, surface, !page.locked);
  return { doc: state.doc, version: state.version, canEdit: state.canEdit };
}
export async function saveSharedInk(token: string, pageId: string, surface: string, input: unknown) {
  return await transaction(async () => {
    const { page } = await canvasAccess(token, pageId, "notebook", true);
    await limitLiveChanges(token);
    await takeAnonymousBudget(`live:${token}`, JSON.stringify(input ?? null).length, GUEST_LIVE_MB);
    const files = new Set<string>();
    for (const ink of (await pageInkDocs(page.id)).values()) for (const file of inkFiles(ink.doc)) files.add(file.toLowerCase());
    const body = (input && typeof input === "object" ? input : {}) as { base?: unknown; doc?: unknown };
    const result = await writePageInk(page, surface, { base: body.base, doc: body.doc, knows: ["image"] }, { id: null, audit: "guest", files });
    return result;
  });
}
const GUEST = { id: "guest", name: "Gast", email: "", groups: [], isAdmin: false, disabled: 0, created_at: "" } as unknown as Identity;
const commandInput = z.object({
  pageId: z.uuid(),
  op: z.enum(["sheet.add", "sheet.duplicate", "sheet.delete", "sheet.move"]),
  after: z.string().max(40).nullable().optional(),
  at: z.literal("start").optional(),
  sheetId: z.string().max(40).optional(),
  order: z.array(z.string().max(40)).max(2000).optional(),
});
export async function sharedNotebookCommand(token: string, input: unknown) {
  const b = commandInput.parse(input);
  return await transaction(async () => {
    const { page, shared } = await canvasAccess(token, b.pageId, "notebook", true);
    await limitShareRequests(token);
    await createNotebook(page.id);
    const result = await notebookCommand(GUEST, page, `notebook.${b.op}`, {
      ...(b.after !== undefined ? { after: b.after } : {}),
      ...(b.at ? { at: b.at } : {}),
      ...(b.sheetId ? { sheetId: b.sheetId } : {}),
      ...(b.order ? { order: b.order } : {}),
    });
    await audit("guest", "share.notebook", page.id, b.op);
    return { ...result, sheets: sheetsForGuests(result.sheets, shared) };
  });
}
