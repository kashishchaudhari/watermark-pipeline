// Event-time tumbling windows with watermarks (the Dataflow / Flink model).
//
//   watermark(region) = max(event_time seen in region) - boundedOutOfOrderness
//
// A window [start, end) FIRES once the watermark passes `end`: its result is emitted
// even though stragglers may still arrive. Until the watermark passes
// `end + allowedLateness` a late event UPDATES the fired window (a correction /
// retraction downstream). After that the window state is purged and the event is
// routed to a late side output so a batch reconciliation job can account for it.
//
// Watermarks are tracked per region (one partition each), so a quiet or stalled
// region never blocks results for the others.

import { WindowMetrics, applyEvent, emptyMetrics, windowKey } from "./metrics";
import { GlobalEvent, REGIONS, Region } from "./types";

export type LateStatus = "on_time" | "late_accepted" | "late_dropped";

export interface WindowResult {
  region: Region;
  start: number;
  end: number;
  metrics: WindowMetrics;
  firstFiredAt: number | null; // processing time of first emission
  firstFiredRevenue: number | null;
  firedByEndOfStream: boolean;
  versions: number; // 1 = never corrected
  lastUpdatedAt: number | null;
  lateEvents: number;
  purged: boolean;
}

export class EventTimeWindows {
  private maxTs: Record<Region, number>;
  private wm: Record<Region, number>;
  readonly windows = new Map<string, WindowResult>();
  readonly wmHistory: Record<Region, [number, number][]>; // [processing time, watermark]
  maxOpenWindows = 0;

  constructor(
    readonly windowMs: number,
    readonly boundMs: number,
    readonly latenessMs: number,
  ) {
    this.maxTs = Object.fromEntries(REGIONS.map((r) => [r, -Infinity])) as Record<Region, number>;
    this.wm = Object.fromEntries(REGIONS.map((r) => [r, -Infinity])) as Record<Region, number>;
    this.wmHistory = Object.fromEntries(REGIONS.map((r) => [r, []])) as unknown as Record<Region, [number, number][]>;
  }

  watermark(region: Region) {
    return this.wm[region];
  }

  process(e: GlobalEvent, procTime: number): LateStatus {
    const r = e.region;
    const start = Math.floor(e.event_time / this.windowMs) * this.windowMs;
    const end = start + this.windowMs;
    const wm = this.wm[r];
    let status: LateStatus;

    if (wm >= end + this.latenessMs) {
      status = "late_dropped"; // window state already purged
    } else {
      const k = windowKey(r, start);
      let w = this.windows.get(k);
      if (!w) {
        w = {
          region: r, start, end, metrics: emptyMetrics(), firstFiredAt: null, firstFiredRevenue: null,
          firedByEndOfStream: false, versions: 0, lastUpdatedAt: null, lateEvents: 0, purged: false,
        };
        this.windows.set(k, w);
      }
      applyEvent(w.metrics, e);
      if (w.firstFiredAt !== null) {
        status = "late_accepted";
        w.versions++;
        w.lateEvents++;
        w.lastUpdatedAt = procTime;
      } else {
        status = "on_time";
      }
    }

    // Advance the watermark with this event, then fire / purge.
    if (e.event_time > this.maxTs[r]) {
      this.maxTs[r] = e.event_time;
      const next = e.event_time - this.boundMs;
      if (next > this.wm[r]) {
        this.wm[r] = next;
        this.wmHistory[r].push([procTime, next]);
        this.advance(r, procTime);
      }
    }
    return status;
  }

  private advance(r: Region, procTime: number) {
    const wm = this.wm[r];
    let open = 0;
    for (const w of this.windows.values()) {
      if (w.purged) continue;
      if (w.region === r) {
        if (w.firstFiredAt === null && w.end <= wm) this.fire(w, procTime);
        if (w.end + this.latenessMs <= wm) w.purged = true;
      }
      if (!w.purged) open++;
    }
    if (open > this.maxOpenWindows) this.maxOpenWindows = open;
  }

  private fire(w: WindowResult, procTime: number, eos = false) {
    w.firstFiredAt = procTime;
    w.firstFiredRevenue = w.metrics.revenue_usd_cents;
    w.firedByEndOfStream = eos;
    w.versions = 1;
    w.lastUpdatedAt = procTime;
  }

  /** End of input: a final watermark of +infinity fires everything still open. */
  flush(procTime: number) {
    for (const w of this.windows.values()) {
      if (w.firstFiredAt === null) this.fire(w, procTime, true);
      w.purged = true;
    }
  }

  results(): WindowResult[] {
    return [...this.windows.values()].sort((a, b) => a.start - b.start || a.region.localeCompare(b.region));
  }
}
