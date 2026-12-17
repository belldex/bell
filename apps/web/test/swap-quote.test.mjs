import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateSwapBounds, sharedEstimate, nextPolicyRead } from '../lib/swap-quote.mjs';

test('exact-input preserves input and rounds the minimum output down', () => {
  assert.deepEqual(calculateSwapBounds({ exactInput: true, amountIn: 1000n, amountOut: 901n, slippageBps: 50 }), {
    maxIn: 1000n, minOut: 896n,
  });
});

test('exact-output preserves requested output and rounds maximum input up', () => {
  assert.deepEqual(calculateSwapBounds({ exactInput: false, amountIn: 1000n, amountOut: 901n, slippageBps: 50 }), {
    maxIn: 1006n, minOut: 901n,
  });
});

test('swap bounds reject invalid slippage and zero amounts', () => {
  assert.throws(() => calculateSwapBounds({ exactInput: true, amountIn: 0n, amountOut: 1n, slippageBps: 50 }), /positive/);
  assert.throws(() => calculateSwapBounds({ exactInput: true, amountIn: 1n, amountOut: 1n, slippageBps: 10_000 }), /slippage/);
});

test('a shared preview respects rolling room and sizes exact-output approvals with slippage', () => {
  const input = { exactInput: true, amountIn: 1305974n, amountOut: 9986683012576551n, maxIn: 1305974n, slippageBps: 50 };
  assert.equal(sharedEstimate(input).estimate.maxIn, input.amountIn);
  assert.equal(sharedEstimate({ ...input, amountIn: input.amountIn + 1n }).estimate, undefined);
  assert.equal(sharedEstimate({ ...input, amountOut: 1n }).estimate, undefined);
  assert.equal(sharedEstimate({ ...input, exactInput: false, amountIn: 1000n }).estimate.maxIn, 1006n);
  assert.equal(sharedEstimate({ ...input, exactInput: false, amountIn: 2n ** 128n - 1n, maxIn: 2n ** 128n }).estimate, undefined);
});

test('refresh on the session boundary and poll faster during recovery', () => {
  assert.equal(nextPolicyRead(1000, true, false), 1500);
  assert.equal(nextPolicyRead(90000, false, false), 12000);
  assert.equal(nextPolicyRead(90000, true, true), 20000);
  assert.equal(nextPolicyRead(90000, true, false), 60000);
});
