"use client";

import { useMemo, useState } from "react";
import type { Row } from "./activity-table";
import { etClock, etDay, etStamp, inSession } from "./et";

/* The session dial. One ring per day (today on the outside), and the angle is the time of day in New York,
   midnight at the top and clockwise. The pale wedge is the US cash session (09:30 to 16:00 ET) and the red
   wedge is BELL's 10-minute closing window (15:50 to 16:00). Each bubble is one swap: green is a buy, red is a
   sell, the area follows the USDG. So the picture answers one question: when in the trading day do swaps happen. */

const S = 640;
const C = S / 2;
const R_IN = 118;
const R_OUT = 290;
const RAD = Math.PI / 180;
const ang = (min: number) => -90 + (min / 1440) * 360;
/* rounded so the server and the browser print identical numbers */
const rd = (v: number) => Math.round(v * 100) / 100;
const pt = (r: number, min: number) => [rd(C + r * Math.cos(ang(min) * RAD)), rd(C + r * Math.sin(ang(min) * RAD))] as const;
const sector = (r0: number, r1: number, m0: number, m1: number) => {
  const [x0, y0] = pt(r1, m0);
  const [x1, y1] = pt(r1, m1);
  const [x2, y2] = pt(r0, m1);
  const [x3, y3] = pt(r0, m0);
  const large = m1 - m0 > 720 ? 1 : 0;
  return `M${x0} ${y0} A${r1} ${r1} 0 ${large} 1 ${x1} ${y1} L${x2} ${y2} A${r0} ${r0} 0 ${large} 0 ${x3} ${y3}Z`;
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function SessionDial({ rows, explorer, asOf }: { rows: Row[]; explorer: string; asOf: string }) {
  const [hot, setHot] = useState<number | null>(null);

  const { days, dots } = useMemo(() => {
    const end = Date.parse(asOf);
    const list: string[] = [];
    for (let t = end; list.length < 8; t -= 6 * 3600000) {
      const d = etDay(t);
      if (!list.includes(d)) list.push(d);
    }
    const maxU = Math.max(1, ...rows.map((r) => Number(r.usdg)));
    const step = rd((R_OUT - R_IN) / (list.length - 1));
    const dots = rows.flatMap((r, i) => {
      const k = list.indexOf(etDay(r.time));
      if (k < 0) return [];
      const radius = R_OUT - k * step;
      const { min } = etClock(r.time);
      const [x, y] = pt(radius, min);
      return [{ r, i, x, y, rad: rd(3.2 + Math.sqrt(Number(r.usdg) / maxU) * 8), delay: rd((min / 1440) * 1.8 + k * 0.05) }];
    });
    return { days: list.map((d, k) => ({ d, radius: R_OUT - k * step })), dots };
  }, [rows, asOf]);

  const inN = rows.filter((r) => inSession(r.time)).length;
  const h = hot !== null ? dots.find((p) => p.i === hot) : null;

  return (
    <figure className="ac-dial" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label={`${rows.length} swaps by time of day in New York, one ring per day. ${inN} fell inside the US cash session.`}>
        <defs>
          <filter id="dial-glow" x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="3.2" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
          <radialGradient id="dial-core" cx="50%" cy="50%" r="50%">
            <stop offset="0" stopColor="#e0434f" stopOpacity=".16" />
            <stop offset="1" stopColor="#e0434f" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={C} cy={C} r={R_OUT + 24} fill="url(#dial-core)" />
        <path d={sector(R_IN - 14, R_OUT + 14, 570, 960)} className="dial-session" />
        <path d={sector(R_IN - 14, R_OUT + 14, 950, 960)} className="dial-close" />
        {[0, 360, 720, 1080].map((m) => {
          const [x0, y0] = pt(R_IN - 22, m);
          const [x1, y1] = pt(R_OUT + 22, m);
          const [tx, ty] = pt(R_OUT + 42, m);
          return (
            <g key={m}>
              <line x1={x0} y1={y0} x2={x1} y2={y1} className="dial-spoke" />
              <text x={tx} y={ty} className="dial-hour" textAnchor="middle" dominantBaseline="middle">{String(m / 60).padStart(2, "0")}:00</text>
            </g>
          );
        })}
        {(() => { const [x, y] = pt(R_OUT + 62, 570); return <text x={x} y={y} className="dial-tag" textAnchor="start">OPEN 09:30</text>; })()}
        {(() => { const [x, y] = pt(R_OUT + 62, 960); return <text x={x} y={y} className="dial-tag dial-tag--close" textAnchor="end">CLOSE 16:00</text>; })()}
        {days.map(({ d, radius }, k) => (
          <g key={d}>
            <circle cx={C} cy={C} r={radius} className="dial-ring" />
            <text x={C + 6} y={C - radius + 3} className="dial-day">{d}</text>
          </g>
        ))}
        {dots.map((p) => (
          <a key={p.r.tx + p.i} href={`${explorer}/tx/${p.r.tx}`} target="_blank" rel="noreferrer" aria-label={`${p.r.side} ${p.r.usdg} USDG`}>
            <circle
              cx={p.x} cy={p.y} r={p.rad} filter="url(#dial-glow)"
              className={`dial-dot dial-dot--${p.r.side}${hot === p.i ? " is-hot" : ""}`}
              style={{ animationDelay: `${p.delay}s` }}
              onMouseEnter={() => setHot(p.i)} onMouseLeave={() => setHot(null)}
              onFocus={() => setHot(p.i)} onBlur={() => setHot(null)}
              tabIndex={0}
            />
          </a>
        ))}
        <g className="dial-sweep"><path d={sector(R_IN - 14, R_OUT + 14, 0, 34)} /></g>
        <text x={C} y={C - 6} textAnchor="middle" className="dial-n">{inN}<tspan className="dial-of"> / {rows.length}</tspan></text>
        <text x={C} y={C + 20} textAnchor="middle" className="dial-sub">swaps inside the US session</text>
      </svg>
      {h && (
        <div className="ac-tip" style={{ left: `${(h.x / S) * 100}%`, top: `${(h.y / S) * 100}%` }}>
          <b className={`ac-side ac-side--${h.r.side}`}>{h.r.side}</b> {h.r.usdg} USDG
          <small>{h.r.pair} {h.r.version} · {etStamp(h.r.time)} ET · {short(h.r.wallet)}{h.r.team ? " · team" : ""}</small>
        </div>
      )}
      <figcaption>
        <span><i className="k-session" />US session 09:30–16:00 ET</span>
        <span><i className="k-close" />BELL close window 15:50–16:00</span>
        <span><i className="k-buy" />buy <i className="k-sell" />sell</span>
        <span>one ring per day, today outside</span>
      </figcaption>
    </figure>
  );
}
