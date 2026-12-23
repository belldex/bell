import { decodeAbiParameters, decodeErrorResult, parseAbi } from 'viem';
import { REASONS } from './bell-lens.mjs';
import { ROUTER_ERRORS_ABI } from './abi.mjs';

export class OutcryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** RPC errors can carry the endpoint, and an endpoint can carry a key. Neither may reach the agent. */
export const cleanMessage = (error) =>
  String(error?.details ?? error?.shortMessage ?? error?.message ?? error)
    .replace(/(https?|wss?):\/\/[^\s"'`)]+/g, '[url]')
    .slice(0, 200);

const PLAIN = {
  PolicyBlocked: 'The market-hours policy says no: a halt, a missing calendar, or a pool that still needs its checkpoint after a session change.',
  TradeCapExceeded: 'The input is above the per-trade limit. Use max_in or less.',
  WindowCapExceeded: 'The limit for this time window is used up.',
  AuctionActive: 'The opening auction holds the pool until it settles.',
  HookPaused: 'The pool is paused.',
  InvalidActualDelta: 'The pool has nothing to give in that direction, or the input is too small to get any output.',
  PricePathRejected: 'The swap would move the price further than the session allows.',
  PoolNotBound: 'The pool is not listed in the Lens.',
  SlippageExceeded: 'The output would be below the minimum set.',
  DeadlineExpired: 'The deadline has passed.',
  InvalidNonce: 'The router nonce is not the next one for this sender.',
  ConfigMismatch: 'The pool configuration is not the one expected.',
  SafeERC20FailedOperation: 'The token transfer failed: check balance and allowance.',
};

const EXTRA = parseAbi(['error Error(string)', 'error ERC20InsufficientBalance(address,uint256,uint256)', 'error ERC20InsufficientAllowance(address,uint256,uint256)']);
const WRAPPED = '0x90bfb865'; // Uniswap v4 WrappedError(address target, bytes4 selector, bytes reason, bytes details)

export function explain(name) {
  return PLAIN[name] ?? (name ? `The contract refused with ${name}.` : 'The contract refused without a reason.');
}

/** Selector, name and plain words for revert data, looking inside the wrapper Uniswap v4 puts around hook errors. */
export function decodeRevert(data) {
  if (!data || data.length < 10) return { selector: null, name: null, message: explain(null) };
  let inner = data;
  if (inner.startsWith(WRAPPED)) {
    const [, , reason] = decodeAbiParameters([{ type: 'address' }, { type: 'bytes4' }, { type: 'bytes' }, { type: 'bytes' }], `0x${inner.slice(10)}`);
    inner = reason;
    if (!inner || inner.length < 10) return { selector: null, name: null, message: explain(null) };
  }
  const selector = inner.slice(0, 10);
  let name = REASONS[selector] ?? null;
  let detail = '';
  if (!name) {
    try {
      const decoded = decodeErrorResult({ abi: [...ROUTER_ERRORS_ABI, ...EXTRA], data: inner });
      name = decoded.errorName;
      if (name === 'Error') detail = String(decoded.args[0]);
    } catch {
      name = null;
    }
  }
  const message = detail ? `The token refused: ${detail}` : name ? explain(name) : `The contract refused with selector ${selector}.`;
  return { selector, name, message };
}
