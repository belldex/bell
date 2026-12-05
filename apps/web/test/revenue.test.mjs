import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const source = (await read('../../../evidence/revenue/proof.json')).replace(/\r\n/g, '\n');
const copy = (await read('../components/revenue/revenue-proof.json')).replace(/\r\n/g, '\n');
const proof = JSON.parse(source);
const sum = (rows) => rows.reduce((n, r) => n + BigInt(r.raw), 0n);
const units = (raw) => { const s = raw.toString().padStart(7, '0'); return `${s.slice(0, -6)}.${s.slice(-6)}`; };

test('the page reads an exact copy of the revenue proof', () => {
  assert.equal(copy, source);
});

test('the total is the sum of listed fee transactions without publishing wallet classifications', () => {
  const t = proof.totals;
  assert.equal(t.revenueUsdg, units(sum(proof.counted)));
  assert.equal(t.upstairsBlockFees.usdg, proof.upstairs.feeUsdgSum, 'Upstairs total matches the BlockPrint fees');
  assert.equal(t.unclassifiedCount, proof.unclassified.length);
  for (const c of proof.counted) assert.equal(Object.hasOwn(c, 'payerTag'), false);
  assert.equal(Object.hasOwn(proof, 'teamWallets'), false);
});

test('only fee events with matching transfers are counted', () => {
  for (const c of proof.counted) {
    assert.ok(['pool-service-fee', 'upstairs-block-fee'].includes(c.source));
    assert.match(c.payer, /^0x[0-9a-f]{40}$/i);
  }
  const counted = new Set(proof.counted.map((c) => c.tx));
  for (const u of proof.unclassified) assert.ok(!counted.has(u.tx) || u.raw !== proof.counted.find((c) => c.tx === u.tx).raw);
});

test('every pool in the directory has a matching service fee', () => {
  const listed = proof.pools.filter((p) => p.inDirectory);
  assert.ok(listed.length > 0);
  for (const p of proof.pools) assert.equal(p.serviceFeePaid, true, `${p.poolId} has no service fee`);
});

test('the summary message states total revenue without payer attribution', () => {
  const total = proof.summary.find((line) => line.startsWith('Total protocol revenue'));
  assert.match(total, /Total protocol revenue: \d+\.\d\d USDG$/);
});

test('the page shows neutral fee totals without team or outside-payer claims', async () => {
  const page = await read('../components/revenue/revenue-page.tsx');
  assert.match(page, /Swap fees go to LPs and are not protocol revenue\./);
  assert.match(page, /Only fees recorded by BELL/);
  assert.doesNotMatch(page, /team|tester|paid by outside|no outside user/i);
  assert.match(page, /A burn is not income/);
  assert.doesNotMatch(copy, /team|tester|outside-paid/i);
  assert.doesNotMatch(page, /\$\{?[0-9]|USD value|guarantee|fully audited/i);
  const home = await read('../components/landing/gyevo/revenue-section.tsx');
  assert.match(home, /Fees received/);
  assert.doesNotMatch(home, /team|tester|paid by outside/i);
  assert.match(home, /href="\/revenue"/);
});
