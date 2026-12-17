export function calculateSwapBounds({ exactInput, amountIn, amountOut, slippageBps }) {
  const input = BigInt(amountIn);
  const output = BigInt(amountOut);
  if (input <= 0n || output <= 0n) throw new RangeError('swap amounts must be positive');
  if (!Number.isSafeInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) throw new RangeError('slippage must be between 0 and 9999 basis points');
  if (exactInput) return { maxIn: input, minOut: output * BigInt(10_000 - slippageBps) / 10_000n };
  const denominator = BigInt(10_000 - slippageBps);
  const maxIn = (input * 10_000n + denominator - 1n) / denominator;
  return { maxIn, minOut: output };
}

// A preview may size an approval, but it cannot replace an executable simulation.
export function sharedEstimate({ exactInput, amountIn, amountOut, maxIn, slippageBps }) {
  if (amountIn > maxIn) return { reason: 'This quote exceeds the current input limit.' };
  if (!amountIn || !amountOut) return { reason: 'No fill for this amount.' };
  const bounds = calculateSwapBounds({ amountIn, amountOut, exactInput, slippageBps });
  if (!bounds.minOut) return { reason: 'Increase the amount to protect your minimum output.' };
  if (bounds.maxIn >= (1n << 128n)) return { reason: 'Choose a smaller amount.' };
  return { estimate: { amountIn, amountOut, ...bounds } };
}

export function nextPolicyRead(untilMs, canSwap, hasSize) {
  return Math.min(canSwap ? (hasSize ? 20000 : 60000) : 12000, untilMs > 0 ? untilMs + 500 : 5000);
}
