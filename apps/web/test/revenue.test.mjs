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

test('the totals are the sum of the listed transactions, and both payer tags add up to the total', () => {
  const t = proof.totals;
  assert.equal(t.revenueUsdg, units(sum(proof.counted)));
  assert.equal(t.outsidePaidUsdg, units(sum(proof.counted.filter((c) => c.payerTag === 'outside'))));
  assert.equal(t.teamPaidUsdg, units(sum(proof.counted.filter((c) => c.payerTag === 'team'))));
  assert.equal(t.upstairsBlockFees.usdg, proof.upstairs.feeUsdgSum, 'Upstairs total matches the BlockPrint fees');
  assert.equal(t.unclassifiedCount, proof.unclassified.length);
});

test('only fee events are counted, each payer tagged from the published team list', () => {
  const team = new Set(proof.teamWallets.map((w) => w.address));
  for (const c of proof.counted) {
    assert.ok(['pool-service-fee', 'upstairs-block-fee'].includes(c.source));
    assert.equal(c.payerTag, team.has(c.payer) ? 'team' : 'outside');
  }
  const counted = new Set(proof.counted.map((c) => c.tx));
  for (const u of proof.unclassified) assert.ok(!counted.has(u.tx) || u.raw !== proof.counted.find((c) => c.tx === u.tx).raw);
});

test('every pool in the directory has a matching service fee', () => {
  const listed = proof.pools.filter((p) => p.inDirectory);
  assert.ok(listed.length > 0);
  for (const p of proof.pools) assert.equal(p.serviceFeePaid, true, `${p.poolId} has no service fee`);
});

test('the summary message states the total together with the outside-paid total', () => {
  const total = proof.summary.find((line) => line.startsWith('Total protocol revenue'));
  assert.match(total, /outside-paid: \d+\.\d\d\)$/);
});

test('the page says who paid and that swap fees are not revenue, and puts no dollar value on anything', async () => {
  const page = await read('../components/revenue/revenue-page.tsx');
  assert.match(page, /Swap fees go to LPs and are not protocol revenue\./);
  assert.match(page, /PAID BY OUTSIDE USERS/);
  assert.match(page, /PAID BY TEAM AND TESTER WALLETS/);
  assert.match(page, /A burn is not income/);
  assert.doesNotMatch(page, /\$\{?[0-9]|USD value|guarantee|fully audited/i);
  const home = await read('../components/landing/gyevo/revenue-section.tsx');
  assert.match(home, /Paid by outside users/);
  assert.match(home, /href="\/revenue"/);
});
