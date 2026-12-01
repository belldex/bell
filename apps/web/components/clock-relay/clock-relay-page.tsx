import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import { CopyCommand } from "@/components/einstein/copy-command";
import data from "./clock-relay-proof.json";
import "../upstairs/upstairs.css";
import "./clock-relay.css";

const RH = "https://robinhoodchain.blockscout.com";
const BASE = "https://basescan.org";
const REPO = "https://github.com/belldex/bell/blob/main";

const SECTIONS = [
  { id: "top", label: "Clock Relay", desc: "The market clock on another chain." },
  { id: "how", label: "How it works", desc: "Read, send, verify, report." },
  { id: "message", label: "The message", desc: "What travels, field by field." },
  { id: "claims", label: "Claims", desc: "Seven claims, each with a transaction." },
  { id: "live", label: "Live", desc: "Addresses and transactions." },
  { id: "limits", label: "Honest limits", desc: "What it does not do." },
] as const;

type Verdict = "PASS" | "PARTIAL" | "PENDING";
type Claim = { status: string; note: string; tx?: string; relayTx?: string; txs?: Record<string, string> };
const progress = data.progress as unknown as { updated: string; sender: { address: string }; receiver: { address: string }; consumer: { address: string }; claims: Record<string, Claim> };
const deploy = data.deploy as unknown as Record<string, string>;

const TITLES: Record<string, string> = {
  C1: "The contracts cannot be changed",
  C2: "Two independent verifiers, set explicitly",
  C3: "A relayed state matches the source",
  C4: "An older state is rejected",
  C5: "An expired state reads as closed",
  C6: "A halt travels, and clears",
  C7: "A contract on Base uses it",
};
const verdict = (s: string): Verdict => (s.startsWith("PASS") ? "PASS" : s.startsWith("TESTED") ? "PARTIAL" : "PENDING");
const LABEL: Record<Verdict, string> = { PASS: "PROVEN", PARTIAL: "TESTED ONLY", PENDING: "PENDING" };

const short = (v: string, a = 8, b = 6) => `${v.slice(0, a)}…${v.slice(-b)}`;
const A = ({ base, path, children }: { base: string; path: string; children: React.ReactNode }) => <a href={`${base}/${path}`} target="_blank" rel="noreferrer">{children}</a>;

/** Robinhood Chain to Base: the sender reads the registries, LayerZero verifies, the receiver keeps the newest state and fails closed. */
function Flow() {
  const boxes: [string, string, number, number, boolean][] = [
    ["CALENDAR + HALTS", "signed registries on Robinhood", 120, 90, false],
    ["SENDER", "anyone calls relay()", 440, 90, false],
    ["LAYERZERO", "2 DVNs verify the message", 760, 90, true],
    ["RECEIVER", "newest state wins", 760, 270, false],
    ["getClock()", "stale reads as CLOSED", 440, 270, false],
    ["YOUR CONTRACT", "decides its own rule", 120, 270, false],
  ];
  return (
    <svg viewBox="0 0 1000 380" role="img" aria-label="Clock Relay: registries, sender, LayerZero verification, receiver, getClock, your contract">
      <defs>
        <marker id="cr-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#E27478" /></marker>
      </defs>
      <path d="M232,110 L328,110 M552,110 L648,110 M810,160 L810,222 M648,290 L552,290 M328,290 L232,290" stroke="#E27478" strokeWidth="3" fill="none" markerEnd="url(#cr-arrow)" />
      {boxes.map(([t, s, x, y, hot]) => (
        <g key={t}>
          <rect x={x - 100} y={y - 38} width="200" height="96" rx="14" fill={hot ? "#9D3039" : "#1b1b1b"} fillOpacity={hot ? 0.34 : 1} stroke={hot ? "#E0434F" : "#4a4a4a"} strokeWidth="2.5" />
          <text x={x} y={y - 2} textAnchor="middle" fontSize="19" fontWeight="700" letterSpacing="1.2" fill="#F2EFE8">{t}</text>
          <text x={x} y={y + 26} textAnchor="middle" fontSize="12.5" fill="#a8a399">{s}</text>
        </g>
      ))}
      <text x="270" y="40" textAnchor="middle" fontSize="12" letterSpacing="2" fill="#8d887e">ROBINHOOD CHAIN</text>
      <text x="760" y="340" textAnchor="middle" fontSize="12" letterSpacing="2" fill="#8d887e">BASE</text>
      <text x="500" y="364" textAnchor="middle" fontSize="13" letterSpacing="2" fill="#8d887e">THE RELAY ONLY REPORTS THE CLOCK. THE DESTINATION ENFORCES ITS OWN RULES.</text>
    </svg>
  );
}

export function ClockRelayPage() {
  const c = progress.claims;
  const ids = Object.keys(TITLES);
  const passes = ids.filter((id) => verdict(c[id]?.status ?? "") === "PASS").length;
  const sender = progress.sender.address;
  const receiver = progress.receiver.address;
  const consumer = progress.consumer.address;
  const txs = [
    ["Receiver deployed on Base", BASE, deploy.receiverTx],
    ["Sender deployed on Robinhood Chain", RH, deploy.senderTx],
    ["DVN config on Robinhood Chain", RH, deploy.sendConfigTx],
    ["DVN config on Base", BASE, deploy.receiveConfigTx],
    ["First relay (ANT, overnight)", RH, c.C3.relayTx],
    ["Test halt on the HaltRegistry", RH, c.C6.txs?.halt],
    ["Relay that carried the halt", RH, c.C6.txs?.relayHalted],
    ["Resume on the HaltRegistry", RH, c.C6.txs?.resume],
    ["Relay that carried the resume auction", RH, c.C6.txs?.relayResumeAuction],
    ["Relay that cleared it", RH, c.C6.txs?.relayNormal],
    ["Consumer accepts a call once the clock is clean", BASE, c.C7.tx],
  ] as const;
  return (
    <div className="lp lp--bell up cr" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="up-hero">
          <div className="up-wrap up-hero__grid">
            <div>
              <p className="up-tag"><b>Clock Relay</b><span>BELL&apos;s market clock over LayerZero</span></p>
              <h1>Tokens travel. <em>The clock should too.</em></h1>
              <p className="up-lede">Clock Relay sends a stock&apos;s session and halt state from Robinhood Chain to Base. A contract there asks whether the stock is in a trading session, halted or past its last update, and an old or expired answer reads as closed. It is live on mainnet for ANT today.</p>
              <div className="up-actions">
                <a className="up-btn up-btn--solid" href="#claims">See the claims</a>
                <A base={BASE} path={`address/${receiver}`}>The receiver on Base</A>
              </div>
              <div className="up-chips">
                <span className="up-chip"><i />LIVE ON MAINNET</span>
                <span className="up-chip"><i />{passes} OF {ids.length} CLAIMS PROVEN</span>
                <span className="up-chip"><i />NO OWNER, NO PROXY</span>
                <span className="up-chip"><i />2 DVNS, SET EXPLICITLY</span>
              </div>
            </div>
            <figure className="up-art" style={{ margin: 0 }}>
              <span className="up-art__badge">CLOCK RELAY · ROBINHOOD CHAIN TO BASE</span>
              <div className="sp-badge">
                <div className="sp-score"><b>{passes}<span>/{ids.length}</span></b><small>CLAIMS PROVEN, EACH WITH A TRANSACTION</small></div>
                <dl>
                  <div><dt>FIRST DESTINATION</dt><dd>Base</dd></div>
                  <div><dt>TRAVEL TIME</dt><dd>about 1 min</dd></div>
                  <div><dt>COST PER MESSAGE</dt><dd>0.00016 ETH</dd></div>
                </dl>
              </div>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="how">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Read, send, verify, report</h2></div>
            <p className="up-sec__lede">The sender reads the session from BELL&apos;s CalendarRegistry and the halt state from the HaltRegistry in the same transaction, so it holds no signing key and takes no input. Anyone can call it and pays the LayerZero fee. LayerZero&apos;s two verifiers check that the message came from that sender. The receiver keeps the newest state, refuses an older one, and reports CLOSED once a state expires.</p>
            <figure className="up-chart cr-flow" style={{ margin: 0 }}>
              <Flow />
              <figcaption>TWO CONTRACTS, BOTH IMMUTABLE · PEERS AND VERIFIERS ARE SET ONCE AND THE RIGHT TO CHANGE THEM IS GIVEN UP</figcaption>
            </figure>
          </div>
        </section>

        <section className="up-sec" id="message">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>What travels</h2></div>
            <p className="up-sec__lede">One message per asset, about 200 bytes. Sessions use BELL&apos;s own numbers, so a consumer can compare them with the hook.</p>
            <div className="up-table cr-msg"><table>
              <thead><tr><th>FIELD</th><th>MEANING</th></tr></thead>
              <tbody>
                <tr><td>assetId</td><td>BELL asset id, the key both registries use</td></tr>
                <tr><td>session</td><td>0 unknown, 1 pre, 2 regular, 3 post, 4 overnight, 5 closed</td></tr>
                <tr><td>haltPhase</td><td>0 normal, 1 halted, 2 resume auction (five minutes)</td></tr>
                <tr><td>validUntil</td><td>the earlier of the interval end and the halt end</td></tr>
                <tr><td>intervalHash</td><td>hash of the calendar interval the session was read from, which matches the registry&apos;s own event</td></tr>
                <tr><td>sourceBlock</td><td>the Robinhood Chain block it was read at, so anyone can check it</td></tr>
              </tbody>
            </table></div>
            <p className="up-sec__lede" style={{ marginTop: 18 }}>A state is stale when it is past <code>validUntil</code>, or older than 15 minutes while a session is open. A stale or unknown clock reads as CLOSED. The helper <code>isOpen</code> is true only in the regular session, fresh, with no halt.</p>
          </div>
        </section>

        <section className="up-sec" id="claims">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>{passes} of {ids.length} claims, each with a transaction</h2></div>
            <p className="up-sec__lede">Pending and tested-only are never counted as proven.</p>
            <div className="up-claims">
              {ids.map((id) => {
                const cl = c[id];
                const v = verdict(cl?.status ?? "");
                return (
                  <article key={id} className="up-claim" data-v={v}>
                    <span className="up-claim__id">{id}</span>
                    {v === "PASS" && <span className="up-claim__ok" aria-label="Proven">&#10003;</span>}
                    <h3>{TITLES[id]}</h3>
                    <p>{cl?.note}</p>
                    <span className="up-v">{LABEL[v]}</span>
                  </article>
                );
              })}
            </div>
          </div>
        </section>

        <section className="up-sec" id="live">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Live on mainnet</h2></div>
            <div className="cr-addr">
              <div><small>SENDER · ROBINHOOD CHAIN</small><b><A base={RH} path={`address/${sender}`}>{short(sender, 10, 8)}</A></b><span>relay(assetId), anyone can call</span></div>
              <div><small>RECEIVER · BASE</small><b><A base={BASE} path={`address/${receiver}`}>{short(receiver, 10, 8)}</A></b><span>getClock, isOpen, isHalted, feeHint</span></div>
              <div><small>TEST CONSUMER · BASE</small><b><A base={BASE} path={`address/${consumer}`}>{short(consumer, 10, 8)}</A></b><span>runs only while the clock allows it</span></div>
            </div>
            <ul className="cr-txs">
              {txs.flatMap(([label, base, tx]) => (tx ? [{ label, base, tx }] : [])).map(({ label, base, tx }) => (
                <li key={tx}><span>{label}</span><A base={base} path={`tx/${tx}`}>{short(tx, 10, 8)}</A></li>
              ))}
            </ul>
          </div>
        </section>

        <section className="up-sec" id="limits">
          <div className="up-wrap">
            <div className="up-sec__head"><h2>Honest limits</h2></div>
            <div className="up-limits">
              <div className="up-limit"><i>!</i><div><h3>It reports the clock. It does not make a pool safe.</h3><p>What a destination does with the answer is the destination&apos;s rule. Clock Relay says nothing about a price.</p></div></div>
              <div className="up-limit"><i>!</i><div><h3>It is not real time</h3><p>A relayed state is as fresh as the last relay, and its age is always shown. The halt lag of the source carries over: BELL&apos;s reporter reads public halt data, so a halt lands minutes after the real one.</p></div></div>
              <div className="up-limit"><i>!</i><div><h3>It relays at changes, not continuously</h3><p>ANT and NVDA are relayed to Base by a workflow that checks every ten minutes and sends only when Base is behind: a session boundary, a halt or a resume. A message costs about 0.00016 ETH. There is no heartbeat while a session is open, because that would be a message every 15 minutes per asset, so after 15 minutes the receiver reads CLOSED until the next change or until someone pays for a fresh <code>relay</code>. One destination so far.</p></div></div>
              <div className="up-limit"><i>!</i><div><h3>Our first deployment ran out of gas</h3><p>The first receiver deployment gave the executor 120,000 gas and needed about 199,000, so the message was verified but not delivered. We redeployed with 300,000 and fixed the source block, which Robinhood Chain reports as an L1 number from Solidity. The first pair stays on chain, unused.</p></div></div>
              <div className="up-limit"><i>1</i><div><h3>Matched, not exact</h3><p>Both contracts match on Sourcify, runtime and creation. They cannot be an exact match, because the build drops the metadata hash.</p></div></div>
              <div className="up-limit"><i>2</i><div><h3>C4 is proven in tests only</h3><p>LayerZero never delivers an older message after a newer one, so the rejection of an old state cannot be forced on mainnet. It is covered by unit tests.</p></div></div>
              <div className="up-limit"><i>3</i><div><h3>The consumer is ours</h3><p>The contract that uses the clock was written by the team. An outside consumer is still open. Earnings and sector events are not carried yet, because no registry holds them.</p></div></div>
              <div className="up-limit"><i>4</i><div><h3>Not independently audited</h3><p>No external audit exists. The contracts are small and immutable, with tests and a fork test against the live LayerZero endpoint. BELL is independent of LayerZero, which supplies public messaging only.</p></div></div>
            </div>
          </div>
        </section>

        <section className="up-cta">
          <div className="up-wrap">
            <h2>Read it from your own contract.</h2>
            <p>Call <code>getClock(assetId)</code> on the receiver. The test consumer shows the pattern in thirty lines.</p>
            <CopyCommand command={"git clone https://github.com/belldex/bell && cd bell\ncat contracts/src/relay/ClockGatedCounter.sol"} />
            <div className="up-actions" style={{ marginTop: 26, marginBottom: 0 }}>
              <a className="up-btn" href={`${REPO}/contracts/src/relay/ClockRelaySender.sol`} target="_blank" rel="noreferrer">Sender</a>
              <a className="up-btn" href={`${REPO}/contracts/src/relay/ClockRelayReceiver.sol`} target="_blank" rel="noreferrer">Receiver</a>
              <a className="up-btn" href={`${REPO}/evidence/clock-relay/progress.json`} target="_blank" rel="noreferrer">Evidence</a>
              <a className="up-btn" href={`${REPO}/docs/clock-relay/BRIEF-CHECKED.md`} target="_blank" rel="noreferrer">Design notes</a>
            </div>
            <p className="up-fine">BELL is an independent protocol. Clock Relay uses LayerZero&apos;s public messaging and is not a partnership. This page is not an audit and not financial advice. Evidence updated {progress.updated.slice(0, 16).replace("T", " ")} UTC.</p>
          </div>
        </section>
      </main>
    </div>
  );
}
