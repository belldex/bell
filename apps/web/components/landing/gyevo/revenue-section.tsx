import Link from "next/link";
import proof from "@/components/revenue/revenue-proof.json";
import { amount, utc } from "@/components/revenue/format";

/* The $BELL chapter of the homepage: the protocol's fee count, read from the revenue proof, with who paid it on the same line. */
export function RevenueSection() {
  const t = proof.totals;
  return (
    <section className="lp-sec lp-facts" id="bell-token" aria-labelledby="bell-token-title">
      <div className="lp-wrap">
        <header className="lp-facts__head" data-lp-reveal>
          <div className="lp-facts__title">
            <p className="lp-facts__eyebrow">$BELL · protocol fees</p>
            <h2 className="lp-facts__headline" id="bell-token-title">Every fee, on the record</h2>
          </div>
          <div className="lp-facts__stamp">
            <span className="lp-facts__stamp-label">Snapshot</span>
            <time dateTime={proof.endTime}><span>{utc(proof.endTime)}</span><strong>UTC</strong></time>
            <span className="lp-facts__stamp-note">block {proof.endBlock.toLocaleString("en-US")}</span>
          </div>
        </header>
        <dl className="lp-facts__grid" data-lp-reveal>
          <div className="lp-fact" data-spot><dt>Fees received</dt><dd>{amount(t.revenueUsdg)} USDG</dd></div>
          <div className="lp-fact" data-spot><dt>Paid by outside users</dt><dd>{amount(t.outsidePaidUsdg)} USDG</dd></div>
          <div className="lp-fact" data-spot><dt>Paid by team and tester wallets</dt><dd>{amount(t.teamPaidUsdg)} USDG</dd></div>
          <div className="lp-fact" data-spot><dt>Swap fees</dt><dd>Go to LPs · not protocol revenue</dd></div>
        </dl>
        <p className="lp-lead" data-lp-reveal><Link href="/revenue" style={{ textDecoration: "underline", textUnderlineOffset: 4 }}>Open the revenue page: every transaction, linked →</Link></p>
      </div>
    </section>
  );
}
