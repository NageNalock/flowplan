import { createHash } from "node:crypto";
import { parseDocument, DomUtils } from "htmlparser2";
import type { ChildNode, Element } from "domhandler";
import * as Y from "yjs";
import { Fragment, Node as PMNode } from "@tiptap/pm/model";
import { yDocToProsemirrorJSON } from "y-prosemirror";
import { z } from "zod";
import { all, id, one, run, nowText, transaction } from "./db";
import { HttpError } from "./auth";
import { command, database } from "./api";
import { pageRole, requireMember, requirePage } from "./permissions";
import { hiddenRowIds } from "./row-access";
import { ensureRowDocument, replaceRowDocument, requireRow, rowTemplates } from "./row-documents";
import { rewriteDocument, rewriteSchema } from "./document-rewrite";
import { isEncryptedPage } from "./e2ee-server";
import { journalLocked, requireUnlocked } from "./journal-extras";
import { reindexRowTasks } from "./doc-tasks";
import { homeLayout, saveHomeLayout } from "./home-layout";
import { makeWidget } from "./home-layout-schema";
import { ct } from "./content-locale";
import { dailyCategorySchema, type DailyCategory } from "./daily-categories";
import { makeTaskUid } from "./daily-outline";
import {
  buildDailyReviewAnalytics,
  type DailyCategoryCounts,
  type DailyDayHtmlInput,
  type DailyProjectActivityPoint,
  type DailyProjectNode,
  type DailyProjectTotals,
  type DailyReviewDay,
  type DailyReviewItem,
  type DailyReviewProject,
} from "./daily-review-projects";
import type { Identity, Page, Row } from "./types";

export type {
  DailyCategoryCounts,
  DailyProjectActivityPoint,
  DailyProjectNode,
  DailyProjectTotals,
  DailyReviewDay,
  DailyReviewItem,
  DailyReviewProject,
};

export type DailyDayRecord = {
  id: string;
  date: string;
  title: string;
  total: number;
  done: number;
  byCategory: Record<string, DailyCategoryCounts>;
  hasContent: boolean;
  hasImages: boolean;
  updatedAt: string;
};

export type DailyPriorHint = {
  date: string;
  rowId: string;
  title: string;
  openCount: number;
};

export type DailyMonthPayload = {
  database: {
    id: string;
    title: string;
    icon: string;
    titleFieldId: string;
    dateFieldId: string;
    editable: boolean;
    hasTemplate: boolean;
    templateName: string | null;
    categories: DailyCategory[] | null;
  };
  month: string;
  today: string;
  entries: DailyDayRecord[];
  summary: {
    monthActiveDays: number;
    monthDoneTasks: number;
    monthTotalTasks: number;
    todayTotal: number;
    todayDone: number;
    todayRowId: string | null;
    totalDays: number;
    totalRecords: number;
    streak: number;
  };
  latestPriorDay: DailyPriorHint | null;
};

export type DailyRolloverResult =
  | { rolled: true; rowId: string; date: string; fromDate: string; openCount: number }
  | { rolled: false; reason: "exists" | "already-rolled" | "no-prior" | "readonly"; rowId?: string };

export type DailyReviewPayload = {
  databaseId: string;
  from: string;
  to: string;
  categories: DailyCategory[] | null;
  days: DailyReviewDay[];
  projects: DailyReviewProject[];
  projectTotals: DailyProjectTotals;
  totals: {
    activeDays: number;
    daysWithDone: number;
    totalDone: number;
    totalTasks: number;
    avgDonePerActiveDay: number;
    avgDailyCompletionRate: number;
    byCategory: Record<string, DailyCategoryCounts>;
  };
};

const uuid = z.uuid();
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const monthSchema = z.string().regex(/^\d{4}-\d{2}$/);

const isEl = (node: ChildNode): node is Element => node.type === "tag";

export function stableDailyId(scope: string, key: string): string {
  const h = createHash("sha256").update(`flowplan-daily:${scope}:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function shiftDay(date: string, delta: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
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

function rowDateOf(cells: Record<string, unknown>, dateFieldId: string): string | null {
  const v = cells[dateFieldId];
  if (typeof v !== "string") return null;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

function extractOwnLine(li: Element): string {
  const parts: string[] = [];
  for (const child of li.children) {
    if (isEl(child)) {
      if (child.name === "ul" || child.name === "ol" || child.name === "label" || child.name === "input") continue;
      if (child.name === "div") {
        for (const inner of child.children) {
          if (isEl(inner) && (inner.name === "ul" || inner.name === "ol")) continue;
          const t = DomUtils.textContent(inner).replace(/\s+/g, " ").trim();
          if (t) {
            parts.push(t);
            break;
          }
        }
        continue;
      }
      const t = DomUtils.textContent(child).replace(/\s+/g, " ").trim();
      if (t) {
        parts.push(t);
        break;
      }
    } else if (child.type === "text") {
      const t = (child as unknown as { data: string }).data.replace(/\s+/g, " ").trim();
      if (t) parts.push(t);
    }
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

export function summarizeDailyHtml(html: string): {
  total: number;
  done: number;
  byCategory: Record<string, DailyCategoryCounts>;
  hasContent: boolean;
  hasImages: boolean;
} {
  if (!html || html === "<p></p>") {
    return { total: 0, done: 0, byCategory: {}, hasContent: false, hasImages: false };
  }
  const doc = parseDocument(html, { decodeEntities: true });
  const hasImages = !!DomUtils.findOne((el) => el.name === "img", doc.children, true);

  let total = 0;
  let done = 0;
  const byCategory: Record<string, DailyCategoryCounts> = {};

  const walk = (nodes: ChildNode[], inheritedCategory: string | null) => {
    for (const node of nodes) {
      if (!isEl(node)) continue;
      if (node.name === "li" && node.attribs["data-type"] === "taskItem") {
        // Top-level taskItem defines the category; nested descendants inherit it.
        const ownCat = node.attribs["data-category"]?.trim() || null;
        const effectiveCat = inheritedCategory !== null ? inheritedCategory : (ownCat || "");
        const text = extractOwnLine(node);
        const status = node.attribs["data-status"];
        const checked = node.attribs["data-checked"] === "true" || status === "cancelled";
        if (text) {
          total++;
          if (checked) done++;
          const bucket = (byCategory[effectiveCat] ??= { total: 0, done: 0 });
          bucket.total++;
          if (checked) bucket.done++;
        }
        walk(node.children, effectiveCat);
        continue;
      }
      walk(node.children, inheritedCategory);
    }
  };
  walk(doc.children, null);

  const plainText = DomUtils.textContent(doc).trim();
  return { total, done, byCategory, hasContent: total > 0 || hasImages || plainText.length > 0, hasImages };
}

function computeStreak(dates: Set<string>, today: string): number {
  let cursor = dates.has(today) ? today : shiftDay(today, -1);
  let streak = 0;
  while (dates.has(cursor)) {
    streak++;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

async function resolveDatabaseFields(pageId: string) {
  const db = await database(pageId);
  const titleField = db.fields.find((f) => f.id === "title") || db.fields.find((f) => f.type === "text") || db.fields[0];
  const dateField = db.fields.find((f) => f.type === "date");
  if (!titleField || !dateField) {
    throw new HttpError(400, ct("Die ausgewählte Datenbank hat kein Datumsfeld.", "The selected database has no date field."));
  }
  return { titleField, dateField, db };
}

export async function resolveOrCreateDailyDatabase(
  user: Identity,
  options: { workspaceId: string; spaceId?: string; pageId?: string; title?: string },
): Promise<{ page: Page; titleFieldId: string; dateFieldId: string }> {
  if (options.pageId) {
    const page = await requirePage(user, options.pageId, true);
    if (page.kind !== "database") throw new HttpError(400, ct("Die Zielseite muss eine Datenbank sein.", "The target page must be a database."));
    const { titleField, dateField } = await resolveDatabaseFields(page.id);
    return { page, titleFieldId: titleField.id, dateFieldId: dateField.id };
  }

  await requireMember(user, options.workspaceId, "editor");
  let spaceId = options.spaceId;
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
    title: options.title?.trim() || ct("Tägliche Aufgaben", "Daily TODOs"),
    kind: "database",
    databaseKind: "empty",
  })) as { id: string };

  const fields = [
    { id: "title", name: ct("Titel", "Title"), type: "text" },
    { id: "date", name: ct("Datum", "Date"), type: "date", noTime: true },
  ];
  const views = [
    {
      id: "calendar",
      name: ct("Kalender", "Calendar"),
      type: "calendar",
      default: true,
      dateField: "date",
      filters: [],
      sorts: [],
      calendar: {
        mode: "month",
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        weekStart: "monday",
      },
    },
    {
      id: "all",
      name: ct("Alle Tage", "All days"),
      type: "table",
      filters: [],
      sorts: [{ field: "date", direction: "desc" }],
    },
  ];
  const currentDb = await database(created.id);
  await command(user, { action: "database.update", pageId: created.id, version: currentDb.version, fields, views });
  await command(user, { action: "page.update", pageId: created.id, patch: { icon: "calendar-check" } });

  const page = await requirePage(user, created.id, true);
  return { page, titleFieldId: "title", dateFieldId: "date" };
}

/**
 * Loads one calendar month (plus surrounding grid days) + stats for the Home
 * Daily TODO Calendar widget.
 */
export async function dailyTodoMonth(
  user: Identity,
  input: { pageId: string; month: string; today: string },
): Promise<DailyMonthPayload> {
  const pageId = uuid.parse(input.pageId);
  const month = monthSchema.parse(input.month);
  const today = daySchema.parse(input.today);

  const page = await requirePage(user, pageId);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  if (await isEncryptedPage(page)) throw new HttpError(409, ct("Für verschlüsselte Bereiche nicht verfügbar.", "Not available for encrypted spaces."));
  if (await journalLocked(user, page)) throw new HttpError(423, ct("Geschützter Bereich ist gesperrt.", "Protected section is locked."));

  const { titleField, dateField, db } = await resolveDatabaseFields(pageId);
  const role = await pageRole(user, page);
  const editable = (role === "editor" || role === "owner") && !page.locked;

  const prevMonth = shiftMonth(month, -1);
  const nextMonth = shiftMonth(month, 1);
  const gridFrom = `${prevMonth}-20`;
  const gridTo = `${nextMonth}-10`;

  const [rows, hidden, templates] = await Promise.all([
    all<{ id: string; cells: string; content: string; doc_html: string | null; updated_at: string; position: number }>(
      `SELECT r.id, r.cells, r.content, d.html AS doc_html, r.updated_at, r.position
       FROM rows r
       LEFT JOIN row_documents d ON d.row_id = r.id
       WHERE r.page_id = ?
       ORDER BY r.position ASC, r.created_at ASC`,
      pageId,
    ),
    hiddenRowIds(user, page),
    rowTemplates(pageId),
  ]);

  const defaultTemplate = templates.find((t) => t.is_default) || null;

  const entries: DailyDayRecord[] = [];
  const allDates = new Set<string>();
  const monthActiveSet = new Set<string>();
  let monthTotalTasks = 0;
  let monthDoneTasks = 0;
  let todayTotal = 0;
  let todayDone = 0;
  let todayRowId: string | null = null;
  let totalRecords = 0;
  let latestPriorCandidate: DailyPriorHint | null = null;

  for (const r of rows) {
    if (hidden.has(r.id)) continue;
    const cells = parseCells(r.cells);
    const date = rowDateOf(cells, dateField.id);
    if (!date) continue;
    totalRecords++;
    allDates.add(date);

    const html = r.doc_html ?? r.content ?? "";
    const inGrid = date >= gridFrom && date <= gridTo;
    const isToday = date === today;
    const inMonth = date.startsWith(`${month}-`);

    if (!inGrid && !isToday && date >= today) continue;
    if (!inGrid && !isToday && latestPriorCandidate && date < latestPriorCandidate.date) continue;

    const summary = summarizeDailyHtml(html);
    const title = String(cells[titleField.id] ?? "").trim() || date;

    if (inMonth && summary.hasContent) {
      monthActiveSet.add(date);
      monthTotalTasks += summary.total;
      monthDoneTasks += summary.done;
    }

    if (isToday) {
      if (!todayRowId) todayRowId = r.id;
      todayTotal += summary.total;
      todayDone += summary.done;
    }

    const openCount = summary.total - summary.done;
    if (date < today && openCount > 0) {
      if (!latestPriorCandidate || date > latestPriorCandidate.date) {
        latestPriorCandidate = { date, rowId: r.id, title, openCount };
      }
    }

    if (inGrid) {
      entries.push({
        id: r.id,
        date,
        title,
        total: summary.total,
        done: summary.done,
        byCategory: summary.byCategory,
        hasContent: summary.hasContent,
        hasImages: summary.hasImages,
        updatedAt: r.updated_at,
      });
    }
  }

  entries.sort((a, b) => a.date.localeCompare(b.date));

  return {
    database: {
      id: page.id,
      title: page.title || ct("Tägliche Aufgaben", "Daily TODOs"),
      icon: page.icon || "calendar-check",
      titleFieldId: titleField.id,
      dateFieldId: dateField.id,
      editable,
      hasTemplate: !!defaultTemplate,
      templateName: defaultTemplate?.name ?? null,
      categories: db.settings?.dailyCategories?.length ? db.settings.dailyCategories : null,
    },
    month,
    today,
    entries,
    summary: {
      monthActiveDays: monthActiveSet.size,
      monthTotalTasks,
      monthDoneTasks,
      todayTotal,
      todayDone,
      todayRowId,
      totalDays: allDates.size,
      totalRecords,
      streak: computeStreak(allDates, today),
    },
    latestPriorDay: latestPriorCandidate,
  };
}

/**
 * Recursively keeps only unchecked task items (preserving a parent task when
 * it still contains unchecked subtasks, and keeping nested hierarchy intact).
 * Also preserves (or backfills) cross-day `taskUid` and `originDate` lineage.
 */
export function extractOpenTaskNodes(doc: PMNode, sourceDate?: string): { nodes: PMNode[]; openCount: number } {
  let openCount = 0;
  const fallbackOrigin = sourceDate && /^\d{4}-\d{2}-\d{2}$/.test(sourceDate) ? sourceDate : null;

  const filterTaskItem = (item: PMNode): PMNode | null => {
    const isChecked = !!item.attrs.checked || item.attrs.status === "cancelled";
    const keptChildren: PMNode[] = [];
    let hasOpenChild = false;

    item.forEach((child) => {
      if (child.type.name === "taskList") {
        const subItems: PMNode[] = [];
        child.forEach((sub) => {
          if (sub.type.name === "taskItem") {
            const kept = filterTaskItem(sub);
            if (kept) {
              subItems.push(kept);
              hasOpenChild = true;
            }
          }
        });
        if (subItems.length) {
          keptChildren.push(child.type.create(child.attrs, subItems, child.marks));
        }
      } else {
        keptChildren.push(child);
      }
    });

    const hasText = item.textContent.trim().length > 0;
    if (!hasText && !hasOpenChild) return null;
    if (isChecked && !hasOpenChild) return null;

    if (hasText) openCount++;
    const nextTaskUid =
      typeof item.attrs.taskUid === "string" && item.attrs.taskUid.trim()
        ? item.attrs.taskUid.trim()
        : makeTaskUid();
    const existingOrigin =
      typeof item.attrs.originDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.attrs.originDate)
        ? item.attrs.originDate
        : typeof item.attrs.journalSince === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.attrs.journalSince)
          ? item.attrs.journalSince
          : null;
    return item.type.create(
      {
        ...item.attrs,
        checked: false,
        status: null,
        journalContinued: null,
        journalWas: null,
        taskUid: nextTaskUid,
        originDate: existingOrigin || fallbackOrigin,
      },
      keptChildren,
      item.marks,
    );
  };

  const results: PMNode[] = [];
  const walk = (node: PMNode) => {
    if (node.type.name === "taskList") {
      const kept: PMNode[] = [];
      node.forEach((child) => {
        if (child.type.name === "taskItem") {
          const k = filterTaskItem(child);
          if (k) kept.push(k);
        }
      });
      if (kept.length) results.push(...kept);
      return;
    }
    node.forEach((child) => walk(child));
  };
  walk(doc);
  return { nodes: results, openCount };
}

async function findPriorRowWithOpenTasks(
  user: Identity,
  page: Page,
  dateFieldId: string,
  beforeDate: string,
  explicitRowId?: string,
): Promise<{ row: Row; date: string; openNodes: PMNode[]; openCount: number } | null> {
  if (explicitRowId) {
    const { row } = await requireRow(user, page.id, explicitRowId);
    const stored = await ensureRowDocument(row);
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, stored.state);
      const pm = PMNode.fromJSON(rewriteSchema(), yDocToProsemirrorJSON(ydoc, "default"));
      const cells = parseCells(row.cells);
      const srcDate = rowDateOf(cells, dateFieldId) || beforeDate;
      const { nodes, openCount } = extractOpenTaskNodes(pm, srcDate);
      return { row, date: srcDate, openNodes: nodes, openCount };
    } finally {
      ydoc.destroy();
    }
  }

  const rows = await all<Row>("SELECT * FROM rows WHERE page_id=? ORDER BY position DESC, created_at DESC", page.id);
  const dated: { row: Row; date: string }[] = [];
  for (const r of rows) {
    const d = rowDateOf(parseCells(r.cells), dateFieldId);
    if (d && d < beforeDate) dated.push({ row: r, date: d });
  }
  dated.sort((a, b) => b.date.localeCompare(a.date));

  for (const candidate of dated.slice(0, 21)) {
    const stored = await ensureRowDocument(candidate.row);
    if (!stored.html.includes('data-checked="false"')) continue;
    const ydoc = new Y.Doc();
    try {
      Y.applyUpdate(ydoc, stored.state);
      const pm = PMNode.fromJSON(rewriteSchema(), yDocToProsemirrorJSON(ydoc, "default"));
      const { nodes, openCount } = extractOpenTaskNodes(pm, candidate.date);
      if (nodes.length) return { row: candidate.row, date: candidate.date, openNodes: nodes, openCount };
    } finally {
      ydoc.destroy();
    }
  }
  return null;
}

function uncheckHtml(html: string): string {
  return html
    .replace(/data-checked="true"/g, 'data-checked="false"')
    .replace(/\sdata-task-uid="[^"]*"/g, "")
    .replace(/\sdata-origin-date="[^"]*"/g, "");
}

function isEffectivelyEmptyDoc(doc: PMNode): boolean {
  return doc.textContent.trim().length === 0 && !doc.toString().includes("image");
}

function appendTaskItemsToDoc(doc: PMNode, taskItems: PMNode[]): PMNode {
  const schema = doc.type.schema;
  const taskListType = schema.nodes.taskList;
  if (!taskListType || !taskItems.length) return doc;

  if (isEffectivelyEmptyDoc(doc)) {
    const freshList = taskListType.create(null, Fragment.fromArray(taskItems));
    return doc.type.create(doc.attrs, Fragment.from([freshList]), doc.marks);
  }

  const last = doc.lastChild;
  if (last && last.type.name === "taskList") {
    const merged = last.type.create(last.attrs, last.content.append(Fragment.fromArray(taskItems)), last.marks);
    const children: PMNode[] = [];
    for (let i = 0; i < doc.childCount - 1; i++) children.push(doc.child(i));
    children.push(merged);
    return doc.type.create(doc.attrs, Fragment.fromArray(children), doc.marks);
  }

  const newList = taskListType.create(null, Fragment.fromArray(taskItems));
  return doc.type.create(doc.attrs, doc.content.append(Fragment.from([newList])), doc.marks);
}

/**
 * Atomic, idempotent server-side lazy rollover:
 * - Skips empty days / weekends (finds the most recent active prior day with open tasks).
 * - Preserves historical day records untouched.
 * - Uses deterministic auto-roll row ID + databases.settings.dailyRolloverDate so
 *   concurrent devices never create duplicates and intentionally deleted days do not resurrect.
 */
export async function rollDailyTodoToday(
  user: Identity,
  input: { pageId: string; date: string },
): Promise<DailyRolloverResult> {
  const pageId = uuid.parse(input.pageId);
  const date = daySchema.parse(input.date);

  const page = await requirePage(user, pageId);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  const role = await pageRole(user, page);
  if ((role !== "editor" && role !== "owner") || page.locked) {
    return { rolled: false, reason: "readonly" };
  }
  await requireUnlocked(user, page);

  const { titleField, dateField, db } = await resolveDatabaseFields(pageId);
  const autoRollId = stableDailyId(pageId, `auto-roll:${date}`);

  // 1. Already rolled once for this date (even if the user later deleted it)?
  if (db.settings?.dailyRolloverDate === date) {
    const existingRow = await one<{ id: string }>("SELECT id FROM rows WHERE id=? AND page_id=?", autoRollId, pageId);
    return { rolled: false, reason: existingRow ? "exists" : "already-rolled", ...(existingRow ? { rowId: existingRow.id } : {}) };
  }

  // 2. Check if today already has any record OR if autoRollId was trashed
  const [rows, trashed] = await Promise.all([
    all<{ id: string; cells: string }>("SELECT id, cells FROM rows WHERE page_id=?", pageId),
    one<{ id: string }>("SELECT id FROM row_trash WHERE id=?", autoRollId),
  ]);
  const existingForDate = rows.find((r) => rowDateOf(parseCells(r.cells), dateField.id) === date);
  if (existingForDate) {
    return { rolled: false, reason: "exists", rowId: existingForDate.id };
  }
  if (trashed) {
    return { rolled: false, reason: "already-rolled" };
  }

  // 3. Find most recent prior day with open tasks (skips empty weekends/off-days)
  const prior = await findPriorRowWithOpenTasks(user, page, dateField.id, date);
  if (!prior || !prior.openNodes.length) {
    return { rolled: false, reason: "no-prior" };
  }

  // 4. Atomically insert deterministic row & record dailyRolloverDate
  let createdNow = false;
  let publish: () => void = () => {};
  const cells = { [titleField.id]: date, [dateField.id]: date };

  await transaction(async () => {
    const already = await one<{ id: string }>("SELECT id FROM rows WHERE id=?", autoRollId);
    if (already) return;

    await run(
      "INSERT INTO rows(id,page_id,cells,position,created_by,updated_by) VALUES(?,?,?,?,?,?)",
      autoRollId,
      pageId,
      JSON.stringify(cells),
      Date.now(),
      user.id,
      user.id,
    );
    await replaceRowDocument(autoRollId, "<p></p>", user.id);
    const res = await rewriteDocument(pageId, autoRollId, user.id, (doc) => appendTaskItemsToDoc(doc, prior.openNodes));
    if (res) publish = res.publish;

    // Persist dailyRolloverDate on databases.settings without overwriting other settings
    const row = await one<{ settings: string }>("SELECT settings FROM databases WHERE page_id=?", pageId);
    let currentSettings: Record<string, unknown> = {};
    try {
      currentSettings = JSON.parse(row?.settings || "{}") || {};
    } catch {}
    currentSettings.dailyRolloverDate = date;
    await run("UPDATE databases SET settings=? WHERE page_id=?", JSON.stringify(currentSettings), pageId);
    await run("UPDATE pages SET updated_at=? WHERE id=?", nowText(), pageId);
    createdNow = true;
  }, user);

  if (!createdNow) {
    return { rolled: false, reason: "exists", rowId: autoRollId };
  }

  publish();
  await reindexRowTasks(user, page, [autoRollId]);
  return {
    rolled: true,
    rowId: autoRollId,
    date,
    fromDate: prior.date,
    openCount: prior.openCount,
  };
}

/**
 * Creates a day record in the daily TODO database (blank, from default
 * template, or by carrying over open tasks from the latest prior day).
 */
export async function createDailyTodoDay(
  user: Identity,
  input: {
    pageId: string;
    date: string;
    mode?: "blank" | "template" | "carry";
    title?: string;
    fromRowId?: string;
  },
) {
  const pageId = uuid.parse(input.pageId);
  const date = daySchema.parse(input.date);
  const mode = input.mode ?? "blank";

  const page = await requirePage(user, pageId, true);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  await requireUnlocked(user, page);
  const { titleField, dateField, db } = await resolveDatabaseFields(pageId);

  const rowId = id();
  const title = (input.title || "").trim() || date;
  const cells = { [titleField.id]: title, [dateField.id]: date };

  await run(
    "INSERT INTO rows(id,page_id,cells,position,created_by,updated_by) VALUES(?,?,?,?,?,?)",
    rowId,
    pageId,
    JSON.stringify(cells),
    Date.now(),
    user.id,
    user.id,
  );

  let initialHtml = '<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p></p></li></ul>';
  let carriedFrom: string | null = null;

  if (mode === "template") {
    const tpl = await one<{ html: string }>("SELECT html FROM row_templates WHERE page_id=? AND is_default=1 LIMIT 1", pageId);
    if (tpl?.html) initialHtml = uncheckHtml(tpl.html);
  }

  await replaceRowDocument(rowId, initialHtml, user.id);

  if (mode === "carry") {
    const prior = await findPriorRowWithOpenTasks(user, page, dateField.id, date, input.fromRowId);
    if (prior && prior.openNodes.length) {
      carriedFrom = prior.date;
      let publish: () => void = () => {};
      await transaction(async () => {
        const res = await rewriteDocument(pageId, rowId, user.id, (doc) => appendTaskItemsToDoc(doc, prior.openNodes));
        if (res) publish = res.publish;
      }, user);
      publish();
    }
  }

  await reindexRowTasks(user, page, [rowId]);
  await run("UPDATE pages SET updated_at=? WHERE id=?", nowText(), pageId);
  return { rowId, date, title, carriedFrom };
}

function insertTaskItemGrouped(doc: PMNode, taskNode: PMNode, categoryOrder: readonly string[]): PMNode {
  const schema = doc.type.schema;
  const taskListType = schema.nodes.taskList;
  if (!taskListType) return doc;

  if (isEffectivelyEmptyDoc(doc)) {
    const freshList = taskListType.create(null, Fragment.from([taskNode]));
    return doc.type.create(doc.attrs, Fragment.from([freshList]), doc.marks);
  }

  // Locate the first top-level taskList to insert into in category group order.
  let listIndex = -1;
  for (let i = 0; i < doc.childCount; i++) {
    if (doc.child(i).type.name === "taskList") {
      listIndex = i;
      break;
    }
  }
  if (listIndex === -1) {
    const newList = taskListType.create(null, Fragment.from([taskNode]));
    return doc.type.create(doc.attrs, doc.content.append(Fragment.from([newList])), doc.marks);
  }

  const list = doc.child(listIndex);
  const items: PMNode[] = [];
  list.forEach((child) => items.push(child));

  const targetCat = typeof taskNode.attrs.category === "string" && taskNode.attrs.category ? taskNode.attrs.category : "";
  const rankOf = (cat: string) => {
    if (!cat) return categoryOrder.length + 1;
    const idx = categoryOrder.indexOf(cat);
    return idx >= 0 ? idx : categoryOrder.length;
  };
  const targetRank = rankOf(targetCat);

  let insertAt = items.length;
  let lastSame = -1;
  for (let i = 0; i < items.length; i++) {
    const c = typeof items[i].attrs.category === "string" && items[i].attrs.category ? (items[i].attrs.category as string) : "";
    if (c === targetCat) lastSame = i;
  }
  if (lastSame >= 0) {
    insertAt = lastSame + 1;
  } else {
    const firstAfter = items.findIndex((item) => {
      const c = typeof item.attrs.category === "string" && item.attrs.category ? (item.attrs.category as string) : "";
      return rankOf(c) > targetRank;
    });
    insertAt = firstAfter >= 0 ? firstAfter : items.length;
  }

  items.splice(insertAt, 0, taskNode);
  const nextList = list.type.create(list.attrs, Fragment.fromArray(items), list.marks);
  const children: PMNode[] = [];
  for (let i = 0; i < doc.childCount; i++) children.push(i === listIndex ? nextList : doc.child(i));
  return doc.type.create(doc.attrs, Fragment.fromArray(children), doc.marks);
}

/**
 * Quickly appends a new unchecked TODO item to a day's record (creating the
 * day record automatically if it does not exist yet). Live-updates open editors.
 */
export async function quickAddDailyTodo(
  user: Identity,
  input: { pageId: string; rowId?: string; date?: string; text: string; category?: string | null },
) {
  const pageId = uuid.parse(input.pageId);
  const text = z.string().trim().min(1).max(1000).parse(input.text);
  const category =
    typeof input.category === "string" && /^[a-z0-9_-]{1,40}$/i.test(input.category.trim())
      ? input.category.trim()
      : null;
  const page = await requirePage(user, pageId, true);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  await requireUnlocked(user, page);
  const { dateField, db } = await resolveDatabaseFields(pageId);
  const categoryOrder = (db.settings?.dailyCategories || []).map((c) => c.id);

  let rowId = input.rowId ? uuid.parse(input.rowId) : null;
  let targetDate: string | null = input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : null;
  if (!rowId) {
    const date = daySchema.parse(input.date);
    targetDate = date;
    const rows = await all<Row>("SELECT * FROM rows WHERE page_id=? ORDER BY position ASC", pageId);
    const existing = rows.find((r) => rowDateOf(parseCells(r.cells), dateField.id) === date);
    if (existing) {
      rowId = existing.id;
    } else {
      const created = await createDailyTodoDay(user, { pageId, date, mode: "blank" });
      rowId = created.rowId;
    }
  }

  const { row } = await requireRow(user, pageId, rowId, true);
  if (!targetDate) targetDate = rowDateOf(parseCells(row.cells), dateField.id);
  await ensureRowDocument(row);

  const schema = rewriteSchema();
  const taskNode = schema.nodeFromJSON({
    type: "taskItem",
    attrs: {
      checked: false,
      taskUid: makeTaskUid(),
      ...(targetDate ? { originDate: targetDate } : {}),
      ...(category ? { category } : {}),
    },
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

  let publish: () => void = () => {};
  await transaction(async () => {
    const res = await rewriteDocument(pageId, rowId!, user.id, (doc) =>
      category ? insertTaskItemGrouped(doc, taskNode, categoryOrder) : appendTaskItemsToDoc(doc, [taskNode]),
    );
    if (res) publish = res.publish;
  }, user);
  publish();
  await reindexRowTasks(user, page, [rowId]);

  const stored = await one<{ html: string }>("SELECT html FROM row_documents WHERE row_id=?", rowId);
  return { rowId, summary: summarizeDailyHtml(stored?.html || "") };
}

/**
 * Updates custom Daily TODO categories stored on the database settings.
 */
export async function saveDailyCategories(
  user: Identity,
  input: { pageId: string; categories: DailyCategory[] },
) {
  const pageId = uuid.parse(input.pageId);
  const categories = z.array(dailyCategorySchema).min(1).max(16).parse(input.categories);
  const page = await requirePage(user, pageId, true);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  await requireUnlocked(user, page);

  await transaction(async () => {
    const row = await one<{ settings: string }>("SELECT settings FROM databases WHERE page_id=?", pageId);
    let currentSettings: Record<string, unknown> = {};
    try {
      currentSettings = JSON.parse(row?.settings || "{}") || {};
    } catch {}
    currentSettings.dailyCategories = categories;
    await run("UPDATE databases SET settings=? WHERE page_id=?", JSON.stringify(currentSettings), pageId);
    await run("UPDATE pages SET updated_at=? WHERE id=?", nowText(), pageId);
  }, user);

  return { ok: true, categories };
}

function taskOwnTitle(item: PMNode): string {
  for (let i = 0; i < item.childCount; i++) {
    const child = item.child(i);
    if (child.type.name === "paragraph") return child.textContent.replace(/\s+/g, " ").trim();
  }
  return item.textContent.replace(/\s+/g, " ").trim();
}

/**
 * Appends open unchecked tasks from the latest prior day into an existing day
 * record (deduplicating tasks already present by title), live-updating open editors.
 */
export async function carryOverDailyTodos(
  user: Identity,
  input: { pageId: string; rowId: string; date: string; fromRowId?: string },
) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);
  const date = daySchema.parse(input.date);

  const { page, row } = await requireRow(user, pageId, rowId, true);
  const { dateField } = await resolveDatabaseFields(pageId);
  await ensureRowDocument(row);

  const prior = await findPriorRowWithOpenTasks(user, page, dateField.id, date, input.fromRowId);
  if (!prior || !prior.openNodes.length) {
    return { added: 0, fromDate: null };
  }

  let added = 0;
  let publish: () => void = () => {};
  await transaction(async () => {
    const res = await rewriteDocument(pageId, rowId, user.id, (doc) => {
      const existingTitles = new Set<string>();
      doc.descendants((node) => {
        if (node.type.name === "taskItem") {
          const line = taskOwnTitle(node);
          if (line) existingTitles.add(line);
        }
        return true;
      });
      const fresh = prior.openNodes.filter((n) => {
        const line = taskOwnTitle(n);
        return !line || !existingTitles.has(line);
      });
      if (!fresh.length) return null;
      added = fresh.length;
      return appendTaskItemsToDoc(doc, fresh);
    });
    if (res) publish = res.publish;
  }, user);
  publish();
  if (added > 0) await reindexRowTasks(user, page, [rowId]);

  return { added, fromDate: prior.date };
}

/**
 * Applies the database's default template (with unchecked boxes) into an
 * existing day record.
 */
export async function applyDailyTemplate(
  user: Identity,
  input: { pageId: string; rowId: string },
) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);
  const { page, row } = await requireRow(user, pageId, rowId, true);
  await ensureRowDocument(row);

  const tpl = await one<{ html: string; name: string }>("SELECT html, name FROM row_templates WHERE page_id=? AND is_default=1 LIMIT 1", pageId);
  if (!tpl?.html) throw new HttpError(404, ct("Noch keine Tagesvorlage gespeichert.", "No daily template saved yet."));

  const templateHtml = uncheckHtml(tpl.html);
  const ydoc = new Y.Doc();
  const templateBlocks: PMNode[] = [];
  try {
    const { htmlState } = await import("./document-server");
    Y.applyUpdate(ydoc, htmlState(templateHtml));
    const pm = PMNode.fromJSON(rewriteSchema(), yDocToProsemirrorJSON(ydoc, "default"));
    pm.forEach((child) => templateBlocks.push(child));
  } finally {
    ydoc.destroy();
  }

  let publish: () => void = () => {};
  await transaction(async () => {
    const res = await rewriteDocument(pageId, rowId, user.id, (doc) => {
      if (isEffectivelyEmptyDoc(doc)) {
        return doc.type.create(doc.attrs, Fragment.fromArray(templateBlocks), doc.marks);
      }
      return doc.type.create(doc.attrs, doc.content.append(Fragment.fromArray(templateBlocks)), doc.marks);
    });
    if (res) publish = res.publish;
  }, user);
  publish();
  await reindexRowTasks(user, page, [rowId]);
  return { ok: true, templateName: tpl.name };
}

/**
 * Saves a day's checklist (resetting all checkboxes to unchecked) as the
 * database's default daily template.
 */
export async function saveDailyTodoTemplate(
  user: Identity,
  input: { pageId: string; rowId: string; name?: string },
) {
  const pageId = uuid.parse(input.pageId);
  const rowId = uuid.parse(input.rowId);
  const { page, row } = await requireRow(user, pageId, rowId, true);
  const stored = await ensureRowDocument(row);

  const name = (input.name || "").trim() || ct("Tagesvorlage", "Daily checklist");
  const cleanTemplateHtml = uncheckHtml(stored.html);
  const existing = await one<{ id: string }>("SELECT id FROM row_templates WHERE page_id=? AND is_default=1 LIMIT 1", pageId);
  const templateId = existing?.id || id();

  await transaction(async () => {
    await run("UPDATE row_templates SET is_default=0 WHERE page_id=?", pageId);
    if (existing) {
      await run(
        "UPDATE row_templates SET name=?, cells=?, html=?, is_default=1 WHERE id=? AND page_id=?",
        name,
        JSON.stringify({}),
        cleanTemplateHtml,
        templateId,
        pageId,
      );
    } else {
      await run(
        "INSERT INTO row_templates(id,page_id,name,cells,html,is_default,created_by) VALUES(?,?,?,?,?,1,?)",
        templateId,
        pageId,
        name,
        JSON.stringify({}),
        cleanTemplateHtml,
        user.id,
      );
    }
  }, user);

  return { ok: true, templateId, name, pageId: page.id };
}

/**
 * Ensures the signed-in user's Home screen for `workspaceId` has a full-width
 * `dailyTodos` widget bound to `pageId`.
 */
export async function bindDailyTodosToHome(
  user: Identity,
  input: { workspaceId: string; pageId: string; title?: string; replaceDefault?: boolean },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const pageId = uuid.parse(input.pageId);
  await requireMember(user, workspaceId);
  const page = await requirePage(user, pageId);
  if (page.workspace_id !== workspaceId) throw new HttpError(400, ct("Die Datenbank gehört zu einem anderen Arbeitsbereich.", "The database belongs to another workspace."));

  const state = await homeLayout(user, workspaceId);
  const layout = structuredClone(state.layout);
  const existing = layout.widgets.find((w) => w.kind === "dailyTodos");
  if (existing && existing.kind === "dailyTodos") {
    existing.config = { ...existing.config, pageId, ...(input.title ? { title: input.title } : {}) };
    existing.size = "full";
  } else {
    const widget = makeWidget("dailyTodos", "daily-todos", { pageId, ...(input.title ? { title: input.title } : {}) }, "full");
    if (input.replaceDefault) {
      const greetingWidget = layout.widgets.find((w) => w.kind === "greeting") || makeWidget("greeting", "greeting");
      layout.widgets = [greetingWidget, widget];
      layout.appearance.width = "wide";
    } else {
      const greetingIdx = layout.widgets.findIndex((w) => w.kind === "greeting");
      if (greetingIdx >= 0) layout.widgets.splice(greetingIdx + 1, 0, widget);
      else layout.widgets.unshift(widget);
    }
  }
  return await saveHomeLayout(user, { workspaceId, scope: "workspace", layout });
}

export function extractDailyReviewItems(
  html: string,
  rowId: string,
  dayDate = "",
): {
  total: number;
  done: number;
  byCategory: Record<string, DailyCategoryCounts>;
  completedItems: DailyReviewItem[];
  openItems: DailyReviewItem[];
} {
  if (!html || html === "<p></p>") {
    return { total: 0, done: 0, byCategory: {}, completedItems: [], openItems: [] };
  }
  const doc = parseDocument(html, { decodeEntities: true });
  let total = 0;
  let done = 0;
  const byCategory: Record<string, DailyCategoryCounts> = {};
  const completedItems: DailyReviewItem[] = [];
  const openItems: DailyReviewItem[] = [];

  const hasNestedTask = (li: Element): boolean =>
    !!DomUtils.findOne((el) => el.name === "li" && el.attribs["data-type"] === "taskItem", li.children, true);

  const walk = (nodes: ChildNode[], inheritedCategory: string | null, ancestorPath: string[]) => {
    for (const node of nodes) {
      if (!isEl(node)) continue;
      if (node.name === "li" && node.attribs["data-type"] === "taskItem") {
        const ownCat = node.attribs["data-category"]?.trim() || null;
        const effectiveCat = inheritedCategory !== null ? inheritedCategory : (ownCat || "");
        const text = extractOwnLine(node);
        const status = node.attribs["data-status"];
        const checked = node.attribs["data-checked"] === "true" || status === "cancelled";
        const hasSubtasks = hasNestedTask(node);
        const rawOrigin = node.attribs["data-origin-date"]?.trim() || node.attribs["data-journal-since"]?.trim() || "";
        const originDate = /^\d{4}-\d{2}-\d{2}$/.test(rawOrigin) ? rawOrigin : dayDate;
        const rawUid = node.attribs["data-task-uid"]?.trim() || undefined;
        if (text) {
          total++;
          if (checked) done++;
          const bucket = (byCategory[effectiveCat] ??= { total: 0, done: 0 });
          bucket.total++;
          if (checked) bucket.done++;
          const item: DailyReviewItem = {
            text,
            path: ancestorPath,
            category: effectiveCat,
            checked,
            hasSubtasks,
            rowId,
            ...(rawUid ? { taskUid: rawUid } : {}),
            originDate,
            completedDate: checked && dayDate ? dayDate : null,
            durationDays: 1,
            activeDays: 1,
            isLeaf: !hasSubtasks,
          };
          if (checked) completedItems.push(item);
          else openItems.push(item);
        }
        walk(node.children, effectiveCat, text ? [...ancestorPath, text] : ancestorPath);
        continue;
      }
      walk(node.children, inheritedCategory, ancestorPath);
    }
  };
  walk(doc.children, null, []);
  return { total, done, byCategory, completedItems, openItems };
}

/**
 * Aggregates daily accomplishments, per-task cycle durations, and cross-day
 * merged project progress over a date range (`from`..`to`, max 366 days).
 */
export async function dailyTodoReview(
  user: Identity,
  input: { pageId: string; from: string; to: string; today?: string },
): Promise<DailyReviewPayload> {
  const pageId = uuid.parse(input.pageId);
  const rawFrom = daySchema.parse(input.from);
  const rawTo = daySchema.parse(input.to);
  const from = rawFrom <= rawTo ? rawFrom : rawTo;
  const to = rawFrom <= rawTo ? rawTo : rawFrom;
  const asOf = input.today && /^\d{4}-\d{2}-\d{2}$/.test(input.today) ? input.today : new Date().toISOString().slice(0, 10);

  const spanDays = Math.round(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000,
  );
  if (spanDays > 366) {
    throw new HttpError(400, ct("Zeitraum darf höchstens 366 Tage umfassen.", "Date range cannot exceed 366 days."));
  }

  const page = await requirePage(user, pageId);
  if (page.kind !== "database") throw new HttpError(400, ct("Keine Datenbank.", "Not a database."));
  if (await isEncryptedPage(page)) throw new HttpError(409, ct("Für verschlüsselte Bereiche nicht verfügbar.", "Not available for encrypted spaces."));
  if (await journalLocked(user, page)) throw new HttpError(423, ct("Geschützter Bereich ist gesperrt.", "Protected section is locked."));

  const { dateField, db } = await resolveDatabaseFields(pageId);
  const [rows, hidden] = await Promise.all([
    all<{ id: string; cells: string; content: string; doc_html: string | null }>(
      `SELECT r.id, r.cells, r.content, d.html AS doc_html
       FROM rows r
       LEFT JOIN row_documents d ON d.row_id = r.id
       WHERE r.page_id = ?
       ORDER BY r.position ASC, r.created_at ASC`,
      pageId,
    ),
    hiddenRowIds(user, page),
  ]);

  // Include all historical days up to `to` so tasks started before `from` keep
  // their true originDate, cycle duration, and pre-range completed subtasks.
  const dayDocs: DailyDayHtmlInput[] = [];
  for (const r of rows) {
    if (hidden.has(r.id)) continue;
    const date = rowDateOf(parseCells(r.cells), dateField.id);
    if (!date || date > to) continue;
    const html = r.doc_html ?? r.content ?? "";
    if (!html || html === "<p></p>") continue;
    dayDocs.push({ date, rowId: r.id, html });
  }

  const { days, projects, projectTotals } = buildDailyReviewAnalytics(dayDocs, { from, to }, asOf);

  let totalDone = 0;
  let totalTasks = 0;
  let daysWithDone = 0;
  let rateSum = 0;
  let rateCount = 0;
  const totalByCategory: Record<string, DailyCategoryCounts> = {};

  for (const d of days) {
    totalDone += d.done;
    totalTasks += d.total;
    if (d.done > 0) daysWithDone++;
    if (d.total > 0) {
      rateSum += d.done / d.total;
      rateCount++;
    }
    for (const [cat, c] of Object.entries(d.byCategory)) {
      const b = (totalByCategory[cat] ??= { total: 0, done: 0 });
      b.total += c.total;
      b.done += c.done;
    }
  }

  const activeDays = days.length;
  return {
    databaseId: page.id,
    from,
    to,
    categories: db.settings?.dailyCategories?.length ? db.settings.dailyCategories : null,
    days,
    projects,
    projectTotals,
    totals: {
      activeDays,
      daysWithDone,
      totalDone,
      totalTasks,
      avgDonePerActiveDay: activeDays > 0 ? Math.round((totalDone / activeDays) * 10) / 10 : 0,
      avgDailyCompletionRate: rateCount > 0 ? Math.round((rateSum / rateCount) * 100) : 0,
      byCategory: totalByCategory,
    },
  };
}

/**
 * One-click setup: creates a clean Daily TODO database and binds it to the
 * Home screen.
 */
export async function setupDailyTodos(
  user: Identity,
  input: { workspaceId: string; spaceId?: string; title?: string; bindHome?: boolean },
) {
  const workspaceId = uuid.parse(input.workspaceId);
  const { page } = await resolveOrCreateDailyDatabase(user, {
    workspaceId,
    spaceId: input.spaceId ? uuid.parse(input.spaceId) : undefined,
    title: input.title,
  });
  const home = input.bindHome !== false ? await bindDailyTodosToHome(user, { workspaceId, pageId: page.id }) : null;
  return { databaseId: page.id, title: page.title, home };
}
