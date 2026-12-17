import { CopyCommand } from '@/components/einstein/copy-command';
import snapshot from './depth.json';
import history from './depth-history.json';
import volume from './volume.json';

type Move = { raw: string; usdg: string; reachable: boolean };
type PoolDepth = {
  pair: string; priceUsdgPerStock: number | null; activeLiquidity: string; perTradeCapUsdg: string;
  depth: { buy1: Move; sell1: Move; buy5: Move; sell5: Move };
};
type Row = { date: string; block: number; pools: Record<string, { buy1: string; sell1: string }> };

const pools = snapshot.pools as unknown as PoolDepth[];
const days = (history as unknown as Row[]).slice(-14).reverse();
const EXPLORER = 'https://robinhoodchain.blockscout.com';

const empty = (p: PoolDepth) => p.activeLiquidity === '0';
const num = (m: Move) => Number(m.usdg);
const thinner = (p: PoolDepth) => Math.min(num(p.depth.buy1), num(p.depth.sell1));
const usd = (n: number) => (n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 }) : n >= 1 ? n.toFixed(2) : n.toPrecision(3).replace(/\.?0+$/, ''));

/** One bar of the ladder. Width is a share of the pool's own largest figure, so the shape reads at any size. */
function Bar({ side, label, move, max }: { side: 'down' | 'up'; label: string; move: Move; max: number }) {
  const share = max > 0 ? Math.max(num(move) / max, 0.02) : 0;
  return (
    <li className={`dp-bar dp-bar--${side}`} style={{ ['--w' as string]: `${(share * 100).toFixed(1)}%` }}>
      <span className="dp-bar__tag">{label}</span>
      <i aria-hidden="true" />
      <b>{move.usdg}{move.reachable ? '' : ' *'}</b>
    </li>
  );
}

export function DepthPanel() {
  const anyShort = pools.some((p) => !empty(p) && Object.values(p.depth).some((m) => !m.reachable));
  return (
    <section className="up-sec dp" id="depth">
      <div className="up-wrap">
        <div className="up-sec__head"><h2>Depth today</h2></div>
        <p className="up-sec__lede">
          How much USDG it takes to move each pool's price, read from the pool's own liquidity at block{' '}
          <a href={`${EXPLORER}/block/${snapshot.block}`} target="_blank" rel="noreferrer">{snapshot.block.toLocaleString('en-US')}</a>{' '}
          ({snapshot.time.slice(0, 16).replace('T', ' ')} UTC). It refreshes once a day and counts every position in the pool, the team's included.
          It is depth, not trading volume.
        </p>

        <div className="dp-grid">
          {pools.map((p) => {
            const max = Math.max(num(p.depth.buy5), num(p.depth.sell5), num(p.depth.buy1), num(p.depth.sell1));
            return (
              <article className="dp-card" data-empty={empty(p)} key={p.pair} aria-label={`${p.pair} depth`}>
                <header className="dp-card__head">
                  <h3>{p.pair}</h3>
                  <span>{empty(p) || p.priceUsdgPerStock === null ? 'no price' : `${p.priceUsdgPerStock.toLocaleString('en-US', { maximumFractionDigits: 2 })} USDG`}</span>
                </header>

                {empty(p) ? (
                  <div className="dp-none">
                    <b>No liquidity at the current price</b>
                    <p>Nothing in this pool can take a swap right now, so there is no depth to route against.</p>
                  </div>
                ) : (
                  <>
                    <p className="dp-hero">
                      <b>{usd(thinner(p))}</b>
                      <small>USDG moves the price 1%<br />on the thinner side</small>
                    </p>
                    <div className="dp-ladder">
                      <p className="dp-ladder__axis"><span>Price down</span><span>Price up</span></p>
                      <div className="dp-ladder__cols">
                        <ul className="dp-side dp-side--down" aria-label="Selling side, USDG worth sold">
                          <Bar side="down" label="5%" move={p.depth.sell5} max={max} />
                          <Bar side="down" label="1%" move={p.depth.sell1} max={max} />
                        </ul>
                        <span className="dp-ladder__spine" aria-hidden="true" />
                        <ul className="dp-side dp-side--up" aria-label="Buying side, USDG in">
                          <Bar side="up" label="5%" move={p.depth.buy5} max={max} />
                          <Bar side="up" label="1%" move={p.depth.buy1} max={max} />
                        </ul>
                      </div>
                    </div>
                  </>
                )}

                <dl className="dp-card__foot">
                  <div><dt>Base trade cap</dt><dd>{empty(p) ? '—' : `${p.perTradeCapUsdg} USDG`}</dd></div>
                </dl>
              </article>
            );
          })}
        </div>

        <p className="up-fine depth__note">
          USDG, BEFORE FEES. LEFT IS THE STOCK AMOUNT SOLD, VALUED IN USDG; RIGHT IS USDG PUT IN. {anyShort ? '* THE POOL RUNS OUT OF LIQUIDITY BEFORE THAT PRICE, SO THIS IS ALL IT CAN TAKE. ' : ''}
          DEPTH MODELS PRICE IMPACT. LEGACY CAPS ARE FIXED AT CREATION. V7.1 CAPS CAN GROW AFTER 24 HOURS OF OBSERVED DEPTH. SESSION RULES AND REMAINING LIMITS CAN REDUCE MAXIMUM INPUT TO ZERO. CHECK A LIVE QUOTE.
        </p>

        <h3 className="dp-vol__title">Swaps in the last {volume.days} days</h3>
        <div className="up-table">
          <table>
            <thead><tr><th>POOL</th><th>SWAPS</th><th>USDG TRADED</th><th>OUTSIDE USDG</th></tr></thead>
            <tbody>
              {volume.byPool.map(row => (
                <tr key={row.poolManager + row.poolId}>
                  <td><a href={`/swap/?poolId=${row.poolId}`}>{row.pair}</a></td>
                  <td>{row.swaps}</td><td>{row.usdg}</td><td>{row.outsideUsdg}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3 className="dp-vol__title">Across all pools</h3>
        <div className="up-table">
          <table>
            <thead><tr><th>WALLETS</th><th>SWAPS</th><th>USDG TRADED</th></tr></thead>
            <tbody>
              <tr><td>Outside ({volume.uniqueOutsideWallets} wallet{volume.uniqueOutsideWallets === 1 ? '' : 's'})</td><td>{volume.totals.outside.swaps}</td><td>{volume.totals.outside.usdg}</td></tr>
              <tr><td>Team and linked</td><td>{volume.totals.team.swaps + volume.totals.linked.swaps}</td><td>{(Number(volume.totals.team.usdg) + Number(volume.totals.linked.usdg)).toLocaleString('en-US', { maximumFractionDigits: 6 })}</td></tr>
            </tbody>
          </table>
        </div>
        <p className="up-fine depth__note">THROUGH {volume.time.slice(0, 16).replace('T', ' ')} UTC · BLOCK {volume.headBlock.toLocaleString('en-US')} · BEFORE FEES. OUTSIDE MEANS NOT ON OUR TEAM LIST AND NO DIRECT USDG OR STOCK-TOKEN TRANSFER WITH A TEAM WALLET; WHERE A WALLET GOT ITS ETH IS NOT TRACED.</p>

        {days.length > 1 && (
          <details className="dp-days">
            <summary>Daily readings, last {days.length} days</summary>
            <div className="up-table">
              <table>
                <thead><tr><th>DATE</th>{pools.map((p) => <th key={p.pair}>{p.pair} UP 1%</th>)}{pools.map((p) => <th key={`${p.pair}d`}>{p.pair} DOWN 1%</th>)}</tr></thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d.date}>
                      <td>{d.date}</td>
                      {pools.map((p) => <td key={p.pair}>{d.pools[p.pair]?.buy1 ?? '—'}</td>)}
                      {pools.map((p) => <td key={`${p.pair}d`}>{d.pools[p.pair]?.sell1 ?? '—'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}

        <p className="up-sec__lede">Rebuild this reading from the same block with a public archive RPC. No keys.</p>
        <CopyCommand command="node scripts/integrations/depth-snapshot.mjs --verify" />
      </div>
    </section>
  );
}
