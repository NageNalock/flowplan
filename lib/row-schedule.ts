// Calendar view date rescheduling (Gantt/timeline dependency cascades removed).
import { z } from "zod";
import { one, run, nowText } from "./db";
import { HttpError } from "./auth";
import { requirePage } from "./permissions";
import { assertRowAccess } from "./row-access";
import { calendarChangeSchema, calendarPatch, schedulePatch } from "./database-calendar";
import { assertNoNewTimes } from "./database-operations";
import { assertFieldsWritable } from "./field-access";
import type { Field, Identity, View } from "./types";

const changedKeys = (before: Record<string, unknown>, after: Record<string, unknown>) =>
  Object.keys(after).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));

const changeSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("set"),
    start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    end: z.string().regex(/^(?:\d{4}-\d{2}-\d{2})?$/),
  }),
  z.object({
    operation: z.enum(["move", "resize-start", "resize-end"]),
    days: z.number().int().min(-366000).max(366000),
  }),
]);

export async function scheduleRow(
  user: Identity,
  pageId: string,
  input: Record<string, unknown>,
  context?: { fields: Field[]; views: View[]; version: number },
) {
  const page = await requirePage(user, pageId, true);
  if (page.locked) throw new HttpError(409, "Diese Seite ist gesperrt.");
  const stored = await one<{ fields: string; views: string; version: number }>(
    "SELECT * FROM databases WHERE page_id=?",
    pageId,
  );
  if (!stored) throw new HttpError(400, "Datenbank fehlt.");
  const db = context || {
    fields: JSON.parse(stored.fields) as Field[],
    views: JSON.parse(stored.views) as View[],
    version: stored.version,
  };
  if (input.version !== db.version)
    throw new HttpError(409, "Die Ansicht wurde inzwischen geändert. Bitte neu laden.");
  const view = db.views.find((v) => v.id === input.viewId);
  if (!view || view.type !== "calendar")
    throw new HttpError(400, "Kalender-Ansicht fehlt.");
  const rid = z.string().uuid().parse(input.rowId),
    row = await one<{ id: string; cells: string; version: number }>(
      "SELECT id,cells,version,access,created_by FROM rows WHERE id=? AND page_id=?",
      rid,
      pageId,
    );
  if (!row) throw new HttpError(404, "Datensatz fehlt.");
  await assertRowAccess(user, page, row, true);
  if (input.rowVersion !== row.version)
    throw new HttpError(409, "Datensatz wurde inzwischen geändert. Dein Entwurf bleibt erhalten.");
  const cells = JSON.parse(row.cells),
    change = z.union([changeSchema, calendarChangeSchema]).parse(input.change);
  let patch;
  try {
    patch =
      "timeZone" in change
        ? calendarPatch({ cells }, db.fields, view, change)
        : schedulePatch({ cells }, db.fields, view, change);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
  assertNoNewTimes(db.fields, patch, cells);
  await assertFieldsWritable(user, page, db.fields, changedKeys(cells, patch));
  const nextCells = JSON.stringify({ ...cells, ...patch });
  if (nextCells.length > 200000) throw new HttpError(413, "Datensatz zu groß.");
  await run(
    "UPDATE rows SET cells=?,version=version+1,updated_at=?,updated_by=? WHERE id=?",
    nextCells,
    nowText(),
    user.id,
    rid,
  );
  return { ok: true, moved: 0 };
}

export async function linkTimeline(_user: Identity, _pageId: string, _input: Record<string, unknown>) {
  throw new HttpError(400, "Timeline-Ansicht nicht unterstützt.");
}
export async function unlinkTimeline(_user: Identity, _pageId: string, _input: Record<string, unknown>) {
  throw new HttpError(400, "Timeline-Ansicht nicht unterstützt.");
}
export async function restoreTimeline(_user: Identity, _pageId: string, _input: Record<string, unknown>) {
  throw new HttpError(400, "Timeline-Ansicht nicht unterstützt.");
}
export async function cascadeTimeline(_user: Identity, _pageId: string, _input: Record<string, unknown>) {
  throw new HttpError(400, "Timeline-Ansicht nicht unterstützt.");
}
