import { test } from 'node:test';
import assert from 'node:assert/strict';
import { positionCoverage, principalAmounts, positionPoolId, protectedMinimums } from '../lib/position-math.mjs';

test('match all five pool key components on the canonical manager', () => {
  const key = {
    currency0: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
    currency1: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec',
    fee: 8388608, tickSpacing: 60, hooks: '0xd43dae57533e3623be30ebe4b5806c3bb8d5ecc0',
  };
  assert.equal(positionPoolId(key), '0x9d13e95307b27c65bb33224ae33e66e773a8d25dfe367e6926a6ac13ee62b69f');
  assert.notEqual(positionPoolId(key), positionPoolId({ ...key, tickSpacing: 10 }));
});
test('principal rounds down, includes no fees and clamps to the active range', () => {
  const q = 1n << 96n;
  assert.deepEqual(principalAmounts(1000n, q, q / 2n, q * 2n), [500n, 500n]);
  assert.deepEqual(principalAmounts(1000n, q * 3n, q / 2n, q * 2n), [0n, 1500n]);
  assert.deepEqual(principalAmounts(1000n, 1n, q / 2n, q * 2n), [1500n, 0n]);
  assert.deepEqual(protectedMinimums([501n, 10000n]), [498n, 9950n]);
  assert.deepEqual(protectedMinimums([0n, 10n]), [0n, 9n]);
  assert.deepEqual(protectedMinimums([10n, 0n]), [9n, 0n]);
  assert.deepEqual(protectedMinimums([1n, 0n]), [1n, 0n]);
  assert.throws(() => protectedMinimums([0n, 0n]));
  assert.throws(() => protectedMinimums([-1n, 10n]));
  assert.throws(() => principalAmounts(1n, 0n, 5n, 10n));
});

test('verify both manager balances independently before clearing partial history warnings', () => {
  const scan = { count: 1n, found: 1, verified: 1, history: null, failed: true, directory: false };
  assert.equal(positionCoverage(scan), 'complete');
  assert.equal(positionCoverage({ ...scan, count: 2n }), 'incomplete');
  assert.equal(positionCoverage({ ...scan, count: null }), 'incomplete');
  assert.equal(positionCoverage({ ...scan, found: 0, history: [], failed: false }), 'published');
  assert.equal(positionCoverage({ ...scan, count: 0n, found: 0, verified: 0 }), 'complete');
});
