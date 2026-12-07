// Shared types and static metadata for the Watermark pipeline.

export const REGIONS = ["us-east-1", "eu-central-1", "ap-south-1"] as const;
export type Region = (typeof REGIONS)[number];

export const EVENT_TYPES = ["signup", "payment_authorized", "payment_captured", "refund"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const CHANNELS = ["organic", "paid_search", "referral", "partner"] as const;
export type Channel = (typeof CHANNELS)[number];

export interface RegionMeta {
  code: string;
  label: string;
  countries: readonly string[];
  currency: string;
  tld: string;
  jurisdiction: string;
  weight: number; // share of traffic
  phase: number; // offset for the traffic wave so regions don't peak together
}

export const REGION_META: Record<Region, RegionMeta> = {
  "us-east-1": { code: "US", label: "United States", countries: ["US", "CA"], currency: "USD", tld: "com", jurisdiction: "CCPA / GLBA", weight: 0.45, phase: 0 },
  "eu-central-1": { code: "EU", label: "European Union", countries: ["DE", "FR", "NL", "IE"], currency: "EUR", tld: "eu", jurisdiction: "GDPR", weight: 0.35, phase: 2.1 },
  "ap-south-1": { code: "IN", label: "India", countries: ["IN"], currency: "INR", tld: "in", jurisdiction: "DPDP Act 2023", weight: 0.2, phase: 4.2 },
};

/** Fixed FX so cross-region revenue rolls up to one currency (demo values). */
export const FX_TO_USD: Record<string, number> = { USD: 1, EUR: 1.08, INR: 0.012 };

/** Columns that may never leave their home region. */
export const PII_FIELDS = ["email", "customer_id", "phone", "ip_address"] as const;

/** Canonical (schema v2) event, after validation and upcasting. Lives in the regional zone. */
export interface CanonicalEvent {
  event_id: string;
  event_type: EventType;
  customer_id: string;
  email: string;
  region: Region;
  country: string;
  channel: Channel;
  amount_cents: number | null; // minor units of local currency
  currency: string;
  event_time: number; // epoch ms, when it happened on the device / edge
  schema_version: 2;
}

/** Pseudonymized event that is allowed to cross the regional boundary. */
export interface GlobalEvent {
  event_id: string;
  event_type: EventType;
  customer_key: string; // keyed hash, region-scoped secret
  region: Region;
  country: string;
  channel: Channel;
  amount_usd_cents: number; // signed: refunds negative, signups 0
  currency: string;
  event_time: number;
  ingest_time: number;
}

export interface BrokerRecord {
  topic: string;
  partition: Region;
  offset: number;
  ingest_time: number; // processing time: when the broker received it
  payload: unknown;
}

export type EventStatus = "on_time" | "late_accepted" | "late_dropped" | "duplicate" | "quarantined" | "blocked";

export interface ChaosConfig {
  enabled: boolean;
  outOfOrderPct: number; // share of events delayed (mobile offline, retries)
  maxDelaySec: number;
  duplicatePct: number; // at-least-once redelivery
  malformedPct: number;
  legacySchemaPct: number; // events still sent by v1 clients
  euOutage: boolean; // EU edge buffers traffic then flushes
  leakyExporter: boolean; // bug: one export worker forgets to strip email
}

export interface WatermarkConfig {
  windowSec: number;
  boundSec: number; // bounded out-of-orderness: watermark = max(event_time) - bound
  allowedLatenessSec: number; // how long a fired window keeps accepting corrections
  dedupTtlSec: number;
}

export interface PipelineConfig {
  seed: number;
  minutes: number;
  customersPerMinute: number;
  chaos: ChaosConfig;
  watermark: WatermarkConfig;
}

export const DEFAULT_CONFIG: PipelineConfig = {
  seed: 42,
  minutes: 30,
  customersPerMinute: 14,
  chaos: {
    enabled: true,
    outOfOrderPct: 0.12,
    maxDelaySec: 240,
    duplicatePct: 0.03,
    malformedPct: 0.02,
    legacySchemaPct: 0.1,
    euOutage: true,
    leakyExporter: false,
  },
  watermark: { windowSec: 60, boundSec: 30, allowedLatenessSec: 120, dedupTtlSec: 600 },
};

/** Fixed start so every run with the same seed is byte-for-byte reproducible. */
export const T0 = Date.UTC(2026, 11, 1, 14, 0, 0);
