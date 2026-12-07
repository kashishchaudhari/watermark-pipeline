"use client";

import { useDeferredValue, useMemo, useState } from "react";
import { runPipeline } from "@/lib/engine/pipeline";
import { DEFAULT_CONFIG, PipelineConfig, REGIONS, REGION_META, Region } from "@/lib/engine/types";
import { duration, int, pct } from "@/lib/format";
import AccuracyChart from "./AccuracyChart";
import { FunnelTable, QuarantineTable } from "./Analytics";
import Controls from "./Controls";
import PipelineFlow from "./PipelineFlow";
import ResidencyPanel from "./ResidencyPanel";
import SqlConsole from "./SqlConsole";
import WatermarkChart from "./WatermarkChart";

const REPO_URL = process.env.NEXT_PUBLIC_REPO_URL ?? "https://github.com/";

function RegionTabs({ value, onChange }: { value: Region; onChange: (r: Region) => void }) {
  return (
    <div className="tabs" role="tablist">
      {REGIONS.map((r) => (
        <button key={r} role="tab" aria-selected={value === r} className={value === r ? "on" : ""} onClick={() => onChange(r)}>
          {REGION_META[r].code} · {r}
        </button>
      ))}
    </div>
  );
}

export default function Dashboard() {
  const [cfg, setCfg] = useState<PipelineConfig>(DEFAULT_CONFIG);
  const [scenario, setScenario] = useState<string | null>("messy");
  const [region, setRegion] = useState<Region>("eu-central-1");
  const deferred = useDeferredValue(cfg);
  const run = useMemo(() => runPipeline(deferred), [deferred]);
  const a = run.accuracy;
  const c = run.counts;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 26 26" aria-hidden>
            <rect width="26" height="26" rx="6" fill="#212121" />
            <path d="M4 20 H9 V15 H14 V10 H19 V6 H22" stroke="#efefef" strokeWidth="2" fill="none" />
            <circle cx="7" cy="9" r="1.8" fill="#338ced" />
            <circle cx="16" cy="18" r="1.8" fill="#e76624" />
            <circle cx="12" cy="7" r="1.8" fill="#00a888" />
          </svg>
          <h1>Watermark</h1>
        </div>
        <p className="brand-sub">Event-time payments pipeline. Every control re-runs the full pipeline in your browser.</p>
        <Controls cfg={cfg} setCfg={setCfg} scenario={scenario} setScenario={setScenario} />
      </aside>

      <main className="main">
        <p className="eyebrow">Streaming data engineering demo · 3 regions · {int(c.records)} records</p>
        <h2 className="headline">
          A dashboard that counts revenue by arrival time was <span className="num">{pct(a.processingTime)}</span> wrong in this run.
          Event-time windows cut that to <span className="num">{pct(a.eventTime)}</span>
          {c.blocked > 0 ? (
            <>
              , but <span className="num">{int(c.blocked)}</span> rows never reached analytics: the residency guard failed closed
              instead of letting PII leave its region.
            </>
          ) : (
            <>
              , and reconciling late data brings it to <span className="num">{pct(a.reconciled, 2)}</span>.
            </>
          )}
        </h2>
        <p className="lede">
          Payment events from the US, EU and India arrive late, out of order, twice, or broken. This pipeline validates and upcasts them,
          drops redeliveries, keeps PII inside its home region, and aggregates by when things actually happened using watermarks. Then it
          measures every number against ground truth.
        </p>

        <div className="tiles">
          <div className="tile">
            <div className="k">
              <span className="swatch" style={{ background: "var(--series-2)" }} />
              Naive revenue error
            </div>
            <div className="v">{pct(a.processingTime)}</div>
            <div className="s">bucketed by arrival time</div>
          </div>
          <div className="tile">
            <div className="k">
              <span className="swatch" style={{ background: "var(--series-1)" }} />
              Event-time error
            </div>
            <div className="v">{pct(a.eventTime)}</div>
            <div className="s">first emission {pct(a.eventTimeFirstFire)}</div>
          </div>
          <div className="tile">
            <div className="k">After reconciliation</div>
            <div className="v">{pct(a.reconciled, 2)}</div>
            <div className="s">{int(c.lateDropped)} late events replayed</div>
          </div>
          <div className="tile">
            <div className="k">p95 freshness</div>
            <div className="v">{duration(run.latency.freshnessP95Sec === null ? null : run.latency.freshnessP95Sec * 1000)}</div>
            <div className="s">window close → first result</div>
          </div>
          <div className="tile">
            <div className="k">Quarantined</div>
            <div className="v">{int(c.quarantined)}</div>
            <div className="s">{int(c.duplicates)} duplicates dropped</div>
          </div>
          <div className="tile">
            <div className="k">PII rows blocked</div>
            <div className="v" style={{ color: c.blocked ? "#ff7b7c" : undefined }}>
              {int(c.blocked)}
            </div>
            <div className="s">{c.blocked ? "✕ exporter bug contained" : "✓ residency guard clean"}</div>
          </div>
        </div>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>Pipeline</h2>
              <p className="sub">Every broker record ends up in exactly one place: quarantine, dedup, a regional block, a window, or the late side output.</p>
            </div>
          </div>
          <PipelineFlow run={run} />
        </section>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>Event time vs processing time</h2>
              <p className="sub">
                Each dot is an event: when it happened (y) and when the pipeline got it (x). Dots on the dashed line arrived instantly. The
                white step line is the watermark, the pipeline&apos;s running estimate of &ldquo;I have probably seen everything up to here&rdquo;.
                Replay the stream to see windows fire as it climbs.
              </p>
            </div>
            <RegionTabs value={region} onChange={setRegion} />
          </div>
          <WatermarkChart run={run} region={region} />
        </section>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>What the dashboard would have said</h2>
              <p className="sub">
                Revenue per minute against ground truth. The naive line dips when events are delayed and spikes when they flush. The
                event-time line holds steady because each event lands in the minute it belongs to.
              </p>
            </div>
            <RegionTabs value={region} onChange={setRegion} />
          </div>
          <AccuracyChart run={run} region={region} />
        </section>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>Data residency across regions</h2>
              <p className="sub">
                Full records stay in their region&apos;s store. Only pseudonymized rows cross into global analytics, and a guard checks
                each one and blocks it if PII would leave. Turn on <i>Exporter bug leaks email</i> to watch it catch a bad deploy.
              </p>
            </div>
          </div>
          <ResidencyPanel run={run} />
        </section>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>Analytics built on the pipeline</h2>
            </div>
          </div>
          <div className="two-col">
            <FunnelTable run={run} />
            <QuarantineTable run={run} />
          </div>
        </section>

        <section className="section">
          <div className="section-head">
            <div>
              <h2>SQL console</h2>
              <p className="sub">
                The run is loaded into SQLite running in your browser as bronze, silver, gold and audit tables. Pick a question, or write
                your own. Access is checked by role, so regional PII tables are only readable from inside their zone.
              </p>
            </div>
          </div>
          <SqlConsole run={run} />
        </section>

        <footer className="footer">
          The engine is plain TypeScript and the same code runs here, in <a href="/api/run?lateness=600">/api/run</a> as JSON, and in the test
          suite. Production mapping to AWS (Kinesis, Managed Flink, S3/Iceberg, Lake Formation, KMS per region) is in the README.{" "}
          <a href={REPO_URL}>Source on GitHub</a>.
        </footer>
      </main>
    </div>
  );
}
