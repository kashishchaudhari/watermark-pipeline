// Data quality gate (Bronze -> Silver). Upcasts legacy v1 payloads to the canonical
// v2 schema, then validates every field. Anything that fails is quarantined with
// machine-readable reason codes instead of silently dropped or silently loaded.

import { BrokerRecord, CHANNELS, CanonicalEvent, EVENT_TYPES, REGIONS, REGION_META, Region } from "./types";

export type QualityResult =
  | { ok: true; event: CanonicalEvent; upcasted: boolean }
  | { ok: false; reasons: string[] };

const MAX_CLOCK_SKEW_MS = 60_000;

export function upcastV1(p: Record<string, unknown>): Record<string, unknown> {
  const amount = p.amount;
  return {
    event_id: p.id,
    event_type: p.type,
    customer_id: p.cust,
    email: p.email,
    region: p.region,
    country: p.country,
    channel: p.channel,
    amount_cents: amount === null || amount === undefined ? null : typeof amount === "number" ? Math.round(amount * 100) : amount,
    currency: p.currency,
    event_time: typeof p.ts === "string" ? Date.parse(p.ts) : NaN,
    schema_version: 2,
  };
}

export function validate(rec: BrokerRecord): QualityResult {
  const raw = rec.payload;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reasons: ["not_an_object"] };
  let p = raw as Record<string, unknown>;
  let upcasted = false;
  if (p.v === 1) {
    p = upcastV1(p);
    upcasted = true;
  } else if (p.schema_version !== 2) {
    return { ok: false, reasons: ["unknown_schema_version"] };
  }

  const reasons: string[] = [];
  const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;

  if (!isStr(p.event_id)) reasons.push("missing_event_id");
  if (!EVENT_TYPES.includes(p.event_type as never)) reasons.push("unknown_event_type");
  if (!isStr(p.customer_id)) reasons.push("missing_customer_id");
  if (!isStr(p.email) || !(p.email as string).includes("@")) reasons.push("missing_email");
  if (!CHANNELS.includes(p.channel as never)) reasons.push("unknown_channel");

  const region = p.region as Region;
  if (!REGIONS.includes(region)) {
    reasons.push("unknown_region");
  } else {
    if (region !== rec.partition) reasons.push("partition_region_mismatch");
    const meta = REGION_META[region];
    if (!meta.countries.includes(p.country as string)) reasons.push("country_not_in_region");
    if (p.currency !== meta.currency) reasons.push("currency_mismatch");
  }

  const isMoney = p.event_type !== "signup";
  const amt = p.amount_cents;
  if (isMoney) {
    if (typeof amt !== "number" || !Number.isFinite(amt) || !Number.isInteger(amt)) reasons.push("unparseable_amount");
    else if (amt < 0) reasons.push("negative_amount");
  } else if (amt !== null && amt !== undefined) {
    reasons.push("unexpected_amount_on_signup");
  }

  const ts = p.event_time;
  if (typeof ts !== "number" || !Number.isFinite(ts)) reasons.push("bad_event_time");
  else if (ts > rec.ingest_time + MAX_CLOCK_SKEW_MS) reasons.push("event_time_in_future");

  if (reasons.length) return { ok: false, reasons };
  return {
    ok: true,
    upcasted,
    event: {
      event_id: p.event_id as string,
      event_type: p.event_type as CanonicalEvent["event_type"],
      customer_id: p.customer_id as string,
      email: p.email as string,
      region,
      country: p.country as string,
      channel: p.channel as CanonicalEvent["channel"],
      amount_cents: isMoney ? (amt as number) : null,
      currency: p.currency as string,
      event_time: ts as number,
      schema_version: 2,
    },
  };
}
