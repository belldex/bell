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
import depth from './depth.json';
import lens from './lens.json';
import fork from './lens-fork-summary.json';
import outcry from './outcry.json';

const EXPLORER = 'https://robinhoodchain.blockscout.com';
const listedPools = [...directory.pools, ...depth.pools.filter(p => p.stack === 'v7.1')];
const SOURCIFY = 'https://sourcify.dev/server/v2/contract/4663';
const SOURCE = `${SOURCIFY}/${lens.address}?fields=all`;
const DEFILLAMA = 'https://defillama.com/protocol/bell-pools';
const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const CANONICAL = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const short = (v: string) => `${v.slice(0, 10)}…${v.slice(-6)}`;

const V7_STACK = [
  { name: 'PoolManager (canonical)', role: 'Canonical Uniswap v4 PoolManager on chain 4663', address: CANONICAL, sourcify: false },
  { name: 'BellSharedHook', role: 'Shared market-hours hook with 24h dynamic depth-scaled caps', address: '0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0', sourcify: true },
  { name: 'BellSharedFactory', role: 'Creates v7.1 pools on canonical PoolManager (49 USDG fee)', address: '0x1564ebA555b7a55FFd9A475bdB609fCf21065C84', sourcify: true },
  { name: 'BellSharedRouter', role: 'Exact-in / exact-out router wired to canonical WETH9', address: '0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5', sourcify: true },
  { name: 'BellSharedLens', role: 'Read-only quote, maxIn, and depth-cap status for v7.1 pools', address: '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853', sourcify: true },
] as const;

const SECTIONS = [
  { id: 'top', label: 'Integrate', desc: 'Both BELL pool directories.' },
  { id: 'try', label: 'Ask the Lens', desc: 'A live quote, straight from the chain.' },
  { id: 'sdk', label: 'SDK', desc: 'One file, needs viem.' },
  { id: 'agents', label: 'AI agents', desc: 'Outcry, the MCP server.' },
  { id: 'machines', label: 'Machines', desc: 'A robot pays, its Nest buys.' },
  { id: 'why', label: 'Refusals', desc: 'Why a swap can be refused.' },
  { id: 'depth', label: 'Depth', desc: 'How much it takes to move each price.' },
  { id: 'pools', label: 'Pools', desc: 'Every pool the Lens lists.' },
  { id: 'v7', label: 'v7.1 stack', desc: 'Shared hook on canonical Uniswap v4.' },
  { id: 'proof', label: 'Test result', desc: 'Quotes compared with real swaps.' },
] as const;

const REFUSALS = [
  ['PolicyBlocked', '0x8b60127a', 'The market-hours policy says no: a halt, a missing calendar, or a pool that still needs a checkpoint after a session change. Use refreshState(poolId) on v7.1 and refreshState() on legacy hooks.'],
  ['TradeCapExceeded', '0xecb1f63f', 'The input is above the per-trade limit. Route maxIn or less.'],
  ['AuctionActive', '0xb37f7006', 'The opening auction holds the pool until it settles.'],
  ['InvalidActualDelta', '0xf56fec15', 'The pool has nothing to give in that direction, or the input is too small to get any output.'],
  ['PricePathRejected', '0x357511e3', 'The swap would move the price further than the session allows.'],
  ['PoolNotBound', '0xbe8b8507', 'The pool id is not listed in the Lens.'],
];

const OUTCRY = 'claude mcp add --transport http bell-outcry https://mcp.bellstocks.tech/mcp';

const OUTCRY_TOOLS = [
  ['outcry_session', 'Is the market open, and when does it change?'],
  ['outcry_pools', 'Which pools exist and which take swaps now?'],
  ['outcry_quote', 'What would this trade give, or why is it refused?'],
  ['outcry_will_it_fill', 'Would it go through from this address?'],
  ['outcry_depth', 'How much moves the price?'],
  ['outcry_auction', 'Where do the Opening and Closing Bell stand?'],
  ['outcry_nest', 'What does this Nest hold?'],
  ['outcry_proofs', 'Which contracts and transactions back this?'],
  ['outcry_ticket', 'The unsigned transaction, already simulated.'],
] as const;

const MACHINE_PROOF = [
  ['Machine registered at HEPH', 'The robot account is registered with its owner.', '0x283bfd6ede1bbb4d458d9c043a7028e9abd25a9280ebb901412c85a5b97030ca'],
  ['First payment, 21 Dec', '2 USDG from the machine into the Nest.', '0x17bb7f4a025559d40cd0ae8dbf1fe0a8d714a4e3453dd591ac2269f3a8f0033e'],
  ['Second payment, 22 Dec', '0.25 USDG through the Bazaar listing.', '0xc861fd405bdb83ad32946d5082f5744cd09fd4a22d0b6e59a4c242f461801b9b'],
  ['submitBatch, 23 Dec', 'The close router places the Nest buy order.', '0x87ebd251761e9c21d44cbd7005c10e20c1eb371e27e153254866cede261b4ca5'],
  ['NVDA buy, 23 Dec', 'The Nest gets 0.000429 NVDA for 0.06 USDG at the close.', '0x856a8f67d7e7f922be0ac45277e980db5f40bb37f6769271483217410e60421e'],
] as const;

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
              <p className="up-lede">A BELL pool can refuse a swap that a standard v4 quoter would price happily. Each stack has a read-only Lens that checks whether the swap can pass and returns the output, fee and maximum input.</p>
              <div className="up-actions">
                <a className="up-btn up-btn--solid" href="#try">Ask it now</a>
                <a className="up-btn" href="/integrate/bell-lens.mjs" download>Download SDK</a>
                <a className="up-btn" href={SOURCE} target="_blank" rel="noreferrer">Verified source</a>
                <a className="up-btn" href={DEFILLAMA} target="_blank" rel="noreferrer">DefiLlama</a>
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
                  <li><span>Pools across both stacks</span><em>{listedPools.length}</em></li>
                  <li><span>Legacy Lens</span><em><a href={`${EXPLORER}/address/${lens.address}`} target="_blank" rel="noreferrer">{short(lens.address)}</a></em></li>
                </ul>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="first">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Read this first</h2></div>
            <div className="up-limits">
              <article className="up-limit"><i>1</i><div><h3>Two PoolManagers: legacy &amp; v7.1</h3><p>Existing legacy pools run on BELL&apos;s own Uniswap v4 PoolManager at <code>{POOL_MANAGER}</code>, which routers indexing only the canonical manager will not see. <strong>BELL v7.1</strong> is now deployed on the canonical Uniswap v4 PoolManager at <code>{CANONICAL}</code> behind shared hook <code>0xD43D…eCC0</code> (10/10 Sourcify exact match). The NVDA/USDG pool is live on this manager.</p></div></article>
              <article className="up-limit"><i>2</i><div><h3>Liquidity is small</h3><p>NVDA/USDG has distinct legacy and v7.1 pools. Check liquidity and request a fresh quote by pool ID before routing.</p></div></article>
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

        <section className="up-sec" id="agents">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Let an AI agent ask</h2></div>
            <p className="up-sec__lede">BELL Outcry is an MCP server. An agent asks what the market is doing and whether a trade will fill, then gets an unsigned transaction to sign with its own wallet. Outcry holds no key and sends nothing.</p>
            <CopyCommand command={OUTCRY} />
            <div className="up-actions" style={{ margin: '24px 0 24px' }}>
              <a className="up-btn up-btn--solid" href="/outcry/skill.md">skill.md</a>
              <a className="up-btn" href="/outcry/swap-example.mjs">Swap example</a>
              <a className="up-btn" href="https://github.com/belldex/bell/tree/main/packages/outcry" target="_blank" rel="noreferrer">Source</a>
              <a className="up-btn" href="https://mcp.bellstocks.tech/stats" target="_blank" rel="noreferrer">Calls per day</a>
              <a className="up-btn" href="https://github.com/belldex/bell/blob/main/evidence/outcry/claims.json" target="_blank" rel="noreferrer">Test results</a>
            </div>
            <div className="up-table">
              <table>
                <thead><tr><th>TOOL</th><th>ANSWERS</th></tr></thead>
                <tbody>
                  {OUTCRY_TOOLS.map(([name, answers]) => (
                    <tr key={name}><td><code>{name}</code></td><td>{answers}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="up-claims" style={{ marginTop: 24 }}>
              {outcry.claims.map((c) => (
                <article className="up-claim" key={c.id}>
                  <span className="up-claim__id">{c.id} · {c.verdict}</span>
                  <p>{c.title}</p>
                  {'tx' in c ? <a href={`https://robinhoodchain.blockscout.com/tx/${String(c.tx)}`} target="_blank" rel="noreferrer">Transaction</a> : null}
                </article>
              ))}
            </div>
            <p className="up-fine depth__note">TESTED ON MAINNET HISTORY AND LOCAL FORKS. NOTHING WAS SENT TO MAINNET BY THE TESTS.</p>
          </div>
        </section>

        <section className="up-sec" id="machines">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>A machine that saves</h2></div>
            <p className="up-sec__lede">A HEPH robot account paid USDG into its owner&apos;s BELL Nest, and the Nest bought NVDA at the 23 Dec close. The machine, the Nest and the NVDA seller all belong to the BELL team: this shows the path works, not that anyone outside the team uses it.</p>
            <div className="up-table">
              <table>
                <thead><tr><th>STEP</th><th>WHAT HAPPENED</th><th>TRANSACTION</th></tr></thead>
                <tbody>
                  {MACHINE_PROOF.map(([step, what, tx]) => (
                    <tr key={tx}>
                      <td>{step}</td>
                      <td>{what}</td>
                      <td><a href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer">{short(tx)}</a></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="up-actions" style={{ margin: '24px 0 0' }}>
              <a className="up-btn" href="/nest/machines/">Nest for Machines</a>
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
            <div className="up-sec__head"><h2>Pools across both stacks</h2></div>
            <p className="up-sec__lede">Legacy pools are registered in BellUnifiedLens. BellSharedLens lists v7.1 pools by pool ID. Registration alone does not guarantee a live quote.</p>
            <div className="up-table">
              <table>
                <thead><tr><th>PAIR</th><th>HOOK</th><th>POOL ID</th></tr></thead>
                <tbody>
                  {listedPools.map((p) => (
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

        <section className="up-sec" id="v7">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>v7.1 on canonical Uniswap v4</h2></div>
            <p className="up-sec__lede">
              BELL v7.1 moves new pools onto the canonical Uniswap v4 PoolManager behind one shared hook with 24-hour seasoned depth-scaled trade caps.
              All 10 contracts are deployed on chain 4663 and verified on Sourcify (exact match). Use BellSharedLens to list the current v7.1 pool IDs and check whether swaps are open.
            </p>
            <div className="up-table">
              <table>
                <thead><tr><th>CONTRACT</th><th>ROLE</th><th>ADDRESS</th><th>SOURCE</th></tr></thead>
                <tbody>
                  {V7_STACK.map((c) => (
                    <tr key={c.address}>
                      <td><code>{c.name}</code></td>
                      <td>{c.role}</td>
                      <td><a href={`${EXPLORER}/address/${c.address}`} target="_blank" rel="noreferrer">{short(c.address)}</a></td>
                      <td>{c.sourcify ? <a href={`${SOURCIFY}/${c.address}?fields=all`} target="_blank" rel="noreferrer">exact match</a> : 'canonical'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="up-fine depth__note">
              NOT INDEPENDENTLY AUDITED. FULL 10-CONTRACT MANIFEST:{' '}
              <a href="https://github.com/belldex/bell/blob/main/deployments/v7/mainnet-4663.json" target="_blank" rel="noreferrer">deployments/v7/mainnet-4663.json</a>.
            </p>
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
