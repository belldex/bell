import { encodeAbiParameters, keccak256, parseAbiParameters } from 'viem';

export function positionPoolId({ currency0, currency1, fee, tickSpacing, hooks }) {
  return keccak256(encodeAbiParameters(
    parseAbiParameters('address,address,uint24,int24,address'),
    [currency0, currency1, fee, tickSpacing, hooks],
  ));
}

// PositionManager checks principal excluding accrued fees, rounded down on removal.
export function principalAmounts(liquidity, price, lower, upper) {
  if (price <= 0n || lower <= 0n || upper <= lower || liquidity < 0n) throw new Error('Invalid position range or price.');
  const p = price < lower ? lower : price > upper ? upper : price;
  const q = 1n << 96n;
  return [liquidity * q * (upper - p) / upper / p, liquidity * (p - lower) / q];
}

export function protectedMinimums(principal) {
  if (principal.length !== 2 || principal.some(value => value < 0n) || principal.every(value => value === 0n)) {
    throw new Error('This share has no withdrawable principal. Choose a larger share.');
  }
  // A position outside its range contains only one token. Preserve its floor,
  // and keep a one-unit floor when applying slippage would round dust to zero.
  return principal.map(value => value === 0n ? 0n : (value * 995n / 1000n || 1n));
}

// A complete set of verified BELL positions can prove coverage even without eth_getLogs.
export function positionCoverage({ count, found, verified, history, failed, directory }) {
  if (count !== null && BigInt(found) === count) return 'complete';
  if (!history || failed || (count !== null && BigInt(verified) !== count)) return 'incomplete';
  return verified > found && !directory ? 'published' : 'complete';
}
