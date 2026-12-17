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
  const bounds = principal.map(value => value * 995n / 1000n);
  if (bounds.some(value => value <= 0n)) throw new Error('This size or price cannot support two positive minimums. Check the range or choose a larger share.');
  return bounds;
}
