"use client";

import { useState } from "react";

export type Day = { day: string; wd: string; weekend: boolean; buy: number; sell: number; swaps: number; wallets: number };

/* Buys above the zero line and sells below it, in USDG, one column per New York day. A scale on the left,
   value labels on the bars, weekends shaded (no US cash session), and a white tick for net flow (buys minus sells). */

const W = 1000;
const H = 360;
const L = 64;
const R = 16;
const T = 26;
const B = 56;
const MID = T + (H - T - B) / 2;
const HALF = (H - T - B) / 2;

const nice = (v: number) => {
  const steps = [25, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 500) * 500;
};
const n0 = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 0 });

export function DayChart({ days }: { days: Day[] }) {
  const [hot, setHot] = useState<number | null>(null);
  const max = nice(Math.max(1, ...days.flatMap((d) => [d.buy, d.sell])) * 1.12);
  const colW = (W - L - R) / days.length;
  const bar = Math.min(34, colW * 0.34);
  const y = (v: number) => (v / max) * HALF;
  const cx = (i: number) => L + colW * i + colW / 2;
  const h = hot !== null ? days[hot] : null;

  return (
    <div className="ac-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="USDG bought above the line and sold below it, per New York day">
        {days.map((d, i) => d.weekend && (
          <g key={`w${d.day}`}>
            <rect x={L + colW * i + 3} y={T - 6} width={colW - 6} height={H - T - B + 12} className="dc-weekend" />
            <text x={cx(i)} y={T + 6} textAnchor="middle" className="dc-wk">NO SESSION</text>
          </g>
        ))}
        {[1, 0.5, 0, -0.5, -1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - R} y1={MID - f * HALF} y2={MID - f * HALF} className={f === 0 ? "dc-zero" : "dc-grid"} />
            <text x={L - 10} y={MID - f * HALF + 4} textAnchor="end" className="dc-axis">{f === 0 ? "0" : `${f > 0 ? "+" : "−"}${n0(Math.abs(f) * max)}`}</text>
          </g>
        ))}
        {days.map((d, i) => (
          <g key={d.day} onMouseEnter={() => setHot(i)} onMouseLeave={() => setHot(null)} className={hot === i ? "dc-col is-hot" : "dc-col"}>
            <rect x={L + colW * i} y={T - 6} width={colW} height={H - T - B + 12} className="dc-hit" />
            {d.buy > 0 && <>
              <rect x={cx(i) - bar / 2} y={MID - y(d.buy)} width={bar} height={y(d.buy)} rx={5} className="dc-buy" style={{ animationDelay: `${i * 60}ms` }} />
              <text x={cx(i)} y={MID - y(d.buy) - 8} textAnchor="middle" className="dc-val dc-val--buy">{n0(d.buy)}</text>
            </>}
            {d.sell > 0 && <>
              <rect x={cx(i) - bar / 2} y={MID} width={bar} height={y(d.sell)} rx={5} className="dc-sell" style={{ animationDelay: `${i * 60}ms` }} />
              <text x={cx(i)} y={MID + y(d.sell) + 17} textAnchor="middle" className="dc-val dc-val--sell">{n0(d.sell)}</text>
            </>}
            {d.buy + d.sell > 0 && <rect x={cx(i) - bar / 2 - 7} y={MID - y(d.buy - d.sell) - 1.5} width={bar + 14} height={3} className="dc-net" />}
            {d.buy + d.sell === 0 && !d.weekend && <text x={cx(i)} y={MID - 10} textAnchor="middle" className="dc-none">no swaps</text>}
            <text x={cx(i)} y={H - 30} textAnchor="middle" className="dc-wd">{d.wd}</text>
            <text x={cx(i)} y={H - 12} textAnchor="middle" className="dc-day">{d.day}</text>
          </g>
        ))}
      </svg>
      {h && hot !== null && (
        <div className="ac-tip ac-chart__tip" style={{ left: `${((cx(hot)) / W) * 100}%`, top: 0 }}>
          <b>{h.wd} {h.day}</b>
          <small>{h.swaps} swaps · {h.wallets} wallets</small>
          <small>buys {n0(h.buy)} · sells {n0(h.sell)} · net {h.buy - h.sell >= 0 ? "+" : "−"}{n0(Math.abs(h.buy - h.sell))} USDG</small>
        </div>
      )}
      <p className="ac-chart__key">
        <span><i className="k-buy" />USDG bought</span>
        <span><i className="k-sell" />USDG sold</span>
        <span><i className="k-net" />net (bought − sold)</span>
        <span>New York days</span>
      </p>
    </div>
  );
}
