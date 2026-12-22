"use client";

import { Fragment, useMemo, useState } from "react";
import { etClock, etDay, etFull, etWeekday } from "./et";

export type Row = {
  time: string; block: number; pair: string; version: string; side: "buy" | "sell";
  usdg: string; stock: string; wallet: string; team: boolean; tx: string;
};

const PAGE = 40;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const hhmm = (iso: string) => { const { min } = etClock(iso); return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`; };
const closeWindow = (iso: string) => { const { min, wd } = etClock(iso); return wd >= 1 && wd <= 5 && min >= 950 && min < 960; };

export function ActivityTable({ rows, explorer }: { rows: Row[]; explorer: string; asOf: string }) {
  const [side, setSide] = useState<"all" | "buy" | "sell">("all");
  const [wallet, setWallet] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);

  const list = useMemo(
    () => rows.filter((r) => (side === "all" || r.side === side) && (!wallet || r.wallet === wallet)),
    [rows, side, wallet],
  );
  const visible = list.slice(0, shown);
  const maxU = useMemo(() => Math.max(1, ...rows.map((r) => Number(r.usdg))), [rows]);
  const reset = () => setShown(PAGE);

  /* per-day totals for the group headers, over the whole filtered list */
  const totals = useMemo(() => {
    const m = new Map<string, { n: number; usdg: number }>();
    for (const r of list) {
      const d = etDay(r.time);
      const e = m.get(d) ?? { n: 0, usdg: 0 };
      e.n += 1; e.usdg += Number(r.usdg);
      m.set(d, e);
    }
    return m;
  }, [list]);

  return (
    <div className="ac-table">
      <div className="ac-filters" role="group" aria-label="Filter swaps">
        {(["all", "buy", "sell"] as const).map((s) => (
          <button key={s} type="button" className={side === s ? "is-on" : ""} onClick={() => { setSide(s); reset(); }}>{s}</button>
        ))}
        {wallet && (
          <button type="button" className="is-on" onClick={() => { setWallet(null); reset(); }}>wallet {short(wallet)} ×</button>
        )}
        <span className="ac-filters__hint">Click a wallet to see only its swaps</span>
      </div>

      <div className="ac-sheet" role="table" aria-label="Swaps">
        <div className="ac-sheet__head" role="row">
          <span role="columnheader">TIME ET</span>
          <span role="columnheader">SIDE</span>
          <span role="columnheader" className="r">USDG</span>
          <span role="columnheader">SIZE</span>
          <span role="columnheader" className="r">STOCK</span>
          <span role="columnheader">WALLET</span>
          <span role="columnheader" className="r">TX</span>
        </div>
        {visible.map((r, i) => {
          const d = etDay(r.time);
          const first = i === 0 || etDay(visible[i - 1].time) !== d;
          const t = totals.get(d);
          return (
            <Fragment key={r.tx + r.block + r.usdg + r.time}>
              {first && t && (
                <div className="ac-sheet__day" role="row">
                  <b>{etWeekday(r.time)} {d}</b>
                  <span>{t.n} swaps</span>
                  <span>{t.usdg.toLocaleString("en-US", { maximumFractionDigits: 0 })} USDG</span>
                </div>
              )}
              <div className={`ac-sheet__row ac-sheet__row--${r.side}`} role="row" title={`${etFull(r.time)} ET · block ${r.block}`}>
                <span className="ac-c-time">{hhmm(r.time)}{closeWindow(r.time) && <small>close window</small>}</span>
                <span><i className={`ac-pill ac-pill--${r.side}`}>{r.side}</i></span>
                <span className="r ac-c-usdg">{r.usdg}</span>
                <span className="ac-c-size"><i className={`ac-size ac-size--${r.side}`} style={{ width: `${Math.max(3, (Number(r.usdg) / maxU) * 100)}%` }} /></span>
                <span className="r ac-c-stock">{r.stock} <em>{r.pair.split("/")[0]}</em></span>
                <span className="ac-c-wallet">
                  <button type="button" onClick={() => { setWallet(r.wallet); reset(); }} aria-label={`Show only swaps from ${r.wallet}`}>{short(r.wallet)}</button>
                  {r.team && <em>team</em>}
                </span>
                <span className="r"><a href={`${explorer}/tx/${r.tx}`} target="_blank" rel="noreferrer" aria-label="Open transaction">{r.tx.slice(0, 6)}… ↗</a></span>
              </div>
            </Fragment>
          );
        })}
        {list.length === 0 && <div className="ac-empty">No swaps match this filter.</div>}
      </div>

      {shown < list.length && (
        <button type="button" className="up-btn ac-more" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>
      )}
      <p className="ac-count">Showing {Math.min(shown, list.length)} of {list.length} swaps · times are US Eastern</p>
    </div>
  );
}
