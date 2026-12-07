"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Database, SqlJsStatic } from "sql.js";
import type { RunResult } from "@/lib/engine/pipeline";
import { createDatabase, QueryResult, runQuery } from "@/lib/sql/load";
import { PRESETS } from "@/lib/sql/presets";
import { buildTables, checkAccess, Role, ROLES, tablesForRole } from "@/lib/sql/tables";

type InitSqlJs = (cfg: { locateFile: (f: string) => string }) => Promise<SqlJsStatic>;
const getInit = () => (window as unknown as { initSqlJs?: InitSqlJs }).initSqlJs;

let sqlPromise: Promise<SqlJsStatic> | null = null;
function loadSql(): Promise<SqlJsStatic> {
  if (sqlPromise) return sqlPromise;
  sqlPromise = new Promise((resolve, reject) => {
    const boot = () => getInit()!({ locateFile: (f) => `/sqljs/${f}` }).then(resolve, reject);
    if (getInit()) return boot();
    const s = document.createElement("script");
    s.src = "/sqljs/sql-wasm.js";
    s.async = true;
    s.onload = boot;
    s.onerror = () => reject(new Error("Could not load the SQLite WebAssembly runtime"));
    document.head.appendChild(s);
  });
  return sqlPromise;
}

export default function SqlConsole({ run }: { run: RunResult }) {
  const [SQL, setSQL] = useState<SqlJsStatic | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [role, setRole] = useState<Role>("global-analyst");
  const [presetId, setPresetId] = useState<string>(PRESETS[0].id);
  const [sql, setSql] = useState(PRESETS[0].sql);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dbs = useRef(new Map<string, Database>());

  const tables = useMemo(() => buildTables(run), [run]);
  const visible = tablesForRole(tables, role);
  const preset = PRESETS.find((p) => p.id === presetId);

  useEffect(() => {
    loadSql().then(setSQL, (e) => setLoadErr(String(e?.message ?? e)));
  }, []);

  // New run -> drop cached databases.
  useEffect(() => {
    const cache = dbs.current;
    return () => {
      for (const db of cache.values()) db.close();
      cache.clear();
    };
  }, [tables]);

  const execute = (text = sql, asRole = role) => {
    if (!SQL) return;
    setError(null);
    const denied = checkAccess(text, tables, asRole);
    if (denied) {
      setResult(null);
      setError(denied);
      return;
    }
    try {
      let db = dbs.current.get(asRole);
      if (!db) {
        db = createDatabase(SQL, tablesForRole(tables, asRole));
        dbs.current.set(asRole, db);
      }
      setResult(runQuery(db, text));
    } catch (e) {
      setResult(null);
      setError(String((e as Error).message ?? e));
    }
  };

  // Re-run the current query when the pipeline is re-run, so results track the controls.
  useEffect(() => {
    if (SQL) execute();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [SQL, tables]);

  const choose = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!;
    setPresetId(id);
    setRole(p.role);
    setSql(p.sql);
    execute(p.sql, p.role);
  };

  return (
    <div className="console">
      <div className="card catalog">
        <div className="meta" style={{ marginBottom: 6 }}>
          Tables visible to <span className="mono">{role}</span>
        </div>
        {visible.map((t) => (
          <div
            className="tbl"
            key={t.name}
            title={t.description}
            onClick={() => setSql(`SELECT *\nFROM ${t.name}\nLIMIT 50;`)}
          >
            <span className="nm">{t.name}</span>
            <span className="ly">{t.layer}</span>
            <div className="cols">{t.columns.map((c) => c.name).join(", ")}</div>
          </div>
        ))}
        <div className="meta" style={{ marginTop: 10 }}>
          {tables.length - visible.length} more tables exist in other residency zones.
        </div>
      </div>

      <div className="card">
        <div className="presets">
          {PRESETS.map((p) => (
            <button key={p.id} className={`chip ${presetId === p.id ? "active" : ""}`} onClick={() => choose(p.id)}>
              {p.title}
            </button>
          ))}
        </div>
        {preset && preset.sql === sql && (
          <p className="question">
            <b>Question:</b> {preset.question}
          </p>
        )}
        <textarea
          className="sql"
          spellCheck={false}
          aria-label="SQL query"
          value={sql}
          onChange={(e) => {
            setSql(e.target.value);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              execute();
            }
          }}
        />
        <div className="console-bar">
          <button className="btn primary" onClick={() => execute()} disabled={!SQL}>
            {SQL ? "Run query" : "Loading SQLite…"}
          </button>
          <span className="meta">
            <span className="kbd">Ctrl</span> + <span className="kbd">Enter</span>
          </span>
          <span className="meta" style={{ marginLeft: "auto" }}>
            Query as
          </span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        {loadErr && <div className="error">{loadErr}</div>}
        {error && <div className="error">{error}</div>}
        {result && !error && (
          <>
            <div className="meta" style={{ marginBottom: 6 }}>
              {result.rows.length} row{result.rows.length === 1 ? "" : "s"} · {result.ms.toFixed(1)} ms · SQLite (WebAssembly) in your browser
            </div>
            <div className="results">
              <table className="data">
                <thead>
                  <tr>
                    {result.columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.slice(0, 300).map((row, i) => (
                    <tr key={i}>
                      {row.map((v, j) => (
                        <td key={j} className={typeof v === "number" ? "num" : "mono"} style={{ fontSize: 12 }}>
                          {v === null ? <span className="meta">NULL</span> : String(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
