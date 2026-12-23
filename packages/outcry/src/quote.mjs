// One quote for both directions of a request: an exact input (Lens, checked against the Uniswap Quoter) or an exact output (Quoter).
import { parseAbi } from 'viem';
import * as z from 'zod/v4';
import { LENS_ABI } from './abi.mjs';
import { LENS, QUOTER } from './addresses.mjs';
import { REASONS } from './bell-lens.mjs';
import { snapshot } from './client.mjs';
import { OutcryError, decodeRevert, explain } from './errors.mjs';
import { parseAmount } from './format.mjs';
import { findSwap, listMarkets } from './market.mjs';

const QUOTER_ABI = parseAbi([
  'function quoteExactInputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountOut,uint256 gasEstimate)',
  'function quoteExactOutputSingle(((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) poolKey,bool zeroForOne,uint128 exactAmount,bytes hookData) params) returns (uint256 amountIn,uint256 gasEstimate)',
]);

export const reasonName = (selector) => (/^0x0{8}$/.test(selector) ? null : REASONS[selector] ?? selector);
export const refusal = (selector) => (reasonName(selector) ? { selector, name: reasonName(selector), message: explain(REASONS[selector] ?? null) } : null);

export const swapInput = {
  token_in: z.string().max(42).describe('Symbol or address of the token you pay, e.g. USDG'),
  token_out: z.string().max(42).describe('Symbol or address of the token you want, e.g. NVDA'),
  amount_in: z.string().max(48).optional().describe('Exact amount of token_in as a decimal string, e.g. "5". Give this or amount_out.'),
  amount_out: z.string().max(48).optional().describe('Exact amount of token_out you want to receive, e.g. "0.01". Give this or amount_in.'),
};

export async function lensQuote(client, market, zeroForOne, amountIn, blockNumber) {
  const [ok, selector, amountOut, feePips, maxIn] = await client.readContract({
    address: LENS, abi: LENS_ABI, functionName: 'quoteExactIn', args: [market.poolId, zeroForOne, amountIn], blockNumber,
  });
  return { ok, selector, amountOut, feePips: Number(feePips), maxIn };
}

/** The canonical Uniswap v4 Quoter runs the hook, so a refusal comes back as the hook's own error. */
export async function uniswapQuote(client, market, zeroForOne, exactInput, specified, blockNumber) {
  try {
    const { result } = await client.simulateContract({
      address: QUOTER, abi: QUOTER_ABI, functionName: exactInput ? 'quoteExactInputSingle' : 'quoteExactOutputSingle',
      args: [{ poolKey: market.key, zeroForOne, exactAmount: specified, hookData: '0x' }], blockNumber,
    });
    return { ok: true, amount: result[0] };
  } catch (error) {
    const raw = error?.walk?.((e) => typeof e.raw === 'string')?.raw;
    if (!raw) throw error;
    return { ok: false, revert: decodeRevert(raw) };
  }
}

export async function quoteTrade(client, args) {
  const exactInput = args.amount_in !== undefined;
  if (exactInput === (args.amount_out !== undefined)) throw new OutcryError('INVALID_INPUT', 'Give exactly one of amount_in or amount_out.');
  const block = await snapshot(client);
  const markets = await listMarkets(client, block.number);
  const swap = findSwap(markets, args.token_in, args.token_out);
  const { market, zeroForOne } = swap;

  if (exactInput) {
    const amountIn = parseAmount(args.amount_in, swap.tokenIn.decimals, 'amount_in');
    const quote = await lensQuote(client, market, zeroForOne, amountIn, block.number);
    return {
      block, swap, exactInput, ok: quote.ok, refused: quote.ok ? null : refusal(quote.selector),
      amountIn, amountOut: quote.ok ? quote.amountOut : null, feePips: quote.feePips, maxIn: quote.maxIn,
    };
  }

  const amountOut = parseAmount(args.amount_out, swap.tokenOut.decimals, 'amount_out');
  const quoted = await uniswapQuote(client, market, zeroForOne, false, amountOut, block.number);
  // The Lens knows the fee and the largest input the pool takes now; it is asked about the input the Quoter found.
  const probe = quoted.ok ? quoted.amount : 10n ** BigInt(swap.tokenIn.decimals - 1);
  const lens = await lensQuote(client, market, zeroForOne, probe, block.number);
  return {
    block, swap, exactInput, ok: quoted.ok, refused: quoted.ok ? null : quoted.revert,
    amountIn: quoted.ok ? quoted.amount : null, amountOut, feePips: lens.feePips, maxIn: lens.maxIn,
  };
}
