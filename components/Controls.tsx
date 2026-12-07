"use client";

import { DEFAULT_CONFIG, PipelineConfig } from "@/lib/engine/types";

type Patch = (c: PipelineConfig) => void;

export const SCENARIOS: { id: string; label: string; apply: Patch }[] = [
  { id: "messy", label: "Messy production", apply: () => {} },
  { id: "clean", label: "Clean stream", apply: (c) => (c.chaos.enabled = false) },
  { id: "leaky", label: "Exporter PII bug", apply: (c) => (c.chaos.leakyExporter = true) },
  { id: "patient", label: "Wait for stragglers", apply: (c) => (c.watermark.allowedLatenessSec = 600) },
];

export function scenarioConfig(id: string, seed: number): PipelineConfig {
  const c = structuredClone(DEFAULT_CONFIG);
  c.seed = seed;
  SCENARIOS.find((s) => s.id === id)?.apply(c);
  return c;
}

function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  hint?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <div className="ctl">
      <div className="ctl-row">
        <span>{props.label}</span>
        <span className="val">{props.format(props.value)}</span>
      </div>
      <input
        type="range"
        aria-label={props.label}
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      {props.hint && <div className="ctl-hint">{props.hint}</div>}
    </div>
  );
}

const pctFmt = (v: number) => `${Math.round(v * 100)}%`;
const secFmt = (v: number) => (v >= 120 ? `${(v / 60).toFixed(v % 60 ? 1 : 0)} min` : `${v} s`);

export default function Controls({
  cfg,
  setCfg,
  scenario,
  setScenario,
}: {
  cfg: PipelineConfig;
  setCfg: (c: PipelineConfig) => void;
  scenario: string | null;
  setScenario: (s: string | null) => void;
}) {
  const update = (patch: Patch) => {
    const next = structuredClone(cfg);
    patch(next);
    setCfg(next);
    setScenario(null);
  };
  const off = !cfg.chaos.enabled;

  return (
    <>
      <div className="ctl-group" style={{ borderTop: "none", paddingTop: 0 }}>
        <h3>Scenario</h3>
        <div className="scenarios">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              className={`chip ${scenario === s.id ? "active" : ""}`}
              onClick={() => {
                setCfg(scenarioConfig(s.id, cfg.seed));
                setScenario(s.id);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="ctl-row" style={{ marginTop: 8 }}>
          <span>Seed</span>
        </div>
        <div className="seed-row" style={{ marginTop: 4 }}>
          <input
            aria-label="Seed"
            type="number"
            value={cfg.seed}
            onChange={(e) => update((c) => (c.seed = Math.max(0, Math.round(Number(e.target.value) || 0))))}
          />
          <button className="btn" onClick={() => update((c) => (c.seed = Math.floor(Math.random() * 100000)))}>
            Reroll
          </button>
        </div>
      </div>

      <div className="ctl-group">
        <h3>Chaos at the source</h3>
        <label className="toggle master">
          <input type="checkbox" checked={cfg.chaos.enabled} onChange={(e) => update((c) => (c.chaos.enabled = e.target.checked))} />
          <span>Inject out-of-order / late events</span>
        </label>
        <Slider
          label="Delayed events"
          value={cfg.chaos.outOfOrderPct}
          min={0}
          max={0.4}
          step={0.01}
          format={pctFmt}
          disabled={off}
          hint="Mobile clients offline, producer backoff"
          onChange={(v) => update((c) => (c.chaos.outOfOrderPct = v))}
        />
        <Slider
          label="Max delay"
          value={cfg.chaos.maxDelaySec}
          min={10}
          max={600}
          step={10}
          format={secFmt}
          disabled={off}
          onChange={(v) => update((c) => (c.chaos.maxDelaySec = v))}
        />
        <Slider
          label="Duplicate deliveries"
          value={cfg.chaos.duplicatePct}
          min={0}
          max={0.1}
          step={0.005}
          format={(v) => `${(v * 100).toFixed(1)}%`}
          disabled={off}
          hint="At-least-once broker retries"
          onChange={(v) => update((c) => (c.chaos.duplicatePct = v))}
        />
        <Slider
          label="Malformed records"
          value={cfg.chaos.malformedPct}
          min={0}
          max={0.1}
          step={0.005}
          format={(v) => `${(v * 100).toFixed(1)}%`}
          disabled={off}
          onChange={(v) => update((c) => (c.chaos.malformedPct = v))}
        />
        <Slider
          label="Legacy v1 clients"
          value={cfg.chaos.legacySchemaPct}
          min={0}
          max={0.5}
          step={0.01}
          format={pctFmt}
          disabled={off}
          hint="Old payload shape, upcast at the gate"
          onChange={(v) => update((c) => (c.chaos.legacySchemaPct = v))}
        />
        <label className="toggle">
          <input type="checkbox" disabled={off} checked={cfg.chaos.euOutage} onChange={(e) => update((c) => (c.chaos.euOutage = e.target.checked))} />
          <span>
            EU edge outage
            <div className="ctl-hint">60% of EU traffic from 14:10–14:14 buffered, flushed at 14:19</div>
          </span>
        </label>
        <label className="toggle">
          <input type="checkbox" disabled={off} checked={cfg.chaos.leakyExporter} onChange={(e) => update((c) => (c.chaos.leakyExporter = e.target.checked))} />
          <span>
            Exporter bug leaks email
            <div className="ctl-hint">1 of 4 export workers keeps a PII column</div>
          </span>
        </label>
      </div>

      <div className="ctl-group">
        <h3>Watermark strategy</h3>
        <Slider
          label="Out-of-orderness bound"
          value={cfg.watermark.boundSec}
          min={0}
          max={120}
          step={5}
          format={secFmt}
          hint="watermark = max(event_time) − bound"
          onChange={(v) => update((c) => (c.watermark.boundSec = v))}
        />
        <Slider
          label="Allowed lateness"
          value={cfg.watermark.allowedLatenessSec}
          min={0}
          max={900}
          step={30}
          format={secFmt}
          hint="How long a fired window accepts corrections"
          onChange={(v) => update((c) => (c.watermark.allowedLatenessSec = v))}
        />
      </div>

      <div className="ctl-group">
        <h3>Traffic</h3>
        <Slider
          label="New customers / min"
          value={cfg.customersPerMinute}
          min={4}
          max={40}
          step={1}
          format={(v) => `${v}`}
          onChange={(v) => update((c) => (c.customersPerMinute = v))}
        />
      </div>
    </>
  );
}
