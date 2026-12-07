// Per-window business metrics and helpers to aggregate any event set by any clock.

import { GlobalEvent, Region } from "./types";

export interface WindowMetrics {
  revenue_usd_cents: number; // captures minus refunds
  captures: number;
  auths: number;
  refunds: number;
  signups: number;
  events: number;
}

export const emptyMetrics = (): WindowMetrics => ({ revenue_usd_cents: 0, captures: 0, auths: 0, refunds: 0, signups: 0, events: 0 });

export function applyEvent(m: WindowMetrics, e: Pick<GlobalEvent, "event_type" | "amount_usd_cents">) {
  m.events++;
  switch (e.event_type) {
    case "signup":
      m.signups++;
      break;
    case "payment_authorized":
      m.auths++;
      break;
    case "payment_captured":
      m.captures++;
      m.revenue_usd_cents += e.amount_usd_cents;
      break;
    case "refund":
      m.refunds++;
      m.revenue_usd_cents += e.amount_usd_cents; // already negative
      break;
  }
}

export const windowKey = (region: Region, start: number) => `${region}|${start}`;

export function aggregateBy(
  events: Pick<GlobalEvent, "region" | "event_type" | "amount_usd_cents">[],
  clock: (i: number) => number,
  windowMs: number,
): Map<string, WindowMetrics> {
  const out = new Map<string, WindowMetrics>();
  events.forEach((e, i) => {
    const start = Math.floor(clock(i) / windowMs) * windowMs;
    const k = windowKey(e.region, start);
    let m = out.get(k);
    if (!m) out.set(k, (m = emptyMetrics()));
    applyEvent(m, e);
  });
  return out;
}

/** Weighted absolute percentage error of revenue across all region-minutes. */
export function wape(actual: Map<string, WindowMetrics>, truth: Map<string, WindowMetrics>, region?: Region): number {
  const keys = new Set([...actual.keys(), ...truth.keys()]);
  let err = 0;
  let denom = 0;
  for (const k of keys) {
    if (region && !k.startsWith(region + "|")) continue;
    const a = actual.get(k)?.revenue_usd_cents ?? 0;
    const t = truth.get(k)?.revenue_usd_cents ?? 0;
    err += Math.abs(a - t);
    denom += Math.abs(t);
  }
  return denom === 0 ? 0 : err / denom;
}
