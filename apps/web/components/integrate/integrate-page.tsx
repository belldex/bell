'use client';

import { CopyCommand } from '@/components/einstein/copy-command';
import { LandingEffects } from '@/components/landing/gyevo/landing-effects';
import { LandingNav } from '@/components/landing/gyevo/landing-nav';
import '../upstairs/upstairs.css';
import '../v5/v5.css';
import '../nest/nest.css';
import './integrate.css';
import { LensDesk } from './lens-desk';
import { DepthPanel } from './depth-panel';
import directory from './pools.json';
import lens from './lens.json';
import fork from './lens-fork-summary.json';

const EXPLORER = 'https://robinhoodchain.blockscout.com';
const SOURCE = `https://sourcify.dev/server/v2/contract/4663/${lens.address}?fields=all`;
const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const CANONICAL = '0x8366a39cC670b4001A1121B8F6A443A643e40951';
const short = (v: string) => `${v.slice(0, 10)}…${v.slice(-6)}`;

const SECTIONS = [
  { id: 'top', label: 'Integrate', desc: 'One Lens for every BELL pool.' },
  { id: 'try', label: 'Ask the Lens', desc: 'A live quote, straight from the chain.' },
  { id: 'sdk', label: 'SDK', desc: 'One file, needs viem.' },
  { id: 'why', label: 'Refusals', desc: 'Why a swap can be refused.' },
  { id: 'depth', label: 'Depth', desc: 'How much it takes to move each price.' },
  { id: 'pools', label: 'Pools', desc: 'Every pool the Lens lists.' },
  { id: 'proof', label: 'Test result', desc: 'Quotes compared with real swaps.' },
] as const;

const REFUSALS = [
  ['PolicyBlocked', '0x8b60127a', 'The market-hours policy says no: a halt, a missing calendar, or a pool that still needs refreshState() after a session change.'],
  ['TradeCapExceeded', '0xecb1f63f', 'The input is above the per-trade limit. Route maxIn or less.'],
  ['AuctionActive', '0xb37f7006', 'The opening auction holds the pool until it settles.'],
  ['InvalidActualDelta', '0xf56fec15', 'The pool has nothing to give in that direction, or the input is too small to get any output.'],
  ['PricePathRejected', '0x357511e3', 'The swap would move the price further than the session allows.'],
  ['PoolNotBound', '0xbe8b8507', 'The pool id is not listed in the Lens.'],
];

const CODE = `import { createPublicClient, http } from 'viem';
import { listPools, quoteExactIn } from './bell-lens.mjs';

const client = createPublicClient({ transport: http(RPC_URL) });
const [poolId] = await listPools(client);
const q = await quoteExactIn(client, { poolId, zeroForOne: true, amountIn: 10_000n });
// { ok, reason, amountOut, feePips, maxIn }
if (!q.ok) console.log(q.reason, 'up to', q.maxIn, 'may pass');`;

export function IntegratePage() {
  const total = fork.quotes.toLocaleString('en-US');
  return (
    <div className="lp lp--bell up v5 nest itg" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag"><b>INTEGRATE</b><span>Aggregators, wallets, terminals</span></p>
              <h1>Know before<br />you <em>route.</em></h1>
              <p className="up-lede">A BELL pool can refuse a swap that a standard v4 quoter would price happily. One read-only Lens answers first: will it go through, what comes out, at what fee, and how much could pass right now.</p>
              <div className="up-actions">
                <a className="up-btn up-btn--solid" href="#try">Ask it now</a>
                <a className="up-btn" href="/integrate/bell-lens.mjs" download>Download SDK</a>
                <a className="up-btn" href={SOURCE} target="_blank" rel="noreferrer">Verified source</a>
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />LIVE ON ROBINHOOD CHAIN</span>
                <span className="up-chip"><i />SOURCIFY EXACT MATCH</span>
                <span className="up-chip"><i />NO OWNER · NOT AUDITED</span>
              </div>
            </div>
            <figure className="up-art nest-art" style={{ margin: 0 }}>
              <span className="up-art__badge">BELL UNIFIED LENS · MAINNET</span>
              <div className="nest-board">
                <small>QUOTES MATCHED ON A FORK</small>
                <b>{total}<span>/{total}</span></b>
                <ul>
                  <li><span>Filled, same output</span><em>{fork.matchedFilled}</em></li>
                  <li><span>Refused, same reason</span><em>{fork.matchedRefused}</em></li>
                  <li><span>Mainnet blocks replayed</span><em>{fork.runs}</em></li>
                  <li><span>Pools listed</span><em>{directory.pools.length}</em></li>
                  <li><span>Lens</span><em><a href={`${EXPLORER}/address/${lens.address}`} target="_blank" rel="noreferrer">{short(lens.address)}</a></em></li>
                </ul>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="first">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Read this first</h2></div>
            <div className="up-limits">
              <article className="up-limit"><i>1</i><div><h3>Its own PoolManager</h3><p>BELL pools run Uniswap v4 code at <code>{POOL_MANAGER}</code>, not the canonical <code>{CANONICAL}</code>. A router that only indexes the canonical one will not see them.</p></div></article>
              <article className="up-limit"><i>2</i><div><h3>Liquidity is small</h3><p>On 12 December 2026 only the NVDA pool <code>0x745a…2cc0</code> had liquidity at the current price. Read the quote instead of assuming depth.</p></div></article>
              <article className="up-limit"><i>3</i><div><h3>Sessions change the rules</h3><p>The fee and size limits follow the US market clock. After a session change or a halt, a pool waits until anyone calls <code>refreshState()</code> on its hook.</p></div></article>
              <article className="up-limit"><i>4</i><div><h3>Exits never touch the hook</h3><p>Removing liquidity is never routed through the hook, so no rule here can hold a liquidity provider in.</p></div></article>
            </div>
          </div>
        </section>

        <section className="up-sec" id="try">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Ask the Lens</h2></div>
            <p className="up-sec__lede">This reads the deployed contract from your browser at the latest block. Outside market hours you will often see it refuse, which is the point.</p>
            <LensDesk />
          </div>
        </section>

        <section className="up-sec" id="sdk">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Quote before you send</h2></div>
            <p className="up-sec__lede">Amounts are raw token units. <code>amountOut</code> is exact for the block you read, so still set a minimum output. <code>maxIn</code> is found by trying sizes: call it with <code>eth_call</code>, not from a contract.</p>
            <CopyCommand command={CODE} />
            <div className="up-actions" style={{ margin: '24px 0 0' }}>
              <a className="up-btn" href="/integrate/bell-lens.mjs" download>bell-lens.mjs</a>
              <a className="up-btn" href="/integrate/bell-unified-lens.abi.json" target="_blank" rel="noreferrer">ABI</a>
              <a className="up-btn" href="/integrations/">Per-pool integration pack</a>
            </div>
          </div>
        </section>

        <section className="up-sec" id="why">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Why a swap is refused</h2></div>
            <p className="up-sec__lede">The Lens returns the same error selector the swap itself would raise.</p>
            <div className="up-claims">
              {REFUSALS.map(([name, selector, meaning]) => (
                <article className="up-claim" key={name}>
                  <span className="up-claim__id">{selector}</span>
                  <h3>{name}</h3>
                  <p>{meaning}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <DepthPanel />

        <section className="up-sec" id="pools">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Pools in the Lens</h2></div>
            <p className="up-sec__lede">A pool is added with <code>register(hook, salt)</code>. Anyone can call it, and it only accepts a hook a BELL factory deployer really created.</p>
            <div className="up-table">
              <table>
                <thead><tr><th>PAIR</th><th>HOOK</th><th>POOL ID</th></tr></thead>
                <tbody>
                  {directory.pools.map((p) => (
                    <tr key={p.poolId}>
                      <td>{p.pair}</td>
                      <td><a href={`${EXPLORER}/address/${p.hook}`} target="_blank" rel="noreferrer">{short(p.hook)}</a></td>
                      <td><code>{short(p.poolId)}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="up-sec" id="proof">
          <div className="up-stats">
            <div className="up-wrap up-stats__grid">
              <div className="up-stat"><b>{total}</b><small>quotes compared with real swaps</small></div>
              <div className="up-stat"><b>{fork.matchedFilled}</b><small>filled, identical output</small></div>
              <div className="up-stat"><b>{fork.matchedRefused}</b><small>refused, identical reason</small></div>
              <div className="up-stat"><b>{fork.maxInCleared}</b><small>maxIn probes cleared</small></div>
            </div>
          </div>
          <div className="up-cta">
            <div className="up-wrap">
              <h2>Run it yourself.</h2>
              <p>The fork test calls <code>refreshState()</code> on each pool, then quotes and swaps the same size at {fork.runs} mainnet blocks.</p>
              <CopyCommand command="forge test --match-contract BellUnifiedLensForkTest" />
              <p className="up-fine">SET BELL_FORK_RPC TO AN ARCHIVE RPC. CONTRACTS ARE NOT AUDITED.</p>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
