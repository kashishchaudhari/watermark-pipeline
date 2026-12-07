// Synthetic event source. Produces a realistic payment stream for three regions and
// then makes it messy the way production streams are messy: network delay, offline
// mobile clients, an edge outage that buffers and flushes, at-least-once duplicates,
// legacy v1 payloads and malformed records.
//
// It returns the broker records (what the pipeline sees) and the clean "truth" set
// (what a perfect batch job over valid data would see) so accuracy can be measured.

import { expSample, gaussian, mulberry32, pick, weighted } from "./rng";
import {
  BrokerRecord,
  CanonicalEvent,
  Channel,
  EventType,
  PipelineConfig,
  REGIONS,
  REGION_META,
  Region,
  T0,
} from "./types";

const CHANNEL_WEIGHTS: readonly (readonly [Channel, number])[] = [
  ["organic", 0.4],
  ["paid_search", 0.3],
  ["referral", 0.15],
  ["partner", 0.15],
];
const CONVERSION: Record<Channel, number> = { organic: 0.34, paid_search: 0.22, referral: 0.52, partner: 0.41 };
const LOCAL_PER_USD: Record<string, number> = { USD: 1, EUR: 0.925, INR: 83.3 };

export const CORRUPTIONS = [
  "missing_customer_id",
  "negative_amount",
  "currency_mismatch",
  "event_time_in_future",
  "unknown_event_type",
  "unparseable_amount",
] as const;

export interface GeneratedStream {
  records: BrokerRecord[];
  truth: CanonicalEvent[];
  t0: number;
  tEnd: number;
  injected: { duplicates: number; malformed: number; legacy: number; delayed: number; outageBuffered: number };
}

interface Customer {
  id: string;
  email: string;
  country: string;
  channel: Channel;
  region: Region;
}

export function generate(cfg: PipelineConfig): GeneratedStream {
  const rng = mulberry32(cfg.seed);
  const t0 = T0;
  const tEnd = t0 + cfg.minutes * 60_000;
  const canon: CanonicalEvent[] = [];
  let seq = 0;
  let custSeq = 0;
  const nextId = () => `evt_${(++seq).toString(36).padStart(6, "0")}`;

  const emit = (c: Customer, type: EventType, ts: number, amountCents: number | null) => {
    if (ts >= tEnd) return;
    canon.push({
      event_id: nextId(),
      event_type: type,
      customer_id: c.id,
      email: c.email,
      region: c.region,
      country: c.country,
      channel: c.channel,
      amount_cents: amountCents,
      currency: REGION_META[c.region].currency,
      event_time: ts,
      schema_version: 2,
    });
  };

  const purchase = (c: Customer, ts: number) => {
    if (ts >= tEnd) return;
    const usd = Math.min(900, Math.exp(3.4 + 0.6 * gaussian(rng)));
    const local = Math.max(100, Math.round(usd * LOCAL_PER_USD[REGION_META[c.region].currency] * 100));
    emit(c, "payment_authorized", ts, local);
    const captureAt = ts + 2_000 + Math.floor(rng() * 18_000);
    emit(c, "payment_captured", captureAt, local);
    if (rng() < 0.06) emit(c, "refund", captureAt + 60_000 + Math.floor(rng() * 300_000), local);
  };

  for (const region of REGIONS) {
    const meta = REGION_META[region];
    for (let m = 0; m < cfg.minutes; m++) {
      const wave = 1 + 0.35 * Math.sin((m / Math.max(cfg.minutes, 1)) * Math.PI * 2 + meta.phase);
      const minuteStart = t0 + m * 60_000;

      // New customers: signup, then maybe 1-3 purchases.
      const nSignups = Math.round(cfg.customersPerMinute * meta.weight * wave * (0.7 + 0.6 * rng()));
      for (let i = 0; i < nSignups; i++) {
        const n = ++custSeq;
        const c: Customer = {
          id: `${meta.code}-${n.toString().padStart(6, "0")}`,
          email: `user${n}@example.${meta.tld}`,
          country: pick(rng, meta.countries),
          channel: weighted(rng, CHANNEL_WEIGHTS),
          region,
        };
        const ts = minuteStart + Math.floor(rng() * 60_000);
        emit(c, "signup", ts, null);
        if (rng() < CONVERSION[c.channel]) {
          let t = ts;
          const k = 1 + Math.floor(rng() * 3);
          for (let j = 0; j < k; j++) {
            t += 5_000 + Math.floor(expSample(rng, 240_000));
            purchase(c, t);
          }
        }
      }

      // Returning customers (signed up before this window) driving most revenue.
      const nReturning = Math.round(cfg.customersPerMinute * 1.6 * meta.weight * wave * (0.7 + 0.6 * rng()));
      for (let i = 0; i < nReturning; i++) {
        const n = Math.floor(rng() * 5000);
        const c: Customer = {
          id: `${meta.code}-R${n.toString().padStart(5, "0")}`,
          email: `member${n}@example.${meta.tld}`,
          country: meta.countries[n % meta.countries.length],
          channel: CHANNEL_WEIGHTS[n % CHANNEL_WEIGHTS.length][0],
          region,
        };
        purchase(c, minuteStart + Math.floor(rng() * 60_000));
      }
    }
  }

  canon.sort((a, b) => a.event_time - b.event_time);

  // ---- Make it messy -------------------------------------------------------
  const { chaos } = cfg;
  const injected = { duplicates: 0, malformed: 0, legacy: 0, delayed: 0, outageBuffered: 0 };
  const truth: CanonicalEvent[] = [];
  const pending: { partition: Region; ingest_time: number; payload: unknown }[] = [];
  const outageStart = t0 + 10 * 60_000;
  const outageEnd = t0 + 14 * 60_000;
  const outageFlush = t0 + 19 * 60_000;

  for (const e of canon) {
    let delay = 150 + expSample(rng, 600); // normal network + broker latency
    if (chaos.enabled && rng() < chaos.outOfOrderPct) {
      delay += Math.min(chaos.maxDelaySec * 1000, expSample(rng, (chaos.maxDelaySec * 1000) / 3));
      injected.delayed++;
    }
    let ingest = e.event_time + Math.round(delay);
    if (
      chaos.enabled &&
      chaos.euOutage &&
      cfg.minutes >= 20 &&
      e.region === "eu-central-1" &&
      e.event_time >= outageStart &&
      e.event_time < outageEnd &&
      rng() < 0.6
    ) {
      ingest = Math.max(ingest, outageFlush + Math.floor(rng() * 20_000));
      injected.outageBuffered++;
    }

    let payload: unknown;
    if (chaos.enabled && rng() < chaos.malformedPct) {
      payload = corrupt(e, pick(rng, CORRUPTIONS), ingest);
      injected.malformed++;
    } else {
      truth.push(e);
      if (chaos.enabled && rng() < chaos.legacySchemaPct) {
        payload = toLegacyV1(e);
        injected.legacy++;
      } else {
        payload = { ...e };
      }
    }
    pending.push({ partition: e.region, ingest_time: ingest, payload });

    if (chaos.enabled && rng() < chaos.duplicatePct) {
      // at-least-once delivery: producer retry after a timeout
      pending.push({ partition: e.region, ingest_time: ingest + 1_000 + Math.floor(rng() * 30_000), payload });
      injected.duplicates++;
    }
  }

  pending.sort((a, b) => a.ingest_time - b.ingest_time);
  const offsets: Record<string, number> = {};
  const records: BrokerRecord[] = pending.map((p) => {
    const topic = `payments.events.${p.partition}`;
    const offset = (offsets[topic] = (offsets[topic] ?? -1) + 1);
    return { topic, partition: p.partition, offset, ingest_time: p.ingest_time, payload: p.payload };
  });

  return { records, truth, t0, tEnd, injected };
}

/** Schema v1, still sent by old mobile clients: decimal amount, ISO timestamp, short keys. */
export function toLegacyV1(e: CanonicalEvent) {
  return {
    v: 1,
    id: e.event_id,
    type: e.event_type,
    cust: e.customer_id,
    email: e.email,
    region: e.region,
    country: e.country,
    channel: e.channel,
    amount: e.amount_cents === null ? null : e.amount_cents / 100,
    currency: e.currency,
    ts: new Date(e.event_time).toISOString(),
  };
}

function corrupt(e: CanonicalEvent, kind: (typeof CORRUPTIONS)[number], ingest: number): Record<string, unknown> {
  const p: Record<string, unknown> = { ...e };
  switch (kind) {
    case "missing_customer_id":
      delete p.customer_id;
      break;
    case "negative_amount":
      p.amount_cents = -Math.abs(e.amount_cents ?? 1999);
      if (e.event_type === "signup") p.event_type = "payment_captured";
      break;
    case "currency_mismatch":
      p.currency = "XXX";
      break;
    case "event_time_in_future":
      p.event_time = ingest + 2 * 3600_000; // device clock skew
      break;
    case "unknown_event_type":
      p.event_type = "payment_capturd";
      break;
    case "unparseable_amount":
      p.amount_cents = "12,50";
      if (e.event_type === "signup") p.event_type = "payment_authorized";
      break;
  }
  return p;
}
