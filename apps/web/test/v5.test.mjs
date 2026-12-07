import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clear, CLAIMS } from '../../../scripts/v5/verify-v5.mjs';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const source = (await read('../../../evidence/v5/proof.json')).replace(/\r\n/g, '\n');
const copy = (await read('../components/v5/v5-proof.json')).replace(/\r\n/g, '\n');
const proof = JSON.parse(source);
const Q96 = 2n ** 96n;
const q96 = (usd) => (BigInt(usd) * 10n ** 18n * Q96) / 10n ** 30n; // quote raw per base raw for a 6 and an 18 decimal pair

test('the page reads an exact copy of the v5 proof', () => {
  assert.equal(copy, source);
});

test('the proof lists the nine claims of the brief, in order', () => {
  assert.deepEqual(proof.claims.map((c) => c.id), ['V5-1', 'V5-2', 'V5-3', 'V5-4', 'V5-5', 'V5-6', 'V5-7', 'V5-8', 'V5-9']);
  assert.deepEqual(CLAIMS.map((c) => c.id), proof.claims.map((c) => c.id));
  assert.deepEqual(Object.keys(proof.replay), proof.claims.map((c) => c.id));
});

test('a claim cannot pass while nothing is deployed', () => {
  if (proof.deployments === null) {
    for (const r of Object.values(proof.replay)) assert.equal(r.verdict, 'PENDING');
    assert.equal(proof.closes.length, 0);
  } else {
    for (const r of Object.values(proof.replay)) assert.ok(['PASS', 'PARTIAL', 'PENDING', 'FAIL'].includes(r.verdict));
  }
});

test('the clearing replay follows the contract: the most volume, the lowest of equal prices', () => {
  // one buyer with 150 USDG up to 151, one seller of 1 token from 149: they match one token at the seller's floor
  const r = clear([
    { isBuyer: true, amountIn: 150_000_000n, limit: q96(151), cancelled: false },
    { isBuyer: false, amountIn: 10n ** 18n, limit: q96(149), cancelled: false },
  ]);
  assert.equal(r.price, q96(149));
  assert.equal(r.matchedBase, 10n ** 18n);
  // a book that does not cross clears nothing
  const none = clear([
    { isBuyer: true, amountIn: 140_000_000n, limit: q96(148), cancelled: false },
    { isBuyer: false, amountIn: 10n ** 18n, limit: q96(152), cancelled: false },
  ]);
  assert.equal(none.price, 0n);
  assert.equal(none.matchedBase, 0n);
  // a cancelled order is out of the book
  const cancelled = clear([
    { isBuyer: true, amountIn: 150_000_000n, limit: q96(151), cancelled: true },
    { isBuyer: false, amountIn: 10n ** 18n, limit: q96(149), cancelled: false },
  ]);
  assert.equal(cancelled.price, 0n);
  // the thin side sets the volume
  const thin = clear([
    { isBuyer: true, amountIn: 300_000_000n, limit: q96(150), cancelled: false },
    { isBuyer: false, amountIn: 10n ** 18n, limit: q96(150), cancelled: false },
  ]);
  assert.equal(thin.matchedBase, 10n ** 18n);
});

test('the v5 page says what is not live and puts no number on it that the proof does not hold', async () => {
  const page = await read('../components/v5/v5-page.tsx');
  assert.match(page, /BUILT AND TESTED, NOT DEPLOYED/);
  assert.match(page, /Not on mainnet yet/);
  assert.match(page, /Deployed, with few closes so far/);
  assert.match(page, /Team orders/);
  assert.match(page, /Not audited/);
  assert.doesNotMatch(page, /guarantee|fully audited|risk-free/i);
});

test('the deploy scripts are a dry run unless told to broadcast', async () => {
  for (const f of ['deploy-closing-bell', 'deploy-specialist-v2', 'deploy-upstairs-v11']) {
    const text = await read(`../../../scripts/v5/${f}.mjs`);
    assert.match(text, /process\.argv\.includes\('--broadcast'\)/);
    assert.match(text, /dry run: nothing sent/);
  }
  const ops = await read('../../../scripts/v5/close-ops.mjs');
  assert.match(ops, /MOVES TOKENS/);
});
