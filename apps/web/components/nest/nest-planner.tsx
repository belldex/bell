"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function NestPlanner({ rehearsalAccount }: { rehearsalAccount: string }) {
  const router = useRouter();
  const [contribution, setContribution] = useState(100);
  const [cadence, setCadence] = useState<"weekly" | "daily">("weekly");
  const [nvdaPct, setNvdaPct] = useState(50);
  const [driftBps, setDriftBps] = useState(500);
  const [lookupAddr, setLookupAddr] = useState("");

  const antPct = 100 - nvdaPct;
  const nvdaBps = nvdaPct * 100;
  const antBps = antPct * 100;
  const nvdaUsdg = (contribution * nvdaPct) / 100;
  const antUsdg = (contribution * antPct) / 100;
  const feeUsdg = (contribution * 5) / 10000;
  const rawContribution = Math.round(contribution * 1_000_000);

  const cliCommand = `node scripts/nest/nest-ops.mjs set-plan --nest <YOUR_NEST> --usdg ${rawContribution} --cadence ${cadence} --assets NVDA:${nvdaBps},ANT:${antBps} --drift ${driftBps}`;

  const handleLookup = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lookupAddr.trim().toLowerCase();
    if (!cleaned) {
      router.push("/nest/rehearsal/");
      return;
    }
    router.push(`/nest/${encodeURIComponent(cleaned)}/`);
  };

  return (
    <div className="nest-grid-2">
      <div className="nest-panel">
        <h3>Plan parameters (user-directed)</h3>
        <p>
          You choose the stocks, weights, cadence, and drift threshold. BELL offers no model portfolios, no recommendations, and no default allocation.
        </p>

        <div className="nest-field">
          <label htmlFor="nest-contrib">
            <span>Contribution per execution (USDG)</span>
            <strong>${contribution.toFixed(0)} USDG</strong>
          </label>
          <input
            id="nest-contrib"
            className="nest-range"
            type="range"
            min={10}
            max={1000}
            step={10}
            value={contribution}
            onChange={(e) => setContribution(Number(e.target.value))}
          />
        </div>

        <div className="nest-field">
          <label htmlFor="nest-cadence">
            <span>Cadence</span>
            <strong>{cadence.toUpperCase()}</strong>
          </label>
          <select
            id="nest-cadence"
            className="nest-select"
            value={cadence}
            onChange={(e) => setCadence(e.target.value as "weekly" | "daily")}
          >
            <option value="weekly">WEEKLY (first trading day of ET week)</option>
            <option value="daily">DAILY (every trading day close)</option>
          </select>
        </div>

        <div className="nest-field">
          <label htmlFor="nest-split">
            <span>Custom split (must sum to 10,000 bps)</span>
            <strong>NVDA {nvdaPct}% / ANT {antPct}%</strong>
          </label>
          <input
            id="nest-split"
            className="nest-range"
            type="range"
            min={10}
            max={90}
            step={5}
            value={nvdaPct}
            onChange={(e) => setNvdaPct(Number(e.target.value))}
          />
        </div>

        <div className="nest-field">
          <label htmlFor="nest-drift">
            <span>Rebalance drift threshold</span>
            <strong>{driftBps} bps ({(driftBps / 100).toFixed(1)}%)</strong>
          </label>
          <input
            id="nest-drift"
            className="nest-range"
            type="range"
            min={100}
            max={2500}
            step={100}
            value={driftBps}
            onChange={(e) => setDriftBps(Number(e.target.value))}
          />
        </div>

        <ul className="nest-kv">
          <li><span>NVDA leg at close</span><strong>{nvdaUsdg.toFixed(2)} USDG ({nvdaBps} bps)</strong></li>
          <li><span>ANT leg at close</span><strong>{antUsdg.toFixed(2)} USDG ({antBps} bps)</strong></li>
          <li><span>Execution fee (5 bps filled only)</span><strong>{feeUsdg.toFixed(4)} USDG</strong></li>
          <li><span>Fee on fallback / halt refund</span><strong>0.0000 USDG</strong></li>
          <li><span>Plan updates</span><strong>Immediate (owner wallet)</strong></li>
        </ul>

        <div className="nest-disclosure">
          <code>{cliCommand}</code>
        </div>
      </div>

      <div className="nest-panel">
        <h3>Inspect a daily statement</h3>
        <p>
          Every Nest generates a deterministic daily statement rebuilt strictly from chain events and <code>CloseRegistry</code> prints. Open the verified 4-week local Anvil rehearsal statement or inspect any deployed Nest account.
        </p>

        <ul className="nest-kv" style={{ marginBottom: 18 }}>
          <li><span>Verified rehearsal account</span><strong>{rehearsalAccount.slice(0, 10)}…{rehearsalAccount.slice(-8)}</strong></li>
          <li><span>Window covered</span><strong>4 weekly cycles + fallback + drift rebalance</strong></li>
          <li><span>Balance replay proof</span><strong>0-wei discrepancy (exact)</strong></li>
          <li><span>Two-key withdraw check</span><strong>ECDSA-only reverted, 2-key passed</strong></li>
        </ul>

        <div className="up-actions" style={{ marginBottom: 18 }}>
          <a className="up-btn up-btn--solid" href="/nest/rehearsal/">Open 4-week statement</a>
          <a className="up-btn" href={`/nest/${rehearsalAccount.toLowerCase()}/`}>Open by address</a>
        </div>

        <form onSubmit={handleLookup}>
          <div className="nest-field" style={{ marginBottom: 0 }}>
            <label htmlFor="nest-lookup">
              <span>Inspect any Nest address</span>
              <strong>0x…</strong>
            </label>
            <div className="nest-lookup">
              <input
                id="nest-lookup"
                className="nest-input"
                type="text"
                placeholder="0x624dC0EcEFD94640D316eE3ACfD147Ed9B764638"
                value={lookupAddr}
                onChange={(e) => setLookupAddr(e.target.value)}
              />
              <button type="submit" className="up-btn">Inspect</button>
            </div>
          </div>
        </form>

        <div className="nest-disclosure">
          Past values are not a promise of future values. Prices come exclusively from BELL&apos;s on-chain close. Nest contracts are not independently audited; account value is capped at 5,000 USDG until an independent audit closes.
        </div>
      </div>
    </div>
  );
}
