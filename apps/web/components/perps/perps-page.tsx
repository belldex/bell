'use client';

import {
  Activity, ArrowUpRight, ChartCandlestick, CircuitBoard, Clock3, Coins, Cpu, FileCheck2, Gauge, Hourglass,
  Landmark, MousePointerClick, PowerOff, Receipt, ShieldAlert, TrendingDown, TrendingUp, TriangleAlert, Zap,
} from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Archivo, Martian_Mono } from 'next/font/google';
import { useState } from 'react';
import { BrandLogo } from '@/components/landing/gyevo/bell-mark';
import { WalletButton } from '@/components/wallet/WalletButton';
import { WalletProvider } from '@/lib/wallet';
import { MemoryBank, NAMES, change24, countdown, usePrints } from './board';
import { EXPLORER, FAST, MAINNET, NETWORK, SLOT, deployment, hourUtc, nextFill, price } from './chain';
import './perps.css';
import { PerpsDesk } from './perps-desk';
import proof from './proof.json';

const GpuScene = dynamic(() => import('./gpu-scene').then((m) => m.GpuScene), { ssr: false, loading: () => <div className="gx-gpu" /> });

const display = Archivo({ subsets: ['latin'], axes: ['wdth'], variable: '--gx-display' });
const mono = Martian_Mono({ subsets: ['latin'], axes: ['wdth'], variable: '--gx-mono' });

const SHEET_ICONS = { Position: Gauge, Costs: Receipt, Vault: Landmark } as Record<string, typeof Gauge>;
const RISK_ICONS = [TrendingDown, Coins, TriangleAlert, PowerOff];

const SHEET: [string, [string, string][]][] = [
  ['Position', [['Markets', 'H100, B200, RTX 4090'], ['Fills', FAST ? 'next ten minute signed value' : 'next hourly print'], ['Leverage', 'up to 2x, isolated'], ['Maintenance margin', '10% of position value'], ['Profit cap', '100% of position size'], ['Liquidation', 'full, 1% penalty, remainder returned']]],
  ['Costs', [['Trading fee', '0.10% open, 0.10% close'], ['Execution', '0.02 USDG to whoever fills'], ['Borrow', '0.01% to 0.05% a day'], ['Funding', 'crowded side pays, up to 0.10% a day'], ['Price impact', 'up to 0.5%, only when widening the gap']]],
  ['Vault', [['Role', 'other side of every trade'], ['Reservable', '80% of vault plus insurance'], ['Per market', 'half of that'], ['Insurance', '30% of trading fees, paid out first'], ['Withdrawals', '24 hours, then the next price']]],
];

const RISKS = [
  ['You can lose all your margin', 'A liquidation price is an estimate. Borrow and funding costs move it while a position is open.'],
  ['Depositors can lose money', 'When traders win, the vault pays. Insurance pays first and guarantees nothing.'],
  ['The index is advertised rates', 'It can sit still for hours and then jump, and someone watching providers may guess the next move.'],
  ['The oracle can stop', 'Orders wait while Siliqua’s feed is down. After 3 quiet hours new positions and liquidations stop, and after 7 days positions leave with their margin and no profit or loss.'],
];

/** Where a request placed right now would land, on the real clock. */
function Timeline({ now }: { now: number }) {
  const start = now ? nextFill(now) : 0;
  const at = (offset: number) => (start ? hourUtc(start + offset) : '--:--');
  const icons = [MousePointerClick, Clock3, Hourglass, Zap];
  const stops: [string, string, string][] = [
    [now ? hourUtc(now) : '--:--', 'You request', 'Margin locks and the vault money that could pay you is reserved.'],
    [at(0), FAST ? 'The window opens' : 'The hour starts', FAST ? 'Your order is pinned to the value observed from now on. Cancelling closes here.' : 'Your order is pinned to this hour. Cancelling closes here.'],
    [at(SLOT), FAST ? 'Ten minutes later' : 'The hour ends', FAST ? 'Siliqua’s operators have signed the value and the keeper has written it on chain.' : 'Siliqua signs the print and writes it on chain, usually within minutes.'],
    [start ? `${at(SLOT)}+` : '--:--', 'Anyone fills it', 'At that print and no other. Closing a position works the same way.'],
  ];
  return (
    <ol className="gx-time">
      {stops.map(([time, title, text], i) => {
        const Icon = icons[i];
        return (
          <li key={title}><Icon size={26} aria-hidden="true" /><time>{time}</time><h3>{title}</h3><p>{text}</p></li>
        );
      })}
    </ol>
  );
}

function Page() {
  const { prints, now } = usePrints();
  const [selected, setSelected] = useState(0);
  const series = prints[selected];
  const last = series.at(-1);
  const change = change24(series);
  const fill = now ? nextFill(now) : 0;

  return (
    <div className={`gx ${display.variable} ${mono.variable}`}>
      <a className="gx-skip" href="#trade">Skip to trading</a>
      <header className="gx-bar">
        <Link href="/" className="gx-brand" aria-label="BELL home"><BrandLogo /><b>BELL</b><i>PERPS</i></Link>
        <nav aria-label="Page">
          <a href="#trade"><ChartCandlestick size={14} aria-hidden="true" />Trade</a>
          <a href="#fill"><Clock3 size={14} aria-hidden="true" />Fills</a>
          <a href="#sheet"><CircuitBoard size={14} aria-hidden="true" />Datasheet</a>
          <a href="#proof"><FileCheck2 size={14} aria-hidden="true" />Test points</a>
        </nav>
        <span className="gx-net">{MAINNET ? 'Mainnet' : 'Testnet'}</span>
        <WalletButton network={NETWORK} />
      </header>

      <main>
        <section className="gx-hero">
          <div className="gx-hero__copy">
            <h1>Long or short a <span>GPU hour.</span></h1>
            <p>Perpetuals on what it costs to rent an H100, a B200 or an RTX 4090, settled against Siliqua&apos;s on-chain index. What you can win is set aside before your position opens.</p>
            <div className="gx-actions">
              <a className="gx-btn gx-btn--solid" href="#trade">{MAINNET ? 'Trade' : 'Trade on testnet'}<ChartCandlestick size={17} aria-hidden="true" /></a>
              <a className="gx-btn" href="https://siliqua.tech" target="_blank" rel="noreferrer">See the index<ArrowUpRight size={17} aria-hidden="true" /></a>
            </div>
            <ul className="gx-partners" aria-label="Built with">
              <li><span>Index by</span><a href="https://siliqua.tech" target="_blank" rel="noreferrer"><img src="https://siliqua.tech/siliqua-logo.png" alt="" width={26} height={26} />Siliqua</a></li>
              <li><span>Runs on</span><b><img src="/landing/partners/robinhood.svg" alt="Robinhood" height={20} />Chain</b></li>
              <li><span>Settles in</span><b><img src="/assets/tokens/usdg.png" alt="" width={24} height={24} />USDG</b></li>
            </ul>
            <p className="gx-silk">{MAINNET ? 'Real USDG, small launch limits' : 'Test tUSDG, no real money'} · Sourcify exact match</p>
          </div>

          <div className="gx-stage">
            <div className="gx-tabs" role="tablist" aria-label="Market">
              {NAMES.map((name, i) => (
                <button key={name} role="tab" aria-selected={selected === i} onClick={() => setSelected(i)}>
                  <Cpu size={18} aria-hidden="true" />
                  <span>{name}<em>{prints[i].at(-1) ? price(prints[i].at(-1)!.value) : '—'}</em></span>
                </button>
              ))}
            </div>
            <GpuScene
              selected={selected}
              onSelect={setSelected}
              cards={NAMES.map((name, i) => ({
                name: name.replace('RTX ', ''),
                price: prints[i].at(-1) ? price(prints[i].at(-1)!.value) : '',
                speed: 5 + Math.min(Math.abs(change24(prints[i])), 10) * 1.1,
              }))}
            />
            <dl className="gx-hud">
              <div><dt><Activity size={14} aria-hidden="true" />USD per GPU hour</dt><dd className="gx-hud__price">{last ? price(last.value) : '—'}</dd></div>
              <div><dt>{change >= 0 ? <TrendingUp size={14} aria-hidden="true" /> : <TrendingDown size={14} aria-hidden="true" />}24 hours</dt><dd data-up={change >= 0}>{change >= 0 ? '+' : ''}{change.toFixed(2)}%</dd></div>
              <div><dt><Hourglass size={14} aria-hidden="true" />Fills from {fill ? hourUtc(fill) : ''}</dt><dd>{fill ? countdown(fill - now) : '--:--'}</dd></div>
            </dl>
            <p className="gx-hint">Drag to turn the stack to any side. Tap a card to pick its market. Fans speed up when its index moves.</p>
          </div>
        </section>

        <section className="gx-memory">
          <h2 className="gx-memory__title">Last 24 prints, GRI-{NAMES[selected].replace('RTX ', '')}</h2>
          <MemoryBank series={series} now={now} />
        </section>

        <section className="gx-sec" id="trade">
          <h2>Trade</h2>
          <p className="gx-lede">{MAINNET
            ? 'Launch limits: a position of up to 4 USDG per market and 100 USDG in the vault.'
            : 'Testnet takes the same fast values Siliqua\u2019s operators sign for mainnet. The faucet hands out the collateral.'}</p>
          <PerpsDesk prints={prints} selected={selected} onSelect={setSelected} />
        </section>

        <section className="gx-sec" id="fill">
          <h2>If you ordered now</h2>
          <p className="gx-lede">Rental price lists are public before the index prints. Filling at the last price would pay whoever saw a change first, out of the vault.</p>
          <Timeline now={now} />
        </section>

        <section className="gx-sec" id="sheet">
          <h2>Datasheet</h2>
          <div className="gx-sheet">
            {SHEET.map(([group, rows]) => (
              <table key={group}>
                <caption>{(() => { const Icon = SHEET_ICONS[group]; return <Icon size={20} aria-hidden="true" />; })()}{group}</caption>
                <tbody>
                  {rows.map(([name, value]) => <tr key={name}><th scope="row">{name}</th><td>{value}</td></tr>)}
                </tbody>
              </table>
            ))}
          </div>
          <ul className="gx-risks">
            {RISKS.map(([title, text], i) => {
              const Icon = RISK_ICONS[i] ?? ShieldAlert;
              return <li key={title}><Icon size={24} aria-hidden="true" /><div><h3>{title}</h3><p>{text}</p></div></li>;
            })}
          </ul>
        </section>

        <section className="gx-sec" id="proof">
          <h2>Test points</h2>
          <p className="gx-lede">A lit pad happened on chain. A ringed pad is proven by the test suite.</p>
          <ul className="gx-pads">
            {proof.map((c) => (
              <li key={c.id} data-v={c.status}>
                <i aria-hidden="true" />
                <small>{c.id} · {c.status}</small>
                <h3>{c.title}</h3>
                <p>{c.detail}</p>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="gx-foot">
        {(['clearinghouse', 'vault', 'adapter', 'oracle', 'usdg'] as const).map((key) => (
          <a key={key} href={`${EXPLORER}/address/${deployment[key]}`} target="_blank" rel="noreferrer">
            <span>{key === 'oracle' ? (MAINNET ? 'Siliqua oracle' : 'oracle mirror') : key === 'usdg' ? (MAINNET ? 'USDG' : 'test tUSDG') : key}</span>
            {deployment[key].slice(0, 10)}…{deployment[key].slice(-6)}
          </a>
        ))}
      </footer>
    </div>
  );
}

export function PerpsPage() {
  return (
    <WalletProvider>
      <Page />
    </WalletProvider>
  );
}
