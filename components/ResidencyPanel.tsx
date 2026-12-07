import type { RunResult } from "@/lib/engine/pipeline";
import { pseudonymize } from "@/lib/engine/residency";
import { REGIONS, REGION_META } from "@/lib/engine/types";
import { int } from "@/lib/format";

export default function ResidencyPanel({ run }: { run: RunResult }) {
  return (
    <div className="regions">
      {REGIONS.map((r) => {
        const a = run.residency[r];
        const meta = REGION_META[r];
        const sample = run.regional[r].find((e) => e.event_type === "payment_captured") ?? run.regional[r][0];
        const blocked = a.blocked > 0;
        return (
          <div className="card region-card" key={r}>
            <h4>
              <span>
                {meta.label} <span className="meta mono">{r}</span>
              </span>
              {blocked ? (
                <span className="status bad">✕ {int(a.blocked)} blocked</span>
              ) : (
                <span className="status good">✓ No PII left</span>
              )}
            </h4>
            <div className="jur">{meta.jurisdiction}</div>
            <div className="kv">
              <span>Full records stored in-region</span>
              <span>{int(a.storedLocally)}</span>
              <span>Pseudonymized rows exported</span>
              <span>{int(a.exported)}</span>
              <span>PII fields stripped</span>
              <span>{int(a.piiFieldsStripped)}</span>
              <span>Rows blocked by guard</span>
              <span>{int(a.blocked)}</span>
            </div>
            {sample && (
              <div className="transform">
                <div>
                  customer_id <span className="drop">{sample.customer_id}</span> → <span className="keep">{pseudonymize(r, sample.customer_id)}</span>
                </div>
                <div>
                  email <span className="drop">{sample.email}</span> → <span className="keep">not exported</span>
                </div>
                <div>
                  amount <span className="drop">{sample.amount_cents ?? 0} {sample.currency}</span> →{" "}
                  <span className="keep">USD cents</span>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
