"use client";

import { useMemo, useState } from "react";

export type Row = {
  time: string; block: number; pair: string; version: string; side: "buy" | "sell";
  usdg: string; stock: string; wallet: string; team: boolean; tx: string;
};

const PAGE = 25;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const when = (iso: string) => iso.replace("T", " ").slice(5, 16);

export function ActivityTable({ rows, explorer }: { rows: Row[]; explorer: string }) {
  const [side, setSide] = useState<"all" | "buy" | "sell">("all");
  const [pair, setPair] = useState("all");
  const [shown, setShown] = useState(PAGE);

  const pairs = useMemo(() => [...new Set(rows.map((r) => `${r.pair} ${r.version}`))], [rows]);
  const list = useMemo(
    () => rows.filter((r) => (side === "all" || r.side === side) && (pair === "all" || `${r.pair} ${r.version}` === pair)),
    [rows, side, pair],
  );

  return (
    <div className="ac-table">
      <div className="ac-filters" role="group" aria-label="Filter swaps">
        {(["all", "buy", "sell"] as const).map((s) => (
          <button key={s} type="button" className={side === s ? "is-on" : ""} onClick={() => { setSide(s); setShown(PAGE); }}>{s}</button>
        ))}
        <span className="ac-filters__sep" />
        <button type="button" className={pair === "all" ? "is-on" : ""} onClick={() => { setPair("all"); setShown(PAGE); }}>all pools</button>
        {pairs.map((p) => (
          <button key={p} type="button" className={pair === p ? "is-on" : ""} onClick={() => { setPair(p); setShown(PAGE); }}>{p}</button>
        ))}
      </div>
      <div className="up-table">
        <table>
          <thead>
            <tr><th>TIME (UTC)</th><th>POOL</th><th>SIDE</th><th>USDG</th><th>STOCK</th><th>WALLET</th><th>TX</th></tr>
          </thead>
          <tbody>
            {list.slice(0, shown).map((r) => (
              <tr key={r.tx + r.block + r.usdg + r.time}>
                <td>{when(r.time)}</td>
                <td>{r.pair} <span className="ac-ver">{r.version}</span></td>
                <td><span className={`ac-side ac-side--${r.side}`}>{r.side}</span></td>
                <td><code>{r.usdg}</code></td>
                <td><code>{r.stock}</code></td>
                <td><a href={`${explorer}/address/${r.wallet}`} target="_blank" rel="noreferrer"><code>{short(r.wallet)}</code></a>{r.team && <span className="ac-team">team</span>}</td>
                <td><a href={`${explorer}/tx/${r.tx}`} target="_blank" rel="noreferrer"><code>{short(r.tx)}</code></a></td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={7}>No swaps match this filter.</td></tr>}
          </tbody>
        </table>
      </div>
      {shown < list.length && (
        <button type="button" className="up-btn ac-more" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>
      )}
      <p className="ac-count">Showing {Math.min(shown, list.length)} of {list.length} rows</p>
    </div>
  );
}
