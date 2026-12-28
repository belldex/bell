/**
 * Orders the Nests for one NestCloseRouter.submitBatch.
 *
 * The router gives the last buyer and the last seller of a batch whatever rounding leaves over. When that last Nest is tiny, the
 * remainder can exceed its own order, `distributeBatch` underflows and the whole batch stays in the immutable router. So the keeper
 * leaves out orders under MIN_LEG_USDG and puts the largest order last.
 *
 * This lowers the risk for batches the keeper submits. It cannot stop someone else from calling `submitBatch` first.
 */
import { parseAbi } from 'viem';

export const MIN_LEG_USDG = 10_000n; // 0.01 USDG
const WEEKLY = 1;
const BPS = 10_000n;

const NEST = parseAbi([
  'function hasActivePlan() view returns (bool)',
  'function activePlan() view returns ((uint256 contributionUsdg,uint8 cadence,address[] assets,uint16[] weightsBps,uint16 driftBps))',
  'function lastExecutedWeek(address) view returns (uint32)',
  'function lastExecutedDay(address) view returns (uint32)',
]);
const ROUTER = parseAbi([
  'function CLOSE_REGISTRY() view returns (address)',
  'function inFlightSellBase(address,uint32,address) view returns (uint256)',
  'function inFlightTotalBuyGross(address,uint32) view returns (uint256)',
]);
const REGISTRY = parseAbi([
  'function latestAuctionClose(address) view returns ((address asset,uint32 tradingDay,uint256 price,uint256 matchedVolume,uint256 referencePrice,uint8 source,uint64 settledAtBlock,uint8 orders,uint8 owners))',
]);
const TOKEN = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
]);

/** Monday-aligned week index of a YYYYMMDD day, the same number as NestTypes.weekKey. */
export function weekKey(yyyymmdd) {
  const y = Math.floor(yyyymmdd / 10000);
  const m = Math.floor(yyyymmdd / 100) % 100;
  const days = Date.UTC(y, m - 1, yyyymmdd % 100) / 86_400_000;
  return Math.floor((days + 3) / 7);
}

/** The order the router would place for this Nest, mirroring NestCloseRouter._computeLeg. `usdg` is its value in raw USDG. */
async function plannedLeg({ read, router, registry, usdg, asset, tradingDay, nest }) {
  const none = { places: false, usdg: 0n };
  if (!(await read(nest, NEST, 'hasActivePlan'))) return none;
  const plan = await read(nest, NEST, 'activePlan');
  const idx = plan.assets.findIndex((a) => a.toLowerCase() === asset.toLowerCase());
  if (idx < 0) return none;

  const weekly = Number(plan.cadence) === WEEKLY;
  const last = Number(await read(nest, NEST, weekly ? 'lastExecutedWeek' : 'lastExecutedDay', [asset]));
  if (last >= (weekly ? weekKey(tradingDay) : tradingDay)) return none;

  const [usdgNow, pulled] = await Promise.all([
    read(usdg, TOKEN, 'balanceOf', [nest]),
    read(router, ROUTER, 'inFlightTotalBuyGross', [nest, tradingDay]),
  ]);
  if (usdgNow + pulled < plan.contributionUsdg) return none;

  const holdings = await Promise.all(plan.assets.map(async (a) => {
    const [bal, inFlight, close, decimals] = await Promise.all([
      read(a, TOKEN, 'balanceOf', [nest]),
      read(router, ROUTER, 'inFlightSellBase', [nest, tradingDay, a]),
      read(registry, REGISTRY, 'latestAuctionClose', [a]),
      read(a, TOKEN, 'decimals'),
    ]);
    const unit = 10n ** BigInt(decimals);
    const total = bal + inFlight;
    // USDG has 6 decimals, a close price has 18.
    return { bal, price: close.price, unit, value: (total * close.price) / unit / 10n ** 12n, missing: total !== 0n && close.price === 0n };
  }));

  const portfolio = holdings.reduce((sum, h) => sum + h.value, 0n);
  const missing = holdings.some((h) => h.missing);
  const drift = BigInt(plan.driftBps);
  const drifted = drift !== 0n && portfolio !== 0n && !missing && holdings.some((h, i) => {
    const now = (h.value * BPS) / portfolio;
    const want = BigInt(plan.weightsBps[i]);
    return (now >= want ? now - want : want - now) > drift;
  });

  const target = holdings[idx];
  if (drifted && target.price !== 0n) {
    const desired = ((portfolio + plan.contributionUsdg) * BigInt(plan.weightsBps[idx])) / BPS;
    if (desired > target.value) {
      const buy = desired - target.value > usdgNow ? usdgNow : desired - target.value;
      return { places: buy !== 0n, usdg: buy };
    }
    if (target.value > desired) {
      let sell = ((target.value - desired) * 10n ** 12n * target.unit) / target.price;
      if (sell > target.bal) sell = target.bal;
      return { places: sell !== 0n, usdg: (sell * target.price) / target.unit / 10n ** 12n };
    }
    return none;
  }

  const standard = (plan.contributionUsdg * BigInt(plan.weightsBps[idx])) / BPS;
  if (standard === 0n || standard > usdgNow) return none;
  return { places: true, usdg: standard };
}

/**
 * Nests with no order stay first (the router records why it skipped them), orders under MIN_LEG_USDG are left out, and the rest go
 * smallest to largest. A failed read throws: submitting an unchecked order is worse than trying again on the next tick.
 */
export async function orderNests({ read, router, usdg, asset, tradingDay, nests }) {
  if (nests.length === 0) return { ordered: [], dust: [] };
  const registry = await read(router, ROUTER, 'CLOSE_REGISTRY');
  const legs = await Promise.all(
    nests.map(async (nest) => ({ nest, ...(await plannedLeg({ read, router, registry, usdg, asset, tradingDay, nest })) })),
  );
  const isDust = (l) => l.places && l.usdg < MIN_LEG_USDG;
  const ordered = legs.filter((l) => !isDust(l)).sort((a, b) => (a.usdg < b.usdg ? -1 : a.usdg > b.usdg ? 1 : 0));
  return { ordered: ordered.map((l) => l.nest), dust: legs.filter(isDust).map((l) => l.nest) };
}
