import { parseDocument } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import { z } from "zod";
import { all, id, nowText, one, run } from "./db";
import { HttpError } from "./auth";
import { command, database } from "./api";
import { pageRole, requireMember, requirePage } from "./permissions";
import { hiddenRowIds } from "./row-access";
import { ensureRowDocument, replaceRowDocument, requireRow } from "./row-documents";
import { cleanHtml, escaped, htmlState } from "./document-server";
import { markdownToHtml } from "./markdown-import";
import { isEncryptedPage } from "./e2ee-server";
import { journalLocked, requireUnlocked } from "./journal-extras";
import { indexPageTasks, reindexRowTasks } from "./doc-tasks";
import { homeLayout, saveHomeLayout } from "./home-layout";
import { makeWidget } from "./home-layout-schema";
import { quickAddDailyTodo } from "./daily-todos";
import { DEFAULT_DAILY_CATEGORIES_EN, DEFAULT_DAILY_CATEGORIES_ZH, type DailyCategory } from "./daily-categories";
import { ct } from "./content-locale";
import type { Identity, Page, Row } from "./types";

export type QuickMemoImage = {
  src: string;
  alt: string;
};

export type QuickMemoDriveRef = {
  id: string;
  name: string;
  href: string;
};

export type QuickMemoItem = {
  id: string;
  title: string;
  excerpt: string;
  tags: string[];
  images: QuickMemoImage[];
  imageCount: number;
  driveRefs: QuickMemoDriveRef[];
  pinned: boolean;
  archived: boolean;
  todoDate: string | null;
  createdAt: string;
  updatedAt: string;
  isLong: boolean;
};

export type QuickMemoTagStat = {
  tag: string;
  count: number;
};

export type QuickMemoListPayload = {
  database: {
    id: string;
    title: string;
    icon: string;
    editable: boolean;
  };
  memos: QuickMemoItem[];
  tags: QuickMemoTagStat[];
  counts: {
    active: number;
    pinned: number;
    archived: number;
  };
  hasMore: boolean;
  dailyTodoDatabaseId: string | null;
};

const uuid = z.uuid();
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uploadFileUrl = /^\/api\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isEl = (node: ChildNode): node is Element => node.type === "tag";

const TAG_REGEX = /(?:^|[\s(（\[【])#([\p{L}\p{N}_\-/]{1,24})(?=$|[\s,，.。;；!！?？:：)）\]】])/gu;
const HEX_COLOR_6 = /^[0-9a-f]{6}$/i;
const HEX_COLOR_3 = /^(?:000|111|222|333|444|555|666|777|888|999|aaa|bbb|ccc|ddd|eee|fff)$/i;
const DIGITS_ONLY = /^\d+$/;

export function extractTagsFromText(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(TAG_REGEX)) {
    const raw = (match[1] || "").trim().replace(/^\/+|\/+$/g, "");
    if (!raw) continue;
    if (DIGITS_ONLY.test(raw) || HEX_COLOR_6.test(raw) || HEX_COLOR_3.test(raw)) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(raw);
    if (out.length >= 12) break;
  }
  return out;
}

function normalizeTagList(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw.map((v) => String(v || ""))
    : typeof raw === "string"
      ? raw.split(/[,\n]/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const clean = item.trim().replace(/^#+/, "").slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 12) break;
  }
  return out;
}

function parseCells(raw: string | Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return raw;
}

function isBlockTag(name: string): boolean {
  return (
    name === "p" ||
    name === "div" ||
    name === "li" ||
    name === "blockquote" ||
    name === "pre" ||
    name === "figure" ||
    /^h[1-6]$/.test(name)
  );
}

/**
 * Extracts multi-line preview text, inline `#tags`, image thumbnails, a short
 * headline, and a clean TODO text from sanitized TipTap HTML.
 */
export function extractMemoPreviewFromHtml(html: string): {
  title: string;
  excerpt: string;
  tags: string[];
  images: QuickMemoImage[];
  imageCount: number;
  driveRefs: QuickMemoDriveRef[];
  isLong: boolean;
  todoText: string;
} {
  if (!html || html === "<p></p>") {
    return { title: "", excerpt: "", tags: [], images: [], imageCount: 0, driveRefs: [], isLong: false, todoText: "" };
  }

  const doc = parseDocument(html, { decodeEntities: true });
  const images: QuickMemoImage[] = [];
  const driveRefs: QuickMemoDriveRef[] = [];
  const seenDriveRefs = new Set<string>();
  let imageCount = 0;
  const lines: string[] = [];
  const tagScanChunks: string[] = [];

  let currentLine = "";
  const flushLine = () => {
    const trimmed = currentLine.replace(/[ \t]+/g, " ").trim();
    if (trimmed) lines.push(trimmed);
    currentLine = "";
  };

  const walk = (nodes: ChildNode[], inCode: boolean) => {
    for (const node of nodes) {
      if (node.type === "text") {
        const data = (node as unknown as { data?: string }).data || "";
        if (!data) continue;
        currentLine += data;
        if (!inCode) tagScanChunks.push(data);
        continue;
      }
      if (!isEl(node)) continue;
      const name = node.name.toLowerCase();

      if (name === "a") {
        const href = (node.attribs.href || "").trim();
        const m = /^\/?#drive\?file=([0-9a-f-]{36})$/i.exec(href);
        if (m && !seenDriveRefs.has(m[1]) && driveRefs.length < 6) {
          seenDriveRefs.add(m[1]);
          const label = extractPlainText(node.children).trim() || "Drive file";
          driveRefs.push({ id: m[1], name: label, href: `/#drive?file=${m[1]}` });
        }
      }

      if (name === "img") {
        const src = (node.attribs.src || "").trim();
        if (src) {
          imageCount++;
          if (images.length < 4) {
            images.push({ src, alt: (node.attribs.alt || "").trim() });
          }
        }
        continue;
      }

      if (name === "br") {
        flushLine();
        if (!inCode) tagScanChunks.push("\n");
        continue;
      }

      if (name === "pre") {
        flushLine();
        const codeText = extractPlainText(node.children).trim();
        if (codeText) {
          for (const part of codeText.split(/\r?\n/)) {
            const p = part.trimEnd();
            if (p) lines.push(p);
          }
        }
        continue;
      }

      if (name === "li") {
        flushLine();
        if (!inCode) tagScanChunks.push("\n");
        if (node.attribs["data-type"] === "taskItem") {
          const checked = node.attribs["data-checked"] === "true" || node.attribs["data-status"] === "cancelled";
          currentLine += checked ? "☑ " : "☐ ";
        } else {
          currentLine += "• ";
        }
        walk(node.children, inCode);
        flushLine();
        continue;
      }

      if (isBlockTag(name)) {
        flushLine();
        if (!inCode) tagScanChunks.push("\n");
        walk(node.children, inCode || name === "code");
        flushLine();
        continue;
      }

      walk(node.children, inCode || name === "code");
    }
  };

  walk(doc.children, false);
  flushLine();

  const tags = extractTagsFromText(tagScanChunks.join(""));
  const fullText = lines.join("\n").trim();

  const MAX_LINES = 6;
  const MAX_CHARS = 340;
  let excerptLines = lines.slice(0, MAX_LINES);
  let excerpt = excerptLines.join("\n");
  let isLong = lines.length > MAX_LINES || fullText.length > MAX_CHARS;
  if (excerpt.length > MAX_CHARS) {
    excerpt = `${excerpt.slice(0, MAX_CHARS).trimEnd()}…`;
    isLong = true;
  }

  const stripMeta = (line: string) =>
    line
      .replace(/^[☐☑•\-*]\s+/, "")
      .replace(TAG_REGEX, (m) => (m.startsWith("#") ? "" : m[0]))
      .replace(/\s+/g, " ")
      .trim();

  const firstMeaningful =
    lines.map(stripMeta).find((l) => l.length > 0) ||
    lines[0] ||
    (imageCount > 0 ? ct("Bildnotiz", "Image memo") : "");

  const title = firstMeaningful.slice(0, 64);
  const todoText = firstMeaningful.slice(0, 160);

  return { title, excerpt, tags, images, imageCount, driveRefs, isLong, todoText };
}

function extractPlainText(nodes: ChildNode[]): string {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") out += (node as unknown as { data?: string }).data || "";
    else if (isEl(node)) out += extractPlainText(node.children);
  }
  return out;
}

/**
 * Preserves explicit single line breaks in plain paragraphs while keeping
 * Markdown blocks (fenced code, lists, headings, blockquotes, tables) intact.
 */
function preservePlainLineBreaks(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  const isSpecial = (line: string) =>
    /^\s*(?:```|~~~|#{1,6}\s|[-*+]\s|\d+\.\s|>\s|\|.*\||---+$|\*\*\*+$)/.test(line);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence) {
      out.push(line);
      continue;
    }
    const next = lines[i + 1];
    if (
      next !== undefined &&
      line.trim().length > 0 &&
      next.trim().length > 0 &&
      !isSpecial(line) &&
      !isSpecial(next) &&
      !line.endsWith("  ")
    ) {
      out.push(`${line}  `);
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

export function buildMemoHtml(text: string, images: { url: string; alt?: string }[] = []): string {
  const trimmed = text.trim();
  const parts: string[] = [];
  if (trimmed) {
    const html = markdownToHtml(preservePlainLineBreaks(trimmed));
    if (html && html !== "<p></p>") parts.push(html);
  }
  for (const img of images) {
    const url = (img.url || "").trim();
    if (!uploadFileUrl.test(url)) continue;
    const alt = escaped((img.alt || "").trim().slice(0, 140));
    parts.push(`<img src="${url}" alt="${alt}" />`);
  }
  if (!parts.length) return "<p></p>";
  return cleanHtml(parts.join(""));
}

async function resolveTitleFieldId(pageId: string): Promise<string> {
  const db = await database(pageId);
  const titleField = db.fields.find((f) => f.id === "title") || db.fields.find((f) => f.type === "text") || db.fields[0];
  return titleField?.id || "title";
}

function rowToMemoItem(
  row: { id: string; cells: string | Record<string, unknown>; created_at: string; updated_at: string },
  html: string,
  titleFieldId: string,
): QuickMemoItem {
  const cells = parseCells(row.cells);
  const preview = extractMemoPreviewFromHtml(html);
  const storedTags = normalizeTagList(cells.tags);
  // Prefer tags parsed from live document HTML, merged with any manually stored tags.
  const tags = normalizeTagList([...preview.tags, ...storedTags]);
  const storedTitle = typeof cells[titleFieldId] === "string" ? String(cells[titleFieldId]).trim() : "";
  const title = preview.title || storedTitle || (preview.imageCount > 0 ? ct("Bildnotiz", "Image memo") : "");
  const excerpt = preview.excerpt || storedTitle;
  const pinned = cells.pinned === true || cells.pinned === "true" || cells.pinned === 1;
  const archived = cells.archived === true || cells.archived === "true" || cells.archived === 1;
  const todoDate = typeof cells.todo_date === "string" && daySchema.safeParse(cells.todo_date).success ? cells.todo_date : null;

  return {
    id: row.id,
    title,
    excerpt,
    tags,
    images: preview.images,
    imageCount: preview.imageCount,
    driveRefs: preview.driveRefs,
    pinned,
    archived,
    todoDate,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isLong: preview.isLong,
  };
}

export async function resolveOrCreateMemoDatabase(
  user: Identity,
  options: { workspaceId: string; spaceId?: string; pageId?: string; title?: string },
): Promise<{ page: Page; titleFieldId: string }> {
  if (options.pageId) {
    const page = await requirePage(user, options.pageId, true);
    if (page.kind !== "database") throw new HttpError(400, ct("Die Zielseite muss eine Datenbank sein.", "The target page must be a database."));
    const titleFieldId = await resolveTitleFieldId(page.id);
    return { page, titleFieldId };
  }

  await requireMember(user, options.workspaceId, "editor");
  let spaceId = options.spaceId;
  if (!spaceId) {
    // Prefer the same space as the user's Daily TODO database if already configured, else first private space.
    const state = await homeLayout(user, options.workspaceId);
    const dailyWidget = state.layout.widgets.find((w) => w.kind === "dailyTodos" && w.config.pageId);
    if (dailyWidget && dailyWidget.kind === "dailyTodos" && dailyWidget.config.pageId) {
      const dailyPage = await one<{ space_id: string }>(
        "SELECT space_id FROM pages WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
        dailyWidget.config.pageId,
        options.workspaceId,
      );
      if (dailyPage?.space_id) spaceId = dailyPage.space_id;
    }
  }
  if (!spaceId) {
    const space = await one<{ id: string }>(
      "SELECT id FROM spaces WHERE workspace_id=? AND deleted_at IS NULL ORDER BY visibility='private' DESC, position ASC, created_at ASC LIMIT 1",
      options.workspaceId,
    );
    if (!space) throw new HttpError(404, ct("Kein Bereich im Arbeitsbereich gefunden.", "No space found in this workspace."));
    spaceId = space.id;
  }

  const created = (await command(user, {
    action: "page.create",
    workspaceId: options.workspaceId,
    spaceId,
    title: options.title?.trim() || ct("Schnellnotizen", "Quick Memos"),
    kind: "database",
    databaseKind: "empty",
  })) as { id: string };

  const fields = [
    { id: "title", name: ct("Notiz", "Memo"), type: "text" },
    { id: "tags", name: ct("Schlagwörter", "Tags"), type: "text" },
    { id: "pinned", name: ct("Angeheftet", "Pinned"), type: "checkbox" },
    { id: "archived", name: ct("Archiviert", "Archived"), type: "checkbox" },
    { id: "todo_date", name: ct("Aufgabendatum", "TODO date"), type: "text" },
  ];
  const views = [
    {
      id: "stream",
      name: ct("Alle Notizen", "All memos"),
      type: "table",
      default: true,
      filters: [],
      sorts: [],
    },
  ];
  const currentDb = await database(created.id);
  await command(user, {
    action: "database.update",
    pageId: created.id,
    version: currentDb.version,
    fields,
    views,
  });
  await command(user, { action: "page.update", pageId: created.id, patch: { icon: "note" } });

  const page = await requirePage(user, created.id, true);
  return { page, titleFieldId: "title" };
}

/**
 * Places a full-width `quickMemos` widget right below `dailyTodos` (or below
 * `greeting` when no Daily TODO calendar is present) on the user's Home page.
 */
export async function bindQuickMemosToHome(
  user: Identity,
  input: { workspaceId: string; pageId: string; title?: string },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const pageId = uuid.parse(input.pageId);
  await requireMember(user, workspaceId);
  const page = await requirePage(user, pageId);
  if (page.workspace_id !== workspaceId) {
    throw new HttpError(400, ct("Die Datenbank gehört zu einem anderen Arbeitsbereich.", "The database belongs to another workspace."));
  }

  const state = await homeLayout(user, workspaceId);
  const layout = structuredClone(state.layout);
  const existing = layout.widgets.find((w) => w.kind === "quickMemos");
  if (existing && existing.kind === "quickMemos") {
    existing.config = { ...existing.config, pageId, ...(input.title ? { title: input.title } : {}) };
    existing.size = "full";
  } else {
    const widget = makeWidget("quickMemos", "quick-memos", { pageId, ...(input.title ? { title: input.title } : {}) }, "full");
    const dailyIdx = layout.widgets.findIndex((w) => w.kind === "dailyTodos");
    const greetingIdx = layout.widgets.findIndex((w) => w.kind === "greeting");
    if (dailyIdx >= 0) layout.widgets.splice(dailyIdx + 1, 0, widget);
    else if (greetingIdx >= 0) layout.widgets.splice(greetingIdx + 1, 0, widget);
    else layout.widgets.push(widget);
  }
  return await saveHomeLayout(user, { workspaceId, scope: "workspace", layout });
}

export async function setupQuickMemos(
  user: Identity,
  input: { workspaceId: string; spaceId?: string; title?: string },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const { page } = await resolveOrCreateMemoDatabase(user, {
    workspaceId,
    spaceId: input.spaceId ? uuid.parse(input.spaceId) : undefined,
    title: input.title,
  });
  const home = await bindQuickMemosToHome(user, {
    workspaceId,
    pageId: page.id,
    title: input.title,
  });
  return { databaseId: page.id, title: page.title, home };
}

export async function listQuickMemos(
  user: Identity,
  input: {
    pageId: string;
    archived?: boolean;
    tag?: string;
    q?: string;
    limit?: number;
    offset?: number;
  },
): Promise<QuickMemoListPayload> {
  const pageId = uuid.parse(input.pageId);
  const wantArchived = !!input.archived;
  const filterTag = (input.tag || "").trim().replace(/^#+/, "").toLowerCase();
  const query = (input.q || "").trim().toLowerCase();
  const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 18)));
  const offset = Math.max(0, Math.floor(input.offset ?? 0));

  const page = await requirePage(user, pageId);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  if (await isEncryptedPage(page)) throw new HttpError(409, ct("Für verschlüsselte Bereiche nicht verfügbar.", "Not available for encrypted spaces."));
  if (await journalLocked(user, page)) throw new HttpError(423, ct("Geschützter Bereich ist gesperrt.", "Protected section is locked."));

  const titleFieldId = await resolveTitleFieldId(pageId);
  const role = await pageRole(user, page);
  const editable = role === "editor" || role === "owner";

  const hidden = await hiddenRowIds(user, page);
  const rows = await all<Pick<Row, "id" | "cells" | "created_at" | "updated_at">>(
    "SELECT id,cells,created_at,updated_at FROM rows WHERE page_id=? ORDER BY created_at DESC, position DESC",
    pageId,
  );
  const visibleRows = hidden.size ? rows.filter((r) => !hidden.has(r.id)) : rows;

  const docs = visibleRows.length
    ? await all<{ row_id: string; html: string }>(
        `SELECT row_id,html FROM row_documents WHERE row_id IN (${visibleRows.map(() => "?").join(",")})`,
        ...visibleRows.map((r) => r.id),
      )
    : [];
  const docByRow = new Map(docs.map((d) => [d.row_id, d.html || ""]));

  const allItems = visibleRows.map((row) => rowToMemoItem(row, docByRow.get(row.id) || "", titleFieldId));

  let activeCount = 0;
  let pinnedCount = 0;
  let archivedCount = 0;
  const tagCounts = new Map<string, { tag: string; count: number }>();

  for (const item of allItems) {
    if (item.archived) {
      archivedCount++;
    } else {
      activeCount++;
      if (item.pinned) pinnedCount++;
      for (const tg of item.tags) {
        const key = tg.toLowerCase();
        const prev = tagCounts.get(key);
        if (prev) prev.count++;
        else tagCounts.set(key, { tag: tg, count: 1 });
      }
    }
  }

  let filtered = allItems.filter((item) => item.archived === wantArchived);
  if (filterTag) {
    filtered = filtered.filter((item) => item.tags.some((tg) => tg.toLowerCase() === filterTag));
  }
  if (query) {
    filtered = filtered.filter((item) => {
      const fullHtmlText = `${item.title}\n${item.excerpt}\n${item.tags.join(" ")}`.toLowerCase();
      if (fullHtmlText.includes(query)) return true;
      const rawDoc = (docByRow.get(item.id) || "").replace(/<[^>]+>/g, " ").toLowerCase();
      return rawDoc.includes(query);
    });
  }

  if (!wantArchived) {
    filtered.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.createdAt.localeCompare(a.createdAt);
    });
  } else {
    filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  const pageSlice = filtered.slice(offset, offset + limit);
  const hasMore = offset + limit < filtered.length;

  const tags = [...tagCounts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, 20);

  // Discover bound Daily TODO database in this workspace for seamless "Convert to Today's TODO".
  let dailyTodoDatabaseId: string | null = null;
  try {
    const home = await homeLayout(user, page.workspace_id);
    const dailyWidget = home.layout.widgets.find((w) => w.kind === "dailyTodos" && w.config.pageId);
    if (dailyWidget && dailyWidget.kind === "dailyTodos" && dailyWidget.config.pageId) {
      const exists = await one<{ id: string }>(
        "SELECT id FROM pages WHERE id=? AND workspace_id=? AND deleted_at IS NULL",
        dailyWidget.config.pageId,
        page.workspace_id,
      );
      if (exists) dailyTodoDatabaseId = exists.id;
    }
  } catch {
    // Ignore layout lookup errors
  }

  return {
    database: {
      id: page.id,
      title: page.title || ct("Schnellnotizen", "Quick Memos"),
      icon: page.icon || "note",
      editable,
    },
    memos: pageSlice,
    tags,
    counts: {
      active: activeCount,
      pinned: pinnedCount,
      archived: archivedCount,
    },
    hasMore,
    dailyTodoDatabaseId,
  };
}

export async function createQuickMemo(
  user: Identity,
  input: {
    pageId: string;
    text?: string;
    images?: { url: string; alt?: string }[];
    pinned?: boolean;
  },
): Promise<{ memo: QuickMemoItem }> {
  const pageId = uuid.parse(input.pageId);
  const text = (input.text || "").trim();
  const images = (input.images || []).filter((img) => img && uploadFileUrl.test((img.url || "").trim())).slice(0, 12);
  if (!text && !images.length) {
    throw new HttpError(400, ct("Notiz darf nicht leer sein.", "Memo cannot be empty."));
  }

  const page = await requirePage(user, pageId, true);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  await requireUnlocked(user, page);
  const titleFieldId = await resolveTitleFieldId(pageId);

  const html = buildMemoHtml(text, images);
  const preview = extractMemoPreviewFromHtml(html);
  const rowId = id();
  const now = nowText();
  const cells: Record<string, unknown> = {
    [titleFieldId]: preview.title || ct("Schnellnotiz", "Quick memo"),
    tags: preview.tags.join(","),
    pinned: !!input.pinned,
    archived: false,
  };

  await run(
    "INSERT INTO rows(id,page_id,cells,position,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
    rowId,
    pageId,
    JSON.stringify(cells),
    Date.now(),
    user.id,
    user.id,
    now,
    now,
  );
  await replaceRowDocument(rowId, html, user.id);
  await reindexRowTasks(user, page, [rowId]);
  await run("UPDATE pages SET updated_at=? WHERE id=?", now, pageId);

  const memo = rowToMemoItem({ id: rowId, cells: JSON.stringify(cells), created_at: now, updated_at: now }, html, titleFieldId);
  return { memo };
}

export async function updateQuickMemo(
  user: Identity,
  input: {
    pageId: string;
    rowId: string;
    pinned?: boolean;
    archived?: boolean;
    tags?: string[];
    resyncFromDoc?: boolean;
  },
): Promise<{ memo: QuickMemoItem }> {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);

  const { page, row } = await requireRow(user, pageId, rowId, true);
  const titleFieldId = await resolveTitleFieldId(pageId);
  const doc = await ensureRowDocument(row);
  const html = doc.html || "";
  const cells = parseCells(row.cells);

  if (typeof input.pinned === "boolean") cells.pinned = input.pinned;
  if (typeof input.archived === "boolean") {
    cells.archived = input.archived;
    if (input.archived) cells.pinned = false;
  }
  if (Array.isArray(input.tags)) {
    cells.tags = normalizeTagList(input.tags).join(",");
  }
  if (input.resyncFromDoc) {
    const preview = extractMemoPreviewFromHtml(html);
    if (preview.title) cells[titleFieldId] = preview.title;
    cells.tags = preview.tags.join(",");
  }

  const now = nowText();
  await run(
    "UPDATE rows SET cells=?, updated_by=?, updated_at=? WHERE id=? AND page_id=?",
    JSON.stringify(cells),
    user.id,
    now,
    rowId,
    pageId,
  );
  await run("UPDATE pages SET updated_at=? WHERE id=?", now, page.id);

  const memo = rowToMemoItem(
    { id: rowId, cells: JSON.stringify(cells), created_at: row.created_at, updated_at: now },
    html,
    titleFieldId,
  );
  return { memo };
}

export async function deleteQuickMemo(user: Identity, input: { pageId: string; rowId: string }) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);
  await command(user, { action: "row.delete", pageId, rowId });
  return { ok: true, rowId };
}

async function resolveDailyCategoryForTags(
  dailyPageId: string,
  tags: string[],
): Promise<string | undefined> {
  if (!tags.length) return undefined;
  let categories: DailyCategory[] = [...DEFAULT_DAILY_CATEGORIES_ZH, ...DEFAULT_DAILY_CATEGORIES_EN];
  try {
    const db = await database(dailyPageId);
    const configured = (db.settings as { dailyCategories?: DailyCategory[] } | undefined)?.dailyCategories;
    if (Array.isArray(configured) && configured.length) {
      categories = configured;
    }
  } catch {
    // Fallback to default categories
  }
  for (const tag of tags) {
    const key = tag.toLowerCase();
    const matched = categories.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key);
    if (matched) return matched.id;
  }
  return undefined;
}

/**
 * One-click converts a Quick Memo into a task in today's Daily TODO record.
 * Automatically maps matching `#tag` names (e.g. `#工作` / `#生活`) to the
 * Daily TODO category when no explicit category is supplied.
 */
export async function convertMemoToDailyTodo(
  user: Identity,
  input: {
    pageId: string;
    rowId: string;
    dailyPageId?: string;
    date: string;
    category?: string;
    archiveAfter?: boolean;
  },
) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);
  const date = daySchema.parse(input.date);

  const { page, row } = await requireRow(user, pageId, rowId, true);
  const titleFieldId = await resolveTitleFieldId(pageId);
  const doc = await ensureRowDocument(row);
  const html = doc.html || "";
  const preview = extractMemoPreviewFromHtml(html);

  let targetDailyId = input.dailyPageId ? uuid.parse(input.dailyPageId) : null;
  if (!targetDailyId) {
    const home = await homeLayout(user, page.workspace_id);
    const dailyWidget = home.layout.widgets.find((w) => w.kind === "dailyTodos" && w.config.pageId);
    if (dailyWidget && dailyWidget.kind === "dailyTodos" && dailyWidget.config.pageId) {
      targetDailyId = dailyWidget.config.pageId;
    }
  }
  if (!targetDailyId) {
    throw new HttpError(
      400,
      ct("Kein täglicher Aufgaben-Kalender auf der Startseite eingerichtet.", "No Daily TODO calendar is configured on Home yet."),
    );
  }

  const cells = parseCells(row.cells);
  const allTags = normalizeTagList([...preview.tags, ...normalizeTagList(cells.tags)]);
  const taskText = preview.todoText || preview.title || String(cells[titleFieldId] || "").trim() || ct("Schnellnotiz", "Quick memo");
  const category = input.category?.trim() || (await resolveDailyCategoryForTags(targetDailyId, allTags));

  const added = await quickAddDailyTodo(user, {
    pageId: targetDailyId,
    date,
    text: taskText,
    ...(category ? { category } : {}),
  });

  cells.todo_date = date;
  if (input.archiveAfter) {
    cells.archived = true;
    cells.pinned = false;
  }
  const now = nowText();
  await run(
    "UPDATE rows SET cells=?, updated_by=?, updated_at=? WHERE id=? AND page_id=?",
    JSON.stringify(cells),
    user.id,
    now,
    rowId,
    pageId,
  );
  await run("UPDATE pages SET updated_at=? WHERE id=?", now, page.id);

  const memo = rowToMemoItem(
    { id: rowId, cells: JSON.stringify(cells), created_at: row.created_at, updated_at: now },
    html,
    titleFieldId,
  );
  return {
    dailyPageId: targetDailyId,
    todoRowId: added.rowId,
    date,
    taskText,
    category: category || null,
    memo,
  };
}

/**
 * Promotes a Quick Memo into a standalone document page inside the same space,
 * preserving full rich HTML & images.
 */
export async function promoteMemoToPage(
  user: Identity,
  input: {
    pageId: string;
    rowId: string;
    title?: string;
    archiveAfter?: boolean;
  },
) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);

  const { page, row } = await requireRow(user, pageId, rowId, true);
  const titleFieldId = await resolveTitleFieldId(pageId);
  const doc = await ensureRowDocument(row);
  const html = cleanHtml(doc.html || "<p></p>");
  const preview = extractMemoPreviewFromHtml(html);
  const cells = parseCells(row.cells);
  const title = (input.title || "").trim() || preview.title || String(cells[titleFieldId] || "").trim() || ct("Neue Notiz", "New note");

  const created = (await command(user, {
    action: "page.create",
    workspaceId: page.workspace_id,
    spaceId: page.space_id,
    title,
    kind: "document",
  })) as { id: string };

  const state = htmlState(html);
  await run("UPDATE documents SET html=?, state=? WHERE page_id=?", html, state, created.id);
  await indexPageTasks(created.id);

  let updatedMemo = rowToMemoItem(row, html, titleFieldId);
  if (input.archiveAfter) {
    const res = await updateQuickMemo(user, { pageId, rowId, archived: true });
    updatedMemo = res.memo;
  }

  return { newPageId: created.id, title, memo: updatedMemo };
}
