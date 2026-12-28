import { LandingEffects } from "@/components/landing/gyevo/landing-effects";
import { LandingNav } from "@/components/landing/gyevo/landing-nav";
import "../upstairs/upstairs.css";
import "../v5/v5.css";
import "../nest/nest.css";
import { MachinesStream } from "./machines-stream";
import { MachinesSteps } from "./machines-steps";
import "./machines.css";

const EXPLORER = "https://robinhoodchain.blockscout.com";
const REPO = "https://github.com/belldex/bell/blob/main";
const PAY_TX = "0x17bb7f4a025559d40cd0ae8dbf1fe0a8d714a4e3453dd591ac2269f3a8f0033e";
const PAY2_TX = "0xc861fd405bdb83ad32946d5082f5744cd09fd4a22d0b6e59a4c242f461801b9b";
const REG_TX = "0x283bfd6ede1bbb4d458d9c043a7028e9abd25a9280ebb901412c85a5b97030ca";
const BATCH_TX = "0x87ebd251761e9c21d44cbd7005c10e20c1eb371e27e153254866cede261b4ca5";
const BUY_TX = "0x856a8f67d7e7f922be0ac45277e980db5f40bb37f6769271483217410e60421e";
const MACHINE = "0xddC69B799360bdFf98fADfF416386C6AB05D980A";
const NEST = "0xEC31CECaB7D5B3D16c268c07Cf5055D555aDAd91";

const SECTIONS = [
  { id: "top", label: "Nest for Machines", desc: "A machine saves into its owner's Nest." },
  { id: "how", label: "How it works", desc: "Four steps, no new contract." },
  { id: "need", label: "What you need", desc: "A machine, a Nest, a session key." },
  { id: "cost", label: "What it costs", desc: "Pilot funds and what each is for." },
  { id: "proof", label: "Pilot proof", desc: "Team payments on mainnet." },
  { id: "limits", label: "Honest limits", desc: "Status, eligibility and risks." },
] as const;

const STEPS = [
  { title: "The owner connects the Nest", body: "On their own HEPH machine account the owner lists their own Nest as a payment address and sets a per-payment and a daily limit. HEPH enforces those limits on every payment, and the owner can switch it off at once." },
  { title: "The machine pays", body: "The robot's session key signs a plain USDG payment to that address. A relayer submits it through the ERC-4337 EntryPoint, and HEPH's paymaster takes the gas from the machine's prepaid USDG credit." },
  { title: "Nest receives it", body: "The USDG lands in the owner's own Nest account. BELL never holds it: there is no deposit contract, no keeper and no admin key in this path." },
  { title: "Nest buys at the close", body: "At the official on-chain close, Nest buys the stocks and weights the owner chose in their plan. The stock tokens stay in the owner's Nest, and only the owner can withdraw, with the two-key withdrawal." },
] as const;

const NODES = [
  { who: "Owner", line: "Lists the Nest", sub: "payment address + limits on the machine" },
  { who: "Machine 0xddC6…980A", line: "Pays 2 USDG", sub: "session key, gas from USDG credit" },
  { who: "Nest 0xEC31…Ad91", line: "Received +2 USDG", sub: "block 143737701 · BELL never holds it" },
  { who: "Close · 23 Dec 2026", line: "Bought NVDA", sub: "0.06 USDG by the plan · team seller" },
] as const;

const NEED = [
  ["A HEPH machine account", "Created by HEPH's account factory and registered with you as owner and operator."],
  ["Your own BELL Nest with a plan", "Your stocks, weights and contribution are yours to choose. Nest is self-directed; BELL gives no recommendations."],
  ["A session key and a relayer", "The session key can only make payments to addresses you enabled, within your limits. Keys stay on your machine and are never sent to BELL."],
] as const;

const COSTS = [
  ["Registration fee at HEPH", "2 USDG", "Registers the machine and its owner in HEPH's MachineRegistry. Paid to HEPH, not returned."],
  ["Machine balance", "2.5 USDG", "The machine's own money. The first 2 USDG payment goes into the Nest; the rest stays on the machine."],
  ["Gas credit at HEPH's paymaster", "0.5 USDG", "Pays the gas of the robot's operations, so the robot needs no ETH of its own."],
  ["Nest fee", "5 bps of executed buys", "Charged by Nest in USDG, only on buys that actually execute at the close. A fallback or halted close trades nothing and costs nothing."],
  ["Owner wallet gas", "about 0.001 ETH", "Setup transactions and relaying the first payment. Gas on this chain is very cheap, so most of it stays in the wallet."],
] as const;

const LIMITS = [
  ["Status", "Listed as LIVE on HEPH's Bazaar on the strength of a tested payment. The Nest made a buy at the 23 Dec close; HEPH has not checked it. The machine, the Nest and the NVDA seller all belong to the BELL team: that proves the path works, not adoption by anyone outside the team."],
  ["Eligibility", "Not available to U.S. persons. Nest follows Robinhood stock token eligibility rules and is not offered to U.S. persons or in jurisdictions excluded by the token issuer."],
  ["Audit", "Not independently audited. HEPH's SDK is beta and its contracts are not externally audited, and the BELL tools here are not audited either. Start with a small amount."],
  ["Caps", "No BELL-side cap on this path. Your limits are the ones you set in HEPH. Nest's 5,000 USDG account cap is checked only when you deposit in Nest itself, not on a plain transfer."],
  ["Independence", "BELL is independent and is not affiliated with HEPH or Robinhood Markets, Inc. Nothing here is investment, tax or legal advice."],
] as const;

export function MachinesPage() {
  return (
    <div className="lp lp--bell up v5 nest mc" id="top" data-phase="dark">
      <a className="lp-skip" href="#main">Skip to content</a>
      <LandingNav appName="BELL" sections={SECTIONS} />
      <LandingEffects />
      <main id="main">
        <section className="mc-hero">
          <div className="mc-wrap">
            <div>
              <p className="mc-kicker">Nest for Machines · on HEPH&apos;s Bazaar</p>
              <h1>A robot that <em>saves</em> into its owner&apos;s Nest.</h1>
              <p className="mc-lede">
                A HEPH machine pays USDG straight into its owner&apos;s own BELL Nest, and Nest buys the owner&apos;s planned stocks at the on-chain close.
                No contract sits in between, and BELL never holds the money.
              </p>
              <div className="mc-btns">
                <a className="mc-btn mc-btn--solid" href={`${REPO}/docs/machines/PILOT-RUNBOOK.md`} target="_blank" rel="noreferrer">Pilot runbook</a>
                <a className="mc-btn" href={`${REPO}/docs/machines/README.md`} target="_blank" rel="noreferrer">How it is built</a>
                <a className="mc-btn" href="/nest/">BELL Nest</a>
              </div>
              <div className="mc-status">
                <span>Live on HEPH&apos;s Bazaar</span>
                <span>Two team pilot payments on mainnet</span>
                <span>Not for U.S. persons</span>
              </div>
            </div>

            <div className="mc-stage">
              <MachinesStream />
              <span className="mc-tag mc-tag--m">MACHINE · {MACHINE.slice(0, 6)}…{MACHINE.slice(-4)}</span>
              <span className="mc-tag mc-tag--p">HEPH PAYMASTER · gas in USDG</span>
              <span className="mc-tag mc-tag--n">YOUR NEST · {NEST.slice(0, 6)}…{NEST.slice(-4)}</span>
              <a className="mc-receipt" href={`${EXPLORER}/tx/${PAY_TX}`} target="_blank" rel="noreferrer">
                <small>PILOT PAYMENT · 21 DEC 2026 ET · SUCCESS</small>
                <b>2 <span>USDG</span></b>
                <em>machine to Nest, on mainnet. Verify ↗</em>
              </a>
            </div>
          </div>
        </section>

        <section className="mc-sec mc-sec--flow" id="how">
          <div className="mc-wrap mc-wrap--col">
            <div data-lp-reveal>
              <h2>How it works</h2>
              <p className="mc-sec__lede">Everything in the path already exists: HEPH&apos;s machine account and paymaster, and BELL&apos;s Nest. The only new parts are two open-source tools, one for the owner and one for the robot.</p>
            </div>
            <MachinesSteps steps={STEPS} nodes={NODES} />
          </div>
        </section>

        <section className="mc-sec" id="need">
          <div className="mc-wrap">
            <div><h2>What you need</h2></div>
            <div className="mc-cards">
              {NEED.map(([t, b], i) => (
                <article key={t} className="mc-card" data-spot data-lp-reveal style={{ transitionDelay: `${i * 70}ms` }}><h3>{t}</h3><p>{b}</p></article>
              ))}
            </div>
          </div>
        </section>

        <section className="mc-sec" id="cost">
          <div className="mc-wrap">
            <div>
              <h2>What a pilot costs</h2>
              <p className="mc-sec__lede">What it took to run the pilot above, and what each part is for.</p>
            </div>
            <div className="mc-scroll" data-lp-reveal>
              <table className="mc-table">
                <thead><tr><th>WHAT</th><th>AMOUNT</th><th>WHAT IT IS FOR</th></tr></thead>
                <tbody>
                  {COSTS.map(([what, amount, why]) => (
                    <tr key={what}><td>{what}</td><td>{amount}</td><td>{why}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section className="mc-sec" id="proof">
          <div className="mc-wrap">
            <div data-lp-reveal><h2>Pilot proof on mainnet</h2></div>
            <div data-lp-reveal>
              <div className="mc-big"><b>2.25</b><span>USDG</span><i /></div>
              <p className="mc-note">
                Two payments from a HEPH machine into the owner&apos;s Nest: 2 USDG on 21 Dec 2026 (8:01 pm ET), then 0.25 USDG on 22 Dec (6:40 am ET). The machine and the Nest belong to the BELL team, so this shows the path works and nothing more.
                BELL Nest is LIVE on HEPH&apos;s Bazaar, with the second payment as its proof transaction.
              </p>
              <p className="mc-note">
                At the 23 Dec 2026 close (4:02 pm ET) the Nest bought 0.000429 NVDA for 0.06 USDG by its plan. The NVDA seller was also a BELL team wallet, so the machine, the Nest and the seller are all ours. That pilot ran on a v6 Nest; new Nests are on v6.1.
              </p>
              <div className="mc-links">
                <a className="mc-btn mc-btn--solid" href={`${EXPLORER}/tx/${PAY_TX}`} target="_blank" rel="noreferrer">First payment</a>
                <a className="mc-btn" href={`${EXPLORER}/tx/${PAY2_TX}`} target="_blank" rel="noreferrer">Second payment</a>
                <a className="mc-btn" href={`${EXPLORER}/tx/${BATCH_TX}`} target="_blank" rel="noreferrer">Buy order</a>
                <a className="mc-btn" href={`${EXPLORER}/tx/${BUY_TX}`} target="_blank" rel="noreferrer">NVDA buy</a>
                <a className="mc-btn" href="https://www.hephfleet.tech/bazaar/bell-nest" target="_blank" rel="noreferrer">Bazaar listing</a>
                <a className="mc-btn" href={`${EXPLORER}/address/${MACHINE}`} target="_blank" rel="noreferrer">Machine account</a>
                <a className="mc-btn" href={`${EXPLORER}/tx/${REG_TX}`} target="_blank" rel="noreferrer">HEPH registration</a>
                <a className="mc-btn" href={`${EXPLORER}/address/${NEST}`} target="_blank" rel="noreferrer">The Nest</a>
              </div>
            </div>
          </div>
        </section>

        <section className="mc-sec mc-foot" id="limits">
          <div className="mc-wrap">
            <div><h2>Honest limits</h2></div>
            <div>
              <dl className="mc-rows" data-lp-reveal>
                {LIMITS.map(([t, b]) => (
                  <div key={t}><dt>{t}</dt><dd>{b}</dd></div>
                ))}
              </dl>
              <div className="mc-links" style={{ marginTop: 34 }}>
                <a className="mc-btn" href={`${REPO}/scripts/machines/pilot.mjs`} target="_blank" rel="noreferrer">pilot.mjs</a>
                <a className="mc-btn" href={`${REPO}/scripts/machines/machine-save.mjs`} target="_blank" rel="noreferrer">machine-save.mjs</a>
                <a className="mc-btn" href={`${REPO}/scripts/machines/owner-setup.mjs`} target="_blank" rel="noreferrer">owner-setup.mjs</a>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
