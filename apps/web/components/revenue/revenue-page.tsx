import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import { CopyCommand } from "@/components/einstein/copy-command";
import proof from "./revenue-proof.json";
import { amount, short, utc, wholeBell } from "./format";
import "../upstairs/upstairs.css";
import "./revenue.css";

/* Every number on this page comes from revenue-proof.json, the copy of evidence/revenue/proof.json that the script writes. */

const REPO = "https://github.com/belldex/bell/blob/main";

const SECTIONS = [
  { id: "top", label: "Revenue", desc: "The total, and who paid it." },
  { id: "flow", label: "Where it comes from", desc: "Two fees count. Nothing else does." },
  { id: "transactions", label: "Transactions", desc: "Every counted fee, linked." },
  { id: "left", label: "After it landed", desc: "What left the fee address." },
  { id: "unclassified", label: "Unclassified", desc: "Shown, never counted." },
  { id: "apart", label: "Not revenue", desc: "Slashes and burned BELL." },
  { id: "addresses", label: "Addresses", desc: "Fee addresses, factories, team wallets." },
  { id: "check", label: "Check it yourself", desc: "Rebuild every number." },
] as const;

type Counted = { source: string; tx: string; block: number; time: string; usdg: string; payer: string; payerTag: string; payerLabel: string | null };
type Transfer = { to?: string; toLabel?: string | null; from?: string; fromLabel?: string | null; tx: string; block: number; time: string; usdg: string };
type Slash = { registry: string; tx: string; time: string; usdgToRewardPool: string; bellBurned: string };
type Burn = { from: string; fromLabel: string | null; tx: string; time: string; bell: string };

const counted = proof.counted as Counted[];
const unclassified = proof.unclassified as Transfer[];
const sentOut = proof.sentOutOfServiceAddress as Transfer[];
const slashes = proof.specialistSlashes as Slash[];
const burns = proof.burns as Burn[];
const t = proof.totals;
const EXPLORER = proof.explorer;

const A = ({ path, children }: { path: string; children: React.ReactNode }) => <a href={`${EXPLORER}/${path}`} target="_blank" rel="noreferrer">{children}</a>;
const Who = ({ address, label }: { address: string; label?: string | null }) => <><A path={`address/${address}`}>{short(address, 8, 4)}</A>{label ? <small className="rv-who">{label}</small> : <small className="rv-who rv-who--none">not on the team list</small>}</>;
const SOURCE: Record<string, string> = { "pool-service-fee": "Pool service fee", "upstairs-block-fee": "Upstairs block fee" };

/** The two fees that count flow to the protocol; swap fees flow to LPs and never reach it. */
function Flow() {
  const box = (x: number, y: number, w: number, title: string, sub: string, kind: "in" | "to" | "no") => (
    <g>
      <rect x={x} y={y} width={w} height="78" rx="14" className={`rv-box rv-box--${kind}`} />
      <text x={x + w / 2} y={y + 33} textAnchor="middle" className="rv-t">{title}</text>
      <text x={x + w / 2} y={y + 56} textAnchor="middle" className="rv-s">{sub}</text>
    </g>
  );
  return (
    <svg viewBox="0 0 1000 380" role="img" aria-label="Pool service fees and Upstairs block fees go to BELL's fee addresses. Swap fees go to liquidity providers.">
      <defs><marker id="rv-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#E27478" /></marker></defs>
      {box(20, 20, 340, "Create a pool", "49 USDG, charged by the factory", "in")}
      {box(20, 150, 340, "Settle a block upstairs", "5 bps of notional, paid by the taker", "in")}
      {box(20, 280, 340, "Swap in a BELL pool", "session fee", "no")}
      <path d="M360 59 C 520 59, 540 100, 680 112" className="rv-line" markerEnd="url(#rv-arrow)" />
      <path d="M360 189 C 520 189, 540 148, 680 136" className="rv-line" markerEnd="url(#rv-arrow)" />
      <path d="M360 319 L 680 319" className="rv-line rv-line--no" markerEnd="url(#rv-arrow)" />
      {box(690, 85, 290, "Protocol fee addresses", "counted as revenue", "to")}
      {box(690, 280, 290, "Liquidity providers", "not protocol revenue", "no")}
      <text x="520" y="305" textAnchor="middle" className="rv-s">never touches the protocol</text>
    </svg>
  );
}

export function RevenuePage() {
  const snapshot = `block ${proof.endBlock.toLocaleString("en-US")}, ${utc(proof.endTime)} UTC`;
  const noOutside = Number(t.outsidePaidUsdg) === 0;
  const burnedBySlash = burns.filter((b) => b.fromLabel);
  return (
    <div className="lp lp--bell up rv" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag"><b>Protocol revenue</b><span>Counted from the chain</span></p>
              <h1>Every fee, <em>on the record.</em></h1>
              <p className="up-lede">Only money received by BELL&apos;s fee addresses counts: the pool service fee and the Upstairs block fee. Each one is listed with its transaction and tagged by who paid it.</p>
              <p className="rv-line-lps">Swap fees go to LPs and are not protocol revenue.</p>
              <div className="up-actions">
                <a className="up-btn up-btn--solid" href="#transactions">See all {counted.length} transactions</a>
                <a className="up-btn" href={`${REPO}/evidence/revenue/proof.json`} target="_blank" rel="noreferrer">proof.json</a>
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />ROBINHOOD CHAIN MAINNET</span>
                <span className="up-chip"><i />USDG ONLY</span>
                <span className="up-chip"><i />SNAPSHOT {utc(proof.endTime).toUpperCase()} UTC</span>
              </div>
            </div>
            <figure className="rv-board">
              <figcaption>TOTAL RECEIVED · {snapshot.toUpperCase()}</figcaption>
              <div className="rv-total"><b>{amount(t.revenueUsdg)}</b><span><img src="/assets/tokens/usdg.png" alt="" width={34} height={34} />USDG</span></div>
              <div className="rv-split">
                <div data-k="outside"><small>PAID BY OUTSIDE USERS</small><b>{amount(t.outsidePaidUsdg)}</b></div>
                <div data-k="team"><small>PAID BY TEAM AND TESTER WALLETS</small><b>{amount(t.teamPaidUsdg)}</b></div>
              </div>
              {noOutside && <p className="rv-flag">No outside user has paid a fee yet. All of this is the team testing its own contracts on mainnet.</p>}
              <dl>
                <div><dt>Pool service fees</dt><dd>{t.poolServiceFees.count} pools · {amount(t.poolServiceFees.usdg)}</dd></div>
                <div><dt>Upstairs block fees</dt><dd>{t.upstairsBlockFees.count} block · {amount(t.upstairsBlockFees.usdg)}</dd></div>
                <div><dt>Sent back out of the service fee address</dt><dd>{amount(t.sentOutOfServiceAddressUsdg)}</dd></div>
              </dl>
            </figure>
          </div>
        </section>

        <section className="up-stats">
          <div className="up-wrap up-stats__grid">
            <div className="up-stat"><b>{t.poolServiceFees.count}</b><small>pools paid the 49 USDG fee</small></div>
            <div className="up-stat"><b>{t.upstairsBlockFees.count}</b><small>Upstairs block paid a fee</small></div>
            <div className="up-stat"><b>{t.poolServiceFees.outsideCount + t.upstairsBlockFees.outsideCount}</b><small>fees paid by outside wallets</small></div>
            <div className="up-stat"><b>{t.unclassifiedCount}</b><small>unclassified transfers, listed, not counted</small></div>
          </div>
        </section>

        <section className="up-sec" id="flow">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Two fees count</h2></div>
            <p className="up-sec__lede">A transfer is counted only when its cause is in the same transaction: a <code>ServiceFeePaid</code> event from a BellPoolFactory, or an Upstairs <code>BlockPrint</code> with a fee. Opening Bell auctions charge nothing.</p>
            <figure className="up-chart" style={{ margin: 0 }}><Flow /><figcaption>THE RULE: NO MATCHING EVENT, NOT COUNTED</figcaption></figure>
          </div>
        </section>

        <section className="up-sec" id="transactions">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Every counted transaction</h2></div>
            <p className="up-sec__lede">Amounts show two decimals, cut off and never rounded up. The file keeps full precision.</p>
            <div className="up-table"><table>
              <thead><tr><th>TIME (UTC)</th><th>SOURCE</th><th>USDG</th><th>PAID BY</th><th>TAG</th><th>TRANSACTION</th></tr></thead>
              <tbody>{counted.map((c) => (
                <tr key={c.tx}><td>{utc(c.time)}</td><td>{SOURCE[c.source]}</td><td className="rv-num">{amount(c.usdg)}</td><td><Who address={c.payer} label={c.payerLabel} /></td><td><span className="rv-tag" data-tag={c.payerTag}>{c.payerTag === "team" ? "TEAM-PAID" : "OUTSIDE"}</span></td><td><A path={`tx/${c.tx}`}>{short(c.tx, 10, 8)}</A></td></tr>
              ))}</tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="left">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>What left the fee address</h2></div>
            <p className="up-sec__lede">Received is not the same as kept. {amount(t.sentOutOfServiceAddressUsdg)} USDG was later sent out of the service fee address, {amount(t.sentOutToTeamWalletsUsdg)} of it to wallets on the team list below. These transfers do not change the revenue count.</p>
            <div className="up-table"><table>
              <thead><tr><th>TIME (UTC)</th><th>USDG</th><th>SENT TO</th><th>TRANSACTION</th></tr></thead>
              <tbody>{sentOut.map((o) => (
                <tr key={o.tx + o.usdg}><td>{utc(o.time)}</td><td className="rv-num">{amount(o.usdg)}</td><td><Who address={o.to!} label={o.toLabel} /></td><td><A path={`tx/${o.tx}`}>{short(o.tx, 10, 8)}</A></td></tr>
              ))}</tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="unclassified">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Unclassified, so not counted</h2></div>
            <p className="up-sec__lede">USDG that reached a fee address without a fee event behind it. The Upstairs fee address is also the deployer wallet, so ordinary team transfers show up here.</p>
            <div className="up-table"><table>
              <thead><tr><th>TIME (UTC)</th><th>USDG</th><th>FROM</th><th>INTO</th><th>TRANSACTION</th></tr></thead>
              <tbody>{unclassified.map((u) => (
                <tr key={u.tx + u.usdg}><td>{utc(u.time)}</td><td className="rv-num">{amount(u.usdg)}</td><td><Who address={u.from!} label={u.fromLabel} /></td><td><A path={`address/${u.to}`}>{short(u.to!, 8, 4)}</A></td><td><A path={`tx/${u.tx}`}>{short(u.tx, 10, 8)}</A></td></tr>
              ))}</tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="apart">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Kept apart: not revenue</h2></div>
            <div className="up-claims rv-apart">
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">S</span><h3>Specialist slashes, USDG part</h3>
                <p><b className="rv-big">{amount(t.specialistRewardPoolUsdg)} USDG</b> went into a Specialist reward pool. It is a pool for Specialists, not protocol income.</p>
                {slashes.map((s) => <p key={s.tx}>{utc(s.time)} · {wholeBell(s.bellBurned)} BELL burned · <A path={`tx/${s.tx}`}>{short(s.tx, 10, 8)}</A></p>)}
              </article>
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">B</span><h3>$BELL burned</h3>
                <p><b className="rv-big">{wholeBell(t.bellBurned)} BELL</b> sent to a burn address since mainnet. A burn is not income, and no value is put on it here.</p>
                {burns.map((b) => <p key={b.tx + b.bell}>{utc(b.time)} · {wholeBell(b.bell)} BELL · from <A path={`address/${b.from}`}>{short(b.from, 8, 4)}</A>{b.fromLabel ? ` (${b.fromLabel})` : ""} · <A path={`tx/${b.tx}`}>tx</A></p>)}
                {burns.length > burnedBySlash.length && <p>Senders without a label are not on the team list. This page makes no claim about who they are.</p>}
              </article>
            </div>
          </div>
        </section>

        <section className="up-sec" id="addresses">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Addresses</h2></div>
            <div className="up-table"><table>
              <thead><tr><th>FEE ADDRESS</th><th>RECEIVES</th></tr></thead>
              <tbody>{proof.feeAddresses.map((f) => <tr key={f.address}><td><A path={`address/${f.address}`}>{f.address}</A></td><td className="rv-wrap">{f.role}</td></tr>)}</tbody>
            </table></div>
            <div className="rv-cols">
              <div>
                <h3>Pool factories ({proof.factories.length})</h3>
                <ul>{proof.factories.map((f) => <li key={f.address}><A path={`address/${f.address}`}>{short(f.address, 10, 8)}</A><small>{proof.pools.filter((p) => p.factory === f.address).length} pools</small></li>)}</ul>
              </div>
              <div>
                <h3>Team and tester wallets ({proof.teamWallets.length})</h3>
                <ul>{proof.teamWallets.map((w) => <li key={w.address}><A path={`address/${w.address}`}>{short(w.address, 10, 8)}</A><small>{w.label}</small></li>)}</ul>
              </div>
            </div>
          </div>
        </section>

        <section className="up-sec" id="check">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Check it yourself</h2></div>
            <p className="up-sec__lede">One script with no keys and no installed packages rebuilds this snapshot from the public RPC and compares it byte for byte. The public endpoint limits the request rate, so a run takes several minutes.</p>
            <CopyCommand command={"git clone https://github.com/belldex/bell && cd bell\nnode scripts/revenue/verify-revenue.mjs"} />
            <p className="up-sec__lede">Snapshot: {snapshot}. The numbers are true as of that block only.</p>
            <ul className="rv-limits">
              <li>The team and tester tag comes from a list the team publishes. A wallet that is not on it is tagged outside.</li>
              <li>A fee received is counted even if the money was later sent out again. The outgoing transfers are listed above.</li>
              <li>No other token is converted and no dollar value is estimated.</li>
              <li>BELL has not been independently audited.</li>
            </ul>
          </div>
        </section>
      </main>
    </div>
  );
}
