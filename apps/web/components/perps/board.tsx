'use client';

import { Timer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { API, deployment, hourUtc, nextFill, price } from './chain';

export type Print = { hour: number; value: number };

export const NAMES = ['H100', 'B200', 'RTX 4090'] as const;

/** What Siliqua's operators are signing right now: the value an order placed now is heading for. */
export function useFast() {
  const [values, setValues] = useState<(number | null)[]>([null, null, null]);
  useEffect(() => {
    const load = () =>
      Promise.all(
        deployment.markets.map((name) =>
          fetch(`${API}/${name.slice(4).toLowerCase()}/fast`)
            .then((r) => r.json())
            .then((d: { status?: string; valueMicroUsd?: string }) => (d.status === 'live' && d.valueMicroUsd ? Number(d.valueMicroUsd) / 1e6 : null))
            .catch(() => null),
        ),
      ).then(setValues);
    load();
    const timer = window.setInterval(load, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return values;
}

/** Every published hour of each launch index, from Siliqua's mainnet history. */
export function usePrints() {
  const [prints, setPrints] = useState<Print[][]>([[], [], []]);
  const [now, setNow] = useState(0);

  useEffect(() => {
    const load = () =>
      Promise.all(
        deployment.markets.map((name) =>
          fetch(`${API}/${name.slice(4).toLowerCase()}/history?limit=1000`)
            .then((r) => r.json())
            .then((d: { points?: { hour: string; valueMicroUsd: string }[] }) =>
              (d.points ?? []).map((p) => ({ hour: Date.parse(p.hour) / 1000, value: Number(p.valueMicroUsd) / 1e6 })),
            ),
        ),
      ).then(setPrints, () => undefined);
    load();
    setNow(Math.floor(Date.now() / 1000));
    const clock = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    const reload = window.setInterval(load, 120_000);
    return () => {
      window.clearInterval(clock);
      window.clearInterval(reload);
    };
  }, []);

  return { prints, now };
}

/** Percent move against the print a day before the newest one. */
export function change24(series: Print[]) {
  const last = series.at(-1);
  if (!last) return 0;
  let before = series[0].value;
  for (let i = series.length - 1; i >= 0; i -= 1) {
    if (series[i].hour <= last.hour - 86_400) {
      before = series[i].value;
      break;
    }
  }
  return (last.value / before - 1) * 100;
}

export const countdown = (seconds: number) => {
  const s = Math.max(0, seconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** One memory chip for each of the last 24 hours, and the chip a new order would fill at. */
export function MemoryBank({ series, now }: { series: Print[]; now: number }) {
  const end = series.at(-1)?.hour ?? 0;
  const byHour = new Map(series.map((p) => [p.hour, p.value]));
  const hours = Array.from({ length: 24 }, (_, i) => (end ? end - (23 - i) * 3600 : 0));
  const values = hours.map((h) => byHour.get(h)).filter((v): v is number => v !== undefined);
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 0;
  const heat = (v: number) => (high === low ? 0.55 : 0.2 + 0.8 * ((v - low) / (high - low)));
  const fill = now ? nextFill(now) : 0;

  return (
    <div className="gx-bank">
      <ul aria-label="The last 24 hourly prints">
        {hours.map((hour, i) => {
          const value = byHour.get(hour);
          return (
            <li key={i} className="gx-chip" data-empty={value === undefined} style={value === undefined ? undefined : ({ '--heat': heat(value) } as React.CSSProperties)}
              title={hour ? `${hourUtc(hour)} · ${value === undefined ? 'no print' : price(value)}` : 'loading'}>
              <span>{hour ? hourUtc(hour).slice(0, 2) : '··'}</span>
            </li>
          );
        })}
      </ul>
      <div className="gx-next">
        <span><Timer size={14} aria-hidden="true" /> Next fill</span>
        <b>{fill ? hourUtc(fill) : '—'}</b>
        <span>window opens in {fill ? countdown(fill - now) : '--:--'}</span>
      </div>
    </div>
  );
}
