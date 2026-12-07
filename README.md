# Watermark

[![ci](https://github.com/kashishchaudhari/watermark-pipeline/actions/workflows/ci.yml/badge.svg)](https://github.com/kashishchaudhari/watermark-pipeline/actions/workflows/ci.yml)

**An event-time streaming pipeline for cross-region payment analytics.** It keeps revenue and acquisition metrics correct when events arrive late, out of order, duplicated or malformed, and it keeps PII inside its home region while doing so.

**Live demo:** [watermark-pipeline.vercel.app](https://watermark-pipeline.vercel.app) &nbsp;·&nbsp; **API:** [/api/run](https://watermark-pipeline.vercel.app/api/run) &nbsp;·&nbsp; **Tests:** `npm test` (39 passing)

!\[Dashboard](docs/screenshot.png)

\---

## The problem

Most real-time revenue dashboards bucket events by **when they arrived**. Mobile clients go offline, producers retry, an edge region buffers traffic during an outage and flushes it later. The dashboard then shows a dip that never happened, followed by a spike that never happened, and someone in finance files a ticket.

In this project's default run (seed 42, three regions, \~2,400 records):

|Approach|Revenue error vs ground truth (WAPE)|
|-|-|
|Naive: aggregate by processing time|**22.1%**|
|Event-time windows, first emission only|11.1%|
|Event-time windows with allowed-lateness corrections|**4.1%**|
|...plus reconciliation of the late side output|**0.00%**|

Even on a perfectly clean stream, the naive approach is 3.3% off from sub-second network lag at minute boundaries. Event time is 0.00%.

## What it does

```
 Source (US / EU / IN)            Regional zone                          Global analytics zone
 ───────────────────────          ─────────────────────────────          ─────────────────────────────────
 payments.events.us-east-1  ─┐    Quality gate   ── quarantine (DLQ)
 payments.events.eu-central-1├──► (validate + upcast v1→v2)
 payments.events.ap-south-1 ─┘          │
                                       Dedup (idempotency, TTL state)
                                        │
                                       Residency router ── full record ──► regional PII store
                                        │  pseudonymize customer\_id (per-region key)
                                        │  drop email, normalize to USD
                                        │  guard: fail closed if any PII would leave
                                        ▼
                                   Event-time windows (per-region watermark) ──► gold\_revenue\_minute
                                        │  fire at watermark, correct within allowed lateness
                                        └── too late ──► late\_events side output ──► reconciliation
```

|Stage|What it does|AWS equivalent in production|
|-|-|-|
|Ingest|One topic per region, offsets per partition, at-least-once delivery|Kinesis Data Streams or MSK, per region|
|Quality gate|11 field rules, schema v1→v2 upcasting, reason-coded quarantine|Lambda + Glue Schema Registry, S3 dead-letter prefix|
|Dedup|Idempotency on `event\_id` with bounded TTL state|DynamoDB conditional put with TTL / Flink keyed state TTL|
|Residency router|Full record stays in-region; pseudonymized row exported; PII guard fails closed|Regional S3 buckets + per-region KMS keys, Lake Formation|
|Watermark windows|Tumbling 1-minute event-time windows, bounded out-of-orderness, allowed lateness, side output|Amazon Managed Service for Apache Flink|
|Gold + reconciliation|Gold tables, late events merged back nightly|S3 + Iceberg, Athena / Redshift, `MERGE INTO`|

Reference Flink SQL and Athena DDL for the production version are in [`sql/`](sql/).

## How the watermark works

!\[Watermark chart](docs/watermark-chart.png)

Each dot is an event: when it happened (y) against when the pipeline received it (x). Events on the dashed diagonal arrived instantly.

* **Watermark** (white step line) = `max(event\_time seen in region) − bound`. It is the pipeline's claim that it has probably seen everything up to that point.
* A window `\[t, t+60s)` **fires** when the watermark passes `t+60s`. The result is emitted without waiting forever.
* Until the watermark passes `t+60s + allowed\_lateness`, late events **update** the fired window (green dots). Downstream sees a new version.
* After that the window state is purged and late events go to a **side output** (orange dots) for batch reconciliation, so they are counted, just not in real time.
* Watermarks are **per region**. A stalled EU edge never holds back US results.

The orange column at 14:19 is the simulated EU edge outage: events from 14:10–14:14 were buffered and flushed several minutes later.

**The trade-off you can play with:** raise allowed lateness to 10 minutes and the streaming result becomes exact without reconciliation, but peak open windows (state held in memory) grows from 12 to 36. Lower it and results are cheaper and fresher but lean harder on the batch layer.

## Things to try in the demo

1. **Replay stream** on the EU tab and watch windows fire as the watermark climbs.
2. **Wait for stragglers** scenario: side output drops to zero, state cost goes up.
3. **Exporter PII bug** scenario: one of four export workers ships a stale column list containing `email`. The guard blocks every affected row (fail closed), the residency cards turn red, and the headline explains the cost.
4. **SQL console → Root cause: EU revenue dip.** It reconciles naive vs streaming vs late events minute by minute and shows the dip was arrival time, not customers.
5. **SQL console → Try a cross-border PII read.** A global analyst is denied; switch the role to `eu-central-1-operator` and the same table is readable.

## Data quality and schema evolution

The quality gate quarantines rather than drops, with machine-readable reasons:

`missing\_customer\_id` · `negative\_amount` · `unparseable\_amount` · `currency\_mismatch` · `country\_not\_in\_region` · `unknown\_event\_type` · `event\_time\_in\_future` (device clock skew) · `partition\_region\_mismatch` (record published to the wrong regional topic) · `unknown\_schema\_version` …

About 10% of clients still send the legacy **v1 schema** (decimal amount, ISO timestamp, short keys). They are upcast to the canonical v2 shape at the gate, and a test proves the upcast event is identical to the v2 original.

## Data residency

||Stays in region|Crosses to global analytics|
|-|-|-|
|`customer\_id`|✓|as `ck\_<keyed hash>` (per-region secret, so keys can't be joined across regions)|
|`email`|✓|never|
|amount|local currency minor units|normalized USD cents|
|country, channel, event type, timestamps|✓|✓|

Every exported row is checked for PII column names **and** email-shaped values in any column. A violation blocks the row and writes an audit entry; it is never shipped "just this once". The SQL console enforces the same boundary with role-based grants (`global-analyst` vs `<region>-operator`).

> Demo note: pseudonymization uses keyed FNV-1a so it runs synchronously in the browser. Production would use HMAC-SHA256 with a KMS key that never leaves the region.

## Analytics on top

* **Acquisition funnel:** signup → first captured payment by channel, conversion rate, median time to first payment, revenue per signup. Computed entirely on pseudonymized keys.
* **Operational:** ingest lag p50/p95/p99, freshness SLO (window close → first result), corrected-window count, late-arrival profile.
* **Root cause analysis:** preset SQL that explains a revenue anomaly by comparing three clocks.

## Run it

```bash
npm install          # also copies the SQLite WebAssembly runtime into public/
npm run dev          # http://localhost:3000
npm test             # 39 tests: windowing, gates, residency, end-to-end, every SQL preset
npm run simulate     # headless run report in the terminal
npm run simulate -- --lateness 600 --seed 7
```

API, same engine, JSON out:

```bash
curl "http://localhost:3000/api/run?seed=7\&lateness=600\&bound=30\&leaky=1"
```

## Deploy to Vercel

1. Push this repo to GitHub.
2. In Vercel: **Add New → Project → Import** the repo. Framework preset: Next.js. No other settings needed.
3. Optional: set `NEXT\_PUBLIC\_REPO\_URL` to your repo URL so the footer links to it.
4. Deploy. The page is statically rendered and the pipeline runs client-side, so it stays within the free tier.

## Project layout

```
lib/engine/        Pure TypeScript pipeline: no framework, runs in browser, Node and tests
  generator.ts     Seeded source + chaos (delay, outage, duplicates, malformed, legacy schema)
  quality.ts       Validation rules + v1→v2 upcaster
  dedup.ts         TTL-bounded idempotency filter
  residency.ts     Regional stores, pseudonymization, PII guard, audit
  windowing.ts     Event-time windows, watermarks, allowed lateness, side output
  pipeline.ts      Orchestration, baselines (truth, naive), accuracy, funnel, latency
lib/sql/           Bronze/silver/gold/audit tables, role policy, preset queries
components/        Dashboard, charts (hand-built SVG), SQL console (sql.js)
app/api/run/       JSON API over the same engine
sql/               Reference Flink SQL + Athena/Iceberg DDL for the AWS version
tests/             Vitest suite
```

## Design decisions

* **Engine has zero dependencies** so the exact code under test is the code in the demo and the API.
* **Seeded and deterministic.** Same seed, same run, byte for byte. That makes accuracy claims testable.
* **Accounting invariant tested:** every broker record ends up in exactly one of quarantine, duplicate, blocked, on-time, corrected or side output.
* **Fail closed on residency.** A blocked row costs completeness, which reconciliation can't recover. That is the correct trade under GDPR and the DPDP Act, and the demo shows the cost rather than hiding it.
* **Per-region watermarks** instead of a global min, so one slow region can't stall global results (Flink's idle-source problem).

## Limitations

* Data is synthetic. Volumes are small enough to run interactively in a browser tab.
* Single-process simulation of a distributed system: partitions, consumer groups and checkpointing are modeled, not run.
* FX rates are fixed constants.

