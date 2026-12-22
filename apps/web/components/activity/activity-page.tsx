import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import "../upstairs/upstairs.css";
import "../v5/v5.css";
import "../nest/nest.css";
import "./activity.css";
import feed from "./feed.json";
import { ActivityTable, type Row } from "./activity-table";
import { SessionDial } from "./session-dial";
import { CountUp } from "./count-up";
import { etDay, etFull, inSession } from "./et";

const EXPLORER = "https://robinhoodchain.blockscout.com";
const REPO = "https://github.com/belldex/bell/blob/main";

const SECTIONS = [
  { id: "top", label: "Activity", desc: "Latest swaps in the BELL pools." },
  { id: "days", label: "By day", desc: "Buys and sells per day." },
  { id: "swaps", label: "Swaps", desc: "One row per swap." },
  { id: "how", label: "How to read it", desc: "Where the numbers come from." },
] as const;

const ago = (iso: string, asOf: string) => {
  const s = Math.max(0, (Date.parse(asOf) - Date.parse(iso)) / 1000);
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function ActivityPage() {
  const rows = feed.rows as Row[];
  const wallets = new Set(rows.map((r) => r.wallet)).size;
  const usdgTotal = rows.reduce((s, r) => s + Number(r.usdg), 0);
  const inSess = rows.filter((r) => inSession(r.time)).length;

  /* buys and sells per day, from the rows */
  const days = new Map<string, { buy: number; sell: number }>();
  for (const r of rows) {
    const d = etDay(r.time);
    const e = days.get(d) ?? { buy: 0, sell: 0 };
    e[r.side] += Number(r.usdg);
    days.set(d, e);
  }
  /* every day in the window, including days with no swaps, so quiet days show as empty */
  const times = rows.map((r) => Date.parse(r.time));
  const dayList: [string, { buy: number; sell: number }][] = [];
  for (let t = Math.min(...times); etDay(t) <= etDay(Math.max(...times)) || dayList.length === 0; t += 6 * 3600000) {
    const d = etDay(t);
    if (!dayList.some(([k]) => k === d)) dayList.push([d, days.get(d) ?? { buy: 0, sell: 0 }]);
    if (t > Math.max(...times) + 86400000) break;
  }
  const maxSide = Math.max(1, ...dayList.flatMap(([, v]) => [v.buy, v.sell]));
  const tape = rows.slice(0, 14);

  return (
    <div className="lp lp--bell up v5 nest ac" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap ac-hero">
            <div>
              <p className="ac-kicker">Activity · read from the chain</p>
              <h1>Every swap, <em>one row each.</em></h1>
              <p className="ac-lede">
                The latest swaps in BELL&apos;s stock-token pools on Robinhood Chain, taken straight from the PoolManager&apos;s Swap events. The dial shows when in the trading day each swap happened. Click a wallet to filter, open any transaction.
              </p>
              <dl className="ac-stats">
                <div><dd><CountUp to={feed.totalSwapsInWindow} /></dd><dt>swaps in {feed.days} days</dt></div>
                <div><dd><CountUp to={wallets} /></dd><dt>wallets</dt></div>
                <div><dd><CountUp to={Math.round(usdgTotal)} /></dd><dt>USDG traded</dt></div>
                <div><dd><CountUp to={inSess} /><small>/{rows.length}</small></dd><dt>inside US session</dt></div>
              </dl>
              <p className="ac-asof">Last read {etFull(feed.time)} ET (US Eastern) · block {feed.headBlock.toLocaleString("en-US")}</p>
            </div>
            <figure className="ac-dialwrap" style={{ margin: 0 }}>
              <SessionDial rows={rows} explorer={EXPLORER} asOf={feed.time} />
            </figure>
          </div>
        </section>

        <div className="ac-ticker" aria-hidden="true">
          <div className="ac-ticker__track">
            {[0, 1].map((k) => (
              <div className="ac-ticker__set" key={k}>
                {tape.map((r) => (
                  <span key={`${k}${r.tx}`}><b className={`ac-side ac-side--${r.side}`}>{r.side}</b> {r.usdg} USDG <em>{r.pair}</em> {short(r.wallet)} <small>{ago(r.time, feed.time)}</small></span>
                ))}
              </div>
            ))}
          </div>
        </div>

        <section className="up-sec" id="days">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Buys and sells by day</h2></div>
            <div className="ac-cols" role="img" aria-label="USDG bought above the line and sold below it, per day">
              {dayList.map(([d, v], i) => (
                <div className="ac-col" key={d} data-lp-reveal style={{ transitionDelay: `${i * 50}ms` }}>
                  <div className="ac-col__up"><i style={{ height: `${(v.buy / maxSide) * 100}%`, minHeight: v.buy > 0 ? 2 : 0 }} title={`${v.buy.toFixed(1)} USDG bought`} /></div>
                  <div className="ac-col__down"><i style={{ height: `${(v.sell / maxSide) * 100}%`, minHeight: v.sell > 0 ? 2 : 0 }} title={`${v.sell.toFixed(1)} USDG sold`} /></div>
                  <span className="ac-col__d">{d}</span>
                  <span className="ac-col__n">{(v.buy + v.sell).toFixed(0)}</span>
                </div>
              ))}
            </div>
            <p className="ac-cap">Green is USDG paid in buys, red is USDG received in sells. The number under each day is the total USDG traded. Days run in US Eastern time.</p>
          </div>
        </section>

        <section className="up-sec" id="swaps">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Swaps</h2></div>
            <ActivityTable rows={rows} explorer={EXPLORER} asOf={feed.time} />
          </div>
        </section>

        <section className="up-sec" id="how" style={{ paddingBottom: 110 }}>
          <div className="up-wrap">
            <div className="up-sec__head"><h2>How to read it</h2></div>
            <dl className="ac-notes">
              <div><dt>Source</dt><dd>The PoolManager Swap event for each BELL pool, read from the public chain. The same data anyone can pull from an RPC; nothing here comes from a private server.</dd></div>
              <div><dt>Side</dt><dd><b>Buy</b> means the wallet paid USDG and received the stock token. <b>Sell</b> is the reverse.</dd></div>
              <div><dt>USDG</dt><dd>The USDG leg of the swap, before fees. The stock amount is the token leg.</dd></div>
              <div><dt>Wallet</dt><dd>The sender of the transaction. It is labelled <b>team</b> only when it is on BELL&apos;s own wallet list. Every other wallet is just a wallet: this page does not claim any of them is independent, and it does not trace where a wallet got its funds.</dd></div>
              <div><dt>Updates</dt><dd>Refreshed once a day by a public workflow that commits the file. All times on this page are US Eastern (ET), the market's own clock. The &quot;last read&quot; time above is the time of the data, not of your visit.</dd></div>
            </dl>
            <div className="ac-links">
              <a className="up-btn" href={`${REPO}/scripts/activity/activity-feed.mjs`} target="_blank" rel="noreferrer">activity-feed.mjs</a>
              <a className="up-btn" href={`${REPO}/evidence/activity/feed.json`} target="_blank" rel="noreferrer">feed.json</a>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
