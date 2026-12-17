'use client';

import { useEffect, useState } from 'react';
import { parseAbi } from 'viem';
import { makeReadClient, V7_MAINNET, v7LensAbi, type LivePool } from './mainnet-live';
// @ts-expect-error Shared integer math covered by node:test.
import { nextPolicyRead, sharedEstimate } from './swap-quote.mjs';

const lensAbi = parseAbi([
  'function quoteExactIn(bytes32,bool,uint256) view returns (bool,bytes4,uint256,uint24,uint256)',
]);
// The canonical v4 Quoter runs a simulated swap via eth_call. Never send a Quoter transaction.
const quoter = '0x8dc178efb8111bb0973dd9d722ebeff267c98f94';
const quoterAbi = parseAbi([
  'function quoteExactOutputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) view returns (uint256,uint256)',
]);

type Reading = {
  key: string;
  block: bigint;
  policy: LivePool['policy'];
  funded: boolean;
  fee: number;
  maxIn: bigint;
  estimate?: { amountIn: bigint; amountOut: bigint; minOut: bigint; maxIn: bigint };
  reason?: string;
};

const refusals: Record<string, string> = {
  '0x13b6ae8d': 'The rolling volume limit would be exceeded.',
  '0xecb1f63f': 'This amount exceeds the per-trade limit.',
  '0x8b60127a': 'The pool is waiting for a policy update.',
  '0xf56fec15': 'The pool cannot fill this size.',
};

async function readQuote(pool: LivePool, direction: boolean, exact: boolean, size: bigint, slippage: number, key: string): Promise<Reading> {
  const client = makeReadClient();
  const blockNumber = await client.getBlockNumber();
  const lens = { address: V7_MAINNET.lens, blockNumber } as const;
  const read = (functionName: string) => client.readContract({
    ...lens, abi: v7LensAbi, functionName, args: [pool.poolId],
  });
  // Zero input still returns the current fee and the searched input ceiling.
  const [policy, liquidity, [ok, selector, out, fee, maxIn]] = await Promise.all([
    read('getPolicy') as Promise<LivePool['policy']>,
    read('liquidity') as Promise<bigint>,
    client.readContract({ ...lens, abi: lensAbi, functionName: 'quoteExactIn',
      args: [pool.poolId, direction, exact ? size : 0n] }),
  ]);
  const result: Reading = { key, block: blockNumber, funded: liquidity > 0n, policy, fee, maxIn };
  if (!size || !policy.canSwap || !result.funded) return result;
  if (exact && !ok) return { ...result, reason: refusals[selector] ?? `The hook refused this quote (${selector}).` };
  let amountIn = size;
  if (!exact) {
    try {
      [amountIn] = await client.readContract({
        address: quoter, abi: quoterAbi, functionName: 'quoteExactOutputSingle', blockNumber,
        args: [[[pool.token0, pool.token1, 0x800000, pool.tickSpacing, pool.hook], direction, size, '0x']],
      });
    } catch {
      return { ...result, reason: 'Exact output unavailable. Try a smaller size or exact input.' };
    }
  }
  const amountOut = exact ? out : size;
  return { ...result, ...sharedEstimate({ exactInput: exact, amountIn, amountOut, maxIn, slippageBps: slippage }) };
}

export function useSharedQuote(pool: LivePool | null, direction: boolean, exact: boolean, size: bigint, slippage: number, refresh: number) {
  const key = [pool?.poolId, direction, exact, size, slippage, refresh].join(':');
  const [reading, setReading] = useState<Reading>();
  const [failed, setFailed] = useState('');
  useEffect(() => {
    setReading(undefined);
    setFailed('');
    if (!pool || pool.stack !== 'v7.1') return;
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      if (stopped || running || document.hidden) return;
      clearTimeout(timer);
      running = true;
      let delay = 12000;
      try {
        const next = await readQuote(pool, direction, exact, size, slippage, key);
        if (stopped) return;
        const until = Number(next.policy.validUntil) * 1000 - Date.now();
        if (next.policy.validUntil && until <= 0) {
          setReading(undefined);
          setFailed(key);
          delay = 5000;
          return;
        }
        setFailed('');
        setReading(next);
        delay = nextPolicyRead(until, next.policy.canSwap, size > 0n);
      } catch {
        if (!stopped) { setReading(undefined); setFailed(key); }
      } finally {
        running = false;
        if (!stopped && !document.hidden) timer = setTimeout(update, delay);
      }
    };
    const onVisible = () => { if (!document.hidden) void update(); };
    timer = setTimeout(update, 320);
    document.addEventListener('visibilitychange', onVisible);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [pool, direction, exact, size, slippage, key]);
  return { reading: reading?.key === key ? reading : undefined, failed: failed === key };
}
