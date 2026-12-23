import { erc20Abi } from 'viem';
import * as z from 'zod/v4';
import { LENS_ABI } from '../abi.mjs';
import { HOOK, LENS, ROUTER } from '../addresses.mjs';
import { SESSIONS } from '../bell-lens.mjs';
import { readHalt, readSession } from '../calendar.mjs';
import { snapshot } from '../client.mjs';
import { readDepth } from '../depth.mjs';
import { cleanMessage } from '../errors.mjs';
import { amount, bps, easternTime, parseAddress } from '../format.mjs';
import { findByPool, findByTicker, listMarkets } from '../market.mjs';
import { olderPools } from '../older.mjs';
import { quoteTrade, refusal, swapInput, uniswapQuote } from '../quote.mjs';
import { approval, simulate, swapCall, swapRequest } from '../simulate.mjs';

const Q192 = 1n << 192n;
const SIM_SLIPPAGE_BPS = 50n;

/** Probe with a tenth of a USDG: large enough to fill, small enough to sit under any cap. */
async function swapStatus(client, market, blockNumber) {
  const zeroForOne = market.usdgIndex === 0;
  const probe = 10n ** BigInt(market.usdg.decimals - 1);
  return client.readContract({ address: LENS, abi: LENS_ABI, functionName: 'getSwapStatus', args: [market.poolId, zeroForOne, probe], blockNumber });
}

/** How far the fill is from the pool's current price, fee left out. */
async function priceImpactBps(client, trade) {
  const { swap, block, amountIn, amountOut, feePips } = trade;
  const [sqrtP] = await client.readContract({ address: LENS, abi: LENS_ABI, functionName: 'slot0', args: [swap.market.poolId], blockNumber: block.number });
  const afterFee = (amountIn * BigInt(1_000_000 - feePips)) / 1_000_000n;
  const atSpot = swap.zeroForOne ? (afterFee * sqrtP * sqrtP) / Q192 : (afterFee * Q192) / (sqrtP * sqrtP);
  return atSpot === 0n ? null : Number(((atSpot - amountOut) * 1_000_000n) / atSpot) / 100;
}

/** An exact input is checked against the Uniswap Quoter; an exact output already comes from it. */
async function crossCheck(client, trade) {
  if (!trade.exactInput) return null;
  const { swap, block, amountIn, amountOut } = trade;
  try {
    const quoted = await uniswapQuote(client, swap.market, swap.zeroForOne, true, amountIn, block.number);
    return quoted.ok ? { amount_out_raw: String(quoted.amount), match: quoted.amount === amountOut } : { error: quoted.revert.message };
  } catch (error) {
    return { error: cleanMessage(error) };
  }
}

const marketAnswer = (trade) => ({
  ok: trade.ok,
  refused: trade.refused,
  amount_in: trade.amountIn === null ? null : amount(trade.amountIn, trade.swap.tokenIn.decimals),
  amount_out: trade.amountOut === null ? null : amount(trade.amountOut, trade.swap.tokenOut.decimals),
  max_in: amount(trade.maxIn, trade.swap.tokenIn.decimals),
});

export function marketTools({ client }) {
  return [
    {
      name: 'outcry_session',
      title: 'Market session',
      description: 'The market session each BELL pool is in, from the on-chain calendar, with its fee, the next change, any trading halt, and why swaps are refused if they are.',
      input: { ticker: z.string().max(12).optional().describe('Stock symbol, e.g. NVDA. Leave out for every pool.') },
      output: { block: z.number(), block_time: z.string(), pools: z.array(z.looseObject({ pair: z.string(), session: z.string(), swaps_accepted: z.boolean() })) },
      async run({ ticker }) {
        const block = await snapshot(client);
        const all = await listMarkets(client, block.number);
        const markets = ticker ? findByTicker(all, ticker) : all;
        const pools = await Promise.all(markets.map(async (market) => {
          const [status, calendar, halt] = await Promise.all([
            swapStatus(client, market, block.number),
            readSession(client, market.stockAssetId, block),
            readHalt(client, market.stockAssetId, block),
          ]);
          return {
            pair: `${market.stock.symbol}/USDG`,
            pool_id: market.poolId,
            session: calendar.session,
            next_change_unix: calendar.end,
            next_change_eastern: calendar.end ? easternTime(calendar.end) : null,
            halt,
            pool_session: SESSIONS[status.session] ?? 'UNKNOWN',
            swaps_accepted: status.allowed,
            blocked_reason: status.allowed ? null : refusal(status.reason),
            fee_bps: bps(status.currentFeePips),
            opening_auction_collecting_orders: status.auctionWindow,
          };
        }));
        return { ...block.stamp, pools };
      },
    },
    {
      name: 'outcry_pools',
      title: 'BELL pools',
      description: 'Every BELL pool: the v7.1 pools on the canonical Uniswap v4 PoolManager, which Outcry quotes and builds tickets for, and the older pools with their live state.',
      input: {},
      output: { block: z.number(), block_time: z.string(), pools: z.array(z.looseObject({ pair: z.string(), pool_id: z.string() })), older_pools: z.array(z.looseObject({ pair: z.string(), has_liquidity: z.boolean() })) },
      async run() {
        const block = await snapshot(client);
        const [markets, older] = await Promise.all([listMarkets(client, block.number), olderPools(client, block.number)]);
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
          older_pools: older,
          older_pools_note: 'Pools from before v7.1, on BELL\'s own PoolManager. Listed with their live state; quotes and tickets are built for the v7.1 pools only.',
        };
      },
    },
    {
      name: 'outcry_quote',
      title: 'Quote',
      description: 'What a swap would pay now for an exact input, or cost for an exact output, at one block. Exact inputs come from the BELL Lens and are checked against the Uniswap v4 Quoter.',
      input: swapInput,
      output: { block: z.number(), block_time: z.string(), fill: z.boolean(), fee_bps: z.number(), amount_in: z.looseObject({}).nullable(), amount_out: z.looseObject({}).nullable(), max_in: z.looseObject({}) },
      async run(args) {
        const trade = await quoteTrade(client, args);
        const { ok: fill, ...answer } = marketAnswer(trade);
        return {
          ...trade.block.stamp,
          pair: `${trade.swap.market.stock.symbol}/USDG`,
          pool_id: trade.swap.market.poolId,
          exact: trade.exactInput ? 'input' : 'output',
          fill,
          ...answer,
          fee_bps: bps(trade.feePips),
          price_impact_bps: trade.ok ? await priceImpactBps(client, trade) : null,
          uniswap_quoter: trade.ok ? await crossCheck(client, trade) : null,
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
        const trade = await quoteTrade(client, args);
        const { block, swap } = trade;
        const read = { address: swap.tokenIn.address, abi: erc20Abi, blockNumber: block.number };
        const [balance, allowance, eth, gasPrice] = await Promise.all([
          client.readContract({ ...read, functionName: 'balanceOf', args: [sender] }),
          client.readContract({ ...read, functionName: 'allowance', args: [sender, ROUTER] }),
          client.getBalance({ address: sender, blockNumber: block.number }),
          client.getGasPrice(),
        ]);
        // For an exact output the most the swap may take is the quoted input plus the slippage margin.
        const needed = !trade.ok ? trade.amountIn : trade.exactInput ? trade.amountIn : (trade.amountIn * (10_000n + SIM_SLIPPAGE_BPS)) / 10_000n;
        const wallet = {
          balance: amount(balance, swap.tokenIn.decimals),
          enough_balance: needed === null ? null : balance >= needed,
          allowance: amount(allowance, swap.tokenIn.decimals),
          approval_needed: needed === null ? null : allowance < needed,
          eth_for_gas: amount(eth, 18),
          gas_estimate: null,
          enough_gas: null,
        };
        let simulation = null;
        if (trade.ok && wallet.enough_balance) {
          const request = await swapRequest({
            client, block, market: swap.market, zeroForOne: swap.zeroForOne, exactInput: trade.exactInput, sender,
            specified: trade.exactInput ? trade.amountIn : trade.amountOut,
            limit: trade.exactInput ? (trade.amountOut * (10_000n - SIM_SLIPPAGE_BPS)) / 10_000n : needed,
          });
          const calls = [...(wallet.approval_needed ? [approval(swap.tokenIn.address, ROUTER, needed)] : []), swapCall(request)];
          const result = await simulate({ client, block, sender, calls });
          if (result.success) {
            wallet.gas_estimate = Number(result.gas);
            wallet.enough_gas = eth >= result.gas * gasPrice;
            simulation = { success: true };
          } else {
            simulation = { success: false, refused: result.revert };
          }
        }
        const reasons = [];
        if (!trade.ok) reasons.push(trade.refused?.message ?? 'The pool refuses this trade.');
        if (wallet.enough_balance === false) reasons.push(`The sender holds less ${swap.tokenIn.symbol} than this trade takes.`);
        if (simulation && !simulation.success) reasons.push(simulation.refused.message);
        if (wallet.enough_gas === false) reasons.push('The sender has too little ETH for gas.');
        return {
          ...block.stamp,
          fill: trade.ok && wallet.enough_balance === true && simulation?.success === true && wallet.enough_gas === true,
          reasons,
          market: marketAnswer(trade),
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


