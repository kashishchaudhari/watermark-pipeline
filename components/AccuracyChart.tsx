"use client";

import { useMemo, useRef, useState } from "react";
import type { RunResult } from "@/lib/engine/pipeline";
import type { Region } from "@/lib/engine/types";
import { hhmm, niceTicks, pct, usd } from "@/lib/format";

const W = 920;
const H = 320;
const M = { l: 62, r: 128, t: 14, b: 40 };

const SERIES = [
  { key: "truth", label: "Ground truth (batch)", color: "var(--text-secondary)", dash: "5 4" },
  { key: "eventTime", label: "Event-time stream", color: "var(--series-1)", dash: undefined },
  { key: "processingTime", label: "Naive by arrival", color: "var(--series-2)", dash: undefined },
] as const;

export default function AccuracyChart({ run, region }: { run: RunResult; region: Region }) {
  const data = run.series[region];
  const svgRef = useRef<SVGSVGElement>(null);
  const [hi, setHi] = useState<number | null>(null);

  const x0 = data[0]?.start ?? run.t0;
  const x1 = data[data.length - 1]?.start ?? run.tEnd;
  const max = useMemo(() => Math.max(1, ...data.flatMap((d) => [d.truth, d.eventTime, d.processingTime])), [data]);
  const yt = niceTicks(max / 100, 4).map((v) => v * 100);
  const yMax = yt[yt.length - 1];
  const minVal = Math.min(0, ...data.flatMap((d) => [d.truth, d.eventTime, d.processingTime]));

  const sx = (t: number) => M.l + ((t - x0) / Math.max(1, x1 - x0)) * (W - M.l - M.r);
  const sy = (v: number) => H - M.b - ((v - minVal) / (yMax - minVal)) * (H - M.t - M.b);

  const path = (k: (typeof SERIES)[number]["key"]) =>
    data.map((d, i) => `${i ? "L" : "M"} ${sx(d.start).toFixed(1)} ${sy(d[k]).toFixed(1)}`).join(" ");

  // End labels with simple collision avoidance.
  const labels = useMemo(() => {
    if (!data.length) return [];
    const last = data[data.length - 1];
    const ls = SERIES.map((s) => ({ ...s, y: sy(last[s.key]) })).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ls.length; i++) if (ls[i].y - ls[i - 1].y < 15) ls[i].y = ls[i - 1].y + 15;
    const overflow = ls[ls.length - 1].y - (H - M.b - 4);
    if (overflow > 0) for (const l of ls) l.y -= overflow;
    return ls;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, yMax]);

  const xTicks = data.filter((d) => (d.start - run.t0) % (5 * 60_000) === 0).map((d) => d.start);
  const summary = run.regions.find((r) => r.region === region)!;

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const vx = ((e.clientX - rect.left) / rect.width) * W;
    if (vx < M.l - 10 || vx > W - M.r + 10) return setHi(null);
    let best = 0;
    let bd = Infinity;
    data.forEach((d, i) => {
      const dd = Math.abs(sx(d.start) - vx);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    setHi(best);
  };
  const h = hi !== null ? data[hi] : null;

  return (
    <div className="card">
      <div className="legend">
        {SERIES.map((s) => (
          <span key={s.key}>
            <i className="line" style={{ borderColor: s.color, borderTopStyle: s.dash ? "dashed" : "solid" }} />
            {s.label}
          </span>
        ))}
      </div>
      <div className="chart-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={`Revenue per minute for ${region}: ground truth, event-time stream and naive processing-time`}
          onMouseMove={onMove}
          onMouseLeave={() => setHi(null)}
        >
          <g className="axis">
            {yt.map((v) => (
              <g key={v}>
                <line x1={M.l} x2={W - M.r} y1={sy(v)} y2={sy(v)} stroke="var(--grid)" />
                <text x={M.l - 8} y={sy(v) + 4} textAnchor="end">
                  {usd(v)}
                </text>
              </g>
            ))}
            {xTicks.map((t) => (
              <text key={t} x={sx(t)} y={H - M.b + 18} textAnchor="middle">
                {hhmm(t)}
              </text>
            ))}
          </g>
          <text className="axis-title" x={(M.l + W - M.r) / 2} y={H - 4} textAnchor="middle">
            Minute the revenue belongs to (UTC)
          </text>
          {h && <line x1={sx(h.start)} x2={sx(h.start)} y1={M.t} y2={H - M.b} stroke="var(--text-muted)" />}
          {SERIES.map((s) => (
            <path
              key={s.key}
              d={path(s.key)}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeDasharray={s.dash}
              strokeLinejoin="round"
            />
          ))}
          {h &&
            SERIES.map((s) => (
              <circle key={s.key} cx={sx(h.start)} cy={sy(h[s.key])} r={4} fill={s.color} stroke="var(--surface-1)" strokeWidth={2} />
            ))}
          {labels.map((l) => (
            <g key={l.key}>
              <line x1={W - M.r + 4} x2={W - M.r + 14} y1={l.y} y2={l.y} stroke={l.color} strokeWidth={2} strokeDasharray={l.dash} />
              <text x={W - M.r + 18} y={l.y + 4} fontSize={11} fill="var(--text-primary)">
                {l.label.split(" (")[0]}
              </text>
            </g>
          ))}
        </svg>
        {h && (
          <div
            className="tooltip"
            style={{
              left: `${(sx(h.start) / W) * 100}%`,
              top: 8,
              transform: sx(h.start) / W > 0.6 ? "translateX(calc(-100% - 12px))" : "translateX(12px)",
            }}
          >
            <div className="title">{hhmm(h.start)} UTC</div>
            {SERIES.map((s) => (
              <div className="row" key={s.key}>
                <span>
                  <span className="swatch" style={{ background: s.color }} />
                  {s.label}
                </span>
                <b>{usd(h[s.key])}</b>
              </div>
            ))}
            {h.eventTimeFirst !== null && h.eventTimeFirst !== h.eventTime && (
              <div className="row">
                <span>First emitted, then corrected</span>
                <b>{usd(h.eventTimeFirst)}</b>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="wape-row">
        <span>
          Revenue error in {region} (WAPE): naive <b>{pct(summary.wapeProcessingTime)}</b>
        </span>
        <span>
          event-time stream <b>{pct(summary.wapeEventTime)}</b>
        </span>
        <span>
          after reconciling side output <b>{pct(summary.wapeReconciled, 2)}</b>
        </span>
      </div>
    </div>
  );
}
