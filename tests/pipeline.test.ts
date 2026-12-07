import { describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { runPipeline } from "@/lib/engine/pipeline";
import { DEFAULT_CONFIG, PipelineConfig } from "@/lib/engine/types";
import { PRESETS } from "@/lib/sql/presets";
import { buildTables, checkAccess, tablesForRole } from "@/lib/sql/tables";
import { createDatabase, runQuery } from "@/lib/sql/load";

const cfg = (patch: (c: PipelineConfig) => void = () => {}) => {
  const c = structuredClone(DEFAULT_CONFIG);
  patch(c);
  return c;
};

describe("end-to-end run", () => {
  const run = runPipeline(cfg());

  it("is deterministic for a seed", () => {
    const again = runPipeline(cfg());
    expect(again.counts).toEqual(run.counts);
    expect(again.accuracy).toEqual(run.accuracy);
  });

  it("accounts for every broker record exactly once", () => {
    const c = run.counts;
    expect(c.quarantined + c.duplicates + c.blocked + c.onTime + c.lateAccepted + c.lateDropped).toBe(c.records);
  });

  it("exports exactly the clean, unique events (nothing lost, nothing doubled)", () => {
    expect(run.counts.exported).toBe(run.counts.truthEvents);
  });

  it("beats processing-time aggregation by a wide margin", () => {
    expect(run.accuracy.processingTime).toBeGreaterThan(0.1);
    expect(run.accuracy.eventTime).toBeLessThan(run.accuracy.processingTime / 3);
  });

  it("reconciliation of the late side output recovers ground truth exactly", () => {
    expect(run.accuracy.reconciled).toBe(0);
  });

  it("enough allowed lateness makes the streaming result exact on its own", () => {
    const r = runPipeline(cfg((c) => (c.watermark.allowedLatenessSec = 900)));
    expect(r.counts.lateDropped).toBe(0);
    expect(r.accuracy.eventTime).toBe(0);
    expect(r.state.maxOpenWindows).toBeGreaterThan(run.state.maxOpenWindows); // ...at a state cost
  });

  it("with no chaos, nothing is quarantined, duplicated or dropped", () => {
    const r = runPipeline(cfg((c) => (c.chaos.enabled = false)));
    expect(r.counts.quarantined + r.counts.duplicates + r.counts.lateDropped).toBe(0);
    expect(r.accuracy.eventTime).toBe(0);
  });

  it("leaky exporter is contained by the guard", () => {
    const r = runPipeline(cfg((c) => (c.chaos.leakyExporter = true)));
    expect(r.counts.blocked).toBeGreaterThan(0);
    const leaked = r.global.some((g) => JSON.stringify(g).includes("@"));
    expect(leaked).toBe(false);
  });
});

describe("SQL layer", async () => {
  const SQL = await initSqlJs();
  const run = runPipeline(cfg());
  const tables = buildTables(run);

  it.each(PRESETS.filter((p) => p.id !== "cross-border"))("preset '$title' runs and returns rows", (p) => {
    expect(checkAccess(p.sql, tables, p.role)).toBeNull();
    const db = createDatabase(SQL, tablesForRole(tables, p.role));
    const res = runQuery(db, p.sql);
    expect(res.rows.length).toBeGreaterThan(0);
    db.close();
  });

  it("blocks a global analyst from reading regional PII", () => {
    const p = PRESETS.find((x) => x.id === "cross-border")!;
    expect(checkAccess(p.sql, tables, "global-analyst")).toMatch(/AccessDenied/);
  });

  it("global tables carry no email addresses", () => {
    for (const t of tablesForRole(tables, "global-analyst")) {
      for (const row of t.rows) for (const v of row) if (typeof v === "string") expect(v).not.toMatch(/@example\./);
    }
  });

  it("root-cause query shows streaming + late equals naive in total", () => {
    const db = createDatabase(SQL, tablesForRole(tables, "global-analyst"));
    const one = (q: string) => Number(runQuery(db, q).rows[0][0]);
    const naive = one("SELECT SUM(revenue_usd) FROM naive_revenue_minute");
    const recon = one("SELECT (SELECT SUM(revenue_usd) FROM gold_revenue_minute) + (SELECT SUM(revenue_usd) FROM late_events)");
    expect(recon).toBeCloseTo(naive, 2);
    db.close();
  });
});
