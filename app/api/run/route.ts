// Headless run of the same engine the dashboard uses, as a JSON API.
//   GET /api/run
//   GET /api/run?seed=7&lateness=600&bound=30&chaos=1&outage=1&leaky=0&ooo=0.12&maxDelay=240
import { NextRequest, NextResponse } from "next/server";
import { runPipeline } from "@/lib/engine/pipeline";
import { DEFAULT_CONFIG, PipelineConfig } from "@/lib/engine/types";

export const dynamic = "force-dynamic";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const num = (k: string, fallback: number, lo: number, hi: number) => {
    const raw = q.get(k);
    const v = raw === null ? NaN : Number(raw);
    return Number.isFinite(v) ? clamp(v, lo, hi) : fallback;
  };
  const flag = (k: string, fallback: boolean) => (q.has(k) ? q.get(k) === "1" || q.get(k) === "true" : fallback);

  const d = DEFAULT_CONFIG;
  const cfg: PipelineConfig = {
    seed: Math.round(num("seed", d.seed, 0, 2 ** 31)),
    minutes: Math.round(num("minutes", d.minutes, 5, 60)),
    customersPerMinute: num("cpm", d.customersPerMinute, 1, 60),
    chaos: {
      enabled: flag("chaos", d.chaos.enabled),
      outOfOrderPct: num("ooo", d.chaos.outOfOrderPct, 0, 0.6),
      maxDelaySec: num("maxDelay", d.chaos.maxDelaySec, 0, 900),
      duplicatePct: num("dup", d.chaos.duplicatePct, 0, 0.3),
      malformedPct: num("bad", d.chaos.malformedPct, 0, 0.3),
      legacySchemaPct: num("legacy", d.chaos.legacySchemaPct, 0, 1),
      euOutage: flag("outage", d.chaos.euOutage),
      leakyExporter: flag("leaky", d.chaos.leakyExporter),
    },
    watermark: {
      windowSec: 60,
      boundSec: num("bound", d.watermark.boundSec, 0, 600),
      allowedLatenessSec: num("lateness", d.watermark.allowedLatenessSec, 0, 1800),
      dedupTtlSec: d.watermark.dedupTtlSec,
    },
  };

  const started = performance.now();
  const r = runPipeline(cfg);
  return NextResponse.json({
    config: cfg,
    elapsedMs: Math.round(performance.now() - started),
    counts: r.counts,
    injected: r.injected,
    revenueErrorWAPE: r.accuracy,
    latency: r.latency,
    state: r.state,
    regions: r.regions,
    residency: r.residency,
    funnel: r.funnel,
    quarantineReasons: r.quarantine.reduce<Record<string, number>>((acc, q) => {
      for (const reason of q.reasons) acc[reason] = (acc[reason] ?? 0) + 1;
      return acc;
    }, {}),
  });
}
