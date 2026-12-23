// BELL's two auctions: the Opening Bell of a v7.1 pool and the v5 Closing Bell of a stock.
import { erc20Abi } from 'viem';
import { CLOSING_AUCTION_ABI, OPENING_AUCTION_ABI } from './abi.mjs';
import { CLOSING_AUCTIONS, USDG } from './addresses.mjs';
import { amount, easternTime } from './format.mjs';

export const STAGES = ['IDLE', 'ARMED', 'OPEN', 'LOCKED', 'SETTLED', 'REFUNDED'];
export const Q96 = 1n << 96n;
const LOOK_BACK = 10n;

const token = async (client, address, blockNumber) => {
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address, abi: erc20Abi, functionName: 'symbol', blockNumber }),
    client.readContract({ address, abi: erc20Abi, functionName: 'decimals', blockNumber }),
  ]);
  return { address, symbol, decimals: Number(decimals) };
};

/** The auction contract of one kind for a stock, with the two tokens it trades, or null when there is none. */
export async function findAuction(client, kind, symbol, markets, blockNumber) {
  const market = markets.find((m) => m.stock.symbol.toUpperCase() === symbol);
  if (kind === 'opening') {
    return market?.auction ? { kind, address: market.auction, abi: OPENING_AUCTION_ABI, stock: market.stock, usdg: market.usdg } : null;
  }
  const closing = CLOSING_AUCTIONS[symbol];
  if (!closing) return null;
  const [stock, usdg] = await Promise.all([token(client, closing.stock, blockNumber), token(client, USDG, blockNumber)]);
  return { kind, address: closing.auction, abi: CLOSING_AUCTION_ABI, stock, usdg };
}

export const auctionReader = (client, auction, blockNumber) => (functionName, args = []) =>
  client.readContract({ address: auction.address, abi: auction.abi, functionName, args, blockNumber });

const priceText = (priceX96, auction) => amount((priceX96 * 10n ** BigInt(auction.stock.decimals)) / Q96, auction.usdg.decimals).value;

export async function auctionState(client, auction, blockNumber) {
  const read = auctionReader(client, auction, blockNumber);
  const closing = auction.kind === 'closing';
  const [cycleId, stage, lead, minBuy, minSell] = await Promise.all([
    read('cycleId'), read('currentStage'), read(closing ? 'AUCTION_LEAD' : 'auctionLead'),
    read(closing ? 'MIN_ORDER_SIZE_QUOTE' : 'minOrderSizeQuote'), read(closing ? 'MIN_ORDER_SIZE_BASE' : 'minOrderSizeBase'),
  ]);
  const minimum = { buy_usdg: amount(minBuy, auction.usdg.decimals), sell_shares: amount(minSell, auction.stock.decimals) };
  if (cycleId === 0n) return { contract: auction.address, stage: 'never run', cycles: 0, minimum_order: minimum, last_clearing: null };

  const [orders, current, closeTime] = await Promise.all([read('orderCount'), read('cycleSummary', [cycleId]), closing ? read('closeTime') : null]);
  const at = Number(closeTime ?? current[0]);
  let last = null;
  for (let cycle = cycleId; cycle > 0n && cycle > cycleId - LOOK_BACK; cycle -= 1n) {
    const [time, , cycleStage, priceX96, matchedBase] = cycle === cycleId ? current : await read('cycleSummary', [cycle]);
    if (STAGES[cycleStage] !== 'SETTLED' || priceX96 === 0n) continue;
    last = {
      cycle: Number(cycle),
      time_eastern: easternTime(Number(time)),
      price_usdg_per_share: priceText(priceX96, auction),
      matched_shares: amount(matchedBase, auction.stock.decimals),
    };
    break;
  }
  let band = null;
  if (closing) {
    const [bps, stored, live] = await Promise.all([read('BAND_BPS'), read('cycleReferenceQ96', [cycleId]), read('referenceNow')]);
    // Before the first order of a cycle the reference is not stored yet; the live one is what that order would fix.
    const reference = stored !== 0n ? stored : (live[0] * 10n ** BigInt(auction.usdg.decimals) * Q96) / 10n ** BigInt(18 + auction.stock.decimals);
    // A stale live price cannot carry a first order: the contract refuses it until the feed updates.
    band = reference === 0n || (stored === 0n && !live[2]) ? null : {
      reference_price: priceText(reference, auction),
      lowest_limit: priceText((reference * (10_000n - BigInt(bps))) / 10_000n, auction),
      highest_limit: priceText((reference * (10_000n + BigInt(bps))) / 10_000n, auction),
    };
  }
  return {
    contract: auction.address,
    stage: STAGES[stage] ?? 'UNKNOWN',
    cycles: Number(cycleId),
    orders_in_current_cycle: Number(orders),
    orders_open_unix: at - Number(lead),
    orders_open_eastern: easternTime(at - Number(lead)),
    auction_time_unix: at,
    auction_time_eastern: easternTime(at),
    minimum_order: minimum,
    limit_band: band,
    reference_stale: closing && band === null,
    last_clearing: last,
  };
}

/** One address's orders in the latest cycles, so it knows what it can still cancel or claim. */
export async function ownerOrders(client, auction, owner, blockNumber) {
  const read = auctionReader(client, auction, blockNumber);
  const cycleId = await read('cycleId');
  const cycles = [];
  for (let cycle = cycleId; cycle > 0n && cycle > cycleId - LOOK_BACK; cycle -= 1n) cycles.push(cycle);
  const listed = await Promise.all(cycles.map(async (cycle) => {
    const count = await read('cycleOrderCount', [cycle]);
    const ids = await Promise.all(Array.from({ length: Number(count) }, (_, i) => read('cycleOrderId', [cycle, i])));
    return Promise.all(ids.map(async (id) => ({ id, order: await read('order', [id]), cycle })));
  }));
  const mine = listed.flat().filter(({ order }) => order.owner.toLowerCase() === owner.toLowerCase());
  return Promise.all(mine.map(async ({ id, order, cycle }) => {
    const [baseFill, quotePayout, quoteRefund] = await read('allocation', [cycle, id]);
    return {
      order_id: Number(id),
      cycle: Number(cycle),
      side: order.isBuyer ? 'buy' : 'sell',
      amount_in: amount(order.amountIn, order.isBuyer ? auction.usdg.decimals : auction.stock.decimals),
      limit_price: priceText(order.limitPriceX96, auction),
      cancelled: order.cancelled,
      claimed: order.claimed,
      filled_shares: amount(baseFill, auction.stock.decimals),
      usdg_payout: amount(quotePayout, auction.usdg.decimals),
      usdg_refund: amount(quoteRefund, auction.usdg.decimals),
    };
  }));
}
