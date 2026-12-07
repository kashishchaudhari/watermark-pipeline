-- Reference implementation of the window operator in Flink SQL
-- (Amazon Managed Service for Apache Flink). Not executed by the demo; the
-- TypeScript engine in lib/engine/windowing.ts implements the same semantics so
-- they can be shown and tested in a browser.

-- One source table per region, reading the regional pseudonymized export stream.
CREATE TABLE silver_events_eu (
  event_id          STRING,
  event_type        STRING,
  customer_key      STRING,
  region            STRING,
  country           STRING,
  channel           STRING,
  amount_usd_cents  BIGINT,
  event_time        TIMESTAMP_LTZ(3),
  -- Bounded out-of-orderness: watermark = max(event_time) - 30s
  WATERMARK FOR event_time AS event_time - INTERVAL '30' SECOND
) WITH (
  'connector' = 'kinesis',
  'stream' = 'payments-silver-export',
  'aws.region' = 'eu-central-1',
  'scan.stream.initpos' = 'LATEST',
  'format' = 'json'
);

-- Allowed lateness for corrections (emit-on-watermark + late-fire updates).
SET 'table.exec.emit.allow-lateness' = '2 min';
SET 'table.exec.emit.late-fire.enabled' = 'true';
SET 'table.exec.emit.late-fire.delay' = '0 s';

-- Late events beyond allowed lateness are captured with a side output in the
-- DataStream API (OutputTag) and written to s3://.../late_events/ for reconciliation.

INSERT INTO gold_revenue_minute
SELECT
  region,
  window_start,
  SUM(CASE WHEN event_type IN ('payment_captured', 'refund') THEN amount_usd_cents ELSE 0 END) / 100.0 AS revenue_usd,
  COUNT(*) FILTER (WHERE event_type = 'payment_captured')   AS captures,
  COUNT(*) FILTER (WHERE event_type = 'payment_authorized') AS auths,
  COUNT(*) FILTER (WHERE event_type = 'refund')             AS refunds,
  COUNT(*) FILTER (WHERE event_type = 'signup')             AS signups
FROM TABLE(
  TUMBLE(TABLE silver_events_eu, DESCRIPTOR(event_time), INTERVAL '1' MINUTE)
)
GROUP BY region, window_start, window_end;
