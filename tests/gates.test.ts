import { describe, expect, it } from "vitest";
import { Deduper } from "@/lib/engine/dedup";
import { toLegacyV1 } from "@/lib/engine/generator";
import { validate } from "@/lib/engine/quality";
import { ResidencyRouter, piiViolation, pseudonymize } from "@/lib/engine/residency";
import { BrokerRecord, CanonicalEvent } from "@/lib/engine/types";

const base: CanonicalEvent = {
  event_id: "evt_1", event_type: "payment_captured", customer_id: "EU-000001", email: "user1@example.eu",
  region: "eu-central-1", country: "DE", channel: "referral", amount_cents: 4599, currency: "EUR",
  event_time: 1_000_000, schema_version: 2,
};
const rec = (payload: unknown, partition: BrokerRecord["partition"] = "eu-central-1"): BrokerRecord => ({
  topic: `payments.events.${partition}`, partition, offset: 0, ingest_time: 1_001_000, payload,
});

describe("quality gate", () => {
  it("passes a clean v2 event", () => {
    expect(validate(rec({ ...base }))).toMatchObject({ ok: true, upcasted: false });
  });

  it("upcasts a legacy v1 payload to the same canonical event", () => {
    const r = validate(rec(toLegacyV1(base)));
    expect(r.ok && r.upcasted).toBe(true);
    if (r.ok) expect(r.event).toEqual(base);
  });

  it.each([
    [{ customer_id: undefined }, "missing_customer_id"],
    [{ amount_cents: -10 }, "negative_amount"],
    [{ amount_cents: "12,50" }, "unparseable_amount"],
    [{ currency: "USD" }, "currency_mismatch"],
    [{ event_type: "payment_capturd" }, "unknown_event_type"],
    [{ event_time: 1_001_000 + 3_600_000 }, "event_time_in_future"],
    [{ country: "US" }, "country_not_in_region"],
  ])("quarantines %o with %s", (patch, reason) => {
    const r = validate(rec({ ...base, ...patch }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reasons).toContain(reason);
  });

  it("catches a record published to the wrong regional topic", () => {
    const r = validate(rec({ ...base }, "us-east-1"));
    expect(!r.ok && r.reasons).toContain("partition_region_mismatch");
  });
});

describe("dedup", () => {
  it("drops redeliveries within the TTL and forgets after it", () => {
    const d = new Deduper(10_000);
    expect(d.accept("a", 0)).toBe(true);
    expect(d.accept("a", 5_000)).toBe(false);
    expect(d.accept("b", 20_000)).toBe(true); // evicts "a"
    expect(d.size).toBe(1);
  });
});

describe("residency", () => {
  it("never exports PII columns or email-shaped values", () => {
    const router = new ResidencyRouter();
    const g = router.route(base, 1_001_000)!;
    expect(piiViolation(g as unknown as Record<string, unknown>)).toBeNull();
    expect(JSON.stringify(g)).not.toContain("@");
    expect(JSON.stringify(g)).not.toContain(base.customer_id);
    expect(router.regional["eu-central-1"]).toHaveLength(1); // full record stays in-region
  });

  it("uses a region-scoped key so the same id hashes differently per region", () => {
    expect(pseudonymize("eu-central-1", "X")).not.toEqual(pseudonymize("us-east-1", "X"));
    expect(pseudonymize("eu-central-1", "X")).toEqual(pseudonymize("eu-central-1", "X"));
  });

  it("fails closed when an exporter bug leaks email", () => {
    const router = new ResidencyRouter(true);
    let blocked = 0;
    for (let i = 0; i < 200; i++) if (!router.route({ ...base, event_id: `evt_${i}` }, 0)) blocked++;
    expect(blocked).toBeGreaterThan(0);
    expect(router.audit["eu-central-1"].blocked).toBe(blocked);
    expect(router.blockedLog[0].violation).toBe("pii_column:email");
  });

  it("flags email-shaped values hidden in other columns", () => {
    expect(piiViolation({ note: "contact jane@corp.com" })).toBe("pii_value:note");
  });
});
