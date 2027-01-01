// Pure SQLite FTS5 full-text index store.
import { one, run, sql } from "./db";

type Param = string | number | null;

export const foldText = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}+/gu, "");

export async function ensureSearchStore(): Promise<boolean> {
  return false;
}

export async function refreshSearchStats(_force = false) {}

export async function removeEntry(pageId: string, key: string) {
  await run("DELETE FROM search_index WHERE rowid IN (SELECT id FROM search_index_content WHERE c0=? AND c1=?)", pageId, key);
}

export async function addEntry(pageId: string, key: string, title: string, body: string) {
  await run("INSERT INTO search_index(page_id,row_id,title,body) VALUES(?,?,?,?)", pageId, key, title, body);
}

export async function clearIndex() {
  await run("DELETE FROM search_index");
}

export async function removePages(pageIds: string[]) {
  for (let i = 0; i < pageIds.length; i += 500) {
    const batch = pageIds.slice(i, i + 500);
    await run(`DELETE FROM search_index WHERE page_id IN (${batch.map(() => "?").join(",")})`, ...batch);
  }
}

export const entryOrder = () => "";
export const entryId = () => "s.rowid";
export const entryIdIn = () => `s.rowid IN ${sql.jsonValues()}`;

export type TextMatch = { where: string; whereArgs: Param[]; rank: string; rankArgs: Param[] };
export function textMatch(phrases: string[], options: { titleOnly?: boolean } = {}): TextMatch {
  const query = phrases.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
  return {
    where: "search_index MATCH ?",
    whereArgs: [options.titleOnly ? `title : (${query})` : query],
    rank: "bm25(search_index,0,0,10,1)",
    rankArgs: [],
  };
}

export function snippet(_phrases: string[], start: string, end: string): { sql: string; args: Param[]; finish: (value: string) => string } {
  return { sql: "snippet(search_index,3,?,?,'…',40)", args: [start, end], finish: (value) => value };
}

export async function searchStoreInfo() {
  return {
    backend: "sqlite" as const,
    trigram: false,
    entries: Number((await one<{ n: number }>("SELECT count(*) n FROM search_index"))?.n || 0),
  };
}
