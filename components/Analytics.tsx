import type { RunResult } from "@/lib/engine/pipeline";
import { clock, duration, int, usdExact } from "@/lib/format";

export function FunnelTable({ run }: { run: RunResult }) {
  const max = Math.max(1, ...run.funnel.map((f) => f.conversionPct));
  return (
    <div className="card">
      <h3 style={{ margin: "0 0 4px", fontSize: 14 }}>Customer acquisition: signup → first payment</h3>
      <p className="meta" style={{ margin: "0 0 10px" }}>
        Joined on pseudonymized keys, so the global layer never needs an email to measure conversion.
      </p>
      <table className="data">
        <thead>
          <tr>
            <th>Channel</th>
            <th className="num">Signups</th>
            <th className="num">Paying</th>
            <th>Conversion</th>
            <th className="num">Median to 1st pay</th>
            <th className="num">Rev / signup</th>
          </tr>
        </thead>
        <tbody>
          {run.funnel.map((f) => (
            <tr key={f.channel}>
              <td className="mono">{f.channel}</td>
              <td className="num">{int(f.signups)}</td>
              <td className="num">{int(f.converted)}</td>
              <td>
                <div className="bar-cell">
                  <div className="bar" style={{ width: `${(f.conversionPct / max) * 80}px` }} />
                  <span className="mono">{f.conversionPct.toFixed(1)}%</span>
                </div>
              </td>
              <td className="num">{f.medianMinToFirstPayment === null ? "n/a" : `${f.medianMinToFirstPayment.toFixed(1)} min`}</td>
              <td className="num">{usdExact(f.revenuePerSignupUsd * 100)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuarantineTable({ run }: { run: RunResult }) {
  const byReason = new Map<string, number>();
  for (const q of run.quarantine) for (const r of q.reasons) byReason.set(r, (byReason.get(r) ?? 0) + 1);
  const reasons = [...byReason].sort((a, b) => b[1] - a[1]);
  return (
    <div className="card">
      <h3 style={{ margin: "0 0 4px", fontSize: 14 }}>Quarantine (dead-letter) · {int(run.counts.quarantined)} records</h3>
      <p className="meta" style={{ margin: "0 0 10px" }}>
        Rejected at the gate with reason codes, never silently loaded. {int(run.counts.upcasted)} legacy v1 payloads were upcast and passed.
      </p>
      {run.quarantine.length === 0 ? (
        <p className="meta">Nothing quarantined in this run.</p>
      ) : (
        <>
          <div style={{ marginBottom: 10 }}>
            {reasons.map(([r, n]) => (
              <span className="reason" key={r}>
                {r} ×{n}
              </span>
            ))}
          </div>
          <table className="data">
            <thead>
              <tr>
                <th>Record</th>
                <th>Arrived</th>
                <th>Reasons</th>
              </tr>
            </thead>
            <tbody>
              {run.quarantine.slice(0, 7).map((q) => (
                <tr key={q.key}>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    {q.key.replace("payments.events.", "")}
                  </td>
                  <td className="mono">{clock(q.ingest_time)}</td>
                  <td>
                    {q.reasons.map((r) => (
                      <span className="reason" key={r}>
                        {r}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <div className="meta" style={{ marginTop: 10 }}>
        End-to-end ingest lag: p50 {duration(run.latency.ingestP50Ms)} · p95 {duration(run.latency.ingestP95Ms)} · p99{" "}
        {duration(run.latency.ingestP99Ms)}
      </div>
    </div>
  );
}
