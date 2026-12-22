"use client";

import { useMemo, useState } from "react";
import { etFull, etStamp } from "./et";

export type Row = {
  time: string; block: number; pair: string; version: string; side: "buy" | "sell";
  usdg: string; stock: string; wallet: string; team: boolean; tx: string;
};

const PAGE = 25;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const hue = (a: string) => parseInt(a.slice(2, 8), 16) % 360;
const ago = (iso: string, asOf: string) => {
  const s = Math.max(0, (Date.parse(asOf) - Date.parse(iso)) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

export function ActivityTable({ rows, explorer, asOf }: { rows: Row[]; explorer: string; asOf: string }) {
  const [side, setSide] = useState<"all" | "buy" | "sell">("all");
  const [wallet, setWallet] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const maxU = useMemo(() => Math.max(1, ...rows.map((r) => Number(r.usdg))), [rows]);

  const list = useMemo(
    () => rows.filter((r) => (side === "all" || r.side === side) && (!wallet || r.wallet === wallet)),
    [rows, side, wallet],
  );
  const reset = () => setShown(PAGE);

  return (
    <div className="ac-table">
      <div className="ac-filters" role="group" aria-label="Filter swaps">
        {(["all", "buy", "sell"] as const).map((s) => (
          <button key={s} type="button" className={side === s ? "is-on" : ""} onClick={() => { setSide(s); reset(); }}>{s}</button>
        ))}
        {wallet && (
          <button type="button" className="is-on ac-chip" onClick={() => { setWallet(null); reset(); }}>
            wallet {short(wallet)} <span aria-hidden="true">×</span>
          </button>
        )}
        <span className="ac-filters__hint">Click a wallet to see only its swaps</span>
      </div>
      <div className="ac-rows">
        <div className="ac-rows__head"><span>WHEN</span><span>POOL</span><span>SIDE</span><span>USDG</span><span>STOCK</span><span>WALLET</span><span>TX</span></div>
        {list.slice(0, shown).map((r, i) => (
          <div className="ac-row" key={r.tx + r.block + r.usdg + r.time} style={{ animationDelay: `${Math.min(i, 24) * 22}ms` }}>
            <span className="ac-row__when" title={`${etFull(r.time)} ET`}>{ago(r.time, asOf)}<small>{etStamp(r.time)} ET</small></span>
            <span className="ac-row__pool">{r.pair} <em>{r.version}</em></span>
            <span><b className={`ac-side ac-side--${r.side}`}>{r.side}</b></span>
            <span className="ac-row__usdg"><code>{r.usdg}</code><i className={`ac-mini ac-mini--${r.side}`} style={{ width: `${Math.max(6, (Number(r.usdg) / maxU) * 100)}%` }} /></span>
            <span><code>{r.stock}</code></span>
            <span className="ac-row__wallet">
              <button type="button" className="ac-wallet" onClick={() => { setWallet(r.wallet); reset(); }} aria-label={`Show only swaps from ${r.wallet}`}>
                <i style={{ background: `linear-gradient(135deg, hsl(${hue(r.wallet)} 70% 62%), hsl(${(hue(r.wallet) + 70) % 360} 60% 42%))` }} />
                <code>{short(r.wallet)}</code>
              </button>
              {r.team && <span className="ac-team">team</span>}
              <a className="ac-ext" href={`${explorer}/address/${r.wallet}`} target="_blank" rel="noreferrer" aria-label="Open wallet in explorer">↗</a>
            </span>
            <span><a href={`${explorer}/tx/${r.tx}`} target="_blank" rel="noreferrer"><code>{short(r.tx)}</code> ↗</a></span>
          </div>
        ))}
        {list.length === 0 && <div className="ac-empty">No swaps match this filter.</div>}
      </div>
      {shown < list.length && (
        <button type="button" className="up-btn ac-more" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>
      )}
      <p className="ac-count">Showing {Math.min(shown, list.length)} of {list.length} rows</p>
    </div>
  );
}
