'use client';

import { ArrowUpRight, Briefcase, CircleCheck, Droplets, Landmark, LoaderCircle, Ticket, TrendingDown, TrendingUp, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createWalletClient, custom, keccak256, parseUnits, toHex, type EIP1193Provider } from 'viem';
import { useWallet } from '@/lib/wallet';
import {
  ADAPTER, CH, EXPLORER, USDG, VAULT, adapterAbi, chAbi, chain, client, deployment,
  hourUtc, nextFill, price, switchNetwork, usd, usdgAbi, vaultAbi, FAST, MAINNET, NETWORK, SLOT, TOKEN,
} from './chain';
import { WalletButton } from '@/components/wallet/WalletButton';
import { NAMES, countdown, type Print } from './board';

const ONE = 10n ** 18n;
/** What the last action is doing, shown in a corner until the next one or until dismissed. */
type Notice = { tone: 'wait' | 'done' | 'error'; title: string; detail: string; hash?: `0x${string}` };
/** The visitor's own clock, since that is what they will wait against. */
const localTime = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** When an order placed now should be filled: its slot ends, then the keeper delivers the price. */
const filledBy = () => localTime(nextFill(Math.floor(Date.now() / 1000)) + SLOT + 120);
const KINDS = ['Open', 'Close', 'Remove margin', 'Deposit', 'Withdraw'];
const REASONS: Record<string, string> = {
  CapReached: 'The vault or this market is full. Try a smaller size.',
  PriceUnavailable: 'The index is stale, so no new position can open.',
  OrderPending: 'You already have an order waiting on this market.',
  WrongSide: 'Close your position before opening the other side.',
  BadAmount: 'Amount is below the minimum or above 2x leverage.',
  MarketClosed: 'New positions are closed on this market.',
  NotCancellable: 'The print for this order has started.',
  'User rejected': 'You declined it in the wallet.',
  '0x356680b7': 'Not enough USDG in your wallet.',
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
  const [margin, setMargin] = useState(MAINNET ? '1' : '50');
  const [leverage, setLeverage] = useState(2);
  const [liquidity, setLiquidity] = useState(MAINNET ? '6' : '100');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [clock, setClock] = useState(0);
  const seen = useRef<{ account: string; me: Account } | null>(null);
  const cancelled = useRef(new Set<bigint>());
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

  useEffect(() => {
    setClock(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => setClock(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // While an order is due, look more often than the usual half minute.
  const due = !!me?.orders.some((o) => clock >= o.slot + SLOT);
  useEffect(() => {
    if (!due) return;
    const timer = window.setInterval(() => load().catch(() => undefined), 8_000);
    return () => window.clearInterval(timer);
  }, [due, load]);

  // Tell the visitor when something they were waiting for has happened.
  useEffect(() => {
    const before = seen.current;
    seen.current = me && account ? { account, me } : null;
    if (!me || !before || before.account !== account) return;
    const gone = before.me.orders.find((o) => !me.orders.some((now_) => now_.id === o.id) && !cancelled.current.has(o.id));
    if (!gone) return;
    const name = gone.kind <= 2 ? NAMES[gone.marketId] : 'vault';
    // The chain can refuse an order when it fills, so each outcome is read from what actually changed.
    const was = before.me.positions[gone.marketId] ?? null;
    const is = me.positions[gone.marketId] ?? null;
    const opened = !!is && (!was || is.notional > was.notional);
    const closed = !!was && (!is || is.notional < was.notional);
    const trimmed = !!was && !!is && is.margin < was.margin;
    const [title, detail, tone]: [string, string, Notice['tone']] =
      gone.kind === 0 ? (opened ? [`Your ${name} position is open`, 'It is live on chain now.', 'done'] : [`${name} order returned`, 'It was not filled and your margin came back.', 'error'])
      : gone.kind === 1 ? (closed ? [`${name} close filled`, 'The payout is in your wallet.', 'done'] : [`${name} close not filled`, 'Your position is unchanged.', 'error'])
      : gone.kind === 2 ? (trimmed ? [`${name} margin removed`, 'It is back in your wallet.', 'done'] : [`${name} margin not removed`, 'What would be left is too little: leverage may not go above 2x.', 'error'])
      : gone.kind === 3 ? (me.shares > before.me.shares ? ['You are in the vault', 'Your share now earns from the trades it backs.', 'done'] : ['Deposit returned', 'The vault did not take it and your money came back.', 'error'])
      : me.shares > before.me.shares ? ['Withdrawal returned', 'Open positions still need that money, so your vault share came back.', 'error'] : ['Withdrawal paid', 'The money is in your wallet.', 'done'];
    setNotice({ tone, title, detail });
  }, [me, account]);

  const market = markets[selected];
  const marginUnits = amountOf(margin);
  const notional = (marginUnits * BigInt(Math.round(leverage * 100))) / 100n;
  const units = market && market.price > 0n ? (notional * ONE) / market.price : 0n;
  const fee = market ? (notional * BigInt(market.feeBps)) / 10_000n : 0n;
  const position = me?.positions[selected] ?? null;
  const pending = me?.orders ?? [];

  type Request = { address: `0x${string}`; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] };

  /** Signs one transaction and reports it. Returns whether it went through. */
  async function send(title: string, request: Request, detail: string) {
    if (!account || !wallet.provider) return false;
    setBusy(title);
    setMessage('');
    setNotice({ tone: 'wait', title, detail: 'Confirm it in your wallet.' });
    let hash: `0x${string}` | undefined;
    try {
      const provider = wallet.provider as EIP1193Provider;
      await switchNetwork(provider);
      // A node can lag a block behind the approval that just confirmed, so a refusal is asked again.
      let prepared: unknown;
      for (let attempt = 0; ; attempt += 1) {
        try {
          ({ request: prepared } = await client.simulateContract({ account, ...request } as Parameters<typeof client.simulateContract>[0]));
          break;
        } catch (error) {
          if (attempt === 2) throw error;
          await new Promise((done) => setTimeout(done, 1500));
        }
      }
      const signer = createWalletClient({ account, chain, transport: custom(provider) });
      hash = await signer.writeContract(prepared as Parameters<typeof signer.writeContract>[0]);
      setNotice({ tone: 'wait', title, detail: 'Sent. Waiting for the chain.', hash });
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('reverted');
      setNotice({ tone: 'done', title, detail, hash });
      await load().catch(() => undefined);
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const reason = Object.keys(REASONS).find((name) => text.includes(name));
      setNotice({ tone: 'error', title: `${title}: not done`, detail: reason ? REASONS[reason] : 'The transaction did not go through. Nothing was taken.', hash });
      return false;
    } finally {
      setBusy('');
    }
  }

  /** Lets the contract pull `needed`, asking the wallet only when it cannot already. */
  async function allow(token: `0x${string}`, needed: bigint) {
    if (!account) return false;
    const abi = token === VAULT ? vaultAbi : usdgAbi;
    const allowed = await client.readContract({ address: token, abi, functionName: 'allowance', args: [account, CH] });
    if (allowed >= needed) return true;
    // Real money is approved one amount at a time; the faucet token and vault shares once.
    const amount = MAINNET && token === USDG ? needed : 2n ** 256n - 1n;
    return send(`Approve ${token === VAULT ? 'vault shares' : TOKEN}`, { address: token, abi, functionName: 'approve', args: [CH, amount] }, 'Approved. Your order comes next: confirm once more.');
  }

  const execFee = () => vault?.execFee ?? 0n;

  async function open() {
    if (!vault || !(await allow(USDG, marginUnits + fee + execFee()))) return;
    await send(`${isLong ? 'Long' : 'Short'} ${NAMES[selected]} ordered`, { address: CH, abi: chAbi, functionName: 'requestOpen', args: [selected, isLong, marginUnits, notional, 0n] }, `Your position should appear by about ${filledBy()}.`);
  }

  async function close(fraction: bigint) {
    if (!vault || !(await allow(USDG, execFee()))) return;
    await send('Close ordered', { address: CH, abi: chAbi, functionName: 'requestClose', args: [selected, fraction] }, `Payout should reach your wallet by about ${filledBy()}.`);
  }

  async function addMargin() {
    if (!(await allow(USDG, marginUnits))) return;
    await send('Margin added', { address: CH, abi: chAbi, functionName: 'addMargin', args: [selected, marginUnits] }, 'It counts from now.');
  }

  async function removeMargin() {
    if (!vault || !(await allow(USDG, execFee()))) return;
    await send('Margin removal ordered', { address: CH, abi: chAbi, functionName: 'requestRemoveMargin', args: [selected, marginUnits] }, `It should reach your wallet by about ${filledBy()}.`);
  }

  async function deposit() {
    const value = amountOf(liquidity);
    if (!vault || value === 0n || !(await allow(USDG, value + execFee()))) return;
    await send('Deposit ordered', { address: CH, abi: chAbi, functionName: 'requestDeposit', args: [value] }, `Your vault share should appear by about ${filledBy()}.`);
  }

  async function withdrawAll() {
    if (!me || me.shares === 0n || !vault) return;
    if (!(await allow(USDG, execFee())) || !(await allow(VAULT, me.shares))) return;
    await send('Withdrawal ordered', { address: CH, abi: chAbi, functionName: 'requestWithdraw', args: [me.shares] }, 'Paid out about 24 hours from now. It cannot be cancelled.');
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
      {notice && (
        <aside key={`${notice.tone}${notice.title}`} className="gx-toast" data-tone={notice.tone} role="status">
          {notice.tone === 'done' ? <CircleCheck size={28} aria-hidden="true" /> : notice.tone === 'error' ? <TriangleAlert size={28} aria-hidden="true" /> : <LoaderCircle size={28} className="gx-spin" aria-hidden="true" />}
          <div>
            <h4>{notice.title}</h4>
            <p>{notice.detail}</p>
            {notice.hash && <a href={`${EXPLORER}/tx/${notice.hash}`} target="_blank" rel="noreferrer">View transaction<ArrowUpRight size={15} aria-hidden="true" /></a>}
          </div>
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={16} aria-hidden="true" /></button>
        </aside>
      )}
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
              <button type="button" className="gx-btn gx-btn--solid" disabled={!!busy || !vault || !market || marginUnits === 0n} onClick={open}>
                {busy || !vault ? <><LoaderCircle size={17} className="gx-spin" aria-hidden="true" />{busy ? 'Working…' : 'Loading…'}</> : `Request ${isLong ? 'long' : 'short'}`}
              </button>
              {!MAINNET && <button type="button" className="gx-btn" disabled={!!busy} onClick={() => send('Test tUSDG', { address: USDG, abi: usdgAbi, functionName: 'faucet' }, '1,000 test tUSDG are in your wallet.')}><Droplets size={16} aria-hidden="true" />Get 1,000 test tUSDG</button>}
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
                <button type="button" className="gx-btn" disabled={!!busy} onClick={() => close(ONE / 2n)}>Close half</button>
                <button type="button" className="gx-btn" disabled={!!busy} onClick={() => close(ONE)}>Close all</button>
                <button type="button" className="gx-btn" disabled={!!busy || marginUnits === 0n} onClick={addMargin}>Add {margin || 0} margin</button>
                {/* Executes at a print, and is refused if it would push leverage above 2x. */}
                <button type="button" className="gx-btn" disabled={!!busy || marginUnits === 0n || marginUnits >= position.margin} onClick={removeMargin}>Remove {margin || 0} margin</button>
              </div>
            </>
          )}
          {account && !position && <p className="gx-empty">No position on {deployment.markets[selected]}.</p>}
          {pending.length > 0 && (
            <ul className="gx-orders">
              {pending.map((o) => {
                const from = o.kind === 4 ? o.slot - 86_400 : o.slot - SLOT;
                const to = o.slot + SLOT + 120;
                const done = Math.min(Math.max((clock - from) / (to - from), 0.04), 0.97);
                const left = to - clock;
                return (
                  <li key={String(o.id)}>
                    <span>
                      #{String(o.id)} {o.kind === 0 ? `${o.isLong ? 'Long' : 'Short'} ${NAMES[o.marketId]}` : o.kind <= 2 ? `${KINDS[o.kind]} ${NAMES[o.marketId]}` : `${KINDS[o.kind]} (vault)`}
                    </span>
                    {/* A withdrawal cannot be taken back. */}
                    {clock < o.slot && o.kind !== 4 && (
                      <button type="button" disabled={!!busy} onClick={async () => { cancelled.current.add(o.id); if (!(await send('Order cancelled', { address: CH, abi: chAbi, functionName: 'cancelOrder', args: [o.id] }, 'Your money is back, less the execution fee.'))) cancelled.current.delete(o.id); }}>Cancel</button>
                    )}
                    <i className="gx-progress" aria-hidden="true"><b style={{ width: `${done * 100}%` }} /></i>
                    <em>
                      {left <= 0 ? 'Filling any moment now' : left > 3600 ? `Fills around ${localTime(to)}` : `Fills in about ${countdown(left)}`}
                    </em>
                  </li>
                );
              })}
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
                <button type="button" className="gx-btn" disabled={!!busy || !vault} onClick={deposit}>Deposit</button>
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
