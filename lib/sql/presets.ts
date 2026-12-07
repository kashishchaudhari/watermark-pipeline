import type { Role } from "./tables";

export interface Preset {
  id: string;
  title: string;
  question: string;
  role: Role;
  sql: string;
}

export const PRESETS: Preset[] = [
  {
    id: "rca-eu",
    title: "Root cause: EU revenue dip",
    question: "Finance says EU revenue fell off a cliff around 14:10 and then spiked at 14:19. Real, or a pipeline artifact?",
    role: "global-analyst",
    sql: `-- Same minutes, three clocks. If streaming + late = naive total, nothing was lost:
-- the dip was arrival time, not customers.
WITH minutes AS (
  SELECT DISTINCT strftime('%Y-%m-%d %H:%M:00', event_time) AS m FROM silver_events WHERE region = 'eu-central-1'
),
late AS (
  SELECT strftime('%Y-%m-%d %H:%M:00', event_time) AS m, SUM(revenue_usd) AS usd, COUNT(*) AS n
  FROM late_events WHERE region = 'eu-central-1' GROUP BY 1
)
SELECT substr(mi.m, 12, 5)                              AS minute,
       ROUND(COALESCE(n.revenue_usd, 0), 2)             AS naive_by_arrival,
       ROUND(COALESCE(g.revenue_usd, 0), 2)             AS streaming_event_time,
       COALESCE(l.n, 0)                                 AS late_dropped_events,
       ROUND(COALESCE(g.revenue_usd, 0) + COALESCE(l.usd, 0), 2) AS reconciled
FROM minutes mi
LEFT JOIN gold_revenue_minute  g ON g.region = 'eu-central-1' AND g.window_start = mi.m
LEFT JOIN naive_revenue_minute n ON n.region = 'eu-central-1' AND n.minute = mi.m
LEFT JOIN late l ON l.m = mi.m
WHERE mi.m BETWEEN '2026-12-01 14:06:00' AND '2026-12-01 14:22:00'
ORDER BY mi.m;`,
  },
  {
    id: "lateness-profile",
    title: "How late is late?",
    question: "What allowed-lateness setting would have kept 99% of events in the streaming result?",
    role: "global-analyst",
    sql: `SELECT region,
       CASE WHEN ingest_lag_ms <   5000 THEN '1 · < 5s'
            WHEN ingest_lag_ms <  60000 THEN '2 · 5s–1m'
            WHEN ingest_lag_ms < 180000 THEN '3 · 1–3m'
            WHEN ingest_lag_ms < 600000 THEN '4 · 3–10m'
            ELSE '5 · > 10m' END                    AS arrival_delay,
       COUNT(*)                                     AS events,
       SUM(status = 'late_accepted')                AS corrected_windows,
       SUM(status = 'late_dropped')                 AS sent_to_side_output,
       ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (PARTITION BY region), 2) AS pct_of_region
FROM silver_events
GROUP BY 1, 2
ORDER BY 1, 2;`,
  },
  {
    id: "funnel",
    title: "Acquisition funnel by channel",
    question: "Which acquisition channel converts signups into paying customers fastest?",
    role: "global-analyst",
    sql: `WITH s AS (
  SELECT customer_key, channel, MIN(event_time) AS signed_up
  FROM silver_events WHERE event_type = 'signup' GROUP BY 1, 2
),
p AS (
  SELECT customer_key, MIN(event_time) AS first_paid, SUM(amount_usd_cents) / 100.0 AS revenue
  FROM silver_events WHERE event_type = 'payment_captured' GROUP BY 1
)
SELECT s.channel,
       COUNT(*)                                                     AS signups,
       COUNT(p.customer_key)                                        AS paying,
       ROUND(100.0 * COUNT(p.customer_key) / COUNT(*), 1)           AS conversion_pct,
       ROUND(AVG((julianday(p.first_paid) - julianday(s.signed_up)) * 1440), 1) AS avg_min_to_first_payment,
       ROUND(SUM(COALESCE(p.revenue, 0)) / COUNT(*), 2)             AS revenue_per_signup_usd
FROM s LEFT JOIN p ON p.customer_key = s.customer_key AND p.first_paid >= s.signed_up
GROUP BY 1
ORDER BY conversion_pct DESC;`,
  },
  {
    id: "freshness",
    title: "Freshness SLO by region",
    question: "How long after a minute closes does its number show up, and how often is it corrected later?",
    role: "global-analyst",
    sql: `WITH f AS (
  SELECT region, freshness_sec, versions,
         ROW_NUMBER() OVER (PARTITION BY region ORDER BY freshness_sec) AS rn,
         COUNT(*)     OVER (PARTITION BY region)                        AS n
  FROM gold_revenue_minute WHERE freshness_sec IS NOT NULL
)
SELECT region,
       MAX(CASE WHEN rn <= 0.50 * n THEN freshness_sec END) AS p50_sec,
       MAX(CASE WHEN rn <= 0.95 * n THEN freshness_sec END) AS p95_sec,
       MAX(freshness_sec)                                   AS max_sec,
       COUNT(*)                                             AS windows,
       SUM(versions > 1)                                    AS corrected_after_emit
FROM f GROUP BY region ORDER BY region;`,
  },
  {
    id: "dq",
    title: "Data quality: quarantine reasons",
    question: "What is breaking upstream, and which producer should we page?",
    role: "global-analyst",
    sql: `SELECT reasons, region, COUNT(*) AS records,
       MIN(ingest_time) AS first_seen, MAX(ingest_time) AS last_seen
FROM quarantine
GROUP BY 1, 2
ORDER BY records DESC;`,
  },
  {
    id: "residency",
    title: "Residency audit",
    question: "Prove that no PII left its home region.",
    role: "global-analyst",
    sql: `SELECT region, rows_stored_in_region, rows_exported, pii_fields_stripped, rows_blocked,
       CASE WHEN rows_blocked = 0 THEN 'clean' ELSE 'guard fired: exporter bug' END AS status
FROM residency_audit;`,
  },
  {
    id: "cross-border",
    title: "Try a cross-border PII read",
    question: "A global analyst tries to read EU emails directly. What happens?",
    role: "global-analyst",
    sql: `SELECT email, country FROM pii_events_eu_central_1 LIMIT 5;`,
  },
  {
    id: "eu-operator",
    title: "In-region PII access (EU operator)",
    question: "An operator inside eu-central-1 handles a GDPR data-subject request.",
    role: "eu-central-1-operator",
    sql: `-- Allowed: this role runs inside the EU zone.
SELECT customer_id, email, COUNT(*) AS events, MIN(event_time) AS first_seen, MAX(event_time) AS last_seen
FROM pii_events_eu_central_1
GROUP BY 1, 2
ORDER BY events DESC
LIMIT 10;`,
  },
];
