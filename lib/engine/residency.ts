// Data residency boundary. Full records (with PII) are written only to the store in
// their home region. What crosses to the global analytics layer is pseudonymized:
// customer_id becomes a keyed hash, email is dropped, amounts are normalized to USD.
// A guard checks every exported row and fails closed if any PII would leave.

import { fnv1a64 } from "./rng";
import { CanonicalEvent, FX_TO_USD, GlobalEvent, PII_FIELDS, REGIONS, Region } from "./types";

// Demo secrets. In production these are per-region KMS keys that never leave the region.
const REGION_SECRET: Record<Region, string> = {
  "us-east-1": "kms://us-east-1/alias/pseudonym-key",
  "eu-central-1": "kms://eu-central-1/alias/pseudonym-key",
  "ap-south-1": "kms://ap-south-1/alias/pseudonym-key",
};

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export interface ResidencyAudit {
  storedLocally: number;
  exported: number;
  piiFieldsStripped: number;
  blocked: number;
}

export interface BlockedExport {
  event_id: string;
  region: Region;
  violation: string;
  at: number;
}

export function pseudonymize(region: Region, customerId: string): string {
  return "ck_" + fnv1a64(`${REGION_SECRET[region]}:${customerId}`).slice(0, 12);
}

export function signedUsdCents(e: Pick<CanonicalEvent, "event_type" | "amount_cents" | "currency">): number {
  if (e.amount_cents === null) return 0;
  const usd = Math.round(e.amount_cents * (FX_TO_USD[e.currency] ?? 0));
  return e.event_type === "refund" ? -usd : usd;
}

/** Returns the reason a row may not leave its region, or null if it is safe. */
export function piiViolation(row: Record<string, unknown>): string | null {
  for (const f of PII_FIELDS) if (f in row) return `pii_column:${f}`;
  for (const [k, v] of Object.entries(row)) if (typeof v === "string" && EMAIL_RE.test(v)) return `pii_value:${k}`;
  return null;
}

export class ResidencyRouter {
  readonly regional: Record<Region, CanonicalEvent[]> = { "us-east-1": [], "eu-central-1": [], "ap-south-1": [] };
  readonly audit: Record<Region, ResidencyAudit>;
  readonly blockedLog: BlockedExport[] = [];

  constructor(private leakyExporter = false) {
    this.audit = Object.fromEntries(
      REGIONS.map((r) => [r, { storedLocally: 0, exported: 0, piiFieldsStripped: 0, blocked: 0 }]),
    ) as Record<Region, ResidencyAudit>;
  }

  /** Writes the full record in-region, then returns the export-safe row or null if blocked. */
  route(e: CanonicalEvent, ingestTime: number): GlobalEvent | null {
    this.regional[e.region].push(e);
    this.audit[e.region].storedLocally++;

    const row: Record<string, unknown> = {
      event_id: e.event_id,
      event_type: e.event_type,
      customer_key: pseudonymize(e.region, e.customer_id),
      region: e.region,
      country: e.country,
      channel: e.channel,
      amount_usd_cents: signedUsdCents(e),
      currency: e.currency,
      event_time: e.event_time,
      ingest_time: ingestTime,
    };
    // Simulated bug: export worker #0 of 4 (hash bucket) was deployed with a stale column list.
    if (this.leakyExporter && parseInt(fnv1a64(e.event_id).slice(-2), 16) % 4 === 0) row.email = e.email;

    const violation = piiViolation(row);
    if (violation) {
      this.audit[e.region].blocked++;
      this.blockedLog.push({ event_id: e.event_id, region: e.region, violation, at: ingestTime });
      return null; // fail closed: never ship it
    }
    this.audit[e.region].exported++;
    this.audit[e.region].piiFieldsStripped += 2; // customer_id + email
    return row as unknown as GlobalEvent;
  }
}
