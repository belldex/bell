import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directTransfersIn } from './transfers.mjs';

const router = '0x81E59CfE85AD2a3a4D756BD45c46e1e2E20E5Cfd';
const transfer = (from, value, tx) => ({ args: { from, value }, transactionHash: tx });
const deposit = (amount, tx) => ({ args: { amount }, transactionHash: tx });

test('counts a plain payment and leaves out deposit() and router transfers', () => {
  const found = directTransfersIn({
    transfers: [transfer('0xowner', 100n, 'a'), transfer('0xmachine', 2_000_000n, 'b'), transfer(router.toLowerCase(), 40n, 'c')],
    deposits: [deposit(100n, 'a')],
    router,
  });
  assert.deepEqual(found.map((t) => t.transactionHash), ['b']);
});

test('one deposit hides one transfer only', () => {
  const found = directTransfersIn({
    transfers: [transfer('0xowner', 100n, 'a'), transfer('0xmachine', 100n, 'a')],
    deposits: [deposit(100n, 'a')],
    router,
  });
  assert.equal(found.length, 1);
});
