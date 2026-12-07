// Materializes a run into SQL tables (the "lakehouse" the SQL console queries) and
// defines which role may read which table — a small Lake Formation-style policy.

import type { RunResult } from "../engine/pipeline";
import { REGIONS, Region } from "../engine/types";

export type Cell = string | number | null;
export type Zone = "global" | Region;

export interface Table {
  name: string;
  zone: Zone;
  layer: "bronze" | "silver" | "gold" | "audit";
  description: string;
  columns: { name: string; type: "TEXT" | "INTEGER" | "REAL" }[];
  rows: Cell[][];
}

export type Role = "global-analyst" | `${Region}-operator`;
export const ROLES: Role[] = ["global-analyst", ...REGIONS.map((r) => `${r}-operator` as Role)];

const ts = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString().replace("T", " ").slice(0, 19));
const minute = (ms: number) => ts(Math.floor(ms / 60_000) * 60_000);
export const piiTableName = (r: Region) => `pii_events_${r.replace(/-/g, "_")}`;

export function buildTables(run: RunResult): Table[] {
  const tables: Table[] = [
    {
      name: "silver_events",
      zone: "global",
      layer: "silver",
      description: "Validated, deduplicated, pseudonymized events that crossed the residency boundary.",
      columns: [
        { name: "event_id", type: "TEXT" }, { name: "event_type", type: "TEXT" }, { name: "customer_key", type: "TEXT" },
        { name: "region", type: "TEXT" }, { name: "country", type: "TEXT" }, { name: "channel", type: "TEXT" },
        { name: "amount_usd_cents", type: "INTEGER" }, { name: "event_time", type: "TEXT" }, { name: "ingest_time", type: "TEXT" },
        { name: "ingest_lag_ms", type: "INTEGER" }, { name: "status", type: "TEXT" },
      ],
      rows: run.global.map((g) => [
        g.event_id, g.event_type, g.customer_key, g.region, g.country, g.channel, g.amount_usd_cents,
        ts(g.event_time), ts(g.ingest_time), g.ingest_time - g.event_time, g.status,
      ]),
    },
    {
      name: "gold_revenue_minute",
      zone: "global",
      layer: "gold",
      description: "Event-time tumbling windows emitted by the watermark operator (final values incl. corrections).",
      columns: [
        { name: "region", type: "TEXT" }, { name: "window_start", type: "TEXT" }, { name: "revenue_usd", type: "REAL" },
        { name: "first_emitted_revenue_usd", type: "REAL" }, { name: "captures", type: "INTEGER" }, { name: "auths", type: "INTEGER" },
        { name: "refunds", type: "INTEGER" }, { name: "signups", type: "INTEGER" }, { name: "versions", type: "INTEGER" },
        { name: "late_events", type: "INTEGER" }, { name: "first_fired_at", type: "TEXT" }, { name: "freshness_sec", type: "REAL" },
      ],
      rows: run.windows.map((w) => [
        w.region, ts(w.start), w.metrics.revenue_usd_cents / 100, w.firstFiredRevenue === null ? null : w.firstFiredRevenue / 100,
        w.metrics.captures, w.metrics.auths, w.metrics.refunds, w.metrics.signups, w.versions, w.lateEvents,
        ts(w.firstFiredAt), w.firedByEndOfStream || w.firstFiredAt === null ? null : (w.firstFiredAt - w.end) / 1000,
      ]),
    },
    {
      name: "naive_revenue_minute",
      zone: "global",
      layer: "gold",
      description: "What a processing-time dashboard shows: revenue bucketed by arrival time.",
      columns: [{ name: "region", type: "TEXT" }, { name: "minute", type: "TEXT" }, { name: "revenue_usd", type: "REAL" }],
      rows: [...run.naive].map(([k, m]) => {
        const [region, start] = k.split("|");
        return [region, ts(Number(start)), m.revenue_usd_cents / 100];
      }),
    },
    {
      name: "late_events",
      zone: "global",
      layer: "silver",
      description: "Late side output: events that arrived after their window was purged. Input to reconciliation.",
      columns: [
        { name: "event_id", type: "TEXT" }, { name: "region", type: "TEXT" }, { name: "event_type", type: "TEXT" },
        { name: "event_time", type: "TEXT" }, { name: "ingest_time", type: "TEXT" }, { name: "lateness_sec", type: "REAL" },
        { name: "revenue_usd", type: "REAL" },
      ],
      rows: run.lateEvents.map((l) => [
        l.event_id, l.region, l.event_type, ts(l.event_time), ts(l.ingest_time), Math.round(l.lateness_ms / 100) / 10,
        l.event_type === "payment_captured" || l.event_type === "refund" ? l.amount_usd_cents / 100 : 0,
      ]),
    },
    {
      name: "quarantine",
      zone: "global",
      layer: "bronze",
      description: "Records that failed the quality gate, with reason codes. Raw payload with PII redacted.",
      columns: [
        { name: "record_key", type: "TEXT" }, { name: "region", type: "TEXT" }, { name: "ingest_time", type: "TEXT" },
        { name: "reasons", type: "TEXT" }, { name: "payload_redacted", type: "TEXT" },
      ],
      rows: run.quarantine.map((q) => [q.key, q.region, ts(q.ingest_time), q.reasons.join(","), JSON.stringify(redact(q.payload))]),
    },
    {
      name: "residency_audit",
      zone: "global",
      layer: "audit",
      description: "Per-region counts of rows kept in-region, exported pseudonymized, and blocked by the PII guard.",
      columns: [
        { name: "region", type: "TEXT" }, { name: "rows_stored_in_region", type: "INTEGER" }, { name: "rows_exported", type: "INTEGER" },
        { name: "pii_fields_stripped", type: "INTEGER" }, { name: "rows_blocked", type: "INTEGER" },
      ],
      rows: REGIONS.map((r) => {
        const a = run.residency[r];
        return [r, a.storedLocally, a.exported, a.piiFieldsStripped, a.blocked];
      }),
    },
  ];

  for (const r of REGIONS) {
    tables.push({
      name: piiTableName(r),
      zone: r,
      layer: "silver",
      description: `Full records including PII. Physically stored in ${r}; never replicated out.`,
      columns: [
        { name: "event_id", type: "TEXT" }, { name: "customer_id", type: "TEXT" }, { name: "email", type: "TEXT" },
        { name: "event_type", type: "TEXT" }, { name: "country", type: "TEXT" }, { name: "channel", type: "TEXT" },
        { name: "amount_local_minor", type: "INTEGER" }, { name: "currency", type: "TEXT" }, { name: "event_time", type: "TEXT" },
      ],
      rows: run.regional[r].map((e) => [
        e.event_id, e.customer_id, e.email, e.event_type, e.country, e.channel, e.amount_cents, e.currency, ts(e.event_time),
      ]),
    });
  }
  return tables;
}

export function tablesForRole(all: Table[], role: Role): Table[] {
  if (role === "global-analyst") return all.filter((t) => t.zone === "global");
  const region = role.replace("-operator", "") as Region;
  return all.filter((t) => t.zone === region || t.name === "residency_audit");
}

/** Policy check before a query runs. Returns an error message or null. */
export function checkAccess(sql: string, all: Table[], role: Role): string | null {
  const allowed = new Set(tablesForRole(all, role).map((t) => t.name));
  for (const t of all) {
    if (allowed.has(t.name)) continue;
    if (new RegExp(`\\b${t.name}\\b`, "i").test(sql)) {
      return `AccessDenied: ${t.name} lives in the ${t.zone} residency zone. Role "${role}" has no grant on it. Cross-border reads of PII are blocked by policy.`;
    }
  }
  return null;
}

function redact(p: unknown): unknown {
  if (!p || typeof p !== "object") return p;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    out[k] = ["email", "customer_id", "cust"].includes(k) ? "[redacted]" : v;
  }
  return out;
}

export { minute };
