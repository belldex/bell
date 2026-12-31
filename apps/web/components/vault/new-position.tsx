'use client';

import { useEffect, useState } from 'react';
import { encodeAbiParameters, keccak256, parseAbi, parseAbiItem, parseEventLogs, parseUnits, type Address } from 'viem';
import { Button } from '@/components/ui/primitives';
import { makeClients, useWallet } from '@/lib/wallet';
import { MAINNET, readPoolDiscovery } from '@/lib/mainnet-live';

// @ts-expect-error The same tick and liquidity arithmetic the pool creation flow uses.
import { deriveLiquidityForSeed, deriveTickBounds } from '../../../../scripts/deploy/mainnet-pool-config.mjs';

const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3' as Address;
const POOL_MANAGER = '0x8b26fefa276860592d45114cb30b335dddd87b56' as Address;
const NVDA_POSITION = 7n; // a position of the NVDA pool, whose key is read from the chain: that pool is not in the public directory
const erc20 = parseAbi(['function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)']);
const permit2Abi = parseAbi(['function approve(address token,address spender,uint160 amount,uint48 expiration)']);
const posm = parseAbi([
  'function modifyLiquidities(bytes unlockData,uint256 deadline) payable',
  'function getPoolAndPositionInfo(uint256) view returns ((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks),uint256 info)',
]);
const slot0Abi = parseAbi(['function extsload(bytes32) view returns (bytes32)']);
const KEY_TYPE = { type: 'tuple', components: [{ name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' }] } as const;

type Key = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
type Pool = { id: string; name: string; key: Key; tokens: [{ symbol: string; decimals: number }, { symbol: string; decimals: number }] };

/** Opens a new position in an existing public BELL pool with USDG on one side, so that it can go into the vault. */
export function NewPosition({ onMinted }: { onMinted: (tokenId: string) => void }) {
  const wallet = useWallet();
  const ready = Boolean(wallet.provider && wallet.account && wallet.chainId === MAINNET.chainId);
  const [pools, setPools] = useState<Pool[]>([]);
  const [chosenId, setChosenId] = useState('');
  const [amounts, setAmounts] = useState<[string, string]>(['', '']);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [discoveryWarning, setDiscoveryWarning] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!ready) return;
    const { publicClient } = makeClients(wallet.provider!);
    (async () => {
      const discovery = await readPoolDiscovery();
      setDiscoveryWarning(discovery.complete ? '' : `Pool discovery is incomplete. ${discovery.warnings.join(' ')}`);
      const found: Pool[] = discovery.pools
        .filter((p) => p.liquidityMode === 0 && p.legs.some((l) => l.symbol === 'USDG'))
        .map((p) => ({
          id: `${p.stack ?? 'legacy'}:${p.poolId}`,
          name: `${p.legs[0].symbol}/${p.legs[1].symbol}`,
          key: { currency0: p.token0, currency1: p.token1, fee: 0x800000, tickSpacing: p.tickSpacing, hooks: p.hook },
          tokens: [p.legs[0], p.legs[1]],
        }));
      try {
        const [key] = await publicClient.readContract({ address: MAINNET.positionManager, abi: posm, functionName: 'getPoolAndPositionInfo', args: [NVDA_POSITION] });
        const tokens = await Promise.all([key.currency0, key.currency1].map(async (address) => ({
          symbol: await publicClient.readContract({ address, abi: erc20, functionName: 'symbol' }),
          decimals: await publicClient.readContract({ address, abi: erc20, functionName: 'decimals' }),
        })));
        if (!found.some((p) => p.key.hooks.toLowerCase() === key.hooks.toLowerCase())) {
          found.unshift({ id: `reference:${key.hooks}`, name: `${tokens[0].symbol}/${tokens[1].symbol}`, key, tokens: [tokens[0], tokens[1]] });
        }
      } catch { /* the reference position is gone: the listed pools remain */ }
      setPools(found);
      setChosenId((current) => current || found[0]?.id || '');
    })().catch((e) => setMessage(String(e?.shortMessage ?? e?.message ?? e)));
  }, [ready, wallet.provider, revision]);

  const pool = pools.find((item) => item.id === chosenId);

  const mint = async () => {
    if (!pool) { setMessage('Selected pool unavailable. Retry pool discovery.'); return; }
    setBusy(true);
    try {
      const { publicClient, walletClient } = makeClients(wallet.provider!);
      const account = wallet.account!;
      const max = [parseUnits(amounts[0], pool.tokens[0].decimals), parseUnits(amounts[1], pool.tokens[1].decimals)];
      if (!max[0] || !max[1]) throw new Error('Enter both amounts.');
      const currencies = [pool.key.currency0, pool.key.currency1];
      for (const i of [0, 1]) {
        const balance = await publicClient.readContract({ address: currencies[i], abi: erc20, functionName: 'balanceOf', args: [account] });
        if (balance < max[i]) throw new Error(`Not enough ${pool.tokens[i].symbol} in your wallet.`);
      }
      const poolId = keccak256(encodeAbiParameters([KEY_TYPE], [pool.key]));
      const word = await publicClient.readContract({ address: POOL_MANAGER, abi: slot0Abi, functionName: 'extsload', args: [keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, 6n]))] });
      const sqrtPriceX96 = BigInt(word) & ((1n << 160n) - 1n);
      const { tickLower, tickUpper } = deriveTickBounds({ sqrtPriceX96, tickSpacing: pool.key.tickSpacing, halfWidth: 6000 });
      const liquidity: bigint = deriveLiquidityForSeed({ sqrtPriceX96, tickLower, tickUpper, amount0: max[0], amount1: max[1] });
      if (!liquidity) throw new Error('These amounts are too small for any liquidity.');

      const now = (await publicClient.getBlock()).timestamp;
      for (const i of [0, 1]) {
        const allowance = await publicClient.readContract({ address: currencies[i], abi: erc20, functionName: 'allowance', args: [account, PERMIT2] });
        if (allowance < max[i]) {
          setMessage(`Approve ${pool.tokens[i].symbol} in your wallet…`);
          await publicClient.waitForTransactionReceipt({ hash: await walletClient.writeContract({ address: currencies[i], abi: erc20, functionName: 'approve', args: [PERMIT2, max[i]], account, chain: undefined }) });
        }
        setMessage(`Allow the PositionManager to take ${pool.tokens[i].symbol}…`);
        await publicClient.waitForTransactionReceipt({ hash: await walletClient.writeContract({ address: PERMIT2, abi: permit2Abi, functionName: 'approve', args: [currencies[i], MAINNET.positionManager, max[i], Number(now) + 1800], account, chain: undefined }) });
      }

      const unlockData = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], ['0x020d', [
        encodeAbiParameters([KEY_TYPE, { type: 'int24' }, { type: 'int24' }, { type: 'uint256' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'address' }, { type: 'bytes' }],
          [pool.key, tickLower, tickUpper, liquidity, max[0], max[1], account, '0x']),
        encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [pool.key.currency0, pool.key.currency1]),
      ]]);
      setMessage('Confirm the new position in your wallet…');
      const { request } = await publicClient.simulateContract({ account, address: MAINNET.positionManager, abi: posm, functionName: 'modifyLiquidities', args: [unlockData, now + 600n] });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: await walletClient.writeContract({ ...request, chain: undefined }) });
      if (receipt.status !== 'success') throw new Error('The transaction reverted.');
      const minted = parseEventLogs({ abi: [parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 indexed id)')], logs: receipt.logs })
        .find((l) => l.address.toLowerCase() === MAINNET.positionManager.toLowerCase() && l.args.to.toLowerCase() === account.toLowerCase());
      if (!minted) throw new Error('The position was not found in the receipt.');
      onMinted(String(minted.args.id));
      setMessage(`Position ${minted.args.id} is yours. Its number is filled in at step 3.`);
    } catch (e) {
      const err = e as { shortMessage?: string; message?: string };
      setMessage(`Could not open the position: ${err.shortMessage ?? err.message ?? String(e)}`);
    } finally { setBusy(false); }
  };

  return (
    <section className="vlt-step">
      <header><span>0</span><h2>No position yet? Open one</h2></header>
      <p className="vlt-small">Add liquidity to an existing pool with USDG on one side. You need both tokens and a little ETH for gas. The range is about 45% below to 80% above the price now. Skip this if you already have a position.</p>
      {discoveryWarning && <p className="vlt-small" role="alert">{discoveryWarning} <button type="button" className="underline" onClick={() => setRevision((value) => value + 1)}>Retry</button></p>}
      <label>Pool<select value={chosenId} onChange={(e) => setChosenId(e.target.value)} disabled={!pools.length}>{chosenId && !pool && <option value={chosenId}>Selected pool unavailable</option>}{pools.length ? pools.map((p) => <option key={p.id} value={p.id}>{p.name}</option>) : !chosenId && <option value="">{ready ? 'No pools available' : 'Connect your wallet'}</option>}</select></label>
      <div className="vlt-row">
        <label>Up to {pool?.tokens[0].symbol ?? 'token 1'}<input inputMode="decimal" value={amounts[0]} onChange={(e) => setAmounts([e.target.value, amounts[1]])} /></label>
        <label>Up to {pool?.tokens[1].symbol ?? 'token 2'}<input inputMode="decimal" value={amounts[1]} onChange={(e) => setAmounts([amounts[0], e.target.value])} /></label>
      </div>
      <Button disabled={busy || !ready || !pool || !amounts[0] || !amounts[1]} onClick={mint}>Open position</Button>
      {message && <p className="vlt-small" role="status">{message}</p>}
    </section>
  );
}
