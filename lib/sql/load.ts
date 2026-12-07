// Loads tables into a sql.js (SQLite/WASM) database. Shared by the browser console and the tests.
import type { Database, SqlJsStatic } from "sql.js";
import type { Table } from "./tables";

export function createDatabase(SQL: SqlJsStatic, tables: Table[]): Database {
  const db = new SQL.Database();
  db.run("BEGIN");
  for (const t of tables) {
    db.run(`CREATE TABLE ${t.name} (${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")})`);
    const stmt = db.prepare(`INSERT INTO ${t.name} VALUES (${t.columns.map(() => "?").join(", ")})`);
    for (const row of t.rows) stmt.run(row);
    stmt.free();
  }
  db.run("COMMIT");
  return db;
}

export interface QueryResult {
  columns: string[];
  rows: (string | number | null | Uint8Array)[][];
  ms: number;
}

export function runQuery(db: Database, sql: string): QueryResult {
  const t = performance.now();
  const res = db.exec(sql);
  const last = res[res.length - 1];
  return { columns: last?.columns ?? [], rows: (last?.values as QueryResult["rows"]) ?? [], ms: performance.now() - t };
}
