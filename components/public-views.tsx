import { requestLocale, serverT } from "@/lib/i18n-server";
import { localeTag } from "@/lib/i18n";
import { Temporal } from "@/lib/date-values";
import { calendarWeekStart, scheduleFields, weekdayLabels } from "@/lib/database-calendar";
import { PublicCalendarGrid } from "./public-calendar-grid";
import { cellText } from "@/lib/database";
import {
  occurrenceDates,
  parseRecurrence,
  shiftDateValue,
} from "@/lib/recurrence";
import { publicField } from "@/lib/shared-content";
import type { Field, Row, View } from "@/lib/types";

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export function publicMonth(value: string | undefined) {
  return value && MONTH.test(value)
    ? value
    : Temporal.Now.plainDateISO("UTC").toString().slice(0, 7);
}
const shiftMonth = (month: string, by: number) =>
  Temporal.PlainYearMonth.from(month).add({ months: by }).toString();
const monthLabel = (month: string, tag: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString(tag, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

export function publicLayout(view: View, fields: Field[], _study?: unknown) {
  if (view.type === "calendar") {
    const { start, end, invalidEnd } = scheduleFields(fields, view);
    return !!start && !invalidEnd && publicField(start) && (!end || publicField(end));
  }
  return ["table", "board", "gallery", "list"].includes(view.type);
}

type Span = { row: Row; start: string; end: string; occurrence: boolean };
function spans(rows: Row[], fields: Field[], view: View, from: string, to: string) {
  const { start, end } = scheduleFields(fields, view);
  if (!start) return [];
  const result: Span[] = [];
  for (const row of rows) {
    const first = row.cells[start.id],
      last = end ? row.cells[end.id] : undefined;
    if (typeof first !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(first)) continue;
    const a = first.slice(0, 10),
      b = typeof last === "string" && /^\d{4}-\d{2}-\d{2}/.test(last) ? last.slice(0, 10) : a;
    if (b < a) continue;
    const length = Temporal.PlainDate.from(a).until(Temporal.PlainDate.from(b)).days;
    const add = (s: string, occurrence: boolean) => {
      const e = Temporal.PlainDate.from(s).add({ days: length }).toString();
      if (e >= from && s <= to) result.push({ row, start: s, end: e, occurrence });
    };
    add(a, false);
    const rule = parseRecurrence(row.recurrence);
    if (rule)
      for (const date of occurrenceDates(
        first,
        rule,
        Temporal.PlainDate.from(from).subtract({ days: length }).toString(),
        to,
        200,
      ))
        add(shiftDateValue(a, Temporal.PlainDate.from(a).until(Temporal.PlainDate.from(date)).days), true);
  }
  return result.sort((x, y) => x.start.localeCompare(y.start) || x.end.localeCompare(y.end));
}

async function MonthNav({ month, link }: { month: string; link: (month: string) => string }) {
  const t = await serverT();
  return (
    <nav className="public-month" aria-label={t("Zeitraum", "Period")}>
      <a href={link(shiftMonth(month, -1))} aria-label={t("Vorheriger Monat", "Previous month")}>←</a>
      <strong>{monthLabel(month, localeTag(await requestLocale()))}</strong>
      <a href={link(shiftMonth(month, 1))} aria-label={t("Nächster Monat", "Next month")}>→</a>
    </nav>
  );
}
const title = (row: Row, fields: Field[], untitled: string) =>
  cellText(row.cells[fields[0]?.id]) || untitled;

export async function PublicCalendar({
  records,
  fields,
  view,
  month,
  monthLink,
  recordLink,
  editable = false,
  token = "",
  pageId = "",
}: {
  records: Row[];
  fields: Field[];
  view: View;
  month: string;
  monthLink: (month: string) => string;
  recordLink: (row: Row) => string;
  editable?: boolean;
  token?: string;
  pageId?: string;
}) {
  const t = await serverT();
  const schedule = scheduleFields(fields, view);
  const first = Temporal.PlainDate.from(`${month}-01`);
  const config = view.calendar || { mode: "month", timeZone: "UTC" };
  const locale = await requestLocale();
  const sunday = calendarWeekStart(config, locale) === "sunday",
    weekends = config.showWeekends !== false;
  const offset = (d: Temporal.PlainDate) => (sunday ? d.dayOfWeek % 7 : d.dayOfWeek - 1);
  const gridStart = first.subtract({ days: offset(first) });
  const lastDay = first.add({ months: 1 }).subtract({ days: 1 });
  const gridEnd = lastDay.add({ days: 6 - offset(lastDay) });
  const days: string[] = [];
  for (let d = gridStart; Temporal.PlainDate.compare(d, gridEnd) <= 0; d = d.add({ days: 1 }))
    if (weekends || d.dayOfWeek < 6) days.push(d.toString());
  const entries = spans(records, fields, view, days[0], days[days.length - 1]);
  return (
    <section className="public-calendar" aria-label={t("Kalender", "Calendar")}>
      <MonthNav month={month} link={monthLink} />
      <PublicCalendarGrid
        days={days}
        month={month}
        labels={weekdayLabels(config, locale)}
        weekends={weekends}
        editable={editable}
        token={token}
        pageId={pageId}
        startField={schedule.start?.id || ""}
        endField={schedule.end?.id}
        entries={entries.map((e) => ({
          rowId: e.row.id,
          title: title(e.row, fields, t("Ohne Titel", "Untitled")),
          href: recordLink(e.row),
          start: e.start,
          end: e.end,
          occurrence: e.occurrence,
        }))}
      />
    </section>
  );
}

export async function PublicTimeline(_props: {
  pageId: string;
  records: Row[];
  fields: Field[];
  view: View;
  recordLink: (row: Row) => string;
}) {
  return null;
}

export async function PublicChart(_props: {
  records: Row[];
  fields: Field[];
  view: View;
}) {
  return null;
}
