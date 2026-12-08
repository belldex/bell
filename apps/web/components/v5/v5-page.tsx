import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import { CopyCommand } from "@/components/einstein/copy-command";
import proof from "./v5-proof.json";
import "../upstairs/upstairs.css";
import "./v5.css";

const REPO = "https://github.com/belldex/bell/blob/main";
const EXPLORER = proof.chain.explorer;

const SECTIONS = [
  { id: "top", label: "v5", desc: "Closing Bell and the full session." },
  { id: "day", label: "The day", desc: "One trading day, open to close." },
  { id: "session", label: "A session", desc: "NVDA, link by link." },
  { id: "spec", label: "Closing Bell", desc: "The auction and its rules." },
  { id: "close", label: "The close", desc: "What gets written onchain." },
  { id: "wiring", label: "The parts", desc: "What reads or writes the close." },
  { id: "decisions", label: "Decisions", desc: "What was decided, and the evidence." },
  { id: "claims", label: "Claims", desc: "Nine claims, replayed from the chain." },
  { id: "limits", label: "Honest limits", desc: "What v5 does not do." },
] as const;

type Verdict = "PASS" | "PARTIAL" | "PENDING" | "FAIL";
type Close = { stock: string; tradingDay: number; source: string; price: string; matchedVolume: string; referencePrice: string; orders: number; owners: number; block: number; tx: string };
const replay = proof.replay as Record<string, { verdict: Verdict; note: string }>;
const closes = proof.closes as Close[];
const deployed = proof.deployments !== null;
const passed = Object.values(replay).filter((r) => r.verdict === "PASS").length;
const total = proof.claims.length;
const STATUS: Record<Verdict, string> = { PASS: "PROVEN", PARTIAL: "PARTLY PROVEN", PENDING: "PENDING", FAIL: "FAILED" };
const day = (d: number) => `${String(d).slice(0, 4)}-${String(d).slice(4, 6)}-${String(d).slice(6)}`;
const short = (v: string, a = 8, b = 6) => `${v.slice(0, a)}…${v.slice(-b)}`;
const A = ({ path, children }: { path: string; children: React.ReactNode }) => <a href={`${EXPLORER}/${path}`} target="_blank" rel="noreferrer">{children}</a>;

/** One trading day, 04:00 to 20:00 ET, with the five parts as lanes. The close is written once, at 16:00, and carries on as the reference. */
function TradingDay() {
  const x = (h: number) => 40 + (h - 4) * 57.5;
  const rows = [78, 148, 218, 288, 358]; // the baseline of each lane label; its bar sits below
  const label = (i: number, text: string) => <text x="40" y={rows[i]} className="v5-lane">{text}</text>;
  const bar = (i: number) => rows[i] + 12;
  return (
    <svg viewBox="0 0 1060 430" role="img" aria-label="One BELL trading day from 04:00 to 20:00 Eastern: Opening Bell, the floor, Upstairs, the Specialist and Closing Bell, which writes the close at 16:00">
      <defs><marker id="v5-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#E27478" /></marker></defs>
      {[4, 6, 8, 10, 12, 14, 16, 18, 20].map((h) => <g key={h}><line x1={x(h)} x2={x(h)} y1="40" y2="400" className="v5-grid" /><text x={x(h)} y="28" textAnchor="middle" className="v5-hour">{String(h).padStart(2, "0")}:00</text></g>)}
      {label(0, "OPENING BELL")}
      <rect x="40" y={bar(0)} width="14" height="28" rx="3" className="v5-fill" />
      <text x="66" y={bar(0) + 19} className="v5-note">cleared before the first open session, one price, no fee</text>
      {label(1, "THE FLOOR · SESSION FEES")}
      <rect x={x(4)} y={bar(1)} width={x(9.5) - x(4)} height="28" rx="4" className="v5-seg v5-seg--pre" /><text x={(x(4) + x(9.5)) / 2} y={bar(1) + 19} textAnchor="middle" className="v5-seg-t">PRE</text>
      <rect x={x(9.5)} y={bar(1)} width={x(16) - x(9.5)} height="28" rx="4" className="v5-seg v5-seg--reg" /><text x={(x(9.5) + x(16)) / 2} y={bar(1) + 19} textAnchor="middle" className="v5-seg-t">REGULAR</text>
      <rect x={x(16)} y={bar(1)} width={x(20) - x(16)} height="28" rx="4" className="v5-seg v5-seg--post" /><text x={(x(16) + x(20)) / 2} y={bar(1) + 19} textAnchor="middle" className="v5-seg-t">POST</text>
      {label(2, "UPSTAIRS · BLOCKS BESIDE THE FLOOR")}
      <rect x={x(4)} y={bar(2)} width={x(20) - x(4)} height="28" rx="4" className="v5-block" /><text x={x(4) + 14} y={bar(2) + 19} className="v5-seg-t">block trades in every open session, never while CLOSED</text>
      {label(3, "SPECIALIST · D1 OPEN · D2 FLOOR · D3 CLOSE")}
      <line x1={x(4)} x2={x(20)} y1={bar(3) + 14} y2={bar(3) + 14} className="v5-thin" />
      <circle cx="47" cy={bar(3) + 14} r="6" className="v5-dot" />
      <circle cx={x(15.92)} cy={bar(3) + 14} r="7" className="v5-dot v5-dot--new" />
      <text x={x(15.92) - 16} y={bar(3) + 6} textAnchor="end" className="v5-note">D3 (new): a buy and a sell in the close</text>
      {label(4, "CLOSING BELL")}
      <rect x={x(15 + 50 / 60)} y={bar(4)} width={x(16) - x(15 + 50 / 60)} height="28" rx="3" className="v5-window" />
      <text x={x(15 + 50 / 60) - 10} y={bar(4) + 19} textAnchor="end" className="v5-note">15:50 to 16:00 ET: escrowed limit orders</text>
      <line x1={x(16)} x2={x(16)} y1="40" y2="400" className="v5-close" />
      <path d={`M${x(16)} ${bar(4) + 14} L${x(20) + 8} ${bar(4) + 14}`} className="v5-ref" markerEnd="url(#v5-arrow)" />
      <text x={x(16) + 10} y={bar(4) + 4} className="v5-note v5-note--bright">reference until the next open</text>
    </svg>
  );
}

type Step = { date?: string; tx?: string } | null;

/** One NVDA session as the brief asks for it. The parts happened on different days, and each row says which. */
function SessionTimeline() {
  const s = (proof as { session?: null | { opening: Step & { price: string }; floorFeesBps: Record<string, number>; upstairs: Step & { price: string; shares: string }; specialist: Step; close: Step & { price: string; source: string } } }).session;
  if (!s) return null;
  const usd = (v: string) => `${Number(v).toFixed(2)} USDG`;
  const on = (d?: string) => (d ? (/^d{8}$/.test(d) ? day(Number(d)) : d.slice(0, 10)) : "not yet");
  const rows = [
    { name: "Opening Bell", what: s.opening ? `Cleared at ${usd(s.opening.price)}` : "No cleared open yet", step: s.opening },
    { name: "The floor", what: Object.entries(s.floorFeesBps).map(([k, v]) => `${k} ${v} bps`).join(" · "), step: null },
    { name: "Upstairs", what: s.upstairs ? `Block of ${Number(s.upstairs.shares)} NVDA at ${usd(s.upstairs.price)}` : "No print yet", step: s.upstairs },
    { name: "Specialist", what: s.specialist ? "Assigned on registry V2, scored on the close" : "Not assigned yet", step: s.specialist },
    { name: "Closing Bell", what: !s.close ? "No close yet" : s.close.source === "NO_CLOSE" ? "No close: the book was empty, and that is what was recorded" : `${s.close.source} at ${usd(s.close.price)}`, step: s.close },
  ];
  return (
    <section className="up-sec" id="session">
      <div className="up-wrap">
        <div className="up-sec__head"><h2>A session, link by link: NVDA</h2></div>
        <p className="up-sec__lede">Each part with its latest transaction on mainnet. They did not all happen on one day yet, so every row carries its own date.</p>
        <div className="up-table"><table>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name}><td>{r.name}</td><td className="v5-wrap">{r.what}</td><td>{r.step === null && r.name === "The floor" ? "policy" : on(r.step?.date)}</td><td>{r.step?.tx ? <A path={`tx/${r.step.tx}`}>transaction</A> : ""}</td></tr>
              ))}
            </tbody>
        </table></div>
      </div>
    </section>
  );
}

export function V5Page() {
  return (
    <div className="lp lp--bell up v5" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag"><b>BELL v5</b><span>Closing Bell and the full session</span></p>
              <h1>The market opens. The market closes. <em>Onchain.</em></h1>
              <p className="up-lede">Onchain stock tokens have no close, only the last swap. Closing Bell is an auction at the end of every regular session: escrowed orders, one price, and the result written onchain as the stock&apos;s official close for anything that wants to read it.</p>
              <div className="up-actions">
                <a className="up-btn up-btn--solid" href="#day">See the trading day</a>
                <a className="up-btn" href={`${REPO}/evidence/v5/proof.json`} target="_blank" rel="noreferrer">proof.json</a>
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />{deployed ? "DEPLOYED ON MAINNET" : "BUILT AND TESTED, NOT DEPLOYED"}</span>
                <span className="up-chip"><i />{passed} OF {total} CLAIMS PROVEN</span>
                <span className="up-chip"><i />NO OWNER, NO PROXY</span>
              </div>
            </div>
            <figure className="up-art v5-art" style={{ margin: 0 }}>
              <span className="up-art__badge">CLOSING BELL · {deployed ? "LIVE" : "NOT LIVE YET"}</span>
              <div className="v5-board">
                <small>CLAIMS PROVEN ON MAINNET</small>
                <b>{passed}<span>/{total}</span></b>
                <ul>
                  <li><span>Closing auctions on mainnet</span><em>{deployed ? "NVDA, ANT" : "none yet"}</em></li>
                  <li><span>Closes recorded</span><em>{closes.length}</em></li>
                  <li><span>Window</span><em>15:50 to 16:00 ET</em></li>
                  <li><span>Fee</span><em>none</em></li>
                </ul>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="day">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>One trading day</h2></div>
            <p className="up-sec__lede">Five parts, one day. Opening Bell prices the open. The floor trades all day under session fees, and Upstairs settles blocks beside it. The Specialist answers for the open, the floor and now the close. Closing Bell ends the regular session and writes the close.</p>
            <figure className="up-chart" style={{ margin: 0 }}><TradingDay /><figcaption>ONE WEEKDAY, EASTERN TIME. THE FLOOR STAYS OPEN DURING THE CLOSING WINDOW, AS ON NASDAQ.</figcaption></figure>
          </div>
        </section>

        <SessionTimeline />

        <section className="up-sec" id="spec">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Closing Bell, as built</h2></div>
            <p className="up-sec__lede">It follows the Opening Bell engine: escrow, uniform maximum-volume clearing, no solver, no oracle in the clearing, no fee. Each rule below is in the contract and in its tests.</p>
            <div className="up-table"><table>
              <thead><tr><th>ITEM</th><th>RULE</th></tr></thead>
              <tbody>
                <tr><td>Order window</td><td className="v5-wrap">The 10 minutes before the REGULAR session ends, read from the signed calendar. A half day closes at 13:00 ET, so its window is 12:50 to 13:00.</td></tr>
                <tr><td>Orders</td><td className="v5-wrap">Escrowed limit orders only, buy or sell, at or above the minimum size. Up to 25 per cycle. No market-on-close in v1.</td></tr>
                <tr><td>Price band</td><td className="v5-wrap">Every limit must sit within 150 bps of the reference read when the first order of the cycle arrives, not at the close. If the reference is missing or stale there is no window and no order is accepted.</td></tr>
                <tr><td>Clearing</td><td className="v5-wrap">At the close, the one price that matches the most volume, the lowest of equals. Unfilled amounts are refunded in full.</td></tr>
                <tr><td>Settling</td><td className="v5-wrap">Anyone can settle after the close, until a 15 minute timeout. After the timeout anyone can open refunds, and that writes a flagged day instead of nothing.</td></tr>
                <tr><td>The floor</td><td className="v5-wrap">Never blocked. The auction is not bound to the pool and only reads its price.</td></tr>
                <tr><td>Fee</td><td className="v5-wrap">None.</td></tr>
              </tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="close">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>The onchain close</h2></div>
            <p className="up-sec__lede">One print per stock per trading day in the <code>CloseRegistry</code>, readable by any contract. The source says what the price is, and only <code>AUCTION</code> is a real close.</p>
            <div className="up-claims v5-sources">
              <article className="up-claim" data-v="PASS"><span className="up-claim__id">AUCTION</span><h3>The book cleared</h3><p>A real close, set by real orders at one price. This is what Upstairs and the Specialist rely on.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">FALLBACK_TWAP</span><h3>Empty or no cross</h3><p>The time-weighted average of at least three pool samples taken in the window. Flagged, and never used as a close.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">HALTED</span><h3>Halted at the close</h3><p>No clearing, every order refunded. The price is the last reference before the window.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">NO_CLOSE</span><h3>Nothing to claim</h3><p>Nothing cleared and too few samples, or the settle was missed. This value is an addition to the brief: an empty day never passes for a close.</p></article>
            </div>
            {proof.deployments && (
              <div className="up-table" style={{ marginBottom: 28 }}><table>
                <thead><tr><th>CONTRACT</th><th>ADDRESS</th><th>SOURCIFY</th></tr></thead>
                <tbody>
                  <tr><td>CloseRegistry</td><td><A path={`address/${proof.deployments.closeRegistry}`}>{proof.deployments.closeRegistry}</A></td><td>match</td></tr>
                  {Object.entries(proof.deployments.auctions as Record<string, string>).map(([stock, address]) => <tr key={stock}><td>BellClosingAuction {stock}</td><td><A path={`address/${address}`}>{address}</A></td><td>match</td></tr>)}
                  {proof.deployments.specialistV2 && <tr><td>SpecialistRegistryV2 (test instance, one day epochs)</td><td><A path={`address/${proof.deployments.specialistV2}`}>{proof.deployments.specialistV2}</A></td><td>match</td></tr>}
                  {proof.deployments.upstairsV11 && <tr><td>UpstairsSettlementV11</td><td><A path={`address/${proof.deployments.upstairsV11}`}>{proof.deployments.upstairsV11}</A></td><td>match</td></tr>}
                </tbody>
              </table></div>
            )}
            {closes.length > 0 && (
              <div className="up-table" style={{ marginTop: 28 }}><table>
                <thead><tr><th>DAY</th><th>STOCK</th><th>SOURCE</th><th>PRICE</th><th>VOLUME</th><th>ORDERS</th><th>WALLETS</th><th>TX</th></tr></thead>
                <tbody>{closes.map((c) => <tr key={c.tx}><td>{day(c.tradingDay)}</td><td>{c.stock}</td><td>{c.source}</td><td className="v5-num">{Number(c.price).toFixed(2)}</td><td className="v5-num">{Number(c.matchedVolume).toFixed(4)}</td><td>{c.orders}</td><td>{c.owners}</td><td><A path={`tx/${c.tx}`}>{short(c.tx, 10, 8)}</A></td></tr>)}</tbody>
              </table></div>
            )}
          </div>
        </section>

        <section className="up-sec" id="wiring">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>What reads the close</h2></div>
            <div className="up-table"><table>
              <thead><tr><th>PART</th><th>CHANGE IN V5</th><th>STATE</th></tr></thead>
              <tbody>
                <tr><td>Specialist</td><td className="v5-wrap">New duty D3: a buy and a sell in every closing cycle, within 150 bps of the clearing price. Pass line 4 of 5. A new registry version; the existing test registries stay as they are.</td><td>{proof.deployments?.specialistV2 ? "Deployed (test instance), 52 tests" : "Built, 52 tests"}</td></tr>
                <tr><td>Upstairs</td><td className="v5-wrap">Version 1.1 uses the latest AUCTION close as its reference outside REGULAR when Chainlink has no fresh answer, so ANT can trade after hours. Blocks still cannot fill while CLOSED. Version 1 stays live.</td><td>{proof.deployments?.upstairsV11 ? "Deployed, 46 tests" : "Built, 46 tests"}</td></tr>
                <tr><td>Opening Bell</td><td className="v5-wrap">Not linked to the close. The live opening auction has no price band at all and cannot be changed, so a linked open needs a new contract.</td><td>Not in v5</td></tr>
                <tr><td>The floor</td><td className="v5-wrap">Not tightened. See the decisions.</td><td>Not in v5</td></tr>
                <tr><td>Clock Relay</td><td className="v5-wrap">The close can ride in a later message version.</td><td>Later</td></tr>
              </tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="decisions">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Decisions, with the evidence</h2></div>
            <div className="up-table"><table>
              <thead><tr><th>QUESTION</th><th>DECISION</th><th>WHY</th></tr></thead>
              <tbody>
                <tr><td>Window length</td><td className="v5-wrap">10 minutes, the same as Opening Bell.</td><td className="v5-wrap">The live ANT opening auction reads 600 s lead, 900 s settle timeout and 25 orders. The closing auction takes those values from it.</td></tr>
                <tr><td>Tighten the floor in the window?</td><td className="v5-wrap">No.</td><td className="v5-wrap">The calendar accepts a new root only from the end of the active one, and the 2026 root ends on 1 Jan 2027, so the signed event cannot be added to 2026.</td></tr>
                <tr><td>Fallback price</td><td className="v5-wrap">Average of at least three pool samples, anyone can sample once a minute.</td><td className="v5-wrap">Neither v4 nor the BELL hook keeps a TWAP, and the hooks cannot change.</td></tr>
                <tr><td>Reference for the band</td><td className="v5-wrap">NVDA: its Chainlink feed. ANT: its attested price. Both at most one hour old.</td><td className="v5-wrap">NVDA&apos;s feed was measured with gaps up to 1,535 s between rounds, so 30 minutes would sometimes find it stale. ANT&apos;s price changes only when a swap carries a report, and the last one is days old, so ANT needs a fresh report before its window.</td></tr>
                <tr><td>Who places backup orders</td><td className="v5-wrap">Team wallets, from a script, labelled as team orders.</td><td className="v5-wrap">That is how the first Opening Bell cleared. A cleared close from team orders proves the mechanism, not demand.</td></tr>
                <tr><td>Audit</td><td className="v5-wrap">No external audit for Upstairs v1.1.</td><td className="v5-wrap">The standing decision for BELL. The block cap stays fixed at deployment.</td></tr>
              </tbody>
            </table></div>
          </div>
        </section>

        <section className="up-sec" id="claims">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Nine claims, replayed from the chain</h2></div>
            <p className="up-sec__lede">A claim stays pending until the chain holds what it needs. Nothing passes on a claim alone.</p>
            <div className="up-claims">
              {proof.claims.map((c) => {
                const r = replay[c.id];
                return (
                  <article className="up-claim" key={c.id} data-v={r.verdict}>
                    <span className="up-claim__id">{c.id}</span>
                    <h3>{c.title}</h3>
                    <p>{r.note}</p>
                    <p><b>Proven when</b> {c.passes}</p>
                    <span className="up-v">{STATUS[r.verdict]}</span>
                  </article>
                );
              })}
            </div>
            <CopyCommand command={"git clone https://github.com/belldex/bell && cd bell\nnode scripts/v5/verify-v5.mjs --rpc <your archive RPC URL>"} />
          </div>
        </section>

        <section className="up-sec" id="limits">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Honest limits</h2></div>
            <div className="up-claims v5-limits">
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">1</span><h3>{deployed ? "Deployed, with few closes so far" : "Not on mainnet yet"}</h3><p>{deployed ? "The registry, the two closing auctions, Specialist registry V2 and Upstairs v1.1 are on mainnet. A claim passes only when the chain holds its evidence, and most still wait for a window to run." : "The contracts and their tests are built. Until the transactions are sent, no claim here can pass."}</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">2</span><h3>Team orders</h3><p>The first closes will clear on orders from team wallets. That shows the close works, not that anyone outside wants to trade it.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">3</span><h3>The floor is not tightened</h3><p>Fees and caps stay as they are during the window, so the floor could be used to push the close. The band around the reference taken at window open limits how far.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">4</span><h3>ANT needs a fresh price</h3><p>No window opens for ANT unless a price report landed in the hour before. If it did not, orders are refused.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">5</span><h3>The fallback is sampled</h3><p>A fallback price is only as good as the samples. It is flagged and never used as a close.</p></article>
              <article className="up-claim" data-v="PENDING"><span className="up-claim__id">6</span><h3>Not audited</h3><p>No independent audit. BELL is an independent protocol, not affiliated with Robinhood Markets, Inc.</p></article>
            </div>
            <div className="up-actions" style={{ marginTop: 26, marginBottom: 96 }}>
              <a className="up-btn" href={`${REPO}/contracts/src/auction/BellClosingAuction.sol`} target="_blank" rel="noreferrer">Closing auction</a>
              <a className="up-btn" href={`${REPO}/contracts/src/auction/CloseRegistry.sol`} target="_blank" rel="noreferrer">Close registry</a>
              <a className="up-btn" href={`${REPO}/contracts/test/BellClosingAuction.t.sol`} target="_blank" rel="noreferrer">Tests</a>
              <a className="up-btn" href={`${REPO}/docs/v5-decisions.md`} target="_blank" rel="noreferrer">Decisions</a>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
