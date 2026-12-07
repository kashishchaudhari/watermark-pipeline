"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { RunResult, TracePoint } from "@/lib/engine/pipeline";
import type { Region } from "@/lib/engine/types";
import { clock, duration, hhmm, int, usdExact } from "@/lib/format";

const W = 920;
const H = 420;
const M = { l: 62, r: 18, t: 16, b: 46 };
const SHOWN = ["on_time", "late_accepted", "late_dropped"] as const;
const COLOR: Record<string, string> = {
  on_time: "var(--series-1)",
  late_accepted: "var(--series-3)",
  late_dropped: "var(--series-2)",
};
const LABEL: Record<string, string> = {
  on_time: "On time",
  late_accepted: "Late, window corrected",
  late_dropped: "Too late → side output",
};

export default function WatermarkChart({ run, region }: { run: RunResult; region: Region }) {
  const pts = useMemo(
    () => run.trace.filter((p) => p.region === region && (SHOWN as readonly string[]).includes(p.status)),
    [run, region],
  );
  const x0 = run.t0;
  const x1 = useMemo(() => {
    let m = run.tEnd;
    for (const p of pts) if (p.ingest_time > m) m = p.ingest_time;
    return Math.ceil(m / 60_000) * 60_000;
  }, [pts, run.tEnd]);
  const y0 = run.t0;
  const y1 = run.tEnd;

  const sx = (t: number) => M.l + ((t - x0) / (x1 - x0)) * (W - M.l - M.r);
  const sy = (t: number) => H - M.b - ((Math.min(Math.max(t, y0), y1) - y0) / (y1 - y0)) * (H - M.t - M.b);

  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [hover, setHover] = useState<{ p: TracePoint; x: number; y: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const cur = cursor ?? x1;

  useEffect(() => {
    setCursor(null);
    setPlaying(false);
  }, [run, region]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const startWall = performance.now();
    const from = cursor !== null && cursor < x1 ? cursor : x0;
    const span = 14_000 * ((x1 - from) / (x1 - x0));
    const tick = (now: number) => {
      const f = Math.min(1, (now - startWall) / Math.max(span, 1));
      setCursor(from + f * (x1 - from));
      if (f < 1) raf = requestAnimationFrame(tick);
      else setPlaying(false);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const hist = run.wmHistory[region];
  const wmAt = (t: number) => {
    let w = -Infinity;
    for (const [p, v] of hist) {
      if (p > t) break;
      w = v;
    }
    return w;
  };

  const wmPath = useMemo(() => {
    const visible = hist.filter(([p]) => p <= cur);
    if (!visible.length) return "";
    let d = `M ${sx(visible[0][0]).toFixed(1)} ${sy(visible[0][1]).toFixed(1)}`;
    for (let i = 1; i < visible.length; i++) d += ` H ${sx(visible[i][0]).toFixed(1)} V ${sy(visible[i][1]).toFixed(1)}`;
    d += ` H ${sx(Math.min(cur, x1)).toFixed(1)}`;
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hist, cur, x1]);

  const xTicks: number[] = [];
  for (let t = x0; t <= x1; t += 5 * 60_000) xTicks.push(t);
  const yTicks: number[] = [];
  for (let t = y0; t <= y1; t += 5 * 60_000) yTicks.push(t);

  const counts = Object.fromEntries(SHOWN.map((s) => [s, pts.filter((p) => p.status === s).length]));
  const showOutage = region === "eu-central-1" && run.config.chaos.enabled && run.config.chaos.euOutage && run.config.minutes >= 20;
  const wmNow = wmAt(cur);
  const lateness = run.config.watermark.allowedLatenessSec * 1000;

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const vx = ((e.clientX - rect.left) / rect.width) * W;
    const vy = ((e.clientY - rect.top) / rect.height) * H;
    let best: TracePoint | null = null;
    let bd = 14 * 14;
    for (const p of pts) {
      if (p.ingest_time > cur) continue;
      const dx = sx(p.ingest_time) - vx;
      const dy = sy(p.event_time) - vy;
      const d = dx * dx + dy * dy;
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    setHover(best ? { p: best, x: (sx(best.ingest_time) / W) * 100, y: (sy(best.event_time) / H) * 100 } : null);
  };

  return (
    <div className="card">
      <div className="legend">
        {SHOWN.map((s) => (
          <span key={s}>
            <i className="dot" style={{ background: COLOR[s] }} />
            {LABEL[s]} <b>{int(counts[s])}</b>
          </span>
        ))}
        <span>
          <i className="line" /> Watermark
        </span>
        <span>
          <i className="line dashed" /> Zero delay
        </span>
      </div>

      <div className="chart-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Event time versus arrival time for ${region}, with the watermark`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        >
          <g className="axis">
            {yTicks.map((t) => (
              <g key={t}>
                <line x1={M.l} x2={W - M.r} y1={sy(t)} y2={sy(t)} stroke="var(--grid)" />
                <text x={M.l - 8} y={sy(t) + 4} textAnchor="end">
                  {hhmm(t)}
                </text>
              </g>
            ))}
            {xTicks.map((t) => (
              <text key={t} x={sx(t)} y={H - M.b + 18} textAnchor="middle">
                {hhmm(t)}
              </text>
            ))}
            <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} stroke="var(--border-strong)" />
          </g>
          <text className="axis-title" x={(M.l + W - M.r) / 2} y={H - 6} textAnchor="middle">
            Processing time (when the pipeline received it, UTC)
          </text>
          <text className="axis-title" transform={`translate(14 ${(M.t + H - M.b) / 2}) rotate(-90)`} textAnchor="middle">
            Event time (when it happened)
          </text>

          {showOutage && (
            <g>
              <rect
                x={M.l}
                width={W - M.l - M.r}
                y={sy(run.t0 + 14 * 60_000)}
                height={sy(run.t0 + 10 * 60_000) - sy(run.t0 + 14 * 60_000)}
                fill="var(--series-2)"
                opacity={0.06}
              />
              <text x={W - M.r - 6} y={sy(run.t0 + 14 * 60_000) + 14} textAnchor="end" fontSize={11} fill="var(--text-secondary)">
                EU edge outage: events from 14:10–14:14 flushed at 14:19
              </text>
            </g>
          )}

          <line x1={sx(y0)} y1={sy(y0)} x2={sx(y1)} y2={sy(y1)} stroke="var(--text-secondary)" strokeDasharray="4 4" strokeWidth={1.5} />

          <g>
            {pts.map((p, i) => (
              <circle
                key={i}
                cx={sx(p.ingest_time)}
                cy={sy(p.event_time)}
                r={p.status === "on_time" ? 2.6 : 3.6}
                fill={COLOR[p.status]}
                stroke={p.status === "on_time" ? "none" : "var(--surface-1)"}
                strokeWidth={p.status === "on_time" ? 0 : 1}
                opacity={p.ingest_time <= cur ? (p.status === "on_time" ? 0.7 : 1) : 0.07}
              />
            ))}
          </g>

          <path d={wmPath} fill="none" stroke="var(--text-primary)" strokeWidth={2} />
          {cursor !== null && (
            <line x1={sx(cur)} x2={sx(cur)} y1={M.t} y2={H - M.b} stroke="var(--text-primary)" strokeOpacity={0.4} strokeDasharray="2 3" />
          )}
          {hover && <circle cx={sx(hover.p.ingest_time)} cy={sy(hover.p.event_time)} r={6} fill="none" stroke="var(--text-primary)" strokeWidth={1.5} />}
        </svg>

        {hover && (
          <div
            className="tooltip"
            style={{
              left: `${hover.x}%`,
              top: `${hover.y}%`,
              transform: `translate(${hover.x > 65 ? "calc(-100% - 12px)" : "12px"}, -50%)`,
            }}
          >
            <div className="title">
              <span className="swatch" style={{ background: COLOR[hover.p.status] }} />
              {LABEL[hover.p.status]}
            </div>
            <div className="row">
              <span>Type</span>
              <b>{hover.p.event_type}</b>
            </div>
            <div className="row">
              <span>Happened</span>
              <b>{clock(hover.p.event_time)}</b>
            </div>
            <div className="row">
              <span>Arrived</span>
              <b>{clock(hover.p.ingest_time)}</b>
            </div>
            <div className="row">
              <span>Delay</span>
              <b>{duration(hover.p.ingest_time - hover.p.event_time)}</b>
            </div>
            {hover.p.usd_cents !== 0 && (
              <div className="row">
                <span>Amount</span>
                <b>{usdExact(hover.p.usd_cents)}</b>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="scrub">
        <button className="btn primary" onClick={() => setPlaying((p) => !p)}>
          {playing ? "Pause" : cursor !== null && cursor < x1 ? "Resume" : "Replay stream"}
        </button>
        <input
          type="range"
          aria-label="Processing time"
          min={x0}
          max={x1}
          step={1000}
          value={cur}
          onChange={(e) => {
            setPlaying(false);
            setCursor(Number(e.target.value));
          }}
        />
        <span className="mono" style={{ minWidth: 64 }}>
          {clock(cur)}
        </span>
      </div>
      <div className="readout">
        {Number.isFinite(wmNow) ? (
          <>
            At processing time <b>{clock(cur)}</b> the {region} watermark is <b>{clock(wmNow)}</b>. Windows ending at or before{" "}
            <b>{hhmm(Math.floor(wmNow / 60_000) * 60_000)}</b> have emitted a result. Windows ending at or before{" "}
            <b>{hhmm(Math.floor((wmNow - lateness) / 60_000) * 60_000)}</b> are closed for good; anything for them goes to the side output.
          </>
        ) : (
          <>No events received yet for {region}.</>
        )}
      </div>
    </div>
  );
}
