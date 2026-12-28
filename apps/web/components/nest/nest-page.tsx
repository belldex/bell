import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import { CopyCommand } from "@/components/einstein/copy-command";
import { NestPlanner } from "./nest-planner";
import proof from "./nest-proof.json";
import rehearsalProof from "./rehearsal-proof.json";
import rehearsalStatement from "./rehearsal-statement.json";
import "../upstairs/upstairs.css";
import "../v5/v5.css";
import "./nest.css";

const REPO = "https://github.com/belldex/bell/blob/main";
// Source: evidence/nest/deploy-v61.json. The claims and statements on this page come from v6 (nest-proof.json).
const V61 = [
  ["NestFactoryV61", "0xc3E16189A573959CE2Ac9acFc94FB77139d8B122"],
  ["NestCloseRouterV61", "0x5f81D0E08D276BB0e48B10bA3dC93548E5CfA61e"],
] as const;
const EXPLORER = proof.chain.explorer;

const SECTIONS = [
  { id: "top", label: "v6 Nest", desc: "Personal long-term accounts at the close." },
  { id: "flow", label: "One week", desc: "Plan, fund, aggregate, close, vault, report." },
  { id: "spec", label: "Contracts", desc: "Three immutable contracts, Sourcify exact match." },
  { id: "planner", label: "Plan & statement", desc: "Configure parameters and open statements." },
  { id: "claims", label: "Claims", desc: "Nine claims, replayed from Robinhood Chain." },
  { id: "guardrails", label: "Guardrails", desc: "Non-custodial, unpooled, and honest limits." },
] as const;

type Verdict = "PASS" | "PARTIAL" | "PENDING" | "FAIL";
type ReplayEntry = { verdict: Verdict; note: string; tx?: string | null };
const mainnetReplay = proof.replay as Record<string, ReplayEntry>;
const rehearsalReplay = rehearsalProof.replay as Record<string, ReplayEntry>;
const mainnetPassed = Object.values(mainnetReplay).filter((r) => r.verdict === "PASS").length;
const rehearsalPassed = Object.values(rehearsalReplay).filter((r) => r.verdict === "PASS").length;
const total = proof.claims.length;
const deployed = proof.deployments !== null;
const STATUS: Record<Verdict, string> = { PASS: "PROVEN", PARTIAL: "PARTLY PROVEN", PENDING: "PENDING", FAIL: "FAILED" };
const short = (v: string, a = 10, b = 8) => `${v.slice(0, a)}…${v.slice(-b)}`;
const A = ({ path, children }: { path: string; children: React.ReactNode }) => (
  <a href={`${EXPLORER}/${path}`} target="_blank" rel="noreferrer">{children}</a>
);

function NestLifecycleDiagram() {
  const steps = [
    { x: 30, title: "1. PLAN", sub: "instant setup", sub2: "user weights" },
    { x: 162, title: "2. FUND", sub: "personal USDG", sub2: "5k cap, unpooled" },
    { x: 294, title: "3. AGGREGATE", sub: "NestCloseRouter", sub2: "15:50-16:00 ET" },
    { x: 426, title: "4. CLOSE PRINT", sub: "AUCTION only", sub2: "refund fallback" },
    { x: 558, title: "5. SPLIT", sub: "pro-rata fills", sub2: "0 resting bal" },
    { x: 690, title: "6. TWO KEYS", sub: "ECDSA + SHRINCS", sub2: "72h escape" },
    { x: 822, title: "7. STATEMENT", sub: "rebuilt from RPC", sub2: "daily close NAV" },
    { x: 954, title: "8. REBALANCE", sub: "drift > 500 bps", sub2: "next close" },
  ];
  return (
    <svg viewBox="0 0 1090 220" role="img" aria-label="Eight steps in the life of a BELL Nest: plan, fund, aggregate, execute at official close, split pro rata, protect with two keys, write daily statement, and rebalance on drift">
      <defs>
        <marker id="nest-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,0 L10,5 L0,10 z" fill="#E27478" />
        </marker>
      </defs>
      {steps.map((s, idx) => (
        <g key={s.title}>
          <rect
            x={s.x}
            y={46}
            width={114}
            height={118}
            rx={10}
            fill={idx === 3 ? "rgba(224,67,79,0.28)" : "rgba(255,255,255,0.03)"}
            stroke={idx === 3 ? "#E0434F" : "rgba(238,236,229,0.24)"}
            strokeWidth={idx === 3 ? 2 : 1.2}
          />
          <text x={s.x + 57} y={76} textAnchor="middle" fill={idx === 3 ? "#FFFFFF" : "#E27478"} fontSize="10.5" fontWeight="700" letterSpacing="0.06em">
            {s.title}
          </text>
          <text x={s.x + 57} y={108} textAnchor="middle" fill="#F2EFE8" fontSize="10.5">
            {s.sub}
          </text>
          <text x={s.x + 57} y={132} textAnchor="middle" fill="#A8A399" fontSize="9.8">
            {s.sub2}
          </text>
          {idx < steps.length - 1 && (
            <line
              x1={s.x + 114}
              y1={105}
              x2={steps[idx + 1].x - 3}
              y2={105}
              stroke="#E27478"
              strokeWidth="1.6"
              markerEnd="url(#nest-arrow)"
            />
          )}
        </g>
      ))}
      <text x="545" y="196" textAnchor="middle" fill="#A8A399" fontSize="11" letterSpacing="0.08em">
        NO INTRADAY SWAPS · NO WEEKEND FILLS · NO TRADES ON FALLBACK_TWAP OR HALTED CLOSES
      </text>
    </svg>
  );
}

export function NestPage() {
  const accounts = proof.accounts as Array<{
    account: string;
    owner: string;
    exactBalanceProof: boolean;
    daysRecorded: number;
    totalFeesUsdg: string;
  }>;

  return (
    <div className="lp lp--bell up v5 nest" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag"><b>BELL v6</b><span>Nest — Long-Term Accounts at the Close</span></p>
              <h1>Personal stock accounts.<br />Executed at <em>the close.</em></h1>
              <p className="up-lede">
                Nest is a personal, non-custodial, unpooled smart account for tokenized stocks on Robinhood Chain. You set your own contribution, stocks, weights, and drift threshold. Nest buys and rebalances only at BELL&apos;s official on-chain close, secures every withdrawal behind two keys (ECDSA + SHRINCS), and publishes a daily statement anyone can replay from chain events.
              </p>
              <div className="up-actions">
                {accounts[0] && (
                  <a className="up-btn up-btn--solid" href={`/nest/${accounts[0].account.toLowerCase()}/`}>Live mainnet Nest #1</a>
                )}
                <a className="up-btn" href="/nest/rehearsal/">4-week rehearsal statement</a>
                <a className="up-btn" href="/nest/machines/">Nest for Machines</a>
                <a className="up-btn" href={`${REPO}/evidence/nest/proof.json`} target="_blank" rel="noreferrer">proof.json</a>
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />{deployed ? "LIVE ON ROBINHOOD CHAIN" : "PRE-DEPLOY"}</span>
                <span className="up-chip"><i />{mainnetPassed} OF {total} MAINNET CLAIMS PROVEN</span>
                <span className="up-chip"><i />SOURCIFY EXACT MATCH · 5K CAP</span>
              </div>
            </div>

            <figure className="up-art nest-art" style={{ margin: 0 }}>
              <span className="up-art__badge">BELL v6 NEST · {deployed ? "MAINNET LIVE" : "PRE-DEPLOY"}</span>
              <div className="nest-board">
                <small>CLAIMS PROVEN ON MAINNET</small>
                <b>{mainnetPassed}<span>/{total}</span></b>
                <ul>
                  <li><span>Sourcify verification</span><em>exact_match (all 3 contracts)</em></li>
                  <li><span>Live personal Nests</span><em>{accounts.length} accounts (0-wei replay)</em></li>
                  <li><span>4-week Anvil rehearsal</span><em>{rehearsalPassed}/{total} PASS</em></li>
                  <li><span>Fee</span><em>5 bps filled / 0 bps open &amp; hold</em></li>
                  <li><span>Pre-audit cap</span><em>5,000 USDG per Nest</em></li>
                </ul>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="flow">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>One week in the life of a Nest</h2></div>
            <p className="up-sec__lede">
              Every order executes inside BELL&apos;s 10-minute closing window (15:50–16:00 ET) at one uniform clearing price. If a day settles as <code>FALLBACK_TWAP</code> or <code>HALTED</code>, Nest does not trade and refunds 100% with zero fee.
            </p>
            <figure className="up-chart nest-diagram" style={{ margin: 0 }}>
              <NestLifecycleDiagram />
              <figcaption>NEST NEVER TRADES AT A PRICE THAT WAS NOT SET BY AN AUCTION.</figcaption>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="spec">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Three immutable contracts on mainnet</h2></div>
            <p className="up-sec__lede">
              Compiled with IPFS CBOR metadata under <code>[profile.nest]</code> and verified <code>exact_match</code> on Sourcify v2 (<code>N1</code>). No owner, no proxy, no pause switch, no admin key.
            </p>
            <p className="up-sec__lede">
              <b>New Nests use v6.1.</b> It fixes a rounding case in the v6 close router that could leave a batch stuck, refuses empty batches, and lets only the keeper submit until the last three minutes before the close. <code>NestAccount</code> is unchanged. The nine claims below were proven on v6.
            </p>
            <div className="up-table" style={{ marginBottom: 24 }}>
              <table>
                <thead>
                  <tr><th>V6.1 CONTRACT</th><th>ADDRESS (ROBINHOOD CHAIN 4663)</th><th>SOURCIFY V2</th></tr>
                </thead>
                <tbody>
                  {V61.map(([name, address]) => (
                    <tr key={address}>
                      <td><code>{name}</code></td>
                      <td><A path={`address/${address}`}>{address}</A></td>
                      <td><span className="nest-badge nest-badge--ok">exact_match</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {proof.deployments && (
              <div className="up-table" style={{ marginBottom: 24 }}>
                <table>
                  <thead>
                    <tr><th>V6 CONTRACT</th><th>ADDRESS (ROBINHOOD CHAIN 4663)</th><th>SOURCIFY V2</th></tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><code>NestFactory</code></td>
                      <td><A path={`address/${proof.deployments.factory}`}>{proof.deployments.factory}</A></td>
                      <td><span className="nest-badge nest-badge--ok">exact_match</span></td>
                    </tr>
                    <tr>
                      <td><code>NestCloseRouter</code></td>
                      <td><A path={`address/${proof.deployments.router}`}>{proof.deployments.router}</A></td>
                      <td><span className="nest-badge nest-badge--ok">exact_match</span></td>
                    </tr>
                    {accounts.map((a, idx) => (
                      <tr key={a.account}>
                        <td><code>NestAccount #{idx + 1}</code></td>
                        <td>
                          <A path={`address/${a.account}`}>{a.account}</A>{" "}
                          (<a href={`/nest/${a.account.toLowerCase()}/`}>statement</a>)
                        </td>
                        <td><span className="nest-badge nest-badge--ok">{idx === 0 ? "exact_match" : "same bytecode"}</span></td>
                      </tr>
                    ))}
                    <tr>
                      <td><code>CloseRegistry</code> (v5)</td>
                      <td><A path={`address/${proof.deployments.closeRegistry}`}>{proof.deployments.closeRegistry}</A></td>
                      <td><span className="nest-badge">bound NVDA &amp; ANT</span></td>
                    </tr>
                    <tr>
                      <td><code>HashSigVerifier</code> (SHRINCS)</td>
                      <td><A path={`address/${proof.deployments.verifier}`}>{proof.deployments.verifier}</A></td>
                      <td><span className="nest-badge">live PQ verifier</span></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

            <div className="up-table">
              <table>
                <thead>
                  <tr><th>CONTRACT</th><th>RESPONSIBILITY</th><th>SECURITY INVARIANT</th></tr>
                </thead>
                <tbody>
                  <tr>
                    <td><code>NestFactory</code></td>
                    <td className="nest-wrap">Deploys one personal <code>NestAccount</code> per wallet and atomically deploys the paired <code>NestCloseRouter</code> in its constructor.</td>
                    <td className="nest-wrap">Zero post-deploy setters; one Nest per wallet; pins live <code>CloseRegistry</code>, <code>AssetRegistry</code>, and <code>HashSigVerifier</code>.</td>
                  </tr>
                  <tr>
                    <td><code>NestAccount</code></td>
                    <td className="nest-wrap">Holds one owner&apos;s unpooled USDG and stock tokens, stores the active <code>Plan</code> (up to 5 admitted assets, <code>WEEKLY</code> or <code>DAILY</code>), and enforces the 5,000 USDG close-valued cap.</td>
                    <td className="nest-wrap">Instant <code>setPlan()</code> via owner wallet; ECDSA + SHRINCS required for every withdrawal; 72-hour SHRINCS-only recovery escape and exhausted-leaf liveness escape.</td>
                  </tr>
                  <tr>
                    <td><code>NestCloseRouter</code></td>
                    <td className="nest-wrap">Aggregates due buys and cash-flow-aware drift-rebalance sells into at most 1 BUY and 1 SELL order per asset inside <code>BellClosingAuction</code>&apos;s OPEN window, then splits fills pro rata back to each account.</td>
                    <td className="nest-wrap">Zero resting balances between cycles; never nets orders off-auction; 5 bps USDG fee on executed <code>SOURCE_AUCTION</code> fills only; 0 fee and 100% refund on fallback/halt.</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="up-sec" id="planner">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Configure a plan or inspect a statement</h2></div>
            <p className="up-sec__lede">
              Preview exact allocation legs and fees under your own weights, or inspect live mainnet Nest statements and the verified 4-week rehearsal statement.
            </p>
            <NestPlanner rehearsalAccount={rehearsalStatement.nestAccount} />
          </div>
        </section>

        <section className="up-sec" id="claims">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Nine claims, replayed from Robinhood Chain</h2></div>
            <p className="up-sec__lede">
              The latest mainnet replay proves {mainnetPassed} of {total} claims. Each result below links to the evidence available for that claim.
            </p>
            <div className="up-claims">
              {proof.claims.map((c) => {
                const m = mainnetReplay[c.id];
                const r = rehearsalReplay[c.id];
                return (
                  <article className="up-claim" key={c.id} data-v={m.verdict}>
                    <span className="up-claim__id">{c.id}</span>
                    <h3>{c.title}</h3>
                    <p>{m.note}</p>
                    {m.tx && (
                      <p><b>Mainnet tx:</b> <A path={`tx/${m.tx}`}>{short(m.tx, 10, 8)}</A></p>
                    )}
                    <p><b>Rehearsal ({r.verdict}):</b> {r.note}</p>
                    <p><b>Mainnet passes when:</b> {c.passes}</p>
                    <span className="up-v">{STATUS[m.verdict]}</span>
                  </article>
                );
              })}
            </div>
            <CopyCommand
              command={
                "git clone https://github.com/belldex/bell && cd bell\nnode scripts/nest/verify-nest.mjs --rpc <your Robinhood Chain RPC URL>"
              }
            />
          </div>
        </section>

        <section className="up-sec" id="guardrails">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Compliance guardrails &amp; honest limits</h2></div>
            <div className="up-claims v5-limits">
              <article className="up-claim" data-v="PASS">
                <span className="up-claim__id">UNPOOLED</span>
                <h3>Personal non-custodial accounts</h3>
                <p>Each Nest belongs strictly to one wallet. BELL cannot move user funds, and no user&apos;s resting money is mixed with another&apos;s. Nest is not a fund or collective investment scheme.</p>
              </article>
              <article className="up-claim" data-v="PASS">
                <span className="up-claim__id">SELF-DIRECTED</span>
                <h3>You choose every stock and weight</h3>
                <p>BELL offers no model portfolios, no recommendations, and no default allocations. Nothing on this site is investment, tax, or legal advice.</p>
              </article>
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">ELIGIBILITY</span>
                <h3>Not available to U.S. persons</h3>
                <p>Following Robinhood stock token eligibility rules, Nest is not offered to U.S. persons or in jurisdictions excluded by the token issuer.</p>
              </article>
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">UNAUDITED</span>
                <h3>Not independently audited</h3>
                <p>Account value is capped at 5,000 USDG until an independent audit completes. Initial live Nest accounts are operated by team wallets to prove the contracts on mainnet.</p>
              </article>
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">PRICING</span>
                <h3>Official on-chain close only</h3>
                <p>All statement valuations and executions use BELL&apos;s on-chain close in <code>CloseRegistry</code>. Past values are not a promise of future values.</p>
              </article>
              <article className="up-claim" data-v="PENDING">
                <span className="up-claim__id">INDEPENDENT</span>
                <h3>Independent protocol</h3>
                <p>BELL is an independent on-chain protocol and is not affiliated with, sponsored by, or endorsed by Robinhood Markets, Inc.</p>
              </article>
            </div>
            <div className="up-actions" style={{ marginTop: 26, marginBottom: 96 }}>
              <a className="up-btn" href={`${REPO}/contracts/src/nest/NestFactory.sol`} target="_blank" rel="noreferrer">NestFactory.sol</a>
              <a className="up-btn" href={`${REPO}/contracts/src/nest/NestAccount.sol`} target="_blank" rel="noreferrer">NestAccount.sol</a>
              <a className="up-btn" href={`${REPO}/contracts/src/nest/NestCloseRouter.sol`} target="_blank" rel="noreferrer">NestCloseRouter.sol</a>
              <a className="up-btn" href={`${REPO}/contracts/src/nest/NestFactoryV61.sol`} target="_blank" rel="noreferrer">NestFactoryV61.sol</a>
              <a className="up-btn" href={`${REPO}/contracts/src/nest/NestCloseRouterV61.sol`} target="_blank" rel="noreferrer">NestCloseRouterV61.sol</a>
              <a className="up-btn" href={`${REPO}/scripts/nest/verify-nest.mjs`} target="_blank" rel="noreferrer">verify-nest.mjs</a>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
