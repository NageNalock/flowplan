// Single-node SQLite database driver.
import { AsyncLocalStorage } from "node:async_hooks";
import { currentTx, dbContext, readerThread } from "./context";
import { createSqliteDb } from "./sqlite";
import type { Db, Param, Row } from "./types";

export type { Db, Param, Row, RunResult, TxOptions, Backend } from "./types";
export type { Dialect } from "./dialect";
export { uniqueViolation } from "./dialect";

const holder = globalThis as unknown as { flowplanAsyncDb?: Db; flowplanDbEpoch?: number };
export function database(): Db {
  if (holder.flowplanAsyncDb) return holder.flowplanAsyncDb;
  return (holder.flowplanAsyncDb = opened(createSqliteDb()));
}
export const poolSize = () => 1;

export type OpeningState = { state: "pending" | "running" | "done" | "failed"; error?: string; since?: number };
const opening = globalThis as unknown as { flowplanOpening?: OpeningState };
export const openingState = (): OpeningState => opening.flowplanOpening ?? { state: "pending" };
export function startOpening(): Promise<void> {
  return database().one("SELECT 1").then(
    () => undefined,
    () => undefined,
  );
}
function opened(inner: Db): Db {
  const store = new AsyncLocalStorage<boolean>();
  let ready: Promise<void> | null = null;
  let done = false;
  const wait = (): Promise<void> | null => {
    if (done || store.getStore() || currentTx() || readerThread()) return null;
    return (ready ??= store.run(true, async () => {
      opening.flowplanOpening = { state: "running", since: Date.now() };
      try {
        await dbContext.hooks.open?.(inner.backend);
        opening.flowplanOpening = { state: "done", since: Date.now() };
      } catch (error) {
        console.error("Database: opening steps failed", error);
        opening.flowplanOpening = { state: "failed", error: String((error as Error)?.message || error).slice(0, 300), since: Date.now() };
      } finally {
        done = true;
      }
    }));
  };
  const gate = <T>(fn: () => Promise<T>): Promise<T> => {
    const pending = wait();
    return pending ? pending.then(fn) : fn();
  };
  return {
    ...inner,
    backend: inner.backend,
    dialect: inner.dialect,
    one: (sql, ...params) => gate(() => inner.one(sql, ...params)),
    all: (sql, ...params) => gate(() => inner.all(sql, ...params)),
    run: (sql, ...params) => gate(() => inner.run(sql, ...params)),
    exec: (sql) => gate(() => inner.exec(sql)),
    tx: (fn, options) => gate(() => inner.tx(fn, options)),
    columns: (table) => gate(() => inner.columns(table)),
    inTransaction: () => inner.inTransaction(),
    close: () => inner.close(),
  } as Db;
}

export const databaseEpoch = () => holder.flowplanDbEpoch ?? 0;
export async function closeDatabase() {
  holder.flowplanDbEpoch = databaseEpoch() + 1;
  const current = holder.flowplanAsyncDb;
  holder.flowplanAsyncDb = undefined;
  await current?.close();
}

export const db: Db = {
  get backend() {
    return database().backend;
  },
  get dialect() {
    return database().dialect;
  },
  one: <T = Row>(sql: string, ...params: Param[]) => database().one<T>(sql, ...params),
  all: <T = Row>(sql: string, ...params: Param[]) => database().all<T>(sql, ...params),
  run: (sql, ...params) => database().run(sql, ...params),
  exec: (sql) => database().exec(sql),
  tx: (fn, options) => database().tx(fn, options),
  inTransaction: () => database().inTransaction(),
  columns: (table) => database().columns(table),
  close: () => closeDatabase(),
};

export function poolStats(): { size: number; total: number; idle: number; waiting: number } | null {
  return null;
}
