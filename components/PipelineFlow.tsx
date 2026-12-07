import type { RunResult } from "@/lib/engine/pipeline";
import { duration, int } from "@/lib/format";

export default function PipelineFlow({ run }: { run: RunResult }) {
  const c = run.counts;
  const stages = [
    {
      t: "Ingest",
      big: int(c.records),
      unit: "records",
      items: [
        ["Regional topics", "3"],
        ["Delayed at source", int(run.injected.delayed)],
        ["Outage buffered", int(run.injected.outageBuffered)],
      ],
      aws: "Kinesis Data Streams / MSK, per region",
    },
    {
      t: "Quality gate",
      big: int(c.records - c.quarantined),
      unit: "passed",
      items: [
        ["Quarantined", int(c.quarantined)],
        ["v1 payloads upcast", int(c.upcasted)],
        ["Field checks", "11"],
      ],
      aws: "Lambda + Glue Schema Registry, DLQ on S3",
    },
    {
      t: "Dedup",
      big: int(c.records - c.quarantined - c.duplicates),
      unit: "unique",
      items: [
        ["Redeliveries", int(c.duplicates)],
        ["Peak state", `${int(run.state.maxDedupKeys)} keys`],
        ["TTL", `${run.config.watermark.dedupTtlSec / 60} min`],
      ],
      aws: "DynamoDB conditional put with TTL",
    },
    {
      t: "Residency router",
      big: int(c.exported),
      unit: "exported",
      items: [
        ["PII kept home", int(c.records - c.quarantined - c.duplicates)],
        ["Guard blocked", int(c.blocked)],
        ["Hash keys", "regional"],
      ],
      aws: "Regional S3 + KMS, Lake Formation grants",
    },
    {
      t: "Watermark windows",
      big: int(c.onTime),
      unit: "on time",
      items: [
        ["Corrections", int(c.lateAccepted)],
        ["Side output", int(c.lateDropped)],
        ["Open windows", int(run.state.maxOpenWindows)],
      ],
      aws: "Managed Service for Apache Flink",
    },
    {
      t: "Gold tables",
      big: int(c.windows),
      unit: "windows",
      items: [
        ["Corrected", int(c.correctedWindows)],
        ["p95 freshness", duration(run.latency.freshnessP95Sec === null ? null : run.latency.freshnessP95Sec * 1000)],
        ["Lag p95", duration(run.latency.ingestP95Ms)],
      ],
      aws: "S3 Iceberg tables + Athena / Redshift",
    },
  ];

  return (
    <div className="flow">
      {stages.map((s, i) => (
        <div className="stage" key={s.t}>
          <div className="n">0{i + 1}</div>
          <div className="t">{s.t}</div>
          <div>
            <span className="big">{s.big}</span> <span className="meta">{s.unit}</span>
          </div>
          <ul>
            {s.items.map(([k, v]) => (
              <li key={k}>
                <span>{k}</span>
                <b>{v}</b>
              </li>
            ))}
          </ul>
          <div className="aws">{s.aws}</div>
        </div>
      ))}
    </div>
  );
}
