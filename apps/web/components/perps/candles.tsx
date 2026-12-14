'use client';

import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { price } from './chain';
import type { Print } from './board';

/** An index has one value an hour and no volume, so a candle is those values grouped, opening where the last one closed. */
export type Candle = { time: number; open: number; high: number; low: number; close: number; prints: number };
export type Level = { label: string; value: number; tone: 'entry' | 'liq' };

const SPANS = [['1H', 3600], ['4H', 14_400], ['1D', 86_400]] as const;
const HEIGHT = 340;
const AXIS_X = 24;
const AXIS_Y = 66;
const STEP = 11;

export function candlesOf(series: Print[], span: number): (Candle | null)[] {
  if (!series.length) return [];
  const buckets = new Map<number, Candle>();
  let previous = series[0].value;
  for (const { hour, value } of series) {
    const time = hour - (hour % span);
    const c = buckets.get(time);
    if (!c) buckets.set(time, { time, open: previous, high: Math.max(previous, value), low: Math.min(previous, value), close: value, prints: 1 });
    else {
      c.high = Math.max(c.high, value);
      c.low = Math.min(c.low, value);
      c.close = value;
      c.prints += 1;
    }
    previous = value;
  }
  // A period nothing was published in stays empty: nothing is carried forward.
  const out: (Candle | null)[] = [];
  const last = series.at(-1)!.hour;
  for (let t = series[0].hour - (series[0].hour % span); t <= last; t += span) out.push(buckets.get(t) ?? null);
  return out;
}

const stamp = (t: number, span: number) => {
  const d = new Date(t * 1000).toISOString();
  return span >= 86_400 ? d.slice(5, 10) : `${d.slice(5, 10)} ${d.slice(11, 16)}`;
};

export function CandleChart({ series, name, live, levels }: { series: Print[]; name: string; live: number | null; levels: Level[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [span, setSpan] = useState<number>(14_400);
  const [hover, setHover] = useState<{ i: number; y: number } | null>(null);

  useEffect(() => {
    if (!box.current) return;
    const watch = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const all = useMemo(() => candlesOf(series, span), [series, span]);
  const plotW = Math.max(width - AXIS_Y, 0);
  const plotH = HEIGHT - AXIS_X;
  const shown = all.slice(-Math.max(Math.floor(plotW / STEP), 1));
  const step = shown.length ? Math.min(plotW / shown.length, 34) : STEP;
  const real = shown.filter((c): c is Candle => !!c);
  const last = real.at(-1);

  const marks = [...real.flatMap((c) => [c.high, c.low]), ...(live ? [live] : [])];
  let low = marks.length ? Math.min(...marks) : 0;
  let high = marks.length ? Math.max(...marks) : 1;
  // Position lines are shown when they are near enough not to flatten the candles.
  const room = (high - low || high * 0.02) * 1.5;
  const near = levels.filter((l) => l.value > low - room && l.value < high + room);
  for (const l of near) {
    low = Math.min(low, l.value);
    high = Math.max(high, l.value);
  }
  const pad = (high - low || high * 0.02) * 0.12;
  low -= pad;
  high += pad;
  const y = (v: number) => plotH - ((v - low) / (high - low)) * plotH;
  const x = (i: number) => i * step + step / 2;
  const at = hover ? shown[hover.i] : last;
  const change = at ? (at.close / at.open - 1) * 100 : 0;
  const now = live ?? last?.close ?? 0;

  function point(event: PointerEvent<SVGSVGElement>) {
    const r = event.currentTarget.getBoundingClientRect();
    const i = Math.min(Math.max(Math.floor((event.clientX - r.left) / step), 0), shown.length - 1);
    setHover({ i, y: Math.min(Math.max(event.clientY - r.top, 0), plotH) });
  }

  return (
    <figure className="gx-candles">
      <figcaption>
        <b>GRI-{name}</b>
        {at ? (
          <span className="gx-candles__ohlc">
            <em>{stamp(at.time, span)}</em>
            <span>O <i>{price(at.open)}</i></span><span>H <i>{price(at.high)}</i></span><span>L <i>{price(at.low)}</i></span><span>C <i>{price(at.close)}</i></span>
            <i data-up={change >= 0}>{change >= 0 ? '+' : ''}{change.toFixed(2)}%</i>
          </span>
        ) : <span className="gx-candles__ohlc"><em>nothing published</em></span>}
        <div role="group" aria-label="Candle length">
          {SPANS.map(([label, seconds]) => (
            <button key={label} type="button" aria-pressed={span === seconds} onClick={() => { setSpan(seconds); setHover(null); }}>{label}</button>
          ))}
        </div>
      </figcaption>
      <div ref={box} className="gx-candles__plot">
        {!series.length && <span className="gx-candles__empty">Loading the index…</span>}
        {width > 0 && series.length > 0 && (
          <svg width={width} height={HEIGHT} onPointerMove={point} onPointerDown={point} onPointerLeave={() => setHover(null)} role="img" aria-label={`${name} index candles, latest ${price(now)}`}>
            {[0, 1, 2, 3, 4].map((n) => {
              const v = low + ((high - low) * n) / 4;
              return (
                <g key={n} className="gx-grid-line">
                  <line x1={0} x2={plotW} y1={y(v)} y2={y(v)} />
                  <text x={plotW + 8} y={Math.min(Math.max(y(v) + 3, 10), plotH)}>{price(v)}</text>
                </g>
              );
            })}
            {shown.map((c, i) => (i % Math.ceil(110 / step) === 0 ? (
              <text key={i} className="gx-time-label" x={x(i)} y={HEIGHT - 7}>{stamp((c ?? { time: (shown.find(Boolean)?.time ?? 0) + i * span }).time, span)}</text>
            ) : null))}
            {/* Keyed so the candles rise again when the market or the length changes. */}
            <g key={`${name}${span}`}>
              {shown.map((c, i) => c && (
                <g key={c.time} className="gx-candle" data-up={c.close >= c.open} style={{ animationDelay: `${(i / shown.length) * 500}ms`, transformOrigin: `${x(i)}px ${y((c.high + c.low) / 2)}px` }}>
                  <line x1={x(i)} x2={x(i)} y1={y(c.high)} y2={y(c.low)} />
                  <rect x={x(i) - step * 0.34} width={step * 0.68} y={y(Math.max(c.open, c.close))} height={Math.max(Math.abs(y(c.open) - y(c.close)), 2)} />
                </g>
              ))}
            </g>
            {near.map((l) => (
              <g key={l.label} className="gx-level" data-tone={l.tone}>
                <line x1={0} x2={plotW} y1={y(l.value)} y2={y(l.value)} />
                <text x={6} y={y(l.value) - 5}>{l.label} {price(l.value)}</text>
              </g>
            ))}
            {now > 0 && (
              <g className="gx-live">
                <line x1={0} x2={plotW} y1={y(now)} y2={y(now)} />
                <circle cx={x(shown.length - 1)} cy={y(now)} r={4} />
                <circle className="gx-live__ping" cx={x(shown.length - 1)} cy={y(now)} r={4} />
                <rect x={plotW + 3} y={y(now) - 10} width={AXIS_Y - 6} height={20} />
                <text x={plotW + 8} y={y(now) + 4}>{price(now)}</text>
              </g>
            )}
            {hover && (
              <g className="gx-cross">
                <line x1={x(hover.i)} x2={x(hover.i)} y1={0} y2={plotH} />
                <line x1={0} x2={plotW} y1={hover.y} y2={hover.y} />
                <rect x={plotW + 3} y={hover.y - 10} width={AXIS_Y - 6} height={20} />
                <text x={plotW + 8} y={hover.y + 4}>{price(high - (hover.y / plotH) * (high - low))}</text>
              </g>
            )}
          </svg>
        )}
      </div>
      <p>Siliqua&apos;s hourly index prints from mainnet, grouped into candles. Advertised rental rates, not trades, so there is no volume. Empty space means nothing was published. Times in UTC.</p>
    </figure>
  );
}
