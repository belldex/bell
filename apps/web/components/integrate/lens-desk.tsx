'use client';

import { useCallback, useEffect, useState } from 'react';
import { createPublicClient, formatUnits, fallback, http, parseUnits, type Abi } from 'viem';
import directory from './pools.json';
import lens from './lens.json';
import abi from '../../public/integrate/bell-unified-lens.abi.json';

const RPC = 'https://rpc.mainnet.chain.robinhood.com';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const V7_LENS = '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853' as const;
const V7_HOOK = '0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0';
const KNOWN_SYMBOLS: Record<string, string> = {
  '0x5fc5360d0400a0fd4f2af552add042d716f1d168': 'USDG',
  '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec': 'NVDA',
  '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373': 'ANT',
  '0x322f0929c4625ed5bad873c95208d54e1c003b2d': 'TSLA',
  '0xaf3d76f1834a1d425780943c99ea8a608f8a93f9': 'AAPL',
};
const V7_CONFIG_ABI = [
  {
    type: 'function',
    name: 'config',
    inputs: [{ name: 'poolId', type: 'bytes32' }],
    outputs: [{
      name: 'c',
      type: 'tuple',
      components: [
        { name: 'token0', type: 'address' },
        { name: 'token1', type: 'address' },
        { name: 'asset0', type: 'bytes32' },
        { name: 'asset1', type: 'bytes32' },
        { name: 'poolManager', type: 'address' },
        { name: 'positionManager', type: 'address' },
        { name: 'factory', type: 'address' },
        { name: 'assetRegistry', type: 'address' },
        { name: 'calendarRegistry', type: 'address' },
        { name: 'safetyController', type: 'address' },
        { name: 'treasuryAdapter', type: 'address' },
        { name: 'poolClass', type: 'uint8' },
        { name: 'liquidityMode', type: 'uint8' },
        { name: 'referenceMode', type: 'uint8' },
        { name: 'tickSpacing', type: 'int24' },
        { name: 'tradeCap', type: 'uint128[2]' },
        { name: 'windowCap', type: 'uint128[2]' },
        { name: 'closureCap', type: 'uint128[2]' },
        { name: 'policyId', type: 'bytes32' },
        { name: 'referenceAdapter0', type: 'address' },
        { name: 'referenceAdapter1', type: 'address' },
      ],
    }],
    stateMutability: 'view',
  },
] as const;
const SESSIONS = ['UNKNOWN', 'PRE-MARKET', 'REGULAR', 'AFTER HOURS', 'OVERNIGHT', 'CLOSED'];
const REASONS: Record<string, [string, string]> = {
  '0x8b60127a': ['PolicyBlocked', 'The market-hours policy says no right now. After a session change, a checkpoint may be needed on the hook. Use refreshState(poolId) on v7.1 or refreshState() on legacy pools.'],
  '0xecb1f63f': ['TradeCapExceeded', 'Above the per-trade limit. Try the size in “could pass now”.'],
  '0xb37f7006': ['AuctionActive', 'The opening auction is holding the pool.'],
  '0xf56fec15': ['InvalidActualDelta', 'Nothing to give in that direction, or the size is too small to get any output.'],
  '0x357511e3': ['PricePathRejected', 'The price would move further than this session allows.'],
};
const client = createPublicClient({ transport: fallback([http('/rpc', { retryCount: 0 }), http(RPC)]) });

type DeskPool = {
  pair: string;
  poolId: string;
  hook: string;
  token0: string;
  token1: string;
  lensAddress: `0x${string}`;
  tag?: string;
  symbols: readonly [string, string];
  decimals: readonly [number, number];
};

const decOf = (token: string) => (token.toLowerCase() === USDG ? 6 : 18);
const LEGACY_POOLS: DeskPool[] = directory.pools.map((p) => {
  const [a, b] = p.pair.split('/');
  return { ...p, lensAddress: lens.address as `0x${string}`, symbols: [a, b] as const, decimals: [decOf(p.token0), decOf(p.token1)] as const };
});
const DEFAULT = Math.max(0, LEGACY_POOLS.findIndex((p) => p.hook.toLowerCase().startsWith('0x745a')));

type Answer = { ok: boolean; selector: string; out: bigint; fee: number; maxIn: bigint; session: number; pool: number; zeroForOne: boolean; amount: string; block: bigint };

const trim = (v: string) => (v.includes('.') ? v.replace(/(\.\d{8})\d+$/, '$1').replace(/\.?0+$/, '') : v);

export function LensDesk() {
  const [pools, setPools] = useState<DeskPool[]>(LEGACY_POOLS);
  const [pool, setPool] = useState(DEFAULT);
  const [zeroForOne, setZeroForOne] = useState(true);
  const [amount, setAmount] = useState('0.01');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const ids = await client.readContract({ address: V7_LENS, abi: abi as Abi, functionName: 'listPools' }) as `0x${string}`[];
        if (!alive || !ids?.length) return;
        const discovered: DeskPool[] = [];
        for (const poolId of ids) {
          const cfg = await client.readContract({ address: V7_LENS, abi: V7_CONFIG_ABI, functionName: 'config', args: [poolId] });
          const s0 = KNOWN_SYMBOLS[cfg.token0.toLowerCase()] ?? cfg.token0.slice(0, 6);
          const s1 = KNOWN_SYMBOLS[cfg.token1.toLowerCase()] ?? cfg.token1.slice(0, 6);
          discovered.push({
            pair: `${s0}/${s1}`, poolId, hook: V7_HOOK, token0: cfg.token0, token1: cfg.token1,
            lensAddress: V7_LENS, tag: 'v7.1', symbols: [s0, s1] as const, decimals: [decOf(cfg.token0), decOf(cfg.token1)] as const,
          });
        }
        if (alive && discovered.length) setPools([...LEGACY_POOLS, ...discovered]);
      } catch { /* v7.1 discovery is best-effort; legacy pools stay available */ }
    })();
    return () => { alive = false; };
  }, []);

  const ask = useCallback(async (list: DeskPool[], at: number, direction: boolean, size: string) => {
    const p = list[at];
    if (!p) return;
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
      const call = { address: p.lensAddress, abi: abi as Abi, blockNumber: block } as const;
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

  useEffect(() => { void ask(LEGACY_POOLS, DEFAULT, true, '0.01'); }, [ask]);

  const chosen = pools[pool] ?? pools[0];
  const from = chosen.symbols[zeroForOne ? 0 : 1];
  const to = chosen.symbols[zeroForOne ? 1 : 0];
  const shown = answer ? pools[answer.pool] : null;
  const [inDec, outDec] = answer && shown ? [shown.decimals[answer.zeroForOne ? 0 : 1], shown.decimals[answer.zeroForOne ? 1 : 0]] : [6, 18];
  const [inSym, outSym] = answer && shown ? [shown.symbols[answer.zeroForOne ? 0 : 1], shown.symbols[answer.zeroForOne ? 1 : 0]] : ['', ''];
  const reason = answer && !answer.ok ? REASONS[answer.selector] ?? [answer.selector, 'The hook refused this swap.'] : null;

  return (
    <div className="up-flow itg-desk">
      <form className="itg-form" onSubmit={(e) => { e.preventDefault(); void ask(pools, pool, zeroForOne, amount); }}>
        <label>
          <span>Pool</span>
          <select value={pool} onChange={(e) => setPool(Number(e.target.value))}>
            {pools.map((p, i) => <option key={`${p.lensAddress}-${p.poolId}`} value={i}>{p.symbols.join(' / ')}{p.tag ? ` (${p.tag})` : ''} · {p.hook.slice(0, 8)}…</option>)}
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
