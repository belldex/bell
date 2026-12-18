'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatUnits, parseAbi, parseAbiItem, parseUnits, type Address } from 'viem';
import { Coins, Minus, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/primitives';
import { TokenPair } from '@/components/ui/TokenLogo';
import { AppLoadingState } from '@/components/app/AppLoadingState';
import { PositionActionModal, type PositionOperation } from '@/components/positions/PositionActionModal';
import { MAINNET, V7_MAINNET, STATE_VIEW, makeReadClient, readLivePools, type LivePool, tokenAbi } from '@/lib/mainnet-live';
import legacyDirectory from '@/components/integrate/pools.json';
import sharedDirectory from '@/components/integrate/depth.json';
import { makeClients, useWallet } from '@/lib/wallet';
// @ts-expect-error Shared protocol codec is browser-safe and encodes the pinned public PositionManager path.
import { buildPublicLpTransaction } from '../../../../../packages/protocol/src/lp-codec.mjs';

// @ts-expect-error Shared browser-safe integer math.
import { positionCoverage, positionPoolId, principalAmounts, protectedMinimums } from '@/lib/position-math.mjs';
// @ts-expect-error Same exact tick and liquidity math as pool creation.
import { deriveLiquidityForSeed, tickToSqrtPriceX96 } from '../../../../../scripts/deploy/mainnet-pool-config.mjs';

const permitAbi = parseAbi([
  'function allowance(address,address,address) view returns (uint160,uint48,uint48)',
  'function approve(address,address,uint160,uint48)',
]);
const positionAbi = parseAbi([
  'function permit2() view returns (address)',
  'function getSlot0(bytes32) view returns (uint160,int24,uint24,uint24)',
  'function seedPositionId() view returns (uint256)',
  'function seedPositionId(bytes32) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function getPoolAndPositionInfo(uint256 tokenId) view returns ((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint256 info)',
  'function getPositionLiquidity(uint256 tokenId) view returns (uint128)',
]);
const explorer = 'https://robinhoodchain.blockscout.com/tx/';
type PositionPool = Pick<LivePool, 'poolId' | 'hook' | 'token0' | 'token1' | 'legs' | 'stack'>;
type Position = { manager: Address; id: bigint; pool: PositionPool; liquidity: bigint; lower: number; upper: number };

// Published IDs remain usable if the worker or the provider's historical log service is offline.
// Always compare them with the manager's actual key and check ownership on chain.
function knownPools(): PositionPool[] {
  const legacy = legacyDirectory.pools.map(p => ({ ...p, stack: 'legacy' as const }));
  const shared = sharedDirectory.pools.filter(p => p.stack === 'v7.1').map(p => ({
    ...p, stack: 'v7.1' as const, token0: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', pair: 'USDG/' + p.pair.split('/')[0],
  }));
  return [...legacy, ...shared].map(p => {
    const [a, b] = p.pair.split('/');
    return {
      stack: p.stack, poolId: p.poolId as `0x${string}`, hook: p.hook as Address, token0: p.token0 as Address, token1: p.token1 as Address,
      legs: [
        { address: p.token0 as Address, symbol: a, decimals: a === 'USDG' ? 6 : 18 },
        { address: p.token1 as Address, symbol: b, decimals: b === 'USDG' ? 6 : 18 },
      ],
    };
  });
}

async function bounded<T>(read: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 10000); })]);
  } catch { return null; }
  finally { clearTimeout(timer); }
}

function tickRange(info: bigint) {
  return [Number(BigInt.asIntN(24, (info >> 8n) & 0xffffffn)), Number(BigInt.asIntN(24, (info >> 32n) & 0xffffffn))] as const;
}

function slotPrice(client: ReturnType<typeof makeClients>['publicClient'] | ReturnType<typeof makeReadClient>, position: Position) {
  return client.readContract({
    address: position.pool.stack === 'v7.1' ? V7_MAINNET.stateView : STATE_VIEW,
    abi: positionAbi, functionName: 'getSlot0', args: [position.pool.poolId],
  });
}

function PositionCard({ position, refresh }: { position: Position; refresh: () => void }) {
  const wallet = useWallet();
  const manager = position.manager;
  const [mode, setMode] = useState<'none' | 'add' | 'remove'>('none');
  const [percent, setPercent] = useState(50);
  const [amount0, setAmount0] = useState('');
  const [amount1, setAmount1] = useState('');
  const [minimum0, setMinimum0] = useState('');
  const [minimum1, setMinimum1] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [hash, setHash] = useState('');
  const [actionOp, setActionOp] = useState<PositionOperation>('increase');
  const [showModal, setShowModal] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const estimate = async () => {
    if (!wallet.provider) return;
    setBusy(true); setHash(''); setStatus('Checking current pool price…');
    try {
      const { publicClient } = makeClients(wallet.provider);
      if (await publicClient.getChainId() !== MAINNET.chainId) throw new Error('Switch to Robinhood Chain.');
      const [price] = await slotPrice(makeReadClient(), position);
      const principal = principalAmounts(position.liquidity * BigInt(percent) / 100n, price,
        tickToSqrtPriceX96(position.lower), tickToSqrtPriceX96(position.upper));
      const [a, b] = protectedMinimums(principal);
      const [left, right] = position.pool.legs;
      setMinimum0(formatUnits(a, left.decimals));
      setMinimum1(formatUnits(b, right.decimals));
      setStatus(`Estimated principal excluding fees: ${formatUnits(principal[0], left.decimals)} ${left.symbol} + ${formatUnits(principal[1], right.decimals)} ${right.symbol}. Minimums include a 0.5% buffer.`);
    } catch (e) { setStatus(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const submit = async (operation: 'increase' | 'remove' | 'collect') => {
    if (!wallet.provider || !wallet.account) throw new Error('Connect your wallet first.');
    setActionOp(operation);
    setShowModal(true);
    setActionError(null);
    setBusy(true); setStatus('Preparing a direct PositionManager transaction…'); setHash('');
    try {
      const { publicClient, walletClient } = makeClients(wallet.provider);
      if (await publicClient.getChainId() !== MAINNET.chainId) throw new Error('Switch your wallet to BELL Mainnet (4663).');
      const account = wallet.account;
      const nft = { address: manager, abi: positionAbi, args: [position.id] } as const;
      const [owner, current, block] = await Promise.all([
        publicClient.readContract({ ...nft, functionName: 'ownerOf' }),
        publicClient.readContract({ ...nft, functionName: 'getPositionLiquidity' }),
        publicClient.getBlock(),
      ]);
      if (owner.toLowerCase() !== account.toLowerCase() || current !== position.liquidity) {
        throw new Error('Position changed. Refresh before submitting.');
      }
      const confirmed = async (hash: `0x${string}`) => {
        if ((await publicClient.waitForTransactionReceipt({ hash })).status !== 'success') throw new Error('Transaction reverted.');
      };
      const { pool } = position;
      const values = operation === 'increase' ? [amount0, amount1] : [minimum0, minimum1];
      const amounts = operation === 'collect' ? [0n, 0n] : values.map((value, i) => {
        const decimals = pool.legs[i].decimals;
        if (!/^\d+(\.\d*)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals) {
          throw new Error(`Enter a valid ${pool.legs[i].symbol} amount with up to ${decimals} decimals.`);
        }
        const parsed = parseUnits(value, decimals);
        if (parsed >= 1n << 128n || (operation === 'increase' && parsed === 0n)) throw new Error('Amounts must fit in uint128 and additions must be positive.');
        return parsed;
      });
      const minimums = amounts;
      let liquidity = operation === 'remove' ? current * BigInt(percent) / 100n : 0n;
      if (operation === 'remove' && minimums.some(value => value === 0n)) {
        const [price] = await slotPrice(publicClient, position);
        const principal: bigint[] = principalAmounts(liquidity, price, tickToSqrtPriceX96(position.lower), tickToSqrtPriceX96(position.upper));
        if (minimums.every(value => value === 0n) || principal.some((value, i) => value > 0n && minimums[i] === 0n)) {
          throw new Error('A positive minimum is required for each token currently in the position. Recalculate minimums.');
        }
      }
      if (operation === 'increase') {
        const [price] = await slotPrice(publicClient, position);
        liquidity = deriveLiquidityForSeed({ sqrtPriceX96: price, tickLower: position.lower,
          tickUpper: position.upper, amount0: amounts[0], amount1: amounts[1] });
      }
      if (operation !== 'collect' && liquidity <= 0n) throw new Error('Amount is below one liquidity unit.');
      const build = (now: bigint) => buildPublicLpTransaction({
        operation, account, positionManager: manager, recipient: account,
        currency0: pool.token0, currency1: pool.token1,
        tokenId: position.id.toString(), now: now.toString(), deadline: (now + 90n).toString(),
        liquidity: liquidity.toString(),
        ...(operation === 'increase' ? { amountMax: amounts.map(String) } : { amountMin: minimums.map(String) }),
      });
      let tx = build(block.timestamp);
      if (operation === 'increase') {
        const permit = await publicClient.readContract({ address: manager, abi: positionAbi, functionName: 'permit2' });
        if (permit.toLowerCase() !== MAINNET.permit2.toLowerCase()) throw new Error('Unexpected Permit2 contract.');
        const checks = await Promise.all(pool.legs.map(async (leg, i) => {
          const token = { address: leg.address, abi: tokenAbi } as const;
          const [balance, allowance, [budget, expiry]] = await Promise.all([
            publicClient.readContract({ ...token, functionName: 'balanceOf', args: [account] }),
            publicClient.readContract({ ...token, functionName: 'allowance', args: [account, permit] }),
            publicClient.readContract({ address: permit, abi: permitAbi, functionName: 'allowance', args: [account, leg.address, manager] }),
          ]);
          if (balance < amounts[i]) throw new Error(`Insufficient ${leg.symbol} balance.`);
          return { leg, token, allowance, budget, expiry, amount: amounts[i] };
        }));
        for (const { leg, token, allowance, budget, expiry, amount } of checks) {
          if (allowance < amount) {
            setStatus(`Approve ${leg.symbol} for Permit2 in your wallet…`);
            const { request, result } = await publicClient.simulateContract({ ...token, functionName: 'approve', args: [permit, amount], account });
            if (!result) throw new Error('Token approval rejected.');
            await confirmed(await walletClient.writeContract({ ...request, chain: walletClient.chain }));
          }
          const now = Number((await publicClient.getBlock()).timestamp);
          if (budget < amount || expiry < now + 120) {
            setStatus(`Allow the PositionManager to spend ${leg.symbol} for 15 minutes…`);
            const { request } = await publicClient.simulateContract({ address: permit, abi: permitAbi, functionName: 'approve', args: [leg.address, manager, amount, now + 900], account });
            await confirmed(await walletClient.writeContract({ ...request, chain: walletClient.chain }));
          }
        }
        tx = build((await publicClient.getBlock()).timestamp);
      }
      setStatus('Checking the exact transaction on-chain…');
      await publicClient.call({ account: wallet.account, to: tx.to as Address, data: tx.data as `0x${string}`, value: tx.value });
      setStatus('Confirm this transaction in your wallet…');
      const sent = await walletClient.sendTransaction({ account: wallet.account, to: tx.to as Address, data: tx.data as `0x${string}`, value: tx.value, chain: walletClient.chain });
      setHash(sent); setStatus('Transaction sent. Waiting for confirmation…');
      await confirmed(sent);
      setStatus(`${operation === 'increase' ? 'Liquidity added' : operation === 'remove' ? 'Liquidity removed in-kind' : 'Fees collected'} successfully.`);
      refresh();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setStatus(msg);
      setActionError(msg);
    }
    finally { setBusy(false); }
  };

  const { pool } = position;
  return <article className="glass border border-line bg-surface/75 p-6">
    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
      <div><p className="font-mono text-xs text-dim">Position NFT #{position.id.toString()}</p>
        <Link href={`/pool/?id=${pool.poolId}`} className="mt-2 inline-flex items-center gap-3 font-display text-2xl text-ink"><TokenPair symbols={[pool.legs[0].symbol, pool.legs[1].symbol]} size={32}/>{pool.legs[0].symbol} / {pool.legs[1].symbol}</Link>
        <p className="mt-2 text-sm text-muted">BELL {pool.stack ?? 'legacy'} · hook {pool.hook.slice(0, 8)}…{pool.hook.slice(-6)}</p></div>
      <dl className="text-left sm:text-right text-sm"><dt className="text-xs uppercase text-dim">Position range</dt><dd className="mt-1 text-ink">{position.lower} to {position.upper} ticks</dd><dt className="mt-3 text-xs uppercase text-dim">Liquidity units</dt><dd className="mt-1 font-mono text-ink">{position.liquidity.toString()}</dd></dl>
    </div>
    <p className="mt-5 text-sm text-muted">Current NFT ownership and liquidity units are read from Mainnet. Add uses your entered maximum amounts. Removal sets a minimum for each token held by the position. An out-of-range position may hold one token. The PositionManager reverts if a received amount falls below its minimum. Collect sends accrued fees directly to your wallet.</p>
    <div className="mt-5 flex flex-wrap gap-2">
      <Button variant="outline" size="sm" className="flex-1 sm:flex-none justify-center" onClick={() => setMode(mode === 'add' ? 'none' : 'add')}><Plus className="h-4 w-4"/> Add liquidity</Button>
      <Button variant="outline" size="sm" className="flex-1 sm:flex-none justify-center" onClick={() => setMode(mode === 'remove' ? 'none' : 'remove')}><Minus className="h-4 w-4"/> Remove liquidity</Button>
      <Button size="sm" className="w-full sm:w-auto justify-center" disabled={busy} onClick={() => void submit('collect')}><Coins className="h-4 w-4"/> Collect fees</Button>
    </div>
    {mode === 'add' && <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
      <label className="text-xs text-dim">Max {pool.legs[0].symbol}<input value={amount0} onChange={e => setAmount0(e.target.value)} inputMode="decimal" placeholder="0" className="mt-1 block w-full border border-line bg-bg-1 p-3 text-sm text-ink"/></label>
      <label className="text-xs text-dim">Max {pool.legs[1].symbol}<input value={amount1} onChange={e => setAmount1(e.target.value)} inputMode="decimal" placeholder="0" className="mt-1 block w-full border border-line bg-bg-1 p-3 text-sm text-ink"/></label>
      <Button className="w-full sm:w-auto sm:self-end min-h-11 sm:min-h-0 justify-center" disabled={busy} onClick={() => void submit('increase')}>Add</Button>
    </div>}
    {mode === 'remove' && <div className="mt-4 space-y-3"><div className="flex flex-wrap items-center gap-3"><label className="text-sm text-muted">Remove <select value={percent} disabled={busy} onChange={e => { setPercent(Number(e.target.value)); setMinimum0(''); setMinimum1(''); setStatus(''); }} className="mx-2 border border-line bg-bg-1 p-2 text-ink"><option value={25}>25%</option><option value={50}>50%</option><option value={100}>100%</option></select> of liquidity</label>
      <Button size="sm" variant="outline" disabled={busy || !position.liquidity} onClick={() => void estimate()}>Calculate minimums · 0.5%</Button></div><div className="grid gap-3 sm:grid-cols-2"><label className="text-xs text-dim">Minimum {pool.legs[0].symbol} received<input value={minimum0} onChange={e => setMinimum0(e.target.value)} inputMode="decimal" className="mt-1 block w-full border border-line bg-bg-1 p-3 text-sm text-ink"/></label><label className="text-xs text-dim">Minimum {pool.legs[1].symbol} received<input value={minimum1} onChange={e => setMinimum1(e.target.value)} inputMode="decimal" className="mt-1 block w-full border border-line bg-bg-1 p-3 text-sm text-ink"/></label></div><Button className="w-full sm:w-auto min-h-11 sm:min-h-0 justify-center" disabled={busy || !position.liquidity || !minimum0 || !minimum1} onClick={() => void submit('remove')}>Remove in-kind</Button></div>}
    {status && <p className="mt-4 break-words text-sm text-muted" role="status">{status} {hash && <a className="text-ion underline" href={`${explorer}${hash}`} target="_blank" rel="noreferrer">View transaction</a>}</p>}

    {/* Animated Position Action Modal */}
    <PositionActionModal
      isOpen={showModal}
      onClose={() => setShowModal(false)}
      operation={actionOp}
      busy={busy}
      status={status}
      error={actionError}
      hash={hash || null}
      tokenId={position.id.toString()}
      symbols={[pool.legs[0].symbol, pool.legs[1].symbol]}
      onRetry={() => void submit(actionOp)}
    />
  </article>;
}

export default function PositionsPage() {
  const wallet = useWallet();
  const [positions, setPositions] = useState<Position[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const [lookup, setLookup] = useState('');
  const refresh = useCallback(async (manualId?: string) => {
    const request = ++generation.current;
    const { account, provider } = wallet;
    setError('');
    if (!account || !provider || wallet.chainId !== MAINNET.chainId) { setLoading(false); return; }
    setLoading(true);
    try {
      const { publicClient: walletClient } = makeClients(provider);
      const publicClient = makeReadClient();
      if (await walletClient.getChainId() !== MAINNET.chainId) throw new Error('Wrong wallet network.');
      const directory = async () => {
        const response = await fetch(`${MAINNET.quoteUrl.replace(/\/quote$/, '/positions')}?owner=${account}`, {
          cache: 'no-store', signal: AbortSignal.timeout(10000),
        });
        const body = await response.json();
        if (!response.ok || body.chainId !== MAINNET.chainId || body.owner?.toLowerCase() !== account.toLowerCase() || !Array.isArray(body.tokenIds)) {
          throw new Error('Position directory unavailable.');
        }
        return body.tokenIds.map((id: string) => BigInt(id)) as bigint[];
      };
      const managers = [MAINNET.positionManager, V7_MAINNET.positionManager];
      const [live, legacy, incoming, counts] = await Promise.all([
        bounded(readLivePools()), bounded(directory()),
        bounded(walletClient.getLogs({
          address: V7_MAINNET.positionManager, fromBlock: 140142143n, toBlock: 'latest',
          event: parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)'),
          args: { to: account }, strict: true,
        })),
        Promise.all(managers.map(address => bounded(publicClient.readContract({
          address, abi: positionAbi, functionName: 'balanceOf', args: [account],
        })))),
      ]);
      if (request !== generation.current) return;
      const warnings: string[] = [];
      const pools: PositionPool[] = [...(live ?? [])];
      for (const p of knownPools()) {
        if (!pools.some(item => item.poolId.toLowerCase() === p.poolId.toLowerCase())) pools.push(p);
      }
      const candidates = new Map<string, { manager: Address; id: bigint }>();
      const include = (manager: Address, id: bigint) => {
        if (id > 0n) candidates.set(`${manager}:${id}`, { manager, id });
      };
      for (const id of legacy ?? []) include(MAINNET.positionManager, id);
      for (const log of incoming ?? []) include(V7_MAINNET.positionManager, log.args.tokenId);
      if (manualId) {
        if (!/^[1-9]\d{0,76}$/.test(manualId)) throw new Error('Enter a positive NFT number.');
        include(V7_MAINNET.positionManager, BigInt(manualId));
        include(MAINNET.positionManager, BigInt(manualId));
      }
      const unresolved = new Set<Address>();
      // Bound concurrent seed requests and skip managers with no holdings.
      for (let start = 0; start < pools.length; start += 3) {
        if (request !== generation.current) return;
        const batch = pools.slice(start, start + 3);
        const seeds = await Promise.allSettled(batch.map(async pool => {
          if (pool.stack === 'v7.1' && counts[1] !== 0n) {
            include(V7_MAINNET.positionManager, await publicClient.readContract({
              address: V7_MAINNET.hook, abi: positionAbi, functionName: 'seedPositionId', args: [pool.poolId],
            }));
          } else if (pool.stack !== 'v7.1' && !legacy && counts[0] !== 0n) {
            include(MAINNET.positionManager, await publicClient.readContract({
              address: pool.hook, abi: positionAbi, functionName: 'seedPositionId', args: [],
            }));
          }
        }));
        seeds.forEach((s, index) => {
          if (s.status === 'rejected') unresolved.add(batch[index].stack === 'v7.1' ? managers[1] : managers[0]);
        });
      }
      const rows: Position[] = [];
      const list = Array.from(candidates.values());
      const owned = new Set<string>();
      for (let i = 0; i < list.length; i += 5) {
        if (generation.current !== request) return;
        await Promise.all(list.slice(i, i + 5).map(async ({ id, manager }) => {
          const nft = { address: manager, abi: positionAbi, args: [id] } as const;
          try {
            const owner = await publicClient.readContract({ ...nft, functionName: 'ownerOf' });
            if (owner.toLowerCase() !== account.toLowerCase()) return;
            owned.add(`${manager}:${id}`);
            const [key, info] = await publicClient.readContract({ ...nft, functionName: 'getPoolAndPositionInfo' });
            const poolId = positionPoolId(key);
            const pool = pools.find(p => (p.stack === 'v7.1') === (manager === V7_MAINNET.positionManager)
              && p.poolId.toLowerCase() === poolId && p.hook.toLowerCase() === key.hooks.toLowerCase()
              && p.token0.toLowerCase() === key.currency0.toLowerCase() && p.token1.toLowerCase() === key.currency1.toLowerCase()
              && p.legs[0].address.toLowerCase() === key.currency0.toLowerCase() && p.legs[1].address.toLowerCase() === key.currency1.toLowerCase());
            if (!pool) return;
            const liquidity = await publicClient.readContract({ ...nft, functionName: 'getPositionLiquidity' });
            const [lower, upper] = tickRange(info);
            rows.push({ id, manager, pool, liquidity, lower, upper });
          } catch { if (String(id) !== manualId) unresolved.add(manager); }
        }));
      }
      if (request !== generation.current) return;
      // Transfer logs include old and burned NFTs. Manager balances give an independent
      // completeness check when log scans or historical seed reads are unavailable.
      managers.forEach((manager, index) => {
        const count = counts[index];
        const found = rows.filter(row => row.manager === manager).length;
        const verified = [...owned].filter(id => id.startsWith(manager + ':')).length;
        const label = index ? 'Canonical' : 'Legacy';
        const history = index ? incoming : legacy;
        const coverage = positionCoverage({
          count, found, verified, history, failed: unresolved.has(manager),
          directory: live?.some(p => index ? p.stack === 'v7.1' : p.stack !== 'v7.1'),
        });
        if (coverage === 'incomplete') {
          warnings.push(`${label} NFT scan incomplete. Refresh or look up a missing NFT by number.`);
        } else if (coverage === 'published') {
          warnings.push(`${label} pool directory unavailable. Only published BELL pools could be matched.`);
        }
      });
      if (manualId && !rows.some(row => String(row.id) === manualId)) warnings.push('Could not verify that NFT for this wallet.');
      setPositions(rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      setError(warnings.join(' '));
    } catch (e) { if (request === generation.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { if (request === generation.current) setLoading(false); }
  }, [wallet.account, wallet.chainId, wallet.provider]);
  useEffect(() => { setPositions([]); setLookup(''); void refresh(); return () => { generation.current++; }; }, [refresh]);

  return <div className="app-content-frame space-y-7">
    <header>
      <p className="font-mono text-xs uppercase tracking-[0.14em] text-ion">Your liquidity · BELL Mainnet</p>
      <h1 className="mt-3 font-display text-4xl font-bold tracking-tight text-ink">Liquidity positions at a glance.</h1>
      <p className="mt-3 max-w-3xl text-base text-muted">Connect the wallet that owns your position NFT. BELL positions are user-owned PositionManager NFTs; add, in-kind remove and fee collection are sent directly from your wallet.</p>
    </header>
    {!wallet.account ? <p className="border border-line bg-surface p-5 text-sm text-muted">Connect your wallet to read your positions.</p>
      : wallet.chainId !== MAINNET.chainId ? <p className="border border-warn/30 bg-warn/5 p-5 text-sm text-warn">Switch your wallet to BELL Mainnet (4663) to read positions.</p>
      : <div className="flex items-center justify-between border border-line bg-surface p-4 text-sm text-muted" role="status" aria-live="polite"><span>{loading ? 'Reading wallet positions from Mainnet' : `${positions.length} BELL position${positions.length === 1 ? '' : 's'} found`}</span><Button variant="outline" size="sm" disabled={loading} onClick={() => void refresh(lookup.trim())}><RefreshCw className={`h-4 w-4${loading ? ' animate-spin' : ''}`}/> Refresh</Button></div>}
    {wallet.account && wallet.chainId === MAINNET.chainId && <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); void refresh(lookup.trim()); }}>
      <label className="text-xs text-muted">Missing a position? Check both managers by NFT number
        <input className="mt-1 block w-full border border-line bg-bg-1 p-3 text-ink" inputMode="numeric" placeholder="NFT number" value={lookup} onChange={e => setLookup(e.target.value)} />
      </label>
      <Button variant="outline" disabled={loading || !lookup.trim()} type="submit">Look up NFT</Button>
    </form>}
    {loading && positions.length === 0 && wallet.account && wallet.chainId === MAINNET.chainId && <AppLoadingState label="Checking wallet NFTs against live BELL pools" variant="cards" />}
    {loading && positions.length > 0 && <AppLoadingState label="Refreshing wallet positions" variant="inline" />}
    {error && <p role="alert" className="border border-warn/30 bg-warn/5 p-4 text-sm text-warn">{error}</p>}
    {positions.length ? <div className="grid gap-4 md:grid-cols-2">{positions.map(position => <PositionCard key={position.manager + ":" + position.id} position={position} refresh={() => void refresh(lookup.trim())}/>)}</div>
      : !loading && wallet.account && wallet.chainId === MAINNET.chainId && !error && <section className="border border-line bg-surface p-8"><h2 className="font-display text-2xl text-ink">No BELL positions in this wallet</h2><p className="mt-2 text-sm text-muted">Only NFTs verified against the live BELL pool directory appear here. Create a pool to mint its first position NFT.</p><Link className="mt-5 inline-block text-ion underline" href="/create">Create a pool</Link></section>}
    <p className="text-xs text-dim">Position NFTs are also transferable. Adding liquidity may require token and Permit2 approvals. Removal requires a positive minimum for each token held by the position. Fees are excluded from the estimate. The app filters out unrelated Uniswap v4 PositionManager NFTs.</p>
  </div>;
}
