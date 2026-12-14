'use client';

import { Briefcase, Droplets, Landmark, Ticket, TrendingDown, TrendingUp } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createWalletClient, custom, keccak256, parseUnits, toHex, type EIP1193Provider } from 'viem';
import { useWallet } from '@/lib/wallet';
import {
  ADAPTER, CH, USDG, VAULT, adapterAbi, chAbi, chain, client, deployment,
  hourUtc, nextFill, price, switchNetwork, usd, usdgAbi, vaultAbi, FAST, MAINNET, NETWORK, SLOT, TOKEN,
} from './chain';
import { WalletButton } from '@/components/wallet/WalletButton';
import { NAMES, type Print } from './board';

const ONE = 10n ** 18n;
const KINDS = ['Open', 'Close', 'Remove margin', 'Deposit', 'Withdraw'];
const REASONS: Record<string, string> = {
  CapReached: 'The vault or this market is full. Try a smaller size.',
  PriceUnavailable: 'The index is stale, so no new position can open.',
  OrderPending: 'You already have an order waiting on this market.',
  WrongSide: 'Close your position before opening the other side.',
  BadAmount: 'Amount is below the minimum or above 2x leverage.',
  MarketClosed: 'New positions are closed on this market.',
  NotCancellable: 'The print for this order has started.',
};

type Market = {
  id: number;
  name: string;
  price: bigint;
  slot: number;
  status: 'LIVE' | 'STALE' | 'BREAKER' | 'SETTLED';
  long: bigint;
  short: bigint;
  feeBps: number;
  maintenanceBps: number;
};
type Position = { isLong: boolean; units: bigint; notional: bigint; margin: bigint; owed: bigint };
type Account = {
  eth: bigint; usdg: bigint; allowance: bigint; shares: bigint; shareAllowance: bigint;
  positions: (Position | null)[];
  orders: { id: bigint; kind: number; slot: number; marketId: number; isLong: boolean }[];
};
type Vault = { nav: bigint; assets: bigint; insurance: bigint; reserved: bigint; capacity: bigint; supply: bigint; execFee: bigint };

const amountOf = (text: string) => {
  try {
    return /^\d*\.?\d*$/.test(text) && text !== '' && text !== '.' ? parseUnits(text, 6) : 0n;
  } catch {
    return 0n;
  }
};

/** Price at which the position can be liquidated, ignoring costs still to accrue. */
function liquidationPrice(isLong: boolean, units: bigint, notional: bigint, margin: bigint, mmBps: number) {
  if (units === 0n) return 0n;
  const bps = BigInt(mmBps);
  const top = isLong ? notional - margin : notional + margin;
  if (top <= 0n) return 0n;
  return (top * ONE * 10_000n) / (units * (isLong ? 10_000n - bps : 10_000n + bps));
}

const pnlOf = (p: Position, at: bigint) => {
  const value = (p.units * at) / ONE;
  return p.isLong ? value - p.notional : p.notional - value;
};

export function PerpsDesk({ prints, selected, onSelect }: { prints: Print[][]; selected: number; onSelect: (i: number) => void }) {
  const wallet = useWallet();
  const account = wallet.account;
  const [markets, setMarkets] = useState<Market[]>([]);
  const [vault, setVault] = useState<Vault | null>(null);
  const [me, setMe] = useState<Account | null>(null);
  const [isLong, setIsLong] = useState(true);
  const [margin, setMargin] = useState(MAINNET ? '2' : '50');
  const [leverage, setLeverage] = useState(2);
  const [liquidity, setLiquidity] = useState(MAINNET ? '10' : '100');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(0);

  const load = useCallback(async () => {
    const list = await Promise.all(
      deployment.markets.map(async (name, id): Promise<Market> => {
        const indexId = keccak256(toHex(name));
        const [[ok, value, slot], [config, state]] = await Promise.all([
          client.readContract({ address: ADAPTER, abi: adapterAbi, functionName: 'latest', args: [indexId] }),
          client.readContract({ address: CH, abi: chAbi, functionName: 'market', args: [id] }),
        ]);
        const stale = !ok || Date.now() / 1000 > Number(slot) + SLOT + 3 * 3600;
        const jumped = ok && !stale && (await client.readContract({ address: ADAPTER, abi: adapterAbi, functionName: 'jumped', args: [indexId, slot, 2_000n, 3n] }));
        return {
          id, name, price: value, slot: Number(slot),
          status: state.settled ? 'SETTLED' : stale ? 'STALE' : jumped ? 'BREAKER' : 'LIVE',
          long: state.longNotional, short: state.shortNotional,
          feeBps: config.feeBps, maintenanceBps: config.maintenanceBps,
        };
      }),
    );
    setMarkets(list);
    const read = (functionName: 'assets' | 'insurance' | 'reserved' | 'capacity' | 'totalSupply') =>
      client.readContract({ address: VAULT, abi: vaultAbi, functionName });
    const [nav, assets, insurance, reserved, capacity, supply, execFee] = await Promise.all([
      client.readContract({ address: CH, abi: chAbi, functionName: 'nav' }),
      read('assets'), read('insurance'), read('reserved'), read('capacity'), read('totalSupply'),
      client.readContract({ address: CH, abi: chAbi, functionName: 'execFee' }),
    ]);
    setVault({ nav, assets, insurance, reserved, capacity, supply, execFee });

    if (!account) {
      setMe(null);
      return;
    }
    const [eth, usdg, allowance, shares, shareAllowance, next] = await Promise.all([
      client.getBalance({ address: account }),
      client.readContract({ address: USDG, abi: usdgAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: USDG, abi: usdgAbi, functionName: 'allowance', args: [account, CH] }),
      client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'balanceOf', args: [account] }),
      client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'allowance', args: [account, CH] }),
      client.readContract({ address: CH, abi: chAbi, functionName: 'nextOrderId' }),
    ]);
    const positions = await Promise.all(
      deployment.markets.map(async (_, id) => {
        const p = await client.readContract({ address: CH, abi: chAbi, functionName: 'position', args: [account, id] });
        return p.units === 0n ? null : { isLong: p.isLong, units: p.units, notional: p.notional, margin: p.margin, owed: p.fundingOwed + p.borrowOwed };
      }),
    );
    // Pending orders are recent by nature; executed and cancelled ones are deleted on chain.
    const ids: bigint[] = [];
    for (let id = next > 60n ? next - 60n : 1n; id < next; id += 1n) ids.push(id);
    const found = await Promise.all(ids.map(async (id) => ({ id, o: await client.readContract({ address: CH, abi: chAbi, functionName: 'order', args: [id] }) })));
    const orders = found
      .filter(({ o }) => o.owner.toLowerCase() === account.toLowerCase())
      .map(({ id, o }) => ({ id, kind: o.kind, slot: Number(o.slot), marketId: o.marketId, isLong: o.isLong }));
    setMe({ eth, usdg, allowance, shares, shareAllowance, positions, orders });
  }, [account]);

  useEffect(() => {
    const tick = () => {
      setNow(Math.floor(Date.now() / 1000));
      load().catch(() => setMessage('Could not read the chain. Retrying.'));
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const market = markets[selected];
  const marginUnits = amountOf(margin);
  const notional = (marginUnits * BigInt(Math.round(leverage * 100))) / 100n;
  const units = market && market.price > 0n ? (notional * ONE) / market.price : 0n;
  const fee = market ? (notional * BigInt(market.feeBps)) / 10_000n : 0n;
  const position = me?.positions[selected] ?? null;
  const pending = me?.orders ?? [];

  async function send(label: string, request: { address: `0x${string}`; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }) {
    if (!account || !wallet.provider) return;
    setBusy(label);
    setMessage('');
    try {
      const provider = wallet.provider as EIP1193Provider;
      await switchNetwork(provider);
      const { request: prepared } = await client.simulateContract({ account, ...request } as Parameters<typeof client.simulateContract>[0]);
      const signer = createWalletClient({ account, chain, transport: custom(provider) });
      const hash = await signer.writeContract(prepared as Parameters<typeof signer.writeContract>[0]);
      await client.waitForTransactionReceipt({ hash });
      setMessage(`${label}: done.`);
      await load();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const reason = Object.keys(REASONS).find((name) => text.includes(name));
      setMessage(reason ? REASONS[reason] : `${label} did not go through.`);
    } finally {
      setBusy('');
    }
  }

  const approveIfNeeded = async (needed: bigint) => {
    if (me && me.allowance >= needed) return false;
    // Real money is approved one amount at a time; the faucet token once.
    await send(`Approve ${TOKEN}`, { address: USDG, abi: usdgAbi, functionName: 'approve', args: [CH, MAINNET ? needed : 2n ** 256n - 1n] });
    return true;
  };

  async function open() {
    if (!vault) return;
    if (await approveIfNeeded(marginUnits + fee + vault.execFee)) return;
    await send('Order placed', { address: CH, abi: chAbi, functionName: 'requestOpen', args: [selected, isLong, marginUnits, notional, 0n] });
  }

  async function deposit() {
    const value = amountOf(liquidity);
    if (!vault || value === 0n) return;
    if (await approveIfNeeded(value + vault.execFee)) return;
    await send('Deposit requested', { address: CH, abi: chAbi, functionName: 'requestDeposit', args: [value] });
  }

  async function withdrawAll() {
    if (!me || me.shares === 0n || !vault) return;
    if (await approveIfNeeded(vault.execFee)) return;
    if (me.shareAllowance < me.shares) {
      await send('Approve vault shares', { address: VAULT, abi: vaultAbi, functionName: 'approve', args: [CH, 2n ** 256n - 1n] });
      return;
    }
    await send('Withdrawal requested', { address: CH, abi: chAbi, functionName: 'requestWithdraw', args: [me.shares] });
  }

  const chart = useMemo(() => {
    const series = prints[selected];
    if (series.length < 2) return null;
    const values = series.map((p) => p.value);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const span = high - low || high * 0.02 || 1;
    const from = series[0].hour;
    const width = series.at(-1)!.hour - from || 1;
    const x = (hour: number) => ((hour - from) / width) * 1000;
    const y = (value: number) => 186 - ((value - low) / span) * 160;
    // A missing hour breaks the line: nothing is carried forward.
    const path = series
      .map((p, i) => (i && p.hour - series[i - 1].hour === 3600 ? `H${x(p.hour)}V${y(p.value)}` : `M${x(p.hour)} ${y(p.value)}`))
      .join('');
    return { low, high, path, hours: series.length };
  }, [prints, selected]);

  const used = vault && vault.capacity > 0n ? Number((vault.reserved * 1000n) / vault.capacity) / 10 : 0;

  return (
    <div className="gx-desk">
      {chart && (
        <figure className="gx-scope">
          <figcaption>
            <span>GRI-{NAMES[selected].replace('RTX ', '')} · {chart.hours} published hours</span>
            <span>low {price(chart.low)} · high {price(chart.high)}</span>
          </figcaption>
          <svg viewBox="0 0 1000 200" preserveAspectRatio="none" role="img" aria-label={`${NAMES[selected]} hourly index history`}>
            <path d={chart.path} fill="none" stroke="var(--gx-gold)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
          <p>Advertised rental rates from Siliqua mainnet, not trades. Gaps are hours nothing was published.</p>
        </figure>
      )}

      <div className="gx-grid">
        <div className="gx-card">
          <h3><Ticket size={22} aria-hidden="true" />Ticket</h3>
          <div className="gx-pick" role="group" aria-label="Market">
            {NAMES.map((name, i) => (
              <button key={name} type="button" aria-pressed={selected === i} onClick={() => onSelect(i)}>{name}</button>
            ))}
          </div>
          {market && <p className="gx-status" data-status={market.status}>{market.status}{market.slot ? ` · ${hourUtc(market.slot)} print on chain` : ''}</p>}
          <div className="gx-side">
            <button type="button" aria-pressed={isLong} onClick={() => setIsLong(true)}><TrendingUp size={16} aria-hidden="true" />Long</button>
            <button type="button" aria-pressed={!isLong} onClick={() => setIsLong(false)}><TrendingDown size={16} aria-hidden="true" />Short</button>
          </div>
          <label className="gx-field"><span>Margin ({TOKEN})</span><input inputMode="decimal" value={margin} onChange={(e) => setMargin(e.target.value)} /></label>
          <label className="gx-field"><span>Leverage {leverage.toFixed(1)}x</span><input type="range" min="1" max="2" step="0.1" value={leverage} onChange={(e) => setLeverage(Number(e.target.value))} /></label>
          <dl className="gx-facts">
            <div><dt>Position size</dt><dd>{usd(notional)} {TOKEN}</dd></div>
            <div><dt>Index now</dt><dd>{market ? price(market.price) : '—'}</dd></div>
            <div><dt>Liquidation near</dt><dd>{units ? price(liquidationPrice(isLong, units, notional, marginUnits, market!.maintenanceBps)) : '—'}</dd></div>
            <div><dt>Fee + execution</dt><dd>{usd(fee + (vault?.execFee ?? 0n))} {TOKEN}</dd></div>
            <div><dt>Fills at</dt><dd>{now ? `${hourUtc(nextFill(now))} print` : '—'}</dd></div>
          </dl>
          {!account ? (
            <WalletButton network={NETWORK} />
          ) : (
            <>
              <button type="button" className="gx-btn gx-btn--solid" disabled={!!busy || marginUnits === 0n} onClick={open}>
                {busy || (me && me.allowance < marginUnits + fee ? `Approve ${TOKEN} first` : `Request ${isLong ? 'long' : 'short'}`)}
              </button>
              {!MAINNET && <button type="button" className="gx-btn" disabled={!!busy} onClick={() => send('Faucet', { address: USDG, abi: usdgAbi, functionName: 'faucet' })}><Droplets size={16} aria-hidden="true" />Get 1,000 test tUSDG</button>}
            </>
          )}
          <p className="gx-note">{FAST
            ? `You get the value Siliqua’s operators sign from ${now ? hourUtc(nextFill(now)) : 'the next slot'}, ten minutes later. Expect 10 to 25 minutes. You can cancel until then.`
            : `The price you get is the ${now ? hourUtc(nextFill(now)) : 'next'} print, published after that hour ends. Expect 1 to 2 hours. You can cancel until the hour starts.`}</p>
          {message && <p className="gx-message" role="status">{message}</p>}
        </div>

        <div className="gx-card">
          <h3><Briefcase size={22} aria-hidden="true" />Your position</h3>
          {!account && <p className="gx-empty">Connect a wallet on {NETWORK.name}.</p>}
          {account && me && (
            <p className="gx-balance">{usd(me.usdg)} {TOKEN} · {(Number(me.eth) / 1e18).toFixed(5)} {MAINNET ? 'ETH' : 'test ETH'}</p>
          )}
          {position && market && (
            <>
              <dl className="gx-facts">
                <div><dt>Side</dt><dd>{position.isLong ? 'Long' : 'Short'} {usd(position.notional)}</dd></div>
                <div><dt>Entry</dt><dd>{price((position.notional * ONE) / position.units)}</dd></div>
                <div><dt>PnL at index</dt><dd>{usd(pnlOf(position, market.price))}</dd></div>
                <div><dt>Margin</dt><dd>{usd(position.margin)}</dd></div>
                <div><dt>Liquidation near</dt><dd>{position.isLong && position.margin >= position.notional ? 'none' : price(liquidationPrice(position.isLong, position.units, position.notional, position.margin - position.owed, market.maintenanceBps))}</dd></div>
              </dl>
              <div className="gx-row">
                <button type="button" className="gx-btn" disabled={!!busy} onClick={() => send('Close requested', { address: CH, abi: chAbi, functionName: 'requestClose', args: [selected, ONE / 2n] })}>Close half</button>
                <button type="button" className="gx-btn" disabled={!!busy} onClick={() => send('Close requested', { address: CH, abi: chAbi, functionName: 'requestClose', args: [selected, ONE] })}>Close all</button>
                <button type="button" className="gx-btn" disabled={!!busy || marginUnits === 0n} onClick={async () => { if (!(await approveIfNeeded(marginUnits))) await send('Margin added', { address: CH, abi: chAbi, functionName: 'addMargin', args: [selected, marginUnits] }); }}>Add {margin || 0} margin</button>
                {/* Executes at a print, and is refused if it would push leverage above 2x. */}
                <button type="button" className="gx-btn" disabled={!!busy || marginUnits === 0n || marginUnits >= position.margin} onClick={() => send('Margin removal requested', { address: CH, abi: chAbi, functionName: 'requestRemoveMargin', args: [selected, marginUnits] })}>Remove {margin || 0} margin</button>
              </div>
            </>
          )}
          {account && !position && <p className="gx-empty">No position on {deployment.markets[selected]}.</p>}
          {pending.length > 0 && (
            <ul className="gx-orders">
              {pending.map((o) => (
                <li key={String(o.id)}>
                  <span>
                    #{String(o.id)} {o.kind === 0 ? `${o.isLong ? 'Long' : 'Short'} ${NAMES[o.marketId]}` : o.kind <= 2 ? `${KINDS[o.kind]} ${NAMES[o.marketId]}` : `${KINDS[o.kind]} (vault)`} · {hourUtc(o.slot)} print
                  </span>
                  {/* A withdrawal cannot be taken back. */}
                  {now < o.slot && o.kind !== 4
                    ? <button type="button" onClick={() => send('Order cancelled', { address: CH, abi: chAbi, functionName: 'cancelOrder', args: [o.id] })}>Cancel</button>
                    : <em>waiting for the print</em>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="gx-card">
          <h3><Landmark size={22} aria-hidden="true" />Vault</h3>
          <dl className="gx-facts">
            <div><dt>Value</dt><dd>{vault ? usd(vault.nav) : '—'} {TOKEN}</dd></div>
            <div><dt>Insurance</dt><dd>{vault ? usd(vault.insurance) : '—'}</dd></div>
            <div><dt>Reserved for positions</dt><dd>{vault ? usd(vault.reserved) : '—'}</dd></div>
            <div><dt>Capacity used</dt><dd>{used}%</dd></div>
            <div><dt>Long / short open</dt><dd>{market ? `${usd(market.long, 0)} / ${usd(market.short, 0)}` : '—'}</dd></div>
            {me && vault && vault.supply > 0n && <div><dt>Your share</dt><dd>{usd((me.shares * vault.nav) / vault.supply)}</dd></div>}
          </dl>
          <div className="gx-meter" aria-hidden="true"><i style={{ width: `${Math.min(used, 100)}%` }} /></div>
          {account && (
            <>
              <label className="gx-field"><span>Provide liquidity ({TOKEN})</span><input inputMode="decimal" value={liquidity} onChange={(e) => setLiquidity(e.target.value)} /></label>
              <div className="gx-row">
                <button type="button" className="gx-btn" disabled={!!busy} onClick={deposit}>Deposit</button>
                <button type="button" className="gx-btn" disabled={!!busy || !me || me.shares === 0n} onClick={withdrawAll}>Withdraw all</button>
              </div>
            </>
          )}
          <p className="gx-note">The vault is the other side of every trade: it gains when traders lose and pays when they win. Withdrawals take 24 hours and cannot be cancelled.</p>
        </div>
      </div>
    </div>
  );
}
