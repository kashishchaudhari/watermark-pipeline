import { describe, expect, it } from "vitest";
import { EventTimeWindows } from "@/lib/engine/windowing";
import { GlobalEvent } from "@/lib/engine/types";

const T = Date.UTC(2026, 11, 1, 14, 0, 0);
const ev = (id: string, eventSec: number, usd = 1000): GlobalEvent => ({
  event_id: id, event_type: "payment_captured", customer_key: "ck_x", region: "us-east-1", country: "US",
  channel: "organic", amount_usd_cents: usd, currency: "USD", event_time: T + eventSec * 1000, ingest_time: 0,
});

describe("event-time windows with watermarks", () => {
  // 60s windows, watermark = max_ts - 10s, allowed lateness 30s
  const make = () => new EventTimeWindows(60_000, 10_000, 30_000);

  it("does not fire a window until the watermark passes its end", () => {
    const w = make();
    w.process(ev("a", 5), T + 6_000);
    w.process(ev("b", 65), T + 66_000); // wm = 55s < 60s
    expect(w.results()[0].firstFiredAt).toBeNull();
    w.process(ev("c", 71), T + 72_000); // wm = 61s >= 60s -> fire [0,60)
    const first = w.results()[0];
    expect(first.firstFiredAt).toBe(T + 72_000);
    expect(first.metrics.revenue_usd_cents).toBe(1000);
  });

  it("accepts out-of-order events inside the bound as on time", () => {
    const w = make();
    w.process(ev("a", 50), 0);
    expect(w.process(ev("b", 42), 0)).toBe("on_time"); // older but window not fired
    expect(w.results()[0].metrics.captures).toBe(2);
  });

  it("updates a fired window within allowed lateness and counts a new version", () => {
    const w = make();
    w.process(ev("a", 10), 0);
    w.process(ev("b", 75), 0); // wm 65 -> fires [0,60)
    expect(w.process(ev("late", 30, 500), 0)).toBe("late_accepted");
    const r = w.results()[0];
    expect(r.versions).toBe(2);
    expect(r.firstFiredRevenue).toBe(1000);
    expect(r.metrics.revenue_usd_cents).toBe(1500);
  });

  it("routes events beyond allowed lateness to the side output without touching the result", () => {
    const w = make();
    w.process(ev("a", 10), 0);
    w.process(ev("b", 101), 0); // wm 91 >= 60 + 30 -> purged
    expect(w.process(ev("too-late", 20, 999), 0)).toBe("late_dropped");
    expect(w.results()[0].metrics.revenue_usd_cents).toBe(1000);
  });

  it("keeps watermarks independent per region", () => {
    const w = make();
    w.process(ev("us", 500), 0);
    const eu = { ...ev("eu", 5), region: "eu-central-1" as const };
    expect(w.process(eu, 0)).toBe("on_time"); // the US watermark must not make EU data late
  });

  it("fires everything on flush and marks it as end-of-stream", () => {
    const w = make();
    w.process(ev("a", 10), 0);
    w.flush(T + 999_000);
    expect(w.results()[0].firedByEndOfStream).toBe(true);
  });
});
