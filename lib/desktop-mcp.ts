// The desktop uses its signed-in session. Reuse the workspace tools and the
// ordinary commands so writes keep their familiar permissions and history.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { activeUserFromRequest, appUrl, HttpError } from "./auth";
import { command, database, pageData } from "./api";
import { blockPreview } from "./block-links";
import { field, view } from "./database-schema";
import { filterGroupSchema } from "./database-filters";
import { automationSchema, type Automation } from "./database-settings-schema";
import { all, one } from "./db";
import { jsonHtml } from "./document-server";
import { requirePlaintext } from "./e2ee-server";
import { readableFile } from "./file-access";
import { readableDatabase } from "./field-access";
import { inlineThreads } from "./inline-comments";
import { commentAnchorSchema } from "./inline-comment-types";
import { requireUnlocked } from "./journal-extras";
import { bindDailyTodosToHome } from "./daily-todos";
import {
  appendHtmlToPage, describeMcpTool, pageLink, plainLinks, queryDatabase, readDesktopPage, thirdPartyAnswer, workspaceMcpModule, workspaceMcpTool, type Tool,
} from "./mcp";
import { moduleOff, modulesOff } from "./instance-modules";
import { pageFiles } from "./page-covers";
import { coverSchema, pageIconSchema } from "./page-appearance";
import { pageMetaFor } from "./page-properties-server";
import { requireMember, requirePage } from "./permissions";
import { recordBacklinks } from "./relation-backlinks";
import { requireRow, rowDocumentData } from "./row-documents";
import { hiddenFileIds } from "./row-files";
import { textBacklinks } from "./text-backlinks";
import { databaseVersion, rowSnapshotChanges, snapshotChanges } from "./version-history";
import { htmlToMarkdown } from "./markdown";
import type { Identity, Page } from "./types";

const id = z.uuid();
const block = z.union([z.string().regex(/^[\w-]{1,64}$/), z.number().int().min(0)]);
const offset = z.number().int().min(0).max(100000).optional();
const fields = z.array(field).min(1).max(80);
const views = z.array(view).min(1).max(30);
const properties = z.record(z.string(), z.unknown());
export const desktopScope = z.object({ workspaceId: id.optional(), spaceId: id.optional() });
export type DesktopScope = z.infer<typeof desktopScope>;

function tool<T extends z.ZodObject>(
  name: string, description: string, input: T,
  run: (user: Identity, args: z.infer<T>) => unknown,
  options: { write?: boolean; destructive?: boolean; thirdParty?: boolean } = {},
): Tool {
  return { name, title: name.replaceAll("_", " "), description, input, run, write: false, ...options };
}
const shared = (name: string) => workspaceMcpTool(name)!;
const documentInput = z.object({
  pageId: id,
  scope: z.enum(["full", "outline", "section", "range"]).optional(),
  section: z.string().min(1).max(500).optional(),
  occurrence: z.number().int().min(1).optional(),
  startBlock: block.optional(),
  endBlock: block.optional(),
  offset,
  limit: z.number().int().min(1).max(200000).optional(),
});
const schemaInput = z.object({ fields: fields.optional(), views: views.optional() });
const linkInput = z.object({
  target: z.string().min(1).max(2000),
  kind: z.enum(["page", "record", "view", "block"]).optional(),
  pageId: id.optional().describe("Owning page for a view ID or a block ID."),
  recordId: id.optional().describe("When resolving a block inside a record's document."),
});

async function scopedPage(user: Identity, pageId: string) {
  const page = await requirePage(user, pageId);
  await requireUnlocked(user, page);
  await requirePlaintext(page);
  return page;
}

async function getDatabase(user: Identity, databaseId: string) {
  const page = await scopedPage(user, databaseId);
  if (page.kind !== "database") throw new HttpError(400, "This page is not a database.");
  const schema = await readableDatabase(user, page, await database(page.id));
  return {
    id: page.id, title: page.title, url: pageLink(page.id), workspaceId: page.workspace_id, spaceId: page.space_id,
    version: schema.version, fields: schema.fields, views: schema.views,
  };
}

async function configureDatabase(user: Identity, args: z.infer<typeof schemaInput> & { databaseId: string; version?: number }) {
  const current = await getDatabase(user, args.databaseId);
  if (args.fields || args.views)
    await command(user, {
      action: "database.update", pageId: args.databaseId, version: args.version ?? current.version,
      fields: args.fields ?? current.fields, views: args.views ?? current.views,
    });
  return await getDatabase(user, args.databaseId);
}

type LinkTarget = { pageId: string; recordId?: string; viewId?: string; blockId?: string };
function linkTarget(raw: string): LinkTarget {
  try {
    const url = new URL(raw, appUrl());
    if (url.protocol === "flowplan:" && url.hostname === "open") return linkTarget(url.searchParams.get("url") || "");
    if (url.protocol === "flowplan:" && url.hostname === "page") return { pageId: id.parse(url.pathname.slice(1)) };
    if (url.origin !== new URL(appUrl()).origin) throw new Error("Different instance");
    const hash = new URLSearchParams(url.hash.slice(1));
    const find = (key: string) => hash.get(key) || url.searchParams.get(key) || undefined;
    return {
      pageId: id.parse(find("page")),
      recordId: id.optional().parse(find("row")),
      viewId: z.string().max(100).optional().parse(find("view")),
      blockId: z.string().regex(/^[\w-]{1,64}$/).optional().parse(find("block")),
    };
  } catch {
    throw new HttpError(400, "Provide a Flowplan URL or page ID for this instance.");
  }
}
async function targetOf({ target, kind, pageId, recordId }: z.infer<typeof linkInput>): Promise<LinkTarget> {
  if (kind === "block" || kind === "view") {
    if (!pageId) throw new HttpError(400, "Specify the page ID for a block or view ID.");
    if (kind === "block") return { pageId, recordId, blockId: z.string().regex(/^[\w-]{1,64}$/).parse(target) };
    return { pageId, viewId: z.string().max(100).parse(target) };
  }
  if (!id.safeParse(target).success) return linkTarget(target);
  if (kind !== "page" && (kind === "record" || !(await one("SELECT id FROM pages WHERE id=?", target)))) {
    const row = await one<{ page_id: string }>("SELECT page_id FROM rows WHERE id=?", target);
    if (!row) throw new HttpError(404, "Page or record not found.");
    return { pageId: row.page_id, recordId: target };
  }
  return { pageId: target };
}

const tools = [
  shared("list_workspaces"),
  { ...shared("list_pages"), input: shared("list_pages").input.extend({ parentId: id.nullable().optional(), offset, limit: z.number().int().min(1).max(500).default(100) }) },
  { ...shared("search"), input: shared("search").input.extend({ offset, limit: z.number().int().min(1).max(50).default(25) }) },
  tool("resolve_link", "Resolve a Flowplan URL or ID. For a bare view or block ID, pass its kind and pageId.", linkInput, async (user, args) => {
    const target = await targetOf(args);
    const page = await scopedPage(user, target.pageId);
    if (target.recordId) await requireRow(user, page.id, target.recordId);
    if (target.viewId && !(await getDatabase(user, page.id)).views.some((view) => view.id === target.viewId)) throw new HttpError(404, "View not found.");
    if (target.blockId && !(await blockPreview(user, page.id, target.blockId, target.recordId)).found) throw new HttpError(404, "Block not found.");
    const suffix = new URLSearchParams();
    if (target.recordId) suffix.set("row", target.recordId);
    if (target.viewId) suffix.set("view", target.viewId);
    if (target.blockId) suffix.set("block", target.blockId);
    return {
      ...target, id: target.blockId ?? target.recordId ?? target.viewId ?? page.id,
      kind: target.blockId ? "block" : target.recordId ? "record" : target.viewId ? "view" : page.kind,
      title: page.title, workspaceId: page.workspace_id, spaceId: page.space_id, parentId: page.parent_id,
      parentRowId: page.parent_row_id, url: pageLink(page.id) + (suffix.size ? "&" + suffix : ""),
    };
  }, { thirdParty: true }),
  tool("read_page", "Read a page as Markdown, or read its outline, a section or a top-level block range. Returns a document revision. Follow nextOffset for large responses.", documentInput,
    async (user, args) => {
      const value = await readDesktopPage(user, args);
      const page = await scopedPage(user, args.pageId);
      return { ...value, properties: await pageMetaFor(page) };
    }, { thirdParty: true }),
  { ...shared("create_page"), input: shared("create_page").input.extend({ pageId: id.optional() }) },
  shared("append_to_page"),
  tool("embed_database", "Append a linked database to a document. Specify saved view IDs to choose their order.", z.object({
    pageId: id, databaseId: id, viewIds: z.array(z.string().min(1).max(100)).min(1).max(30).optional(),
  }), async (user, { pageId, databaseId, viewIds }) => {
    const [host, source] = await Promise.all([scopedPage(user, pageId), getDatabase(user, databaseId)]);
    if (host.workspace_id !== source.workspaceId) throw new HttpError(400, "The document and database must be in the same workspace.");
    const ids = viewIds ? [...new Set(viewIds)] : source.views.map((view) => view.id);
    const selected = ids.map((id) => {
      const view = source.views.find((view) => view.id === id);
      if (!view) throw new HttpError(404, "View not found.");
      return view;
    });
    const blockId = randomUUID();
    const html = jsonHtml({ type: "doc", content: [{
      type: "linkedDatabase", attrs: { id: blockId, source: databaseId, views: JSON.stringify(selected), version: "1" },
    }] });
    return { ...await appendHtmlToPage(user, { pageId, html }), blockId };
  }, { write: true }),
  tool("set_home_daily_todos", "Bind a daily TODO calendar database to the signed-in user's home screen.", z.object({
    workspaceId: id, databaseId: id, title: z.string().trim().min(1).max(60).optional(), replaceDefault: z.boolean().optional(),
  }), async (user, { workspaceId, databaseId, title, replaceDefault }) => {
    await bindDailyTodosToHome(user, { workspaceId, pageId: databaseId, title, replaceDefault });
    return { workspaceId, databaseId };
  }, { write: true }),
  {
    ...shared("update_page"),
    description: "Update a page title, icon or Markdown. Use section, startBlock and endBlock, or afterBlock to edit part of it. Blocks are IDs or zero-based top-level positions. Use the revision from read_page.",
    input: shared("update_page").input.extend({ startBlock: block.optional(), endBlock: block.optional(), afterBlock: block.optional() }),
  },
  tool("set_page_properties", "Change a page cover, tags or property values. Use null to clear a property.", z.object({
    pageId: id, cover: coverSchema.optional(), icon: pageIconSchema.optional(), title: z.string().trim().min(1).max(500).optional(),
    tags: z.array(z.string().max(200)).max(200).optional(), values: properties.optional(),
  }), async (user, { pageId, tags, values, ...patch }) => {
    if (Object.keys(patch).length) await command(user, { action: "page.update", pageId, patch });
    if (tags || values) await command(user, { action: "page.properties", pageId, tags, values });
    return { id: pageId, url: pageLink(pageId) };
  }, { write: true }),
  shared("move_page"),
  tool("copy_page", "Duplicate a page or database using Flowplan's copy operation.", z.object({ pageId: id }),
    async (user, args) => {
      const result = await command(user, { action: "page.duplicate", ...args }) as { id: string };
      return { ...result, url: pageLink(result.id) };
    }, { write: true }),
  shared("trash_page"),
  tool("restore_page", "Restore a page or database from the trash.", z.object({ pageId: id }),
    (user, args) => command(user, { action: "page.restore", ...args }), { write: true }),

  tool("get_database", "Read the full database schema and saved views.", z.object({ databaseId: id }),
    (user, args) => getDatabase(user, args.databaseId), { thirdParty: true }),
  tool("get_view", "Read one saved database view and its current configuration.", z.object({ databaseId: id, viewId: z.string().min(1).max(100) }),
    async (user, { databaseId, viewId }) => {
      const schema = await getDatabase(user, databaseId);
      const view = schema.views.find((value) => value.id === viewId);
      if (!view) throw new HttpError(404, "View not found.");
      return { databaseId, version: schema.version, view, url: schema.url + "&view=" + encodeURIComponent(viewId) };
    }, { thirdParty: true }),
  tool("create_database", "Create a database with fields and views. Use stable field and view IDs to refer to them in later calls.", schemaInput.extend({
    workspaceId: id, spaceId: id, pageId: id.optional(), parentId: id.optional(), parentRowId: id.optional(),
    title: z.string().trim().min(1).max(500),
  }), async (user, { fields, views, ...args }) => {
    const exists = args.pageId && await one("SELECT id FROM pages WHERE id=?", args.pageId);
    const { id } = await command(user, { action: "page.create", ...args, kind: "database", databaseKind: "empty" }) as { id: string };
    const schema = exists ? await getDatabase(user, id) : await configureDatabase(user, { databaseId: id, fields, views });
    return { id, databaseId: id, url: schema.url, version: schema.version };
  }, { write: true }),
  tool("configure_database", "Replace the specified fields or views configuration. Omit a collection to keep it. Use the version from get_database for concurrent edits.",
    schemaInput.extend({ databaseId: id, version: z.number().int().optional() }),
    async (user, args) => {
      const { id, url, version } = await configureDatabase(user, args);
      return { id, url, version };
    }, { write: true }),
  tool("set_view", "Create or update a saved view by ID, including filters, sorts, grouping and field visibility.", z.object({
    databaseId: id, version: z.number().int().optional(), view,
  }), async (user, args) => {
    const current = await getDatabase(user, args.databaseId);
    const views = current.views.some((v) => v.id === args.view.id)
      ? current.views.map((v) => v.id === args.view.id ? args.view : v)
      : [...current.views, args.view];
    const schema = await configureDatabase(user, { databaseId: args.databaseId, version: args.version ?? current.version, views: views as z.infer<typeof view>[] });
    return { id: args.view.id, databaseId: args.databaseId, version: schema.version, url: schema.url + "&view=" + encodeURIComponent(args.view.id) };
  }, { write: true }),
  tool("save_record_template", "Save a record as a template, optionally making it the database default.", z.object({
    databaseId: id, recordId: id, name: z.string().trim().min(1).max(120), makeDefault: z.boolean().optional(),
  }), async (user, { databaseId, recordId, name, makeDefault }) => {
    const template = await command(user, { action: "row.template.save", pageId: databaseId, rowId: recordId, name }) as { id: string };
    if (makeDefault)
      await command(user, { action: "row.template.default", pageId: databaseId, templateId: template.id, enabled: true });
    return { databaseId, templateId: template.id };
  }, { write: true }),
  tool("set_database_automation", "Create or update a database automation by its ID, including a schedule that creates records from a template.", z.object({
    databaseId: id, automation: automationSchema.omit({ createdBy: true, since: true, workflow: true }),
  }), async (user, { databaseId, automation }) => {
    await scopedPage(user, databaseId);
    const { settings } = await database(databaseId);
    const automations = [...(settings?.automations ?? []).filter((rule) => rule.id !== automation.id), automation];
    await command(user, { action: "database.settings", pageId: databaseId, settings: { automations } });
    return { databaseId, automationId: automation.id };
  }, { write: true }),
  tool("query_database", "Query records with paging, a saved view, structured filters, sort rules and a selection of fields.", z.object({
    databaseId: id,
    query: z.string().max(200).optional(),
    viewId: z.string().max(100).optional(),
    offset,
    limit: z.number().int().min(1).max(200).optional(),
    fields: z.array(z.string().max(200)).max(80).optional(),
    // The domain parser also accepts legacy representations. Advertise plain
    // JSON here, then parse it with the same validator as the browser.
    filterGroup: z.record(z.string(), z.unknown()).optional(),
    sorts: z.array(z.object({ field: z.string().max(200), direction: z.enum(["asc", "desc"]) })).max(30).optional(),
  }), (user, args) => queryDatabase(user, { ...args, structured: true, filterGroup: args.filterGroup ? filterGroupSchema.parse(args.filterGroup) : undefined }),
    { thirdParty: true }),
  shared("get_record"),
  { ...shared("create_record"), input: shared("create_record").input.extend({ recordId: id.optional() }) },
  shared("update_record"),
  shared("trash_record"),
  tool("restore_record", "Restore a record from the trash of this database.", z.object({ databaseId: id, trashId: id }),
    async (user, { databaseId, trashId }) => {
      const entry = await one<{ page_id: string }>("SELECT page_id FROM row_trash WHERE id=?", trashId);
      if (entry?.page_id !== databaseId) throw new HttpError(404, "Trashed record not found in this database.");
      return await command(user, { action: "row.trash.restore", trashId });
    }, { write: true }),
  tool("list_trashed_records", "List records available for restoration in the workspace.", z.object({ workspaceId: id, databaseId: id.optional() }),
    async (user, { workspaceId, databaseId }) => {
      const { listRowTrash } = await import("./row-trash");
      const records = await listRowTrash(user, workspaceId);
      return { records: databaseId ? records.filter((r) => r.pageId === databaseId) : records };
    }, { thirdParty: true }),
  tool("list_trashed_pages", "List pages and databases this account can restore.", z.object({ workspaceId: id, spaceId: id.optional() }),
    async (user, { workspaceId, spaceId }) => {
      await requireMember(user, workspaceId);
      const data = await (await import("./api")).bootstrap(user, workspaceId);
      return { pages: data.pages.filter((page) => page.deleted_at && (!spaceId || page.space_id === spaceId)).map((page) => ({
        id: page.id, title: page.title, kind: page.kind, spaceId: page.space_id, parentId: page.parent_id, deletedAt: page.deleted_at,
      })) };
    }, { thirdParty: true }),
  tool("list_members", "Find workspace members by name, email or ID for person fields and mentions.", z.object({
    workspaceId: id, query: z.string().max(200).optional(), offset, limit: z.number().int().min(1).max(200).default(50),
  }), async (user, args) => {
    await requireMember(user, args.workspaceId);
    const people = (await all<{ id: string; name: string; email: string }>(
      "SELECT u.id,u.name,u.email FROM users u JOIN members m ON m.user_id=u.id WHERE m.workspace_id=? ORDER BY u.name,u.id", args.workspaceId,
    )).filter((person) => !args.query || [person.id, person.name, person.email].some((value) => value.toLowerCase().includes(args.query!.toLowerCase())));
    const start = args.offset ?? 0, end = start + args.limit;
    return { members: people.slice(start, end), nextOffset: end < people.length ? end : null };
  }, { thirdParty: true }),
  tool("get_backlinks", "Read links pointing to a page or a database record.", z.object({ pageId: id, recordId: id.optional() }),
    async (user, { pageId, recordId }) => ({
      backlinks: recordId ? await recordBacklinks(user, pageId, recordId) : await textBacklinks(user, await scopedPage(user, pageId)),
    }), { thirdParty: true }),
  tool("list_attachments", "List the readable attachments of a page or database.", z.object({ pageId: id }),
    async (user, { pageId }) => {
      const page = await scopedPage(user, pageId);
      return { files: await pageFiles(pageId, await hiddenFileIds(user, page)) };
    }, { thirdParty: true }),

  tool("list_comments", "Read page or record comments and inline discussions.", z.object({ pageId: id, recordId: id.optional() }),
    async (user, { pageId, recordId }) => {
      const page = await scopedPage(user, pageId);
      if (recordId) await requireRow(user, pageId, recordId);
      const data = await pageData(user, pageId, { presence: false });
      return {
        comments: ("comments" in data ? data.comments : []).filter((comment) => (comment.row_id || undefined) === recordId),
        threads: page.kind === "document" || recordId ? await inlineThreads(user, pageId, recordId) : [],
      };
    }, { thirdParty: true }),
  tool("create_comment", "Comment on a page or record, start a discussion with a document anchor, or reply with a thread ID.", z.object({
    pageId: id, recordId: id.optional(), threadId: id.optional(), anchor: commentAnchorSchema.optional(),
    body: z.string().trim().min(1).max(5000), messageId: id.optional(),
  }), (user, { pageId, recordId: rowId, threadId, anchor, body, messageId }) => {
    const target = { pageId, rowId, body };
    if (!anchor && !threadId) return command(user, { action: "comment.create", ...target });
    const message = { ...target, threadId: threadId ?? crypto.randomUUID(), messageId: messageId ?? crypto.randomUUID() };
    return command(user, anchor ? { action: "thread.create", ...message, anchor } : { action: "thread.reply", ...message });
  }, { write: true }),
  tool("resolve_comment", "Resolve or reopen a comment or inline thread. Pass the thread version if targeting a thread.", z.object({
    pageId: id, recordId: id.optional(), commentId: id, thread: z.boolean().optional(), version: z.number().int().optional(), resolved: z.boolean(),
  }), (user, { pageId, recordId: rowId, commentId, thread, version, resolved }) => command(user, thread
    ? { action: "thread.resolve", pageId, rowId, threadId: commentId, version, resolved }
    : { action: "comment.resolve", pageId, commentId, resolved }), { write: true }),
  tool("list_versions", "List versions saved by Flowplan for a page, database, or record document.", z.object({ pageId: id, recordId: id.optional() }),
    async (user, { pageId, recordId }) => {
      await scopedPage(user, pageId);
      if (recordId) return { versions: (await rowDocumentData(user, pageId, recordId)).snapshots };
      return { versions: await all("SELECT id,title,created_at,kind FROM snapshots WHERE page_id=? ORDER BY created_at DESC,seq DESC LIMIT 50", pageId) };
    }, { thirdParty: true }),
  tool("compare_versions", "Read changes from a saved version to the current content or another version.", z.object({
    pageId: id, recordId: id.optional(), versionId: id, against: id.optional(),
  }), async (user, { pageId, recordId, versionId, against }) => {
    await scopedPage(user, pageId);
    return recordId ? await rowSnapshotChanges(user, pageId, recordId, versionId, against) : await snapshotChanges(user, pageId, versionId, against);
  }, { thirdParty: true }),
  tool("read_version", "Read a saved page or record document as Markdown, or the fields and records of a database version.", z.object({
    pageId: id, recordId: id.optional(), versionId: id, offset,
  }), async (user, { pageId, recordId, versionId, offset = 0 }) => {
    const page = await scopedPage(user, pageId);
    if (recordId) await requireRow(user, pageId, recordId);
    if (!recordId && page.kind === "database") {
      const { database, rows } = await databaseVersion(user, page, versionId);
      const end = offset + 100;
      return { id: versionId, fields: database.fields, rows: rows.slice(offset, end), truncated: end < rows.length, nextOffset: end < rows.length ? end : null };
    }
    const saved = recordId
      ? await one<{ html: string }>("SELECT html FROM row_snapshots WHERE id=? AND row_id=?", versionId, recordId)
      : await one<{ html: string }>("SELECT html FROM snapshots WHERE id=? AND page_id=?", versionId, pageId);
    if (!saved) throw new HttpError(404, "Version not found.");
    const markdown = htmlToMarkdown(saved.html || "", plainLinks);
    const end = offset + 200000;
    return { id: versionId, markdown: markdown.slice(offset, end), truncated: end < markdown.length, nextOffset: end < markdown.length ? end : null };
  }, { thirdParty: true }),
  tool("restore_version", "Restore a saved page, database, or record document version.", z.object({
    pageId: id, recordId: id.optional(), versionId: id,
  }), (user, { pageId, recordId: rowId, versionId: snapshotId }) => command(user, {
    action: rowId ? "row.snapshot.restore" : "snapshot.restore", pageId, rowId, snapshotId,
  }), { write: true, destructive: true }),
];
const registry = new Map(tools.map((tool) => [tool.name, tool]));
export const desktopTool = (name: string) => registry.get(name);

export async function desktopTools() {
  const off = await modulesOff();
  return tools.filter((value) => !off.includes(workspaceMcpModule(value)!)).map((value) => ({
    ...describeMcpTool(value),
    outputSchema: { type: "object" },
  }));
}

export async function desktopAccount(req: Request, expected?: string) {
  const user = await activeUserFromRequest(req);
  if (!user || user.apiScope || user.demo) throw new HttpError(401, "Sign in to the Flowplan desktop profile.");
  if (expected && user.id !== expected) throw new HttpError(409, "The signed-in account no longer matches this MCP connection.");
  return user;
}

export async function checkDesktopScope(scope: DesktopScope, target: { workspace_id: string; space_id: string }) {
  if ((scope.workspaceId && scope.workspaceId !== target.workspace_id) || (scope.spaceId && scope.spaceId !== target.space_id))
    throw new HttpError(403, "The resource is outside this connection's Flowplan scope.");
}

export async function checkDesktopPageScope(scope: DesktopScope, pageId: string) {
  if (!scope.workspaceId && !scope.spaceId) return;
  const page = await one<Pick<Page, "workspace_id" | "space_id">>("SELECT workspace_id,space_id FROM pages WHERE id=?", pageId);
  if (page) await checkDesktopScope(scope, page);
}

export async function desktopFile(user: Identity, scope: DesktopScope, fileId: string) {
  const file = await readableFile(user, fileId);
  if (file.page_id) {
    await scopedPage(user, file.page_id);
    await checkDesktopPageScope(scope, file.page_id);
  }
  return file;
}

export async function callDesktopTool(user: Identity, scope: DesktopScope, tool: Tool, input: unknown) {
  const module = workspaceMcpModule(tool);
  if (module && await moduleOff(module)) throw new HttpError(403, "This Flowplan feature is disabled.");
  const args = tool.input.parse(input ?? {}) as Record<string, unknown>;
  if (scope.workspaceId && args.workspaceId && args.workspaceId !== scope.workspaceId)
    throw new HttpError(403, "The workspace is outside this connection's Flowplan scope.");
  if (scope.spaceId && args.spaceId && args.spaceId !== scope.spaceId)
    throw new HttpError(403, "The space is outside this connection's Flowplan scope.");
  if (scope.workspaceId && typeof args.spaceId === "string") {
    const space = await one<{ workspace_id: string }>("SELECT workspace_id FROM spaces WHERE id=?", args.spaceId);
    if (space && space.workspace_id !== scope.workspaceId) throw new HttpError(403, "The space is outside this connection's Flowplan scope.");
  }
  if (scope.spaceId && ["list_pages", "search", "list_trashed_pages"].includes(tool.name)) args.spaceId = scope.spaceId;
  if (scope.spaceId && tool.name === "list_trashed_records" && !args.databaseId)
    throw new HttpError(400, "Specify a database in this connection's space.");
  for (const key of ["pageId", "databaseId", "parentId", "beforeId", "afterId"])
    if (typeof args[key] === "string" && !(key === "pageId" && ["create_page", "create_database"].includes(tool.name))) await checkDesktopPageScope(scope, args[key]);
  if (tool.name === "set_database_automation")
    for (const action of (args.automation as Automation).actions)
      if (action.type === "task" && action.database) await checkDesktopPageScope(scope, action.database);
  const result = await tool.run(user, args as never);
  const object = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : { result: result ?? { ok: true } };
  if (tool.name === "resolve_link") await checkDesktopScope(scope, { workspace_id: String(object.workspaceId), space_id: String(object.spaceId) });
  if (tool.name === "list_workspaces") {
    const workspaces = object.workspaces as { id: string; spaces: { id: string }[] }[];
    object.workspaces = workspaces.filter((w) => !scope.workspaceId || w.id === scope.workspaceId)
      .map((w) => ({ ...w, spaces: w.spaces.filter((s) => !scope.spaceId || s.id === scope.spaceId) }))
      .filter((w) => !scope.spaceId || w.spaces.length);
  }
  if (scope.spaceId && tool.name === "get_backlinks") {
    const pages = new Set((await all<{ id: string }>("SELECT id FROM pages WHERE space_id=?", scope.spaceId)).map((page) => page.id));
    object.backlinks = (object.backlinks as { pageId?: string; id?: string }[]).filter((link) => pages.has(link.pageId ?? link.id ?? ""));
  }
  return tool.thirdParty ? thirdPartyAnswer(object) : object;
}
