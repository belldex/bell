'use client';

import { useCallback, useEffect, useState } from 'react';
import { createPublicClient, formatUnits, http, parseUnits, type Abi } from 'viem';
import directory from './pools.json';
import lens from './lens.json';
import abi from '../../public/integrate/bell-unified-lens.abi.json';

const RPC = 'https://rpc.mainnet.chain.robinhood.com';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const SESSIONS = ['UNKNOWN', 'PRE-MARKET', 'REGULAR', 'AFTER HOURS', 'OVERNIGHT', 'CLOSED'];
const REASONS: Record<string, [string, string]> = {
  '0x8b60127a': ['PolicyBlocked', 'The market-hours policy says no right now. After a session change, anyone can call refreshState() on the hook.'],
  '0xecb1f63f': ['TradeCapExceeded', 'Above the per-trade limit. Try the size in “could pass now”.'],
  '0xb37f7006': ['AuctionActive', 'The opening auction is holding the pool.'],
  '0xf56fec15': ['InvalidActualDelta', 'Nothing to give in that direction, or the size is too small to get any output.'],
  '0x357511e3': ['PricePathRejected', 'The price would move further than this session allows.'],
};
const client = createPublicClient({ transport: http(RPC) });

const POOLS = directory.pools.map((p) => {
  const [a, b] = p.pair.split('/');
  const dec = (token: string) => (token.toLowerCase() === USDG ? 6 : 18);
  return { ...p, symbols: [a, b] as const, decimals: [dec(p.token0), dec(p.token1)] as const };
});
const DEFAULT = Math.max(0, POOLS.findIndex((p) => p.hook.toLowerCase().startsWith('0x745a')));

type Answer = { ok: boolean; selector: string; out: bigint; fee: number; maxIn: bigint; session: number; pool: number; zeroForOne: boolean; amount: string; block: bigint };

const trim = (v: string) => (v.includes('.') ? v.replace(/(\.\d{8})\d+$/, '$1').replace(/\.?0+$/, '') : v);

export function LensDesk() {
  const [pool, setPool] = useState(DEFAULT);
  const [zeroForOne, setZeroForOne] = useState(true);
  const [amount, setAmount] = useState('0.01');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const ask = useCallback(async (at: number, direction: boolean, size: string) => {
    const p = POOLS[at];
    let raw: bigint;
    try {
      raw = parseUnits(size.trim(), p.decimals[direction ? 0 : 1]);
    } catch {
      setError('Enter a number, for example 0.01');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const block = await client.getBlockNumber();
      const call = { address: lens.address as `0x${string}`, abi: abi as Abi, blockNumber: block } as const;
      const [quote, status] = await Promise.all([
        client.readContract({ ...call, functionName: 'quoteExactIn', args: [p.poolId, direction, raw] }),
        client.readContract({ ...call, functionName: 'getSwapStatus', args: [p.poolId, direction, raw] }),
      ]);
      const [ok, selector, out, fee, maxIn] = quote as [boolean, string, bigint, number, bigint];
      setAnswer({ ok, selector, out, fee: Number(fee), maxIn, session: Number((status as { session: number }).session), pool: at, zeroForOne: direction, amount: size.trim(), block });
    } catch {
      setError('The public Robinhood Chain RPC did not answer. Some internet providers block it; try another network or DNS 1.1.1.1.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void ask(DEFAULT, true, '0.01'); }, [ask]);

  const chosen = POOLS[pool];
  const from = chosen.symbols[zeroForOne ? 0 : 1];
  const to = chosen.symbols[zeroForOne ? 1 : 0];
  const shown = answer ? POOLS[answer.pool] : null;
  const [inDec, outDec] = answer && shown ? [shown.decimals[answer.zeroForOne ? 0 : 1], shown.decimals[answer.zeroForOne ? 1 : 0]] : [6, 18];
  const [inSym, outSym] = answer && shown ? [shown.symbols[answer.zeroForOne ? 0 : 1], shown.symbols[answer.zeroForOne ? 1 : 0]] : ['', ''];
  const reason = answer && !answer.ok ? REASONS[answer.selector] ?? [answer.selector, 'The hook refused this swap.'] : null;

  return (
    <div className="up-flow itg-desk">
      <form className="itg-form" onSubmit={(e) => { e.preventDefault(); void ask(pool, zeroForOne, amount); }}>
        <label>
          <span>Pool</span>
          <select value={pool} onChange={(e) => setPool(Number(e.target.value))}>
            {POOLS.map((p, i) => <option key={p.poolId} value={i}>{p.symbols.join(' / ')} · {p.hook.slice(0, 8)}…</option>)}
          </select>
        </label>
        <div className="itg-side" role="group" aria-label="Direction">
          {[true, false].map((d) => (
            <button key={String(d)} type="button" aria-pressed={zeroForOne === d} onClick={() => setZeroForOne(d)}>
              {chosen.symbols[d ? 0 : 1]} → {chosen.symbols[d ? 1 : 0]}
            </button>
          ))}
        </div>
        <label>
          <span>Amount of {from}</span>
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <button className="up-btn up-btn--solid" type="submit" disabled={busy}>{busy ? 'Asking the Lens…' : `Quote ${from} → ${to}`}</button>
        {error && <p className="itg-error" role="alert">{error}</p>}
        <p className="up-fine">A read on Robinhood Chain. No wallet, no signature, nothing is sent.</p>
      </form>

      <div className="up-rc" aria-live="polite">
        <h3>Lens answer</h3>
        <p className="up-rc__sub">{answer ? `BLOCK ${answer.block.toLocaleString('en-US')}` : 'WAITING FOR THE CHAIN'}</p>
        <hr />
        <dl>
          <div><dt>You pay</dt><dd>{answer ? `${answer.amount} ${inSym}` : '·'}</dd></div>
          <div><dt>Session</dt><dd>{answer ? SESSIONS[answer.session] ?? 'UNKNOWN' : '·'}</dd></div>
          <div><dt>Fee</dt><dd>{answer ? `${(answer.fee / 10_000).toFixed(2)}%` : '·'}</dd></div>
          <div><dt>Could pass now</dt><dd>{answer ? `${trim(formatUnits(answer.maxIn, inDec))} ${inSym}` : '·'}</dd></div>
          {reason && <div><dt>Reason</dt><dd>{reason[0]}</dd></div>}
        </dl>
        <hr />
        <div className="up-rc__tot"><span>You get</span><span>{answer?.ok ? `${trim(formatUnits(answer.out, outDec))} ${outSym}` : '—'}</span></div>
        {reason && <p className="itg-why">{reason[1]}</p>}
        {answer && <span className={`up-stamp${answer.ok ? ' itg-stamp--ok' : ''}`}>{answer.ok ? 'CLEAR' : 'REFUSED'}</span>}
      </div>
    </div>
  );
}
