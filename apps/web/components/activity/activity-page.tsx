import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import "../upstairs/upstairs.css";
import "../v5/v5.css";
import "../nest/nest.css";
import "./activity.css";
import feed from "./feed.json";
import { ActivityTable, type Row } from "./activity-table";

const EXPLORER = "https://robinhoodchain.blockscout.com";
const REPO = "https://github.com/belldex/bell/blob/main";

const SECTIONS = [
  { id: "top", label: "Activity", desc: "Latest swaps in the BELL pools." },
  { id: "days", label: "By day", desc: "Swaps and USDG per day." },
  { id: "swaps", label: "Swaps", desc: "One row per swap." },
  { id: "how", label: "How to read it", desc: "Where the numbers come from." },
] as const;

const fmt = (iso: string) => new Date(iso).toISOString().replace("T", " ").slice(0, 16) + " UTC";

export function ActivityPage() {
  const rows = feed.rows as Row[];
  const daily = feed.daily as { day: string; swaps: number; wallets: number; usdg: string }[];
  const maxUsdg = Math.max(1, ...daily.map((d) => Number(d.usdg)));
  const wallets = new Set(rows.map((r) => r.wallet)).size;
  const usdgTotal = rows.reduce((s, r) => s + Number(r.usdg), 0);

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
                The latest swaps in BELL&apos;s stock-token pools on Robinhood Chain, taken straight from the PoolManager&apos;s Swap events. Each row links to its transaction.
              </p>
              <p className="ac-asof">Last read {fmt(feed.time)} · block {feed.headBlock.toLocaleString("en-US")}</p>
            </div>
            <dl className="ac-stats">
              <div><dt>Swaps, last {feed.days} days</dt><dd>{feed.totalSwapsInWindow}</dd></div>
              <div><dt>Wallets in the rows below</dt><dd>{wallets}</dd></div>
              <div><dt>USDG in the rows below</dt><dd>{usdgTotal.toLocaleString("en-US", { maximumFractionDigits: 0 })}</dd></div>
            </dl>
          </div>
        </section>

        <section className="up-sec" id="days">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>By day</h2></div>
            <div className="ac-days">
              {daily.map((d, i) => (
                <div className="ac-day" key={d.day} data-lp-reveal style={{ transitionDelay: `${i * 40}ms` }}>
                  <span className="ac-day__d">{d.day.slice(5)}</span>
                  <span className="ac-day__bar"><i style={{ width: `${Math.max(3, (Number(d.usdg) / maxUsdg) * 100)}%` }} /></span>
                  <span className="ac-day__n"><b>{d.swaps}</b> swaps · {d.wallets} wallets · {Number(d.usdg).toLocaleString("en-US")} USDG</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="up-sec" id="swaps">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Swaps</h2></div>
            <ActivityTable rows={rows} explorer={EXPLORER} />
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
              <div><dt>Updates</dt><dd>Refreshed once a day by a public workflow that commits the file. The &quot;last read&quot; time above is the time of the data, not of your visit.</dd></div>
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
