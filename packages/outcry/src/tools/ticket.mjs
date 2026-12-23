// Unsigned transactions. Every ticket is simulated at the block it is built on, and one that would revert is never returned.
import { decodeFunctionResult, encodeFunctionData, erc20Abi } from 'viem';
import * as z from 'zod/v4';
import { ROUTER_ABI } from '../abi.mjs';
import { auctionReader, auctionState, findAuction, Q96, STAGES } from '../auctions.mjs';
import { CHAIN_ID, ROUTER, USDG } from '../addresses.mjs';
import { snapshot } from '../client.mjs';
import { OutcryError } from '../errors.mjs';
import { amount, easternTime, parseAddress, parseAmount } from '../format.mjs';
import { listMarkets } from '../market.mjs';
import { payableNest } from '../nest.mjs';
import { quoteTrade, swapInput } from '../quote.mjs';
import { approval, simulate, swapCall, swapRequest } from '../simulate.mjs';

const ACTIONS = ['swap', 'auction_order', 'auction_cancel', 'auction_claim', 'nest_pay'];
// Taking your own order or money back is always possible; putting more in needs the declaration.
const NEEDS_DECLARATION = new Set(['swap', 'auction_order', 'nest_pay']);

const required = (args, field) => {
  if (args[field] === undefined || args[field] === '') throw new OutcryError('INVALID_INPUT', `${args.action} needs ${field}.`);
  return args[field];
};

const bounded = (value, fallback, low, high, field) => {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < low || n > high) throw new OutcryError('INVALID_INPUT', `${field} must be a whole number from ${low} to ${high}.`);
  return n;
};

async function holding(client, token, sender, spender, blockNumber) {
  const read = (functionName, args) => client.readContract({ address: token, abi: erc20Abi, functionName, args, blockNumber });
  const [balance, allowance] = await Promise.all([read('balanceOf', [sender]), spender ? read('allowance', [sender, spender]) : 0n]);
  return { balance, allowance };
}

/** The last check on every ticket: it runs, and the sender can pay for it. */
async function finish(client, { block, sender, action, calls, expires, summary }) {
  const result = await simulate({ client, block, sender, calls });
  if (!result.success) {
    const { name, selector, message } = result.revert;
    throw new OutcryError('SIMULATION_FAILED', `${message}${name || selector ? ` (${[name, selector].filter(Boolean).join(' ')})` : ''}`);
  }
  const [eth, gasPrice] = await Promise.all([client.getBalance({ address: sender, blockNumber: block.number }), client.getGasPrice()]);
  if (eth < result.gas * gasPrice) {
    throw new OutcryError('INSUFFICIENT_GAS', `The sender holds ${amount(eth, 18).value} ETH; this needs about ${amount(result.gas * gasPrice, 18).value}.`);
  }
  return {
    result,
    answer: {
      ...block.stamp,
      action,
      chain_id: CHAIN_ID,
      from: sender,
      transactions: calls.map(({ step, to, data }) => ({ step, to, data, value: '0' })),
      simulation: { success: true, gas_estimate: Number(result.gas) },
      expires,
      summary,
      note: 'Unsigned. Sign and send the transactions in order with your own wallet. Outcry sends nothing.',
    },
  };
}

async function swapTicket(client, args, sender) {
  required(args, 'token_in');
  required(args, 'token_out');
  const slippage = BigInt(bounded(args.slippage_bps, 50, 1, 500, 'slippage_bps'));
  const ttl = bounded(args.ttl_seconds, 180, 30, 600, 'ttl_seconds');
  const trade = await quoteTrade(client, args);
  if (!trade.ok) {
    const { name, selector, message } = trade.refused ?? {};
    throw new OutcryError('SIMULATION_FAILED', `${message ?? 'The pool refuses this trade.'} (${[name, selector].filter(Boolean).join(' ')})`);
  }
  const { block, swap, exactInput } = trade;
  const limit = exactInput ? (trade.amountOut * (10_000n - slippage)) / 10_000n : (trade.amountIn * (10_000n + slippage)) / 10_000n;
  const spend = exactInput ? trade.amountIn : limit;
  const { balance, allowance } = await holding(client, swap.tokenIn.address, sender, ROUTER, block.number);
  if (balance < spend) {
    throw new OutcryError('INSUFFICIENT_BALANCE', `The sender holds ${amount(balance, swap.tokenIn.decimals).value} ${swap.tokenIn.symbol}; this swap may take ${amount(spend, swap.tokenIn.decimals).value}.`);
  }
  const request = await swapRequest({
    client, block, market: swap.market, zeroForOne: swap.zeroForOne, exactInput, sender, ttlSeconds: ttl,
    specified: exactInput ? trade.amountIn : trade.amountOut, limit,
  });
  const calls = [...(allowance < spend ? [approval(swap.tokenIn.address, ROUTER, spend)] : []), swapCall(request)];
  const { result, answer } = await finish(client, {
    block, sender, action: 'swap', calls,
    expires: { deadline_unix: Number(request.deadline), deadline_eastern: easternTime(Number(request.deadline)) },
    summary: {
      pair: `${swap.market.stock.symbol}/USDG`,
      pay: exactInput ? amount(trade.amountIn, swap.tokenIn.decimals) : { at_most: amount(limit, swap.tokenIn.decimals) },
      receive: exactInput ? { at_least: amount(limit, swap.tokenOut.decimals) } : amount(trade.amountOut, swap.tokenOut.decimals),
      slippage_bps: Number(slippage),
      recipient: sender,
      router_nonce: Number(request.nonce),
      one_open_ticket_per_sender: 'Two swap tickets for one sender share a router nonce; only the first to land can succeed.',
    },
  });
  const [amountIn, amountOut] = decodeFunctionResult({ abi: ROUTER_ABI, functionName: 'swap', data: result.returnData });
  answer.simulation.amount_in = amount(amountIn, swap.tokenIn.decimals);
  answer.simulation.amount_out = amount(amountOut, swap.tokenOut.decimals);
  return answer;
}

async function auctionContext(client, args) {
  const kind = required(args, 'auction');
  const symbol = String(required(args, 'ticker')).trim().toUpperCase();
  const block = await snapshot(client);
  const markets = kind === 'opening' ? await listMarkets(client, block.number) : [];
  const auction = await findAuction(client, kind, symbol, markets, block.number);
  if (!auction) throw new OutcryError('UNKNOWN_TOKEN', `BELL has no ${kind} auction for ${symbol.slice(0, 12)}.`);
  return { block, auction, read: auctionReader(client, auction, block.number) };
}

async function orderTicket(client, args, sender) {
  const side = required(args, 'side');
  required(args, 'amount_in');
  required(args, 'limit_price');
  const { block, auction, read } = await auctionContext(client, args);
  const name = auction.kind === 'closing' ? 'Closing Bell' : 'Opening Bell';
  const stage = STAGES[await read('currentStage')] ?? 'UNKNOWN';
  if (stage !== 'OPEN') {
    const state = await auctionState(client, auction, block.number);
    const when = state.orders_open_unix > Number(block.timestamp) ? ` Orders open ${state.orders_open_eastern}.` : '';
    throw new OutcryError('SIMULATION_FAILED', `The ${name} is ${stage === 'UNKNOWN' ? 'unreadable' : stage}, not taking orders.${when} (AuctionNotOpen)`);
  }
  const paid = side === 'buy' ? auction.usdg : auction.stock;
  const value = parseAmount(args.amount_in, paid.decimals, 'amount_in');
  const price = parseAmount(args.limit_price, auction.usdg.decimals, 'limit_price');
  const limitPriceX96 = (price * Q96) / 10n ** BigInt(auction.stock.decimals);
  const { balance, allowance } = await holding(client, paid.address, sender, auction.address, block.number);
  if (balance < value) throw new OutcryError('INSUFFICIENT_BALANCE', `The sender holds ${amount(balance, paid.decimals).value} ${paid.symbol}.`);
  const calls = [
    ...(allowance < value ? [approval(paid.address, auction.address, value)] : []),
    { step: 'submit_order', to: auction.address, data: encodeFunctionData({ abi: auction.abi, functionName: 'submitOrder', args: [side === 'buy', value, limitPriceX96] }) },
  ];
  const [state, cycle] = await Promise.all([auctionState(client, auction, block.number), read('cycleId')]);
  const { result, answer } = await finish(client, {
    block, sender, action: 'auction_order', calls,
    expires: {
      valid_until_unix: state.auction_time_unix, valid_until_eastern: state.auction_time_eastern,
      note: 'The order carries no deadline; sent after the window closes it reverts and nothing moves.',
    },
    summary: {
      auction: name, contract: auction.address, ticker: auction.stock.symbol, cycle: Number(cycle), side,
      amount_in: amount(value, paid.decimals), limit_price: args.limit_price, limit_band: state.limit_band ?? null,
      after: 'The input is held by the auction. Cancel while the window is open (auction_cancel), or claim after it settles (auction_claim). outcry_auction with owner lists your order.',
    },
  });
  answer.simulation.expected_order_id = Number(decodeFunctionResult({ abi: auction.abi, functionName: 'submitOrder', data: result.returnData }));
  return answer;
}

async function exitTicket(client, args, sender) {
  const id = required(args, 'order_id');
  const { block, auction, read } = await auctionContext(client, args);
  const total = await read('totalOrderCount').catch(() => null);
  if (!Number.isInteger(id) || id < 0 || (total !== null && id >= total)) throw new OutcryError('INVALID_INPUT', 'order_id is not an order of this auction.');
  const order = await read('order', [id]);
  if (order.owner.toLowerCase() !== sender.toLowerCase()) throw new OutcryError('INVALID_INPUT', 'That order belongs to another address.');
  const cancel = args.action === 'auction_cancel';
  const call = cancel
    ? { step: 'cancel_order', to: auction.address, data: encodeFunctionData({ abi: auction.abi, functionName: 'cancelOrder', args: [id] }) }
    : { step: 'claim', to: auction.address, data: encodeFunctionData({ abi: auction.abi, functionName: 'claimUnfilled', args: [order.cycleId, id] }) };
  const { answer } = await finish(client, {
    block, sender, action: args.action, calls: [call], expires: null,
    summary: { auction: auction.kind, contract: auction.address, order_id: id, cycle: Number(order.cycleId) },
  });
  return answer;
}

async function nestTicket(client, args, sender) {
  required(args, 'amount_in');
  const nest = args.nest === undefined ? undefined : parseAddress(args.nest, 'nest');
  const owner = args.owner === undefined ? undefined : parseAddress(args.owner, 'owner');
  if (Boolean(nest) === Boolean(owner)) throw new OutcryError('INVALID_INPUT', 'nest_pay needs exactly one of nest or owner.');
  const block = await snapshot(client);
  const target = await payableNest(client, { nest, owner }, block.number);
  const decimals = Number(await client.readContract({ address: USDG, abi: erc20Abi, functionName: 'decimals', blockNumber: block.number }));
  const value = parseAmount(args.amount_in, decimals, 'amount_in');
  const { balance } = await holding(client, USDG, sender, null, block.number);
  if (balance < value) throw new OutcryError('INSUFFICIENT_BALANCE', `The sender holds ${amount(balance, decimals).value} USDG.`);
  const call = { step: 'transfer', to: USDG, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [target.account, value] }) };
  const { answer } = await finish(client, {
    block, sender, action: 'nest_pay', calls: [call],
    expires: { note: 'A plain transfer cannot expire.' },
    summary: { nest: target.account, nest_owner: target.owner, factory: target.factory, amount_usdg: amount(value, decimals), becomes: `The USDG belongs to the Nest owned by ${target.owner}.` },
  });
  return answer;
}

export function ticketTools({ client }) {
  return [
    {
      name: 'outcry_ticket',
      title: 'Unsigned transaction',
      description: 'Builds unsigned transactions for a swap, a Closing or Opening Bell order (and cancelling or claiming it), or a USDG payment into a Nest, simulated at the block they are built on. Outcry never signs or sends.',
      input: {
        action: z.enum(ACTIONS),
        sender: z.string().max(42).describe('Address that will sign'),
        eligibility_confirmed: z.boolean().optional().describe('Must be true for swap, auction_order and nest_pay: the sender is not a U.S. person, as stock tokens are not offered to them.'),
        token_in: swapInput.token_in.optional(),
        token_out: swapInput.token_out.optional(),
        amount_in: swapInput.amount_in.describe('Exact input as a decimal string: the swap input, the order deposit (USDG to buy, shares to sell), or the USDG to pay a Nest'),
        amount_out: swapInput.amount_out,
        slippage_bps: z.number().optional().describe('swap: 1 to 500, default 50'),
        ttl_seconds: z.number().optional().describe('swap: seconds until the deadline, 30 to 600, default 180'),
        auction: z.enum(['closing', 'opening']).optional().describe('auction_*: which auction'),
        ticker: z.string().max(12).optional().describe('auction_*: stock symbol'),
        side: z.enum(['buy', 'sell']).optional().describe('auction_order'),
        limit_price: z.string().max(32).optional().describe('auction_order: USDG per share'),
        order_id: z.number().optional().describe('auction_cancel and auction_claim'),
        owner: z.string().max(42).optional().describe('nest_pay: the Nest owner'),
        nest: z.string().max(42).optional().describe('nest_pay: the Nest address, instead of owner'),
      },
      output: {
        block: z.number(), block_time: z.string(), action: z.string(), from: z.string(),
        transactions: z.array(z.looseObject({ to: z.string(), data: z.string(), value: z.string() })),
      },
      async run(args) {
        const sender = parseAddress(args.sender, 'sender');
        if (NEEDS_DECLARATION.has(args.action) && args.eligibility_confirmed !== true) {
          throw new OutcryError('ELIGIBILITY_NOT_CONFIRMED', 'Set eligibility_confirmed to true to declare that the sender is not a U.S. person. Stock tokens are not offered to U.S. persons.');
        }
        if (args.action === 'swap') return swapTicket(client, args, sender);
        if (args.action === 'auction_order') return orderTicket(client, args, sender);
        if (args.action === 'nest_pay') return nestTicket(client, args, sender);
        if (args.action === 'auction_cancel' || args.action === 'auction_claim') return exitTicket(client, args, sender);
        throw new OutcryError('INVALID_INPUT', `action must be one of: ${ACTIONS.join(', ')}.`);
      },
    },
  ];
}
