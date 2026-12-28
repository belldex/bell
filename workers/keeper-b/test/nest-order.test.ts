import { describe, expect, it } from 'vitest';
import { MIN_LEG_USDG, orderNests, weekKey } from '../src/nest-order.mjs';

const ROUTER = '0x00000000000000000000000000000000000000f1';
const USDG = '0x00000000000000000000000000000000000000d6';
const NVDA = '0x00000000000000000000000000000000000000a1';
const ANT = '0x00000000000000000000000000000000000000a2';
const DUST = '0x000000000000000000000000000000000000d001';
const SMALL = '0x0000000000000000000000000000000000000501';
const BIG = '0x000000000000000000000000000000000000b161';
const IDLE = '0x0000000000000000000000000000000000001d1e';

type Nest = { contribution: bigint; usdg: bigint; lastWeek?: number; active?: boolean; stock?: bigint; drift?: number; assets?: number };

const reader = (nests: Record<string, Nest>, price = 0n) => async (address: string, _abi: unknown, fn: string, args: any[] = []) => {
  if (fn === 'CLOSE_REGISTRY') return '0x000000000000000000000000000000000000c105';
  if (fn === 'hasActivePlan') return nests[address].active ?? true;
  if (fn === 'activePlan') {
    const n = nests[address];
    return { contributionUsdg: n.contribution, cadence: 1, assets: n.assets === 2 ? [NVDA, ANT] : [NVDA], weightsBps: n.assets === 2 ? [5_000, 5_000] : [10_000], driftBps: n.drift ?? 0 };
  }
  if (fn === 'lastExecutedWeek') return nests[address].lastWeek ?? 0;
  if (fn === 'balanceOf') return address === USDG ? nests[args[0]].usdg : address === NVDA ? (nests[args[0]].stock ?? 0n) : 0n;
  if (fn === 'decimals') return 18;
  if (fn === 'latestAuctionClose') return { price };
  if (fn === 'inFlightTotalBuyGross' || fn === 'inFlightSellBase') return 0n;
  throw new Error(`unexpected ${fn}`);
};

const run = (nests: Record<string, Nest>, order: string[], price?: bigint) =>
  orderNests({ read: reader(nests, price), router: ROUTER, usdg: USDG, asset: NVDA, tradingDay: 20261222, nests: order });

describe('Nest batch order', () => {
  it('leaves dust out and puts the largest order last, whatever the factory order is', async () => {
    const nests = {
      [BIG]: { contribution: 5_000_000n, usdg: 9_000_000n },
      [SMALL]: { contribution: 100_000n, usdg: 100_000n },
      [DUST]: { contribution: 2n, usdg: 2n },
    };
    expect(await run(nests, [BIG, DUST, SMALL])).toEqual({ ordered: [SMALL, BIG], dust: [DUST] });
  });

  it('keeps Nests that place nothing at the front so the router can record the skip', async () => {
    const nests = {
      [BIG]: { contribution: 5_000_000n, usdg: 5_000_000n },
      [IDLE]: { contribution: 9_000_000n, usdg: 1n },
      [SMALL]: { contribution: MIN_LEG_USDG, usdg: MIN_LEG_USDG },
    };
    expect(await run(nests, [BIG, IDLE, SMALL])).toEqual({ ordered: [IDLE, SMALL, BIG], dust: [] });
  });

  it('does not count a Nest that already bought this week as an order', async () => {
    const nests = {
      [SMALL]: { contribution: 100_000n, usdg: 100_000n },
      [BIG]: { contribution: 5_000_000n, usdg: 5_000_000n, lastWeek: weekKey(20261222) },
    };
    expect(await run(nests, [SMALL, BIG])).toEqual({ ordered: [BIG, SMALL], dust: [] });
  });

  it('judges a drift rebalance sell by its value', async () => {
    const price = 100n * 10n ** 18n;
    const nests = {
      [SMALL]: { contribution: 100_000n, usdg: 100_000n, assets: 2 },
      [BIG]: { contribution: 5_000_000n, usdg: 5_000_000n, assets: 2, drift: 500, stock: 10n * 10n ** 18n },
      // 100 raw USDG of stock and a 2 raw contribution: the sell it asks for is dust.
      [DUST]: { contribution: 2n, usdg: 2n, assets: 2, drift: 500, stock: 10n ** 12n },
    };
    expect(await run(nests, [BIG, DUST, SMALL], price)).toEqual({ ordered: [SMALL, BIG], dust: [DUST] });
  });

  it('matches the Monday week index of NestTypes.weekKey', () => {
    expect(weekKey(19700101)).toBe(0);
    expect(weekKey(19700105)).toBe(1);
    expect(weekKey(20261222)).toBe(weekKey(20261221));
    expect(weekKey(20261221)).toBe(weekKey(20261220) + 1);
  });
});
