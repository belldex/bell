import { erc20Abi, parseAbi } from 'viem';
import * as z from 'zod/v4';
import { LENS_ABI } from '../abi.mjs';
import { HOOK, LENS, QUOTER, ROUTER } from '../addresses.mjs';
import { SESSIONS, REASONS } from '../bell-lens.mjs';
import { snapshot } from '../client.mjs';
import { readDepth } from '../depth.mjs';
import { cleanMessage, explain } from '../errors.mjs';
import { amount, bps, easternTime, parseAddress, parseAmount } from '../format.mjs';
import { findByPool, findByTicker, findSwap, listMarkets } from '../market.mjs';
import { simulateSwap, swapRequest } from '../simulate.mjs';

const Q192 = 1n << 192n;
const SIM_SLIPPAGE_BPS = 50n;

const QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)',
]);

const reasonName = (selector) => (/^0x0{8}$/.test(selector) ? null : REASONS[selector] ?? selector);
const refusal = (selector) => (reasonName(selector) ? { selector, name: reasonName(selector), message: explain(REASONS[selector] ?? null) } : null);

/** Probe with a tenth of a USDG: large enough to fill, small enough to sit under any cap. */
async function swapStatus(client, market, blockNumber) {
  const zeroForOne = market.usdgIndex === 0;
  const probe = 10n ** BigInt(market.usdg.decimals - 1);
  return client.readContract({ address: LENS, abi: LENS_ABI, functionName: 'getSwapStatus', args: [market.poolId, zeroForOne, probe], blockNumber });
}

async function lensQuote(client, market, zeroForOne, amountIn, blockNumber) {
  const [ok, selector, amountOut, feePips, maxIn] = await client.readContract({
    address: LENS, abi: LENS_ABI, functionName: 'quoteExactIn', args: [market.poolId, zeroForOne, amountIn], blockNumber,
  });
  return { ok, selector, amountOut, feePips: Number(feePips), maxIn };
}

async function quoterCheck(client, market, zeroForOne, amountIn, expected, blockNumber) {
  try {
    const { result } = await client.simulateContract({
      address: QUOTER, abi: QUOTER_ABI, functionName: 'quoteExactInputSingle',
      args: [{ poolKey: market.key, zeroForOne, exactAmount: amountIn, hookData: '0x' }], blockNumber,
    });
    return { amount_out_raw: String(result[0]), match: result[0] === expected };
  } catch (error) {
    return { error: cleanMessage(error) };
  }
}

/** How far the fill is from the pool's current price, fee left out. */
async function priceImpactBps(client, market, zeroForOne, amountIn, amountOut, feePips, blockNumber) {
  const [sqrtP] = await client.readContract({ address: LENS, abi: LENS_ABI, functionName: 'slot0', args: [market.poolId], blockNumber });
  const afterFee = (amountIn * BigInt(1_000_000 - feePips)) / 1_000_000n;
  const atSpot = zeroForOne ? (afterFee * sqrtP * sqrtP) / Q192 : (afterFee * Q192) / (sqrtP * sqrtP);
  return atSpot === 0n ? null : Number(((atSpot - amountOut) * 1_000_000n) / atSpot) / 100;
}

async function quoteContext(client, args) {
  const block = await snapshot(client);
  const markets = await listMarkets(client, block.number);
  const swap = findSwap(markets, args.token_in, args.token_out);
  const amountIn = parseAmount(args.amount_in, swap.tokenIn.decimals);
  const quote = await lensQuote(client, swap.market, swap.zeroForOne, amountIn, block.number);
  return { block, swap, amountIn, quote };
}

const swapInput = {
  token_in: z.string().max(42).describe('Symbol or address of the token you pay, e.g. USDG'),
  token_out: z.string().max(42).describe('Symbol or address of the token you want, e.g. NVDA'),
  amount_in: z.string().max(48).describe('Exact amount of token_in as a decimal string, e.g. "5"'),
};

export function marketTools({ client }) {
  return [
    {
      name: 'outcry_session',
      title: 'Market session',
      description: 'The market session each BELL pool is pricing now, its fee, when it next changes, and why swaps are refused if they are.',
      input: { ticker: z.string().max(12).optional().describe('Stock symbol, e.g. NVDA. Leave out for every pool.') },
      output: { block: z.number(), block_time: z.string(), pools: z.array(z.looseObject({ pair: z.string(), session: z.string(), swaps_accepted: z.boolean() })) },
      async run({ ticker }) {
        const block = await snapshot(client);
        const all = await listMarkets(client, block.number);
        const markets = ticker ? findByTicker(all, ticker) : all;
        const pools = await Promise.all(markets.map(async (market) => {
          const status = await swapStatus(client, market, block.number);
          const next = Number(status.nextTransition);
          return {
            pair: `${market.stock.symbol}/USDG`,
            pool_id: market.poolId,
            session: SESSIONS[status.session] ?? 'UNKNOWN',
            swaps_accepted: status.allowed,
            blocked_reason: status.allowed ? null : refusal(status.reason),
            fee_bps: bps(status.currentFeePips),
            next_change_unix: next || null,
            next_change_eastern: next ? easternTime(next) : null,
            opening_auction_collecting_orders: status.auctionWindow,
          };
        }));
        return { ...block.stamp, pools };
      },
    },
    {
      name: 'outcry_pools',
      title: 'BELL pools',
      description: 'Every BELL v7.1 pool on the canonical Uniswap v4 PoolManager, with its PoolKey, hook and per-trade cap.',
      input: {},
      output: { block: z.number(), block_time: z.string(), pools: z.array(z.looseObject({ pair: z.string(), pool_id: z.string() })) },
      async run() {
        const block = await snapshot(client);
        const markets = await listMarkets(client, block.number);
        return {
          ...block.stamp,
          pools: markets.map((market) => ({
            pair: `${market.stock.symbol}/USDG`,
            pool_id: market.poolId,
            pool_key: {
              currency0: market.key.currency0, currency1: market.key.currency1, fee: Number(market.key.fee),
              tickSpacing: Number(market.key.tickSpacing), hooks: market.key.hooks,
            },
            tokens: market.tokens,
            pool_manager: market.poolManager,
            hook: HOOK,
            per_trade_cap: {
              token0: amount(market.tradeCap[0], market.tokens[0].decimals),
              token1: amount(market.tradeCap[1], market.tokens[1].decimals),
            },
            opening_auction: market.auction,
            source: `https://sourcify.dev/server/v2/contract/4663/${HOOK}`,
          })),
        };
      },
    },
    {
      name: 'outcry_quote',
      title: 'Exact-input quote',
      description: 'What a swap of an exact input would pay out now, from the BELL Lens and checked against the Uniswap v4 Quoter at the same block.',
      input: swapInput,
      output: { block: z.number(), block_time: z.string(), fill: z.boolean(), fee_bps: z.number(), amount_out: z.looseObject({}).nullable(), max_in: z.looseObject({}) },
      async run(args) {
        const { block, swap, amountIn, quote } = await quoteContext(client, args);
        const extra = quote.ok
          ? {
            price_impact_bps: await priceImpactBps(client, swap.market, swap.zeroForOne, amountIn, quote.amountOut, quote.feePips, block.number),
            uniswap_quoter: await quoterCheck(client, swap.market, swap.zeroForOne, amountIn, quote.amountOut, block.number),
          }
          : { price_impact_bps: null, uniswap_quoter: null };
        return {
          ...block.stamp,
          pair: `${swap.market.stock.symbol}/USDG`,
          pool_id: swap.market.poolId,
          fill: quote.ok,
          refused: quote.ok ? null : refusal(quote.selector),
          amount_in: amount(amountIn, swap.tokenIn.decimals),
          amount_out: quote.ok ? amount(quote.amountOut, swap.tokenOut.decimals) : null,
          fee_bps: bps(quote.feePips),
          max_in: amount(quote.maxIn, swap.tokenIn.decimals),
          ...extra,
        };
      },
    },
    {
      name: 'outcry_will_it_fill',
      title: 'Will this trade fill?',
      description: 'Checks the pool, then the sender\'s balance, allowance and gas, then simulates the approval and swap. Nothing is signed or sent.',
      input: { ...swapInput, sender: z.string().max(42).describe('Address that would sign the swap') },
      output: { block: z.number(), block_time: z.string(), fill: z.boolean(), market: z.looseObject({ ok: z.boolean() }), wallet: z.looseObject({}) },
      async run(args) {
        const sender = parseAddress(args.sender, 'sender');
        const { block, swap, amountIn, quote } = await quoteContext(client, args);
        const read = { address: swap.tokenIn.address, abi: erc20Abi, blockNumber: block.number };
        const [balance, allowance, eth, gasPrice] = await Promise.all([
          client.readContract({ ...read, functionName: 'balanceOf', args: [sender] }),
          client.readContract({ ...read, functionName: 'allowance', args: [sender, ROUTER] }),
          client.getBalance({ address: sender, blockNumber: block.number }),
          client.getGasPrice(),
        ]);
        const wallet = {
          balance: amount(balance, swap.tokenIn.decimals),
          enough_balance: balance >= amountIn,
          allowance: amount(allowance, swap.tokenIn.decimals),
          approval_needed: allowance < amountIn,
          eth_for_gas: amount(eth, 18),
          gas_estimate: null,
          enough_gas: null,
        };
        let simulation = null;
        if (quote.ok && wallet.enough_balance) {
          const minOut = (quote.amountOut * (10_000n - SIM_SLIPPAGE_BPS)) / 10_000n;
          const request = await swapRequest({ client, block, market: swap.market, zeroForOne: swap.zeroForOne, amountIn, minOut, sender });
          const result = await simulateSwap({ client, block, tokenIn: swap.tokenIn, request, sender, allowance });
          if (result.success) {
            wallet.gas_estimate = Number(result.gas);
            wallet.enough_gas = eth >= result.gas * gasPrice;
            simulation = { success: true, amount_out: amount(result.amountOut, swap.tokenOut.decimals) };
          } else {
            simulation = { success: false, refused: result.revert };
          }
        }
        const reasons = [];
        if (!quote.ok) reasons.push(refusal(quote.selector)?.message ?? 'The pool refuses this trade.');
        if (!wallet.enough_balance) reasons.push(`The sender holds less ${swap.tokenIn.symbol} than amount_in.`);
        if (simulation && !simulation.success) reasons.push(simulation.refused.message);
        if (wallet.enough_gas === false) reasons.push('The sender has too little ETH for gas.');
        return {
          ...block.stamp,
          fill: quote.ok && wallet.enough_balance && simulation?.success === true && wallet.enough_gas === true,
          reasons,
          market: {
            ok: quote.ok,
            refused: quote.ok ? null : refusal(quote.selector),
            amount_out: quote.ok ? amount(quote.amountOut, swap.tokenOut.decimals) : null,
            max_in: amount(quote.maxIn, swap.tokenIn.decimals),
          },
          wallet,
          simulation,
        };
      },
    },
    {
      name: 'outcry_depth',
      title: 'Pool depth',
      description: 'USDG needed to move the price 1 and 5 percent each way, from the pool\'s real liquidity before fees, and the most one trade may put in now.',
      input: { pool: z.string().max(66).describe('poolId or stock symbol, e.g. NVDA') },
      output: { block: z.number(), block_time: z.string(), pair: z.string(), usdg_to_move_price: z.looseObject({}), max_in_now: z.looseObject({}) },
      async run({ pool }) {
        const block = await snapshot(client);
        const market = findByPool(await listMarkets(client, block.number), pool);
        const [depth, status] = await Promise.all([readDepth(client, market, block.number), swapStatus(client, market, block.number)]);
        const usdg = (raw) => amount(raw, market.usdg.decimals);
        const usdgIsZero = market.usdgIndex === 0;
        return {
          ...block.stamp,
          pair: `${market.stock.symbol}/USDG`,
          pool_id: market.poolId,
          usdg_to_move_price: Object.fromEntries(Object.entries(depth.moves).map(([key, move]) => [key, { ...usdg(move.raw), reachable: move.reachable }])),
          active_liquidity: String(depth.activeLiquidity),
          max_in_now: {
            buying_with_usdg: usdg(usdgIsZero ? status.maxIn0 : status.maxIn1),
            selling_stock: amount(usdgIsZero ? status.maxIn1 : status.maxIn0, market.stock.decimals),
          },
          note: 'Depth is what the liquidity could absorb. A single trade is still limited to max_in_now.',
        };
      },
    },
  ];
}


