"use client";

import { useState } from "react";
import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import { CopyCommand } from "@/components/einstein/copy-command";
import rehearsalStatement from "./rehearsal-statement.json";
import mainnetNest1 from "./mainnet-nest-1.json";
import mainnetNest2 from "./mainnet-nest-2.json";
import "../upstairs/upstairs.css";
import "../v5/v5.css";
import "./nest.css";

type Holding = {
  symbol: string;
  address: string;
  balance: string;
  closePriceUsdg: string;
  closeSource: string;
  valueUsdg: string;
};

type FillItem = {
  type: string;
  asset: string;
  spent: string;
  received: string;
  clearingPriceUsdg: string;
  feeUsdg: string;
  tx: string;
  closeTx: string | null;
  block: number;
};

type SkipItem = {
  asset: string;
  reason: string;
  tx: string;
  block: number;
};

type DailyStatement = {
  tradingDay: number;
  date: string;
  holdings: Holding[];
  totalValueUsdg: string;
  changeUsdg: string;
  fills: FillItem[];
  feesUsdg: string;
  skipped: SkipItem[];
};

type StatementDoc = {
  chainId: number;
  nestAccount: string;
  owner: string;
  recoveryAddress: string;
  pqKeyCommitment: string;
  createdTx: string;
  plan: {
    contributionUsdg: string;
    cadence: string;
    driftBps: number;
    allocations: Array<{ symbol: string; address: string; weightBps: number }>;
  };
  exactBalanceProof: boolean;
  liveBalances: Record<string, { live: string; replayed: string; exact: boolean }>;
  totalFeesUsdg: string;
  dailyStatements: DailyStatement[];
  activity: Array<Record<string, unknown>>;
  generatedAt: string;
};

const KNOWN_STATEMENTS: Record<string, StatementDoc> = {
  rehearsal: rehearsalStatement as unknown as StatementDoc,
  [rehearsalStatement.nestAccount.toLowerCase()]: rehearsalStatement as unknown as StatementDoc,
  [mainnetNest1.nestAccount.toLowerCase()]: mainnetNest1 as unknown as StatementDoc,
  [mainnetNest2.nestAccount.toLowerCase()]: mainnetNest2 as unknown as StatementDoc,
};

const EXPLORER = "https://robinhoodchain.blockscout.com";

const SECTIONS = [
  { id: "top", label: "Statement", desc: "Daily Nest statement rebuilt from chain events." },
  { id: "daily", label: "Daily close", desc: "Holdings, fills, fees, and skips by day." },
  { id: "ledger", label: "Activity", desc: "Full chronological ledger." },
  { id: "verify", label: "Replay", desc: "Verify balances independently." },
] as const;

const short = (v: string, a = 10, b = 8) => `${v.slice(0, a)}…${v.slice(-b)}`;
const num = (v: string, d = 2) => Number(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

export function NestStatementPage({ addressParam }: { addressParam: string }) {
  const key = addressParam.toLowerCase();
  const stmt = KNOWN_STATEMENTS[key] || (rehearsalStatement as unknown as StatementDoc);
  const isMainnet = stmt.chainId === 4663;
  const days = stmt.dailyStatements;
  const [selectedIdx, setSelectedIdx] = useState(Math.max(0, days.length - 1));
  const current = days[selectedIdx] || null;
  const latestNav = current
    ? current.totalValueUsdg
    : stmt.liveBalances.USDG?.live || "0";

  const downloadJson = () => {
    const blob = new Blob([JSON.stringify(stmt, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nest-statement-${stmt.nestAccount.toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="lp lp--bell up v5 nest" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag">
                <b>DAILY STATEMENT</b>
                <span>{isMainnet ? "Robinhood Chain mainnet (4663)" : "4-week Anvil rehearsal (31337)"}</span>
              </p>
              <h1>Account <em>statement.</em></h1>
              <p className="up-lede">
                Rebuilt strictly from on-chain events and <code>CloseRegistry</code> prints. Every holding is valued at that day&apos;s official close, every execution traces to a transaction, and final replayed balances match live contract storage to 0 wei.
              </p>
              <div className="up-actions">
                <a className="up-btn" href="/nest/">Back to Nest</a>
                <button type="button" className="up-btn up-btn--solid" onClick={downloadJson}>Download JSON</button>
                {isMainnet && (
                  <a className="up-btn" href={`${EXPLORER}/address/${stmt.nestAccount}`} target="_blank" rel="noreferrer">Blockscout</a>
                )}
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />{stmt.exactBalanceProof ? "0-WEI EXACT REPLAY MATCH" : "MISMATCH"}</span>
                <span className="up-chip"><i />{days.length} CLOSE DAY(S)</span>
                <span className="up-chip"><i />CHAIN {stmt.chainId}</span>
              </div>
            </div>

            <figure className="up-art nest-art" style={{ margin: 0 }}>
              <span className="up-art__badge">{isMainnet ? "LIVE MAINNET ACCOUNT" : `LATEST CLOSE · ${days[days.length - 1]?.date}`}</span>
              <div className="nest-board">
                <small>CURRENT VALUE (USDG)</small>
                <b>${num(latestNav, 2)}</b>
                <ul>
                  <li><span>Nest account</span><em>{short(stmt.nestAccount, 8, 6)}</em></li>
                  <li><span>Owner wallet</span><em>{short(stmt.owner, 8, 6)}</em></li>
                  <li>
                    <span>Plan</span>
                    <em>
                      {stmt.plan.allocations.length
                        ? `$${stmt.plan.contributionUsdg} ${stmt.plan.cadence} (${stmt.plan.allocations.map((a) => `${a.symbol} ${a.weightBps / 100}%`).join(" / ")})`
                        : "Queued (24h timelock)"}
                    </em>
                  </li>
                  <li><span>Total fees paid</span><em>${Number(stmt.totalFeesUsdg).toFixed(4)} USDG</em></li>
                  <li><span>SHRINCS commitment</span><em>{short(stmt.pqKeyCommitment, 10, 6)}</em></li>
                </ul>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="daily">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Daily close snapshots</h2></div>
            {days.length === 0 ? (
              <div className="nest-panel">
                <h3>Queued for first official close</h3>
                <p>
                  This live mainnet Nest account is funded and its 2-stock plan (NVDA + ANT) is queued behind the mandatory 24-hour plan timelock. Daily close rows populate automatically after the first closing-auction cycle executes.
                </p>
                <div className="up-actions">
                  <a className="up-btn up-btn--solid" href="/nest/rehearsal/">View 4-week rehearsal statement</a>
                </div>
              </div>
            ) : (
              <>
                <p className="up-sec__lede">
                  Select any close date to view holdings valued at that day&apos;s official close, executed buys/rebalances, fees, and any skipped executions.
                </p>

                <div className="nest-day-tabs" role="tablist" aria-label="Trading days">
                  {days.map((d, i) => (
                    <button
                      key={d.tradingDay}
                      type="button"
                      role="tab"
                      aria-selected={i === selectedIdx}
                      className="nest-day-tab"
                      data-active={i === selectedIdx}
                      onClick={() => setSelectedIdx(i)}
                    >
                      {d.date} {d.skipped.length > 0 ? "· SKIP" : d.fills.some((f) => f.type.startsWith("REBALANCE")) ? "· REBAL" : ""}
                    </button>
                  ))}
                </div>

                {current && (
                  <div className="nest-grid-2" style={{ marginBottom: 24 }}>
                    <div className="nest-panel">
                      <h3>Holdings at {current.date} close</h3>
                      <div className="up-table" style={{ marginTop: 12 }}>
                        <table>
                          <thead>
                            <tr><th>ASSET</th><th>BALANCE</th><th>CLOSE</th><th>SOURCE</th><th>VALUE (USDG)</th></tr>
                          </thead>
                          <tbody>
                            {current.holdings.map((h) => (
                              <tr key={h.symbol}>
                                <td>{h.symbol}</td>
                                <td className="nest-num">{Number(h.balance).toFixed(h.symbol === "USDG" ? 2 : 6)}</td>
                                <td className="nest-num">${Number(h.closePriceUsdg).toFixed(2)}</td>
                                <td><span className={`nest-badge ${h.closeSource === "AUCTION" ? "nest-badge--ok" : "nest-badge--skip"}`}>{h.closeSource}</span></td>
                                <td className="nest-num">${num(h.valueUsdg, 2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="nest-panel">
                      <h3>Executions &amp; skips on {current.date}</h3>
                      <ul className="nest-kv" style={{ marginBottom: 16 }}>
                        <li><span>End-of-day NAV</span><strong>${num(current.totalValueUsdg, 2)} USDG</strong></li>
                        <li><span>Change since prior close</span><strong>{Number(current.changeUsdg) >= 0 ? "+" : ""}${num(current.changeUsdg, 2)} USDG</strong></li>
                        <li><span>Fees paid this close</span><strong>${Number(current.feesUsdg).toFixed(4)} USDG</strong></li>
                      </ul>

                      {current.fills.length === 0 && current.skipped.length === 0 && (
                        <p>No scheduled execution on this trading day (holding at official close).</p>
                      )}

                      {current.fills.map((f, idx) => (
                        <div key={`${f.tx}-${idx}`} className="nest-disclosure" style={{ marginTop: 10 }}>
                          <div>
                            <span className="nest-badge nest-badge--ok" style={{ marginRight: 8 }}>{f.type}</span>
                            <strong>{f.asset}</strong> @ ${Number(f.clearingPriceUsdg).toFixed(2)}
                          </div>
                          <div style={{ marginTop: 6, fontSize: 12.5 }}>
                            Spent <code>{f.spent}</code> → Received <code>{f.received}</code> · Fee <code>{f.feeUsdg} USDG</code> · tx <code>{short(f.tx, 10, 6)}</code>
                          </div>
                        </div>
                      ))}

                      {current.skipped.map((s, idx) => (
                        <div key={`${s.tx}-${idx}`} className="nest-disclosure" style={{ marginTop: 10 }}>
                          <div>
                            <span className="nest-badge nest-badge--skip" style={{ marginRight: 8 }}>SKIPPED · {s.reason}</span>
                            <strong>{s.asset}</strong>
                          </div>
                          <div style={{ marginTop: 6, fontSize: 12.5 }}>
                            Zero fill, zero fee, 100% refunded to Nest · tx <code>{short(s.tx, 10, 6)}</code>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        <section className="up-sec" id="ledger">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>On-chain activity log</h2></div>
            <div className="up-table">
              <table>
                <thead>
                  <tr><th>TYPE</th><th>ASSET</th><th>DETAILS</th><th>BLOCK</th><th>TX</th></tr>
                </thead>
                <tbody>
                  {stmt.activity.map((a, idx) => {
                    const tx = String(a.tx || "");
                    return (
                      <tr key={`${tx}-${idx}`}>
                        <td><span className="nest-badge nest-badge--ok">{String(a.type)}</span></td>
                        <td>{String(a.asset || "")}</td>
                        <td className="nest-wrap">
                          {a.amount ? `${String(a.amount)} ${String(a.asset)}` : a.spent ? `${String(a.spent)} → ${String(a.received)}` : String(a.reason || "")}
                          {a.leaf ? ` (SHRINCS leaf #${String(a.leaf)})` : ""}
                        </td>
                        <td className="nest-num">{String(a.block || "")}</td>
                        <td>
                          {isMainnet && tx ? (
                            <a href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer">{short(tx, 10, 8)}</a>
                          ) : (
                            <code>{short(tx, 10, 8)}</code>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="up-sec" id="verify">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Replay &amp; disclosures</h2></div>
            <p className="up-sec__lede">
              Anyone can regenerate this statement JSON directly from RPC logs and confirm live balances match reconstructed balances to the wei.
            </p>
            <div className="up-table" style={{ marginBottom: 20 }}>
              <table>
                <thead>
                  <tr><th>TOKEN</th><th>LIVE ON-CHAIN</th><th>REPLAYED FROM EVENTS</th><th>MATCH</th></tr>
                </thead>
                <tbody>
                  {Object.entries(stmt.liveBalances).map(([sym, b]) => (
                    <tr key={sym}>
                      <td>{sym}</td>
                      <td className="nest-num">{b.live}</td>
                      <td className="nest-num">{b.replayed}</td>
                      <td><span className="nest-badge nest-badge--ok">{b.exact ? "EXACT (0 WEI)" : "DIFF"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CopyCommand command={"node scripts/nest/verify-nest.mjs --rpc <your Robinhood Chain RPC URL>"} />
            <div className="nest-disclosure" style={{ marginBottom: 96 }}>
              Not independently audited. Prices come exclusively from BELL&apos;s on-chain close. Past values are not a promise of future values. Not available to U.S. persons or where excluded by the stock token issuer. Not investment advice.
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
