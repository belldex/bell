import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { onRequestPost } from '../../../functions/funding-region.js';
import { authorizeFunding, canFund, checkFundingRegion, eligibilityLifetime } from '../lib/funding-eligibility.ts';

const wallet = '0x' + 'ab'.repeat(20);
const consent = () => ({ wallet, eligibility_confirmed: true, checkedAt: Date.now() });

function edge(country, headers) {
  const request = new Request('https://bellstocks.tech/funding-region?country=CA', {
    method: 'POST', headers: { ...headers, 'CF-IPCountry': 'CA', 'X-Forwarded-For': '192.0.2.1' },
  });
  if (country !== undefined) Object.assign(request, { cf: { country } });
  return onRequestPost({ request });
}

test('Pages uses only trusted country metadata and exposes no location or address', async () => {
  const check = crypto.randomUUID();
  for (const [country, region] of [
    ['US', 'restricted'], ['CA', 'available'], ['JP', 'available'],
    ...[undefined, null, '', 'XX', 'T1', 'ZZ', 'AA', 'EU', 'UN', 'UK', 'us', 'USA', ' US', 1].map(x => [x, 'unknown']),
  ]) {
    const result = edge(country, { 'X-Funding-Check': check });
    assert.match(result.headers.get('cache-control'), /no-store/);
    assert.deepEqual(await result.json(), { check, region });
  }
  assert.equal(edge('CA', {}).status, 400);
});

test('wallet menu and USDG swap shortfall share the same gated entry', async () => {
  const read = path => readFile(new URL(path, import.meta.url), 'utf8');
  const menu = await read('../components/wallet/WalletButton.tsx');
  const swap = await read('../app/(app)/swap/page.tsx');
  assert.match(menu, /<FundingButton\b/);
  assert.match(swap, /<FundingButton amount=\{fundingGap\}/);
  for (const source of [menu, swap]) assert.doesNotMatch(source, /funding\??\.open\(/);
});

test('missing, unchecked, expired, future and other-wallet declarations cannot start funding', async t => {
  const request = t.mock.method(globalThis, 'fetch', () => { throw Error('must not fetch'); });
  for (const value of [null, undefined, {}, { ...consent(), eligibility_confirmed: false },
    { ...consent(), wallet: 'other' }, { ...consent(), checkedAt: Date.now() - eligibilityLifetime },
    { ...consent(), checkedAt: Date.now() + 5000 }]) {
    assert.equal(canFund(value, wallet), false);
    assert.equal(await authorizeFunding(value, wallet), null);
  }
  assert.equal(request.mock.callCount(), 0);
});

test('every submission needs a fresh, matching decision even after a successful entry', async t => {
  let country = 'DE';
  const seen = new Set();
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.equal(url, '/funding-region');
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    const check = options.headers['X-Funding-Check'];
    assert(!seen.has(check));
    seen.add(check);
    return edge(country, options.headers);
  });
  assert.equal(await checkFundingRegion(), 'available');
  const original = consent();
  const permit = await authorizeFunding(original, wallet);
  assert.equal(permit(original), true);
  assert.equal(permit(null), false);
  assert.equal(permit({ ...original }), false);
  country = 'US';
  assert.equal(await authorizeFunding(original, wallet), null);
  country = undefined;
  assert.equal(await authorizeFunding(original, wallet), null);
  assert.equal(seen.size, 4);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 8001);
  assert.equal(permit(original), false);
});

test('cached, malformed, timed-out and unsuccessful responses fail closed', async t => {
  const response = t.mock.method(globalThis, 'fetch');
  for (const get of [
    () => Response.json({ region: 'available', check: crypto.randomUUID() }),
    () => Response.json({ region: 'available' }),
    (_, { headers }) => Response.json({ region: true, check: headers['X-Funding-Check'] }),
    (_, { headers }) => Response.json({ region: 'available', check: headers['X-Funding-Check'] }, { status: 503 }),
    () => new Response('<html>static fallback</html>'),
    () => { throw new DOMException('Timeout', 'TimeoutError'); },
  ]) {
    response.mock.mockImplementation(get);
    assert.equal(await authorizeFunding(consent(), wallet), null);
  }
});

test('consent expiring during the final request cannot be used', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const expiring = { ...consent(), checkedAt: now - eligibilityLifetime + 1 };
  t.mock.method(globalThis, 'fetch', (_, options) => {
    now += 2;
    return edge('CA', options.headers);
  });
  const permit = await authorizeFunding(expiring, wallet);
  assert.equal(permit(expiring), false);
});
