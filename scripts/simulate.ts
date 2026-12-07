// CLI: run the pipeline headless and print a run report.
//   npm run simulate                    -> default config
//   npm run simulate -- --lateness 600  -> raise allowed lateness to 10 minutes
//   npm run simulate -- --clean         -> no chaos at all

import { runPipeline } from "../lib/engine/pipeline";
import { DEFAULT_CONFIG, PipelineConfig } from "../lib/engine/types";

const args = process.argv.slice(2);
const num = (flag: string) => {
  const i = args.indexOf(flag);
  return i >= 0 ? Number(args[i + 1]) : undefined;
};

const cfg: PipelineConfig = structuredClone(DEFAULT_CONFIG);
if (args.includes("--clean")) cfg.chaos.enabled = false;
if (args.includes("--leaky")) cfg.chaos.leakyExporter = true;
cfg.seed = num("--seed") ?? cfg.seed;
cfg.watermark.allowedLatenessSec = num("--lateness") ?? cfg.watermark.allowedLatenessSec;
cfg.watermark.boundSec = num("--bound") ?? cfg.watermark.boundSec;

const t = performance.now();
const r = runPipeline(cfg);
const ms = (performance.now() - t).toFixed(0);
const pct = (x: number) => (x * 100).toFixed(2) + "%";

console.log(`\nWatermark run  seed=${cfg.seed}  bound=${cfg.watermark.boundSec}s  lateness=${cfg.watermark.allowedLatenessSec}s  (${ms} ms)\n`);
console.table(r.counts);
console.log("Revenue error vs ground truth (WAPE):");
console.table({
  "naive processing-time": pct(r.accuracy.processingTime),
  "event-time, first emission": pct(r.accuracy.eventTimeFirstFire),
  "event-time, with corrections": pct(r.accuracy.eventTime),
  "after late-data reconciliation": pct(r.accuracy.reconciled),
});
console.table(
  r.regions.map((x) => ({
    region: x.region,
    naive: pct(x.wapeProcessingTime),
    eventTime: pct(x.wapeEventTime),
    reconciled: pct(x.wapeReconciled),
    lateDropped: x.lateDropped,
    p95FreshnessSec: x.freshnessP95Sec,
  })),
);
console.log("Latency:", r.latency, "\nState:", r.state);
console.table(r.residency);
