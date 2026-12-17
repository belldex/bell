/**
 * BELL unified Lens SDK. One file, needs only viem.
 *
 *   import { createPublicClient, http } from 'viem';
 *   import { listPools, quoteExactIn } from './bell-lens.mjs';
 *
 * Every call is a read (eth_call). Nothing here signs or sends.
 */
export const CHAIN_ID = 4663;
/** Legacy Unified Lens for pools on BELL's own PoolManager. */
export const LENS = '0xd9903a30447aab0a1c5fbdaffeb2568d98a42456';
/** Legacy BELL PoolManager (existing pools). */
export const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
/** BELL v7.1 Shared Lens for pools on the canonical Uniswap v4 PoolManager. */
export const V7_LENS = '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853';
/** BELL v7.1 Shared Hook (single hook for all v7.1 pools, 24h dynamic depth-scaled caps). */
export const V7_HOOK = '0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0';
/** Canonical Uniswap v4 PoolManager on Robinhood Chain (4663). */
export const CANONICAL_POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
export const ABI = [{"type":"function","name":"getPoolInfo","inputs":[{"name":"poolId","type":"bytes32","internalType":"bytes32"}],"outputs":[{"name":"hook","type":"address","internalType":"address"},{"name":"hookFlags","type":"uint16","internalType":"uint16"},{"name":"hasAuction","type":"bool","internalType":"bool"},{"name":"auction","type":"address","internalType":"address"}],"stateMutability":"view"},{"type":"function","name":"getSwapStatus","inputs":[{"name":"poolId","type":"bytes32","internalType":"bytes32"},{"name":"zeroForOne","type":"bool","internalType":"bool"},{"name":"amountIn","type":"uint256","internalType":"uint256"}],"outputs":[{"name":"status","type":"tuple","internalType":"struct IBellSwapLens.SwapStatus","components":[{"name":"allowed","type":"bool","internalType":"bool"},{"name":"reason","type":"bytes4","internalType":"bytes4"},{"name":"session","type":"uint8","internalType":"uint8"},{"name":"currentFeePips","type":"uint24","internalType":"uint24"},{"name":"maxIn0","type":"uint256","internalType":"uint256"},{"name":"maxIn1","type":"uint256","internalType":"uint256"},{"name":"auctionWindow","type":"bool","internalType":"bool"},{"name":"nextTransition","type":"uint64","internalType":"uint64"}]}],"stateMutability":"view"},{"type":"function","name":"hookForPool","inputs":[{"name":"poolId","type":"bytes32","internalType":"bytes32"}],"outputs":[{"name":"hook","type":"address","internalType":"address"}],"stateMutability":"view"},{"type":"function","name":"listPools","inputs":[],"outputs":[{"name":"","type":"bytes32[]","internalType":"bytes32[]"}],"stateMutability":"view"},{"type":"function","name":"quoteExactIn","inputs":[{"name":"poolId","type":"bytes32","internalType":"bytes32"},{"name":"zeroForOne","type":"bool","internalType":"bool"},{"name":"amountIn","type":"uint256","internalType":"uint256"}],"outputs":[{"name":"ok","type":"bool","internalType":"bool"},{"name":"reason","type":"bytes4","internalType":"bytes4"},{"name":"amountOut","type":"uint256","internalType":"uint256"},{"name":"feePips","type":"uint24","internalType":"uint24"},{"name":"maxIn","type":"uint256","internalType":"uint256"}],"stateMutability":"view"},{"type":"function","name":"register","inputs":[{"name":"hook","type":"address","internalType":"address"},{"name":"salt","type":"bytes32","internalType":"bytes32"}],"outputs":[{"name":"poolId","type":"bytes32","internalType":"bytes32"}],"stateMutability":"nonpayable"},{"type":"event","name":"PoolListed","inputs":[{"name":"poolId","type":"bytes32","indexed":true,"internalType":"bytes32"},{"name":"hook","type":"address","indexed":true,"internalType":"address"},{"name":"factory","type":"address","indexed":true,"internalType":"address"}],"anonymous":false}];
export const REASONS = {
  "0x19abf40e": "StalePrice",
  "0x37c8a83c": "PriceOutOfRange",
  "0xe5b87fd2": "PriceJump",
  "0xf0460077": "AuctionNotOpen",
  "0x02dcad13": "PolicyHalted",
  "0x3533a4c4": "BadHaltRegistry",
  "0x3fbfe96d": "NotAuction",
  "0xb37f7006": "AuctionActive",
  "0xf56fec15": "InvalidActualDelta",
  "0xff0f0aa0": "InvalidSwapContext",
  "0x6388a677": "InvalidPricePath",
  "0x8b60127a": "PolicyBlocked",
  "0x4008e16c": "PriceGuardUnavailable",
  "0x6b269f61": "InitialPriceOutOfBand",
  "0x61e11441": "UnauthorizedAuctionSetup",
  "0xdad1ced0": "PoolNotBound",
  "0xf984bfd7": "BadLifecycle",
  "0xfc83f346": "CapExceeded",
  "0x357511e3": "PricePathRejected",
  "0x8199f5f3": "SlippageExceeded",
  "0x07b738b6": "BadCap",
  "0x6e0d0a9f": "CapCastOverflow",
  "0xecb1f63f": "TradeCapExceeded",
  "0x13b6ae8d": "WindowCapExceeded",
  "0x1568204e": "InvalidPriceDomain",
  "0x5ae8122a": "AboveCap",
  "0x18d02861": "AuctionNotFinalized",
  "0x1f05a5b9": "BadHaltId",
  "0xd6c912e6": "AlreadyHalted",
  "0x78b19eb2": "NotHalted",
  "0x3852c458": "WrongHalt",
  "0xc1182f6f": "AboveBlockCap",
  "0xbe8b8507": "SwapAmountCannotBeZero",
  "0xfa0b71d6": "HookDeltaExceedsSwapAmount",
  "0x7c9c6e8f": "PriceLimitAlreadyExceeded",
  "0x9e4d7cc7": "PriceLimitOutOfBounds",
  "0x4f2461b8": "InvalidPriceOrLiquidity",
  "0x00bfc921": "InvalidPrice",
  "0xf5c787f1": "PriceOverflow",
  "0x61487524": "InvalidSqrtPrice"
};
export const SESSIONS = ['UNKNOWN', 'PRE', 'REGULAR', 'POST', 'OVERNIGHT', 'CLOSED'];

const read = (client, functionName, args, lens = LENS) => client.readContract({ address: lens, abi: ABI, functionName, args });
const name = (selector) => (/^0x0{8}$/.test(selector) ? null : REASONS[selector] ?? selector);

/** Pool ids the legacy Unified Lens currently lists (or pass `{ lens: V7_LENS }` for v7.1). */
export const listPools = (client, { lens = LENS } = {}) => read(client, 'listPools', [], lens);

/** Pool ids currently listed in the v7.1 BellSharedLens on canonical Uniswap v4. */
export const listV7Pools = (client) => read(client, 'listPools', [], V7_LENS);

/** Would this exact-input swap go through, what comes out, at what fee, and how much could pass right now. */
export async function quoteExactIn(client, { poolId, zeroForOne, amountIn, lens = LENS }) {
  const [ok, selector, amountOut, feePips, maxIn] = await read(client, 'quoteExactIn', [poolId, zeroForOne, amountIn], lens);
  return { ok, reason: name(selector), selector, amountOut, feePips, maxIn };
}

/** Quote a BELL v7.1 pool on the canonical Uniswap v4 PoolManager. */
export const quoteExactInV7 = (client, { poolId, zeroForOne, amountIn }) =>
  quoteExactIn(client, { poolId, zeroForOne, amountIn, lens: V7_LENS });

async function status(client, poolId, lens = LENS) {
  return read(client, 'getSwapStatus', [poolId, true, 1n], lens);
}

/** Market session the pool is pricing now, and the unix time it next changes (0 if unknown). */
export async function getSession(client, poolId, { lens = LENS } = {}) {
  const s = await status(client, poolId, lens);
  return { session: SESSIONS[s.session] ?? 'UNKNOWN', nextTransition: Number(s.nextTransition) };
}

/** True while the pool's opening auction is collecting orders. */
export async function isAuctionWindow(client, poolId, { lens = LENS } = {}) {
  return (await status(client, poolId, lens)).auctionWindow;
}
