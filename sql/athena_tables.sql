-- Reference DDL for the lakehouse layer on S3 + Apache Iceberg, queried with Athena.
-- Mirrors the tables the in-browser SQL console builds in lib/sql/tables.ts.

-- Global analytics zone (us-east-1). Pseudonymized only.
CREATE TABLE analytics.silver_events (
  event_id          string,
  event_type        string,
  customer_key      string,
  region            string,
  country           string,
  channel           string,
  amount_usd_cents  bigint,
  event_time        timestamp,
  ingest_time       timestamp,
  status            string
)
PARTITIONED BY (region, day(event_time))
LOCATION 's3://acme-analytics-global/silver/events/'
TBLPROPERTIES ('table_type' = 'ICEBERG', 'format' = 'parquet');

CREATE TABLE analytics.gold_revenue_minute (
  region                     string,
  window_start               timestamp,
  revenue_usd                double,
  first_emitted_revenue_usd  double,
  captures                   int,
  auths                      int,
  refunds                    int,
  signups                    int,
  versions                   int,
  late_events                int,
  first_fired_at             timestamp,
  freshness_sec              double
)
PARTITIONED BY (region, day(window_start))
LOCATION 's3://acme-analytics-global/gold/revenue_minute/'
TBLPROPERTIES ('table_type' = 'ICEBERG');

CREATE TABLE analytics.late_events (
  event_id      string,
  region        string,
  event_type    string,
  event_time    timestamp,
  ingest_time   timestamp,
  lateness_sec  double,
  revenue_usd   double
)
PARTITIONED BY (day(ingest_time))
LOCATION 's3://acme-analytics-global/silver/late_events/'
TBLPROPERTIES ('table_type' = 'ICEBERG');

-- Nightly reconciliation: fold the late side output back into gold. Idempotent
-- because late_events is deduplicated on event_id before the merge.
MERGE INTO analytics.gold_revenue_minute g
USING (
  SELECT region, date_trunc('minute', event_time) AS window_start, SUM(revenue_usd) AS late_usd, COUNT(*) AS n
  FROM (SELECT DISTINCT * FROM analytics.late_events WHERE ingest_time >= current_date - interval '1' day)
  GROUP BY 1, 2
) l
ON g.region = l.region AND g.window_start = l.window_start
WHEN MATCHED THEN UPDATE SET revenue_usd = g.revenue_usd + l.late_usd, versions = g.versions + 1, late_events = g.late_events + l.n
WHEN NOT MATCHED THEN INSERT (region, window_start, revenue_usd, versions, late_events)
  VALUES (l.region, l.window_start, l.late_usd, 1, l.n);

-- Regional PII zone (one per region, e.g. eu-central-1). Separate account/bucket,
-- KMS key in-region, Lake Formation grants only to in-region operator roles.
CREATE TABLE pii_eu.events (
  event_id            string,
  customer_id         string,
  email               string,
  event_type          string,
  country             string,
  channel             string,
  amount_local_minor  bigint,
  currency            string,
  event_time          timestamp
)
PARTITIONED BY (day(event_time))
LOCATION 's3://acme-pii-eu-central-1/silver/events/'
TBLPROPERTIES ('table_type' = 'ICEBERG');
