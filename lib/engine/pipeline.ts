// Orchestrates one end-to-end run:
//   source -> broker (per-region topics) -> quality gate -> dedup -> residency router
//   -> event-time windows (gold) + late side output
// and computes the comparison baselines (ground truth, naive processing-time) and the
// analytics the dashboard and SQL console read.

import { Deduper } from "./dedup";
import { generate } from "./generator";
import { WindowMetrics, aggregateBy, emptyMetrics, applyEvent, wape, windowKey } from "./metrics";
import { validate } from "./quality";
import { BlockedExport, ResidencyAudit, ResidencyRouter, pseudonymize, signedUsdCents } from "./residency";
import { percentile } from "./rng";
import {
  CanonicalEvent,
  Channel,
  CHANNELS,
  EventStatus,
  GlobalEvent,
  PipelineConfig,
  REGIONS,
  Region,
} from "./types";
import { EventTimeWindows, WindowResult } from "./windowing";

export interface TracePoint {
  region: Region;
  event_time: number;
  ingest_time: number;
  status: EventStatus;
  event_type: string;
  usd_cents: number;
}

export interface QuarantineRow {
  key: string;
  region: Region;
  ingest_time: number;
  reasons: string[];
  payload: unknown;
}

export interface LateEvent extends GlobalEvent {
  lateness_ms: number; // how far behind the watermark it arrived
}

export interface SeriesPoint {
  start: number;
  truth: number;
  eventTime: number;
  eventTimeFirst: number | null;
  processingTime: number;
  reconciled: number;
}

export interface FunnelRow {
  channel: Channel;
  signups: number;
  converted: number;
  conversionPct: number;
  medianMinToFirstPayment: number | null;
  revenuePerSignupUsd: number;
}

export interface RegionSummary {
  region: Region;
  records: number;
  quarantined: number;
  duplicates: number;
  blocked: number;
  exported: number;
  onTime: number;
  lateAccepted: number;
  lateDropped: number;
  wapeEventTime: number;
  wapeProcessingTime: number;
  wapeReconciled: number;
  freshnessP50Sec: number | null;
  freshnessP95Sec: number | null;
}

export interface RunResult {
  config: PipelineConfig;
  t0: number;
  tEnd: number;
  lastIngest: number;
  injected: ReturnType<typeof generate>["injected"];
  counts: {
    records: number;
    truthEvents: number;
    quarantined: number;
    upcasted: number;
    duplicates: number;
    blocked: number;
    exported: number;
    onTime: number;
    lateAccepted: number;
    lateDropped: number;
    windows: number;
    correctedWindows: number;
  };
  accuracy: { eventTime: number; processingTime: number; reconciled: number; eventTimeFirstFire: number };
  latency: {
    ingestP50Ms: number | null;
    ingestP95Ms: number | null;
    ingestP99Ms: number | null;
    freshnessP50Sec: number | null;
    freshnessP95Sec: number | null;
  };
  state: { maxOpenWindows: number; maxDedupKeys: number };
  regions: RegionSummary[];
  series: Record<Region, SeriesPoint[]>;
  trace: TracePoint[];
  wmHistory: Record<Region, [number, number][]>;
  windows: WindowResult[];
  quarantine: QuarantineRow[];
  lateEvents: LateEvent[];
  global: (GlobalEvent & { status: EventStatus })[];
  regional: Record<Region, CanonicalEvent[]>;
  residency: Record<Region, ResidencyAudit>;
  blockedLog: BlockedExport[];
  funnel: FunnelRow[];
  naive: Map<string, WindowMetrics>;
}

export function runPipeline(cfg: PipelineConfig): RunResult {
  const gen = generate(cfg);
  const windowMs = cfg.watermark.windowSec * 1000;
  const win = new EventTimeWindows(windowMs, cfg.watermark.boundSec * 1000, cfg.watermark.allowedLatenessSec * 1000);
  const dedup = new Deduper(cfg.watermark.dedupTtlSec * 1000);
  const router = new ResidencyRouter(cfg.chaos.enabled && cfg.chaos.leakyExporter);

  const trace: TracePoint[] = [];
  const quarantine: QuarantineRow[] = [];
  const lateEvents: LateEvent[] = [];
  const global: (GlobalEvent & { status: EventStatus })[] = [];
  let upcasted = 0;
  let lastIngest = gen.t0;

  for (const rec of gen.records) {
    lastIngest = rec.ingest_time;
    const q = validate(rec);
    if (!q.ok) {
      quarantine.push({ key: `${rec.topic}:${rec.offset}`, region: rec.partition, ingest_time: rec.ingest_time, reasons: q.reasons, payload: rec.payload });
      continue;
    }
    if (q.upcasted) upcasted++;
    const e = q.event;
    const usd = signedUsdCents(e);
    const point = { region: e.region, event_time: e.event_time, ingest_time: rec.ingest_time, event_type: e.event_type, usd_cents: usd };

    if (!dedup.accept(e.event_id, rec.ingest_time)) {
      trace.push({ ...point, status: "duplicate" });
      continue;
    }
    const g = router.route(e, rec.ingest_time);
    if (!g) {
      trace.push({ ...point, status: "blocked" });
      continue;
    }
    const wmBefore = win.watermark(e.region);
    const status = win.process(g, rec.ingest_time);
    if (status === "late_dropped") lateEvents.push({ ...g, lateness_ms: wmBefore - g.event_time });
    global.push({ ...g, status });
    trace.push({ ...point, status });
  }
  win.flush(lastIngest);
  const windows = win.results();

  // ---- Baselines --------------------------------------------------------------
  const truthGlobal = gen.truth.map((e) => ({ region: e.region, event_type: e.event_type, amount_usd_cents: signedUsdCents(e) }));
  const truth = aggregateBy(truthGlobal, (i) => gen.truth[i].event_time, windowMs);
  const naive = aggregateBy(global, (i) => global[i].ingest_time, windowMs);

  const streaming = new Map<string, WindowMetrics>();
  const firstFire = new Map<string, WindowMetrics>();
  for (const w of windows) {
    streaming.set(windowKey(w.region, w.start), w.metrics);
    firstFire.set(windowKey(w.region, w.start), { ...emptyMetrics(), revenue_usd_cents: w.firstFiredRevenue ?? 0 });
  }
  const reconciled = new Map<string, WindowMetrics>();
  for (const [k, m] of streaming) reconciled.set(k, { ...m });
  for (const l of lateEvents) {
    const k = windowKey(l.region, Math.floor(l.event_time / windowMs) * windowMs);
    let m = reconciled.get(k);
    if (!m) reconciled.set(k, (m = emptyMetrics()));
    applyEvent(m, l);
  }

  // ---- Series for charts --------------------------------------------------------
  const series = {} as Record<Region, SeriesPoint[]>;
  for (const r of REGIONS) {
    const starts = new Set<number>();
    for (const map of [truth, naive, streaming]) for (const k of map.keys()) if (k.startsWith(r + "|")) starts.add(Number(k.split("|")[1]));
    series[r] = [...starts]
      .sort((a, b) => a - b)
      .map((start) => {
        const k = windowKey(r, start);
        return {
          start,
          truth: truth.get(k)?.revenue_usd_cents ?? 0,
          eventTime: streaming.get(k)?.revenue_usd_cents ?? 0,
          eventTimeFirst: windows.find((w) => w.region === r && w.start === start)?.firstFiredRevenue ?? null,
          processingTime: naive.get(k)?.revenue_usd_cents ?? 0,
          reconciled: reconciled.get(k)?.revenue_usd_cents ?? 0,
        };
      });
  }

  // ---- Latency -------------------------------------------------------------------
  const lags = global.map((g) => g.ingest_time - g.event_time).sort((a, b) => a - b);
  const freshness = (rs?: Region) =>
    windows
      .filter((w) => !w.firedByEndOfStream && w.firstFiredAt !== null && (!rs || w.region === rs))
      .map((w) => (w.firstFiredAt! - w.end) / 1000)
      .sort((a, b) => a - b);
  const fAll = freshness();

  // ---- Per-region summary --------------------------------------------------------
  const regions: RegionSummary[] = REGIONS.map((r) => {
    const t = trace.filter((p) => p.region === r);
    const f = freshness(r);
    return {
      region: r,
      records: gen.records.filter((x) => x.partition === r).length,
      quarantined: quarantine.filter((q) => q.region === r).length,
      duplicates: t.filter((p) => p.status === "duplicate").length,
      blocked: router.audit[r].blocked,
      exported: router.audit[r].exported,
      onTime: t.filter((p) => p.status === "on_time").length,
      lateAccepted: t.filter((p) => p.status === "late_accepted").length,
      lateDropped: t.filter((p) => p.status === "late_dropped").length,
      wapeEventTime: wape(streaming, truth, r),
      wapeProcessingTime: wape(naive, truth, r),
      wapeReconciled: wape(reconciled, truth, r),
      freshnessP50Sec: percentile(f, 0.5),
      freshnessP95Sec: percentile(f, 0.95),
    };
  });

  const count = (s: EventStatus) => trace.filter((p) => p.status === s).length;

  return {
    config: cfg,
    t0: gen.t0,
    tEnd: gen.tEnd,
    lastIngest,
    injected: gen.injected,
    counts: {
      records: gen.records.length,
      truthEvents: gen.truth.length,
      quarantined: quarantine.length,
      upcasted,
      duplicates: count("duplicate"),
      blocked: count("blocked"),
      exported: global.length,
      onTime: count("on_time"),
      lateAccepted: count("late_accepted"),
      lateDropped: count("late_dropped"),
      windows: windows.length,
      correctedWindows: windows.filter((w) => w.versions > 1).length,
    },
    accuracy: {
      eventTime: wape(streaming, truth),
      processingTime: wape(naive, truth),
      reconciled: wape(reconciled, truth),
      eventTimeFirstFire: wape(firstFire, truth),
    },
    latency: {
      ingestP50Ms: percentile(lags, 0.5),
      ingestP95Ms: percentile(lags, 0.95),
      ingestP99Ms: percentile(lags, 0.99),
      freshnessP50Sec: percentile(fAll, 0.5),
      freshnessP95Sec: percentile(fAll, 0.95),
    },
    state: { maxOpenWindows: win.maxOpenWindows, maxDedupKeys: dedup.maxKeys },
    regions,
    series,
    trace,
    wmHistory: win.wmHistory,
    windows,
    quarantine,
    lateEvents,
    global,
    regional: router.regional,
    residency: router.audit,
    blockedLog: router.blockedLog,
    funnel: computeFunnel(global),
    naive,
  };
}

/** Customer acquisition: signup -> first captured payment, by channel, on pseudonymized keys. */
export function computeFunnel(events: GlobalEvent[]): FunnelRow[] {
  const signup = new Map<string, { t: number; channel: Channel }>();
  for (const e of events) if (e.event_type === "signup" && !signup.has(e.customer_key)) signup.set(e.customer_key, { t: e.event_time, channel: e.channel });
  const firstPay = new Map<string, number>();
  const revenue = new Map<string, number>();
  for (const e of events) {
    if (e.event_type !== "payment_captured" || !signup.has(e.customer_key)) continue;
    const prev = firstPay.get(e.customer_key);
    if (prev === undefined || e.event_time < prev) firstPay.set(e.customer_key, e.event_time);
    revenue.set(e.customer_key, (revenue.get(e.customer_key) ?? 0) + e.amount_usd_cents);
  }
  return CHANNELS.map((channel) => {
    const keys = [...signup].filter(([, v]) => v.channel === channel).map(([k]) => k);
    const conv = keys.filter((k) => firstPay.has(k));
    const mins = conv.map((k) => (firstPay.get(k)! - signup.get(k)!.t) / 60_000).sort((a, b) => a - b);
    const rev = keys.reduce((s, k) => s + (revenue.get(k) ?? 0), 0);
    return {
      channel,
      signups: keys.length,
      converted: conv.length,
      conversionPct: keys.length ? (100 * conv.length) / keys.length : 0,
      medianMinToFirstPayment: percentile(mins, 0.5),
      revenuePerSignupUsd: keys.length ? rev / 100 / keys.length : 0,
    };
  }).sort((a, b) => b.conversionPct - a.conversionPct);
}

export { pseudonymize };
