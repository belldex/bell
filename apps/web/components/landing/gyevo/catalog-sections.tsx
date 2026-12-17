import {
  ArrowLeftRight, Atom, BadgeCheck, BellRing, DoorOpen, FlaskConical, Gavel, KeyRound, PiggyBank,
  RadioTower, ScanSearch, ShieldCheck, Vault,
} from "lucide-react";
import Link from "next/link";
import "./catalog.css";
import { PerpsTile } from "./perps-tile";

/* The products BELL shipped after the first pool, in three chapters: the trading day, holding, and
   what lives beyond the pool. Each card states what it is and where it runs. */

type Status = "mainnet" | "testnet";
const Badge = ({ status }: { status: Status }) => <span className="ct-badge" data-status={status}>{status === "mainnet" ? "Mainnet" : "Testnet"}</span>;

/* Logos of what a product is built with or deals in. `mono` turns a dark mark white. */
type Mark = { src: string; alt: string; mono?: boolean };
const ROBINHOOD: Mark = { src: "/landing/partners/robinhood.svg", alt: "Robinhood", mono: true };
const UNISWAP: Mark = { src: "/landing/partners/uniswap.svg", alt: "Uniswap", mono: true };
const ELYSIUM: Mark = { src: "/landing/partners/elysium.svg", alt: "Elysium" };
const BASE: Mark = { src: "/assets/brands/base-lockup-white.svg", alt: "Base" };
const LAYERZERO: Mark = { src: "/assets/brands/layerzero.png", alt: "LayerZero", mono: true };
const USDG: Mark = { src: "/assets/tokens/usdg.png", alt: "USDG" };
const NVDA: Mark = { src: "/assets/tokens/nvda.svg", alt: "NVDA" };

const Marks = ({ items }: { items: readonly Mark[] }) => (
  <span className="ct-marks">
    {items.map((mark) => <img key={mark.alt} src={mark.src} alt={mark.alt} data-mono={mark.mono} data-name={mark.alt} />)}
  </span>
);

const Emblem = ({ icon: Icon }: { icon: typeof Vault }) => <span className="ct-icon" aria-hidden="true"><Icon size={20} /></span>;

const DAY = [
  { at: "9:30", name: "Opening Bell", icon: BellRing, marks: [NVDA, USDG], href: "#auction", status: "mainnet", text: "Orders gather after the close and clear at one price when the market opens.", fact: "One clearing price" },
  { at: "Every open", name: "The Specialist", icon: ShieldCheck, marks: [USDG], href: "/specialist/", status: "mainnet", text: "A bonded market maker for each stock must quote every Opening Bell and keep depth on the floor.", fact: "Bond slashed for missing" },
  { at: "In session", name: "Upstairs", icon: ArrowLeftRight, marks: [NVDA, USDG], href: "/upstairs/", status: "mainnet", text: "Two wallets trade a large block directly, in one transaction, inside the session price band.", fact: "No pool touched" },
  { at: "3:50 to 4:00", name: "Closing Bell", icon: Gavel, marks: [NVDA], href: "/v5/", status: "mainnet", text: "An onchain closing auction gives every BELL stock a real close that other contracts can read.", fact: "150 bps price band" },
] as const;

export function TradingDaySection() {
  return (
    <section className="lp-sec ct" id="trading-day" aria-labelledby="ct-day-title">
      <div className="lp-wrap">
        <header className="ct-head" data-lp-reveal>
          <p className="ct-eyebrow">The full session · US Eastern</p>
          <h2 className="lp-h2" id="ct-day-title">A whole market day, <em className="o">onchain.</em></h2>
          <p className="lp-lead">An open, a market maker, a desk for size and a close. Each one is its own contract you can check.</p>
        </header>
        <ol className="ct-day">
          {DAY.map((stop, i) => (
            <li key={stop.name} data-lp-reveal style={{ ["--i" as string]: i + 1 }}>
              <time>{stop.at}</time>
              <Link href={stop.href} className="ct-card" data-spot>
                <Emblem icon={stop.icon} />
                <Badge status={stop.status} />
                <h3>{stop.name}</h3>
                <p>{stop.text}</p>
                <Marks items={stop.marks} />
                <span className="ct-fact">{stop.fact}</span>
                <span className="ct-go" aria-hidden="true">↗</span>
              </Link>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function HoldSection() {
  return (
    <section className="lp-sec ct" id="protect" aria-labelledby="ct-hold-title">
      <div className="lp-wrap">
        <header className="ct-head" data-lp-reveal>
          <p className="ct-eyebrow">Holding · two keys</p>
          <h2 className="lp-h2" id="ct-hold-title">Hold it like it <em className="o">has to last.</em></h2>
          <p className="lp-lead">Your wallet key, plus a post-quantum key that is yours too. Opt in where you want the second lock.</p>
        </header>
        <div className="ct-vaults">
          <Link href="/nest/" className="ct-vault" data-spot data-lp-reveal>
            <Badge status="mainnet" />
            <div className="ct-art ct-art--nest" aria-hidden="true">
              {Array.from({ length: 20 }, (_, i) => <i key={i} data-on={i % 5 === 4} />)}
            </div>
            <h3><Emblem icon={PiggyBank} />Nest <small>v6</small></h3>
            <p>A personal long-term account for tokenized stocks that buys only at the official close. Never pooled, and no one else holds it.</p>
            <Marks items={[NVDA, USDG]} />
            <span className="ct-fact">Buys at the close · two keys to withdraw</span>
          </Link>
          <Link href="/vault/" className="ct-vault" data-spot data-lp-reveal style={{ ["--i" as string]: 1 }}>
            <Badge status="mainnet" />
            <div className="ct-art ct-art--keys" aria-hidden="true">
              <b><KeyRound size={18} />ECDSA</b><i>+</i><b><Atom size={18} />SHRINCS</b>
            </div>
            <h3><Emblem icon={Vault} />Einstein Vault <small>v5.2</small></h3>
            <p>A BELL liquidity position that moves only when both your wallet and your own post-quantum key sign.</p>
            <Marks items={[UNISWAP]} />
            <span className="ct-fact">LP positions · opt-in</span>
          </Link>
          <Link href="/einstein/ant/" className="ct-vault" data-spot data-lp-reveal style={{ ["--i" as string]: 2 }}>
            <Badge status="mainnet" />
            <div className="ct-art ct-art--halt" aria-hidden="true">
              <span /><span /><span data-halt="true" /><span data-halt="true" /><span /><span />
            </div>
            <h3><Emblem icon={Atom} />Einstein Hooks <small>v3</small></h3>
            <p>Pools whose controls are post-quantum signed and that know when a stock is halted or has an event.</p>
            <Marks items={[UNISWAP, NVDA]} />
            <span className="ct-fact">Halt and event aware · exits never blocked</span>
          </Link>
        </div>
      </div>
    </section>
  );
}

export function BeyondSection() {
  return (
    <section className="lp-sec ct" id="beyond" aria-labelledby="ct-beyond-title">
      <div className="lp-wrap">
        <header className="ct-head" data-lp-reveal>
          <p className="ct-eyebrow">Beyond the pool</p>
          <h2 className="lp-h2" id="ct-beyond-title">The same clock, <em className="o">more places.</em></h2>
        </header>
        <PerpsTile />
        <div className="ct-bento">
          <Link href="/clock-relay/" className="ct-tile" data-spot data-lp-reveal style={{ ["--i" as string]: 1 }}>
            <Badge status="mainnet" />
            <h3><Emblem icon={RadioTower} />Clock Relay</h3>
            <p>The session and halt state, sent to Base through LayerZero. A stale answer reads as closed.</p>
            <span className="ct-route"><Marks items={[ROBINHOOD]} /><i /><Marks items={[LAYERZERO]} /><i /><Marks items={[BASE]} /></span>
          </Link>
          <Link href="/integrate/" className="ct-tile" data-spot data-lp-reveal style={{ ["--i" as string]: 2 }}>
            <Badge status="mainnet" />
            <h3><Emblem icon={ScanSearch} />The Lens &amp; v7.1</h3>
            <p>One shared hook on canonical Uniswap v4 with 24-hour dynamic caps, plus read-only preflight quotes and daily depth.</p>
            <code>quoteExactIn(poolId, side, amount)</code>
            <Marks items={[UNISWAP]} />
          </Link>
          <Link href="/verify/" className="ct-tile" data-spot data-lp-reveal>
            <Badge status="mainnet" />
            <h3><Emblem icon={BadgeCheck} />Verify a pool</h3>
            <p>Four checks from a hook address: who created it, what it may do, its fees and its rules.</p>
          </Link>
          <Link href="/proof/" className="ct-tile" data-spot data-lp-reveal style={{ ["--i" as string]: 1 }}>
            <Badge status="mainnet" />
            <h3><Emblem icon={DoorOpen} />Exit proof</h3>
            <p>When you can withdraw, run on every pool, with the withdrawals on record.</p>
          </Link>
          <Link href="/elysium/" className="ct-tile ct-tile--wide" data-spot data-lp-reveal style={{ ["--i" as string]: 2 }}>
            <Badge status="testnet" />
            <h3><Emblem icon={FlaskConical} />Elysium</h3>
            <p>The same BELL contracts on Elysium: pools, swaps, refusals and an opening auction.</p>
            <Marks items={[ELYSIUM]} />
          </Link>
        </div>
      </div>
    </section>
  );
}
