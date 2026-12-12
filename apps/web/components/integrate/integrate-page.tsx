'use client';

import { ArrowUpRight } from 'lucide-react';
import { LandingEffects } from '@/components/landing/gyevo/landing-effects';
import { LandingNav, LANDING_SECTIONS } from '@/components/landing/gyevo/landing-nav';
import directory from './pools.json';
import lens from './lens.json';
import fork from './lens-fork-summary.json';

const EXPLORER = 'https://robinhoodchain.blockscout.com';
const SOURCE = `https://sourcify.dev/server/v2/contract/4663/${lens.address}?fields=all`;
const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const CANONICAL = '0x8366a39cC670b4001A1121B8F6A443A643e40951';
const short = (v: string) => `${v.slice(0, 10)}…${v.slice(-6)}`;

const REFUSALS = [
  ['PolicyBlocked', '0x8b60127a', 'The market-hours policy says no right now: a halt, a missing calendar, or a pool that still needs refreshState() after a session change.'],
  ['TradeCapExceeded', '0xecb1f63f', 'The input is above the per-trade limit. Route maxIn or less.'],
  ['AuctionActive', '0xb37f7006', 'The opening auction holds the pool until it settles.'],
  ['InvalidActualDelta', '0xf56fec15', 'The pool has nothing to give in that direction, or the input is too small to get any output.'],
  ['PricePathRejected', '0x357511e3', 'The swap would move the price further than the session allows.'],
  ['PoolNotBound', '0xbe8b8507', 'The pool id is not listed in the Lens.'],
];

export function IntegratePage() {
  return <div className="lp lp--bell legal proof integrations" data-phase="dark">
    <a className="lp-skip" href="#main">Skip to content</a>
    <LandingNav appName="BELL" sections={LANDING_SECTIONS} base="/" />
    <main id="main" className="legal__main">
      <header className="legal__head lp-wrap">
        <p className="lp-eyebrow">For aggregators, wallets and terminals · chain 4663</p>
        <h1 className="legal__title proof__title">Know before you route. <em>One Lens for every BELL pool.</em></h1>
        <p className="legal__lead">A BELL pool can refuse a swap that a standard v4 quoter would price happily. The Lens answers first: will it go through, what comes out, at what fee, and how much could pass right now. It is read-only, has no owner and no proxy, and is not audited.</p>
        <p className="legal__date">Lens <a href={`${EXPLORER}/address/${lens.address}`} target="_blank" rel="noreferrer">{lens.address}</a> · Sourcify exact match</p>
      </header>

      <div className="legal__grid lp-wrap">
        <nav className="legal__toc" aria-label="Integration sections"><p>On this page</p><ol>
          <li><a href="#first"><span>01</span>Read this first</a></li>
          <li><a href="#quote"><span>02</span>Quote a swap</a></li>
          <li><a href="#why"><span>03</span>Why a swap is refused</a></li>
          <li><a href="#pools"><span>04</span>Pools</a></li>
          <li><a href="#proof"><span>05</span>Test result</a></li>
        </ol></nav>

        <div className="legal__body">
          <section id="first" className="integrations__section">
            <p className="lp-eyebrow">Read this first</p><h2>These pools are on their own PoolManager</h2>
            <p>BELL pools run Uniswap v4 code on a PoolManager BELL deployed itself, at <code>{POOL_MANAGER}</code>. It is not the canonical PoolManager on Robinhood Chain (<code>{CANONICAL}</code>), so routers that only index the canonical one will not see these pools. An integration has to add this manager as its own liquidity source.</p>
            <p>Liquidity is also small. On 12 December 2026 only the NVDA pool <code>0x745a…2cc0</code> had liquidity at the current price; the other listed pools had none. Always read the quote rather than assume depth.</p>
          </section>

          <section id="quote" className="integrations__section">
            <p className="lp-eyebrow">SDK · one file, needs viem</p><h2>Quote before you send</h2>
            <pre className="integrations__code"><code>{`import { createPublicClient, http } from 'viem';
import { listPools, quoteExactIn, getSession, isAuctionWindow } from './bell-lens.mjs';

const client = createPublicClient({ transport: http(RPC_URL) });
const [poolId] = await listPools(client);
const q = await quoteExactIn(client, { poolId, zeroForOne: true, amountIn: 10_000n });
// { ok, reason, amountOut, feePips, maxIn }
if (!q.ok) console.log(q.reason, 'up to', q.maxIn, 'may pass');`}</code></pre>
            <p>Amounts are raw token units. <code>amountOut</code> is exact for the block you read; still set a minimum output, because another swap can land before yours. <code>maxIn</code> is found by trying sizes, so <code>quoteExactIn</code> is for <code>eth_call</code>, not for calling from a contract.</p>
            <div className="integrations__footer">
              <a href="/integrate/bell-lens.mjs" download>bell-lens.mjs <ArrowUpRight size={13} /></a>
              <a href="/integrate/bell-unified-lens.abi.json" target="_blank" rel="noreferrer">ABI <ArrowUpRight size={13} /></a>
              <a href={SOURCE} target="_blank" rel="noreferrer">Verified source <ArrowUpRight size={13} /></a>
            </div>
          </section>

          <section id="why" className="integrations__section">
            <p className="lp-eyebrow">One page explainer</p><h2>Why a BELL swap can be refused</h2>
            <p>Each pool follows the US market clock. The fee changes with the session, each trade has a size limit, the opening auction pauses swaps, and a halt stops them. After a session change or a halt, a pool holds swaps until anyone calls <code>refreshState()</code> on its hook. Removing liquidity never goes through the hook.</p>
            <ul className="integrations__errors">{REFUSALS.map(([name, selector, meaning]) => <li key={name}><code>{name} · {selector}</code><span>{meaning}</span></li>)}</ul>
          </section>

          <section id="pools" className="integrations__section">
            <p className="lp-eyebrow">Listed in the Lens · block {directory.observedBlock}</p><h2>Pools</h2>
            <p>A pool is added with <code>register(hook, salt)</code>. Anyone can call it, and it only accepts a hook that a BELL factory deployer really created.</p>
            <div className="pf-scroll"><table className="legal__table pf-table verify__table"><thead><tr><th>Pair</th><th>Hook</th><th>Pool ID</th></tr></thead>
              <tbody>{directory.pools.map((p) => <tr key={p.poolId}>
                <td>{p.pair}</td>
                <td><a href={`${EXPLORER}/address/${p.hook}`} target="_blank" rel="noreferrer">{short(p.hook)}</a></td>
                <td><code>{short(p.poolId)}</code></td>
              </tr>)}</tbody>
            </table></div>
          </section>

          <section id="proof" className="integrations__section">
            <p className="lp-eyebrow">Fork test against real swaps</p><h2>{fork.quotes.toLocaleString('en-US')} quotes, {fork.quotes.toLocaleString('en-US')} matches</h2>
            <p>At {fork.runs} mainnet blocks, each Lens quote was compared with the same swap actually executed on a fork: {fork.matchedFilled} filled with identical output, {fork.matchedRefused} refused for the identical reason, and {fork.maxInCleared} <code>maxIn</code> probes cleared. The fork first called <code>refreshState()</code> on each pool, which anyone can do.</p>
            <p className="pf-source">Run it: <code>forge test --match-contract BellUnifiedLensForkTest</code> with <code>BELL_FORK_RPC</code> set.</p>
          </section>
        </div>
      </div>
    </main>
    <LandingEffects />
  </div>;
}
