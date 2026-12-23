// Same method as scripts/integrations/depth-snapshot.mjs: walk the pool's real liquidity tick by tick, before fees.
import { parseAbi } from 'viem';
import { STATE_VIEW } from './addresses.mjs';

const Q96 = 1n << 96n;
const WINDOW_TICKS = 700; // 5 percent is about 490 ticks; the rest is margin

const STATE_VIEW_ABI = parseAbi([
  'function getSlot0(bytes32) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)',
  'function getLiquidity(bytes32) view returns (uint128)',
  'function getTickBitmap(bytes32, int16) view returns (uint256)',
  'function getTickLiquidity(bytes32, int24) view returns (uint128 liquidityGross, int128 liquidityNet)',
]);

const MAGIC = [
  [0x1n, 0xfffcb933bd6fad37aa2d162d1a594001n], [0x2n, 0xfff97272373d413259a46990580e213an], [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n], [0x10n, 0xffcb9843d60f6159c9db58835c926644n], [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40n, 0xff2ea16466c96a3843ec78b326b52861n], [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n], [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200n, 0xf987a7253ac413176f2b074cf7815e54n], [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n], [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n], [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n], [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000n, 0x31be135f97d08fd981231505542fcfa6n], [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n], [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000n, 0x2216e584f5fa1ea926041bedfe98n], [0x80000n, 0x48a170391f7dc42444e8fa2n],
];

export function sqrtAtTick(tick) {
  const abs = BigInt(tick < 0 ? -tick : tick);
  let ratio = abs & 1n ? MAGIC[0][1] : 1n << 128n;
  for (const [bit, mul] of MAGIC.slice(1)) if (abs & bit) ratio = (ratio * mul) >> 128n;
  if (tick > 0) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

const amount0Delta = (a, b, L) => (L * Q96 * (b - a)) / (b * a); // a < b
const amount1Delta = (a, b, L) => (L * (b - a)) / Q96;
const isqrtScaled = (x) => BigInt(Math.round(Math.sqrt(x) * 1e18));

/** Walks initialized ticks until the sqrt price reaches `target`. Returns the input amount and whether the target was reached. */
export function walk({ s, L, tick, ticks, target, down }) {
  let amount = 0n;
  const list = down ? ticks.filter((t) => t.tick <= tick).sort((x, y) => y.tick - x.tick) : ticks.filter((t) => t.tick > tick).sort((x, y) => x.tick - y.tick);
  for (const t of list) {
    const edge = sqrtAtTick(t.tick);
    if (down ? edge <= target : edge >= target) break;
    if (L > 0n) amount += down ? amount0Delta(edge, s, L) : amount1Delta(s, edge, L);
    s = edge;
    L = down ? L - t.net : L + t.net;
    if (L < 0n) throw new Error('negative liquidity while walking ticks');
  }
  if (L === 0n) return { amount, reachable: false };
  amount += down ? amount0Delta(target, s, L) : amount1Delta(s, target, L);
  return { amount, reachable: true };
}

/** USDG (in the USDG token's smallest unit) that moves the stock price by 1 and 5 percent, buying and selling. */
export async function readDepth(client, market, blockNumber) {
  const view = { address: STATE_VIEW, abi: STATE_VIEW_ABI, blockNumber };
  const [[sqrtP, tick], L] = await Promise.all([
    client.readContract({ ...view, functionName: 'getSlot0', args: [market.poolId] }),
    client.readContract({ ...view, functionName: 'getLiquidity', args: [market.poolId] }),
  ]);
  const spacing = market.tickSpacing;
  const lo = Math.floor((tick - WINDOW_TICKS) / spacing);
  const hi = Math.floor((tick + WINDOW_TICKS) / spacing);
  const words = [];
  for (let w = lo >> 8; w <= hi >> 8; w += 1) words.push(w);
  const maps = await Promise.all(words.map((w) => client.readContract({ ...view, functionName: 'getTickBitmap', args: [market.poolId, w] })));
  const initialized = [];
  words.forEach((w, i) => {
    for (let bit = 0; bit < 256; bit += 1) {
      const c = w * 256 + bit;
      if (((maps[i] >> BigInt(bit)) & 1n) && c >= lo && c <= hi) initialized.push(c * spacing);
    }
  });
  const ticks = await Promise.all(initialized.map(async (t) => {
    const [, net] = await client.readContract({ ...view, functionName: 'getTickLiquidity', args: [market.poolId, t] });
    return { tick: t, net };
  }));

  // The walk is written for USDG as currency0. With USDG as currency1 the directions swap.
  const usdgIsZero = market.usdgIndex === 0;
  const stockInUsdg = (stockRaw) => (usdgIsZero ? (stockRaw * Q96 * Q96) / (sqrtP * sqrtP) : (stockRaw * sqrtP * sqrtP) / (Q96 * Q96));
  const moves = {};
  for (const pct of [1, 5]) {
    const f = pct / 100;
    // Buying pushes the stock price up: with USDG as currency0 the sqrt price falls, otherwise it rises.
    const buyFactor = usdgIsZero ? 1 + f : 1 / (1 + f);
    const sellFactor = usdgIsZero ? 1 - f : 1 / (1 - f);
    const buy = walk({ s: sqrtP, L, tick, ticks, target: (sqrtP * 10n ** 18n) / isqrtScaled(buyFactor), down: usdgIsZero });
    const sell = walk({ s: sqrtP, L, tick, ticks, target: (sqrtP * 10n ** 18n) / isqrtScaled(sellFactor), down: !usdgIsZero });
    moves[`buy_${pct}pct`] = { raw: buy.amount, reachable: buy.reachable };
    moves[`sell_${pct}pct`] = { raw: stockInUsdg(sell.amount), reachable: sell.reachable };
  }
  return { moves, activeLiquidity: L, tick };
}
