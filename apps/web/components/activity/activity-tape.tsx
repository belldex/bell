"use client";

import { useMemo, useState } from "react";
import type { Row } from "./activity-table";
import { etDay, etStamp } from "./et";

/* The swap map: every swap is a bubble. Time runs left to right, buys sit above the line and sells below it,
   and the bubble's area follows the USDG in the swap. A scan line sweeps once across the map and each bubble
   lights up as it passes. Hover or focus a bubble to read it; click to open the transaction. */

const W = 1000;
const H = 360;
const PAD = 36;
const MID = H / 2;

const hash = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 1000) / 1000;
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function ActivityTape({ rows, explorer }: { rows: Row[]; explorer: string }) {
  const [hot, setHot] = useState<number | null>(null);

  const { dots, ticks, t0, t1 } = useMemo(() => {
    const times = rows.map((r) => Date.parse(r.time));
    const t0 = Math.min(...times);
    const t1 = Math.max(...times);
    const span = Math.max(1, t1 - t0);
    const maxU = Math.max(1, ...rows.map((r) => Number(r.usdg)));
    const dots = rows.map((r, i) => {
      const x = PAD + ((Date.parse(r.time) - t0) / span) * (W - PAD * 2);
      const lift = 18 + hash(r.tx + i) * (MID - 70);
      const y = r.side === "buy" ? MID - lift : MID + lift;
      const rad = 4 + Math.sqrt(Number(r.usdg) / maxU) * 15;
      return { r, x, y, rad, d: ((x - PAD) / (W - PAD * 2)) * 2.4 };
    });
    const ticks: { x: number; label: string }[] = [];
    const hour = 3600000;
    let prev = etDay(t0);
    for (let t = Math.ceil(t0 / hour) * hour; t <= t1; t += hour) {
      const d = etDay(t);
      if (d !== prev) { ticks.push({ x: PAD + ((t - t0) / span) * (W - PAD * 2), label: d }); prev = d; }
    }
    return { dots, ticks, t0, t1 };
  }, [rows]);

  const h = hot !== null ? dots[hot] : null;

  return (
    <figure className="ac-tape" style={{ margin: 0 }}>
      <div className="ac-tape__head">
        <span>SWAP MAP · {etDay(t0)} → {etDay(t1)} · US EASTERN</span>
        <span className="ac-tape__key"><i className="k-buy" />buy <i className="k-sell" />sell · size = USDG</span>
      </div>
      <div className="ac-tape__stage">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${rows.length} swaps plotted by time, buys above the line and sells below it`}>
          <defs>
            <filter id="ac-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="4" result="b" />
              <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
            </filter>
            <linearGradient id="ac-scan" x1="0" x2="1">
              <stop offset="0" stopColor="#e0434f" stopOpacity="0" />
              <stop offset="1" stopColor="#e0434f" stopOpacity=".55" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t.label}>
              <line x1={t.x} x2={t.x} y1={22} y2={H - 26} className="ac-grid" />
              <text x={t.x + 6} y={H - 10} className="ac-tick">{t.label}</text>
            </g>
          ))}
          <line x1={PAD} x2={W - PAD} y1={MID} y2={MID} className="ac-axis" />
          <text x={PAD} y={MID - 8} className="ac-lab ac-lab--buy">BUYS</text>
          <text x={PAD} y={MID + 18} className="ac-lab ac-lab--sell">SELLS</text>
          {dots.map((p, i) => (
            <a key={p.r.tx + i} href={`${explorer}/tx/${p.r.tx}`} target="_blank" rel="noreferrer" aria-label={`${p.r.side} ${p.r.usdg} USDG ${p.r.pair}`}>
              <circle
                cx={p.x} cy={p.y} r={p.rad}
                className={`ac-dot ac-dot--${p.r.side}${hot === i ? " is-hot" : ""}`}
                style={{ animationDelay: `${p.d}s` }}
                filter="url(#ac-glow)"
                onMouseEnter={() => setHot(i)} onMouseLeave={() => setHot(null)}
                onFocus={() => setHot(i)} onBlur={() => setHot(null)}
                tabIndex={0}
              />
            </a>
          ))}
          <rect className="ac-scanline" x={PAD} y={14} width={90} height={H - 40} fill="url(#ac-scan)" />
        </svg>
        {h && (
          <div className="ac-tip" style={{ left: `${(h.x / W) * 100}%`, top: `${(h.y / H) * 100}%` }}>
            <b className={`ac-side ac-side--${h.r.side}`}>{h.r.side}</b> {h.r.usdg} USDG
            <small>{h.r.pair} {h.r.version} · {etStamp(h.r.time)} ET · {short(h.r.wallet)}{h.r.team ? " · team" : ""}</small>
          </div>
        )}
      </div>
    </figure>
  );
}
