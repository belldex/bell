import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const factory = json('deployments/v7/mainnet-4663.json').entries.find(e => e.name === 'BellSharedFactory').address;
test('both fee accounting and directory include the live shared factory exactly once', () => {
  const cfg = json('config/revenue/config.json');
  for (const key of ['factories', 'directoryFactories']) {
    assert.equal(cfg[key].filter(a => a.toLowerCase() === factory.toLowerCase()).length, 1);
  }
});
test('daily reports can use the archive RPC and do not publish a partial volume report', () => {
  for (const job of ['depth', 'revenue']) {
    const workflow = readFileSync('.github/workflows/' + job + '-daily.yml', 'utf8');
    assert.match(workflow, /RPC_URL: .*RH_MAINNET_RPC_SECONDARY/);
    assert.doesNotMatch(workflow, /continue-on-error: true/);
  }
});

test('public data agrees with the on-chain evidence for the first shared pool', () => {
  const revenue = json('evidence/revenue/proof.json');
  const depth = json('evidence/integrations/depth.json');
  const volume = json('evidence/integrations/volume.json');
  const created = revenue.pools.find(p => p.factory.toLowerCase() === factory.toLowerCase());
  assert.ok(created?.serviceFeePaid);
  assert.equal(revenue.counted.filter(e => e.tx === created.tx && e.contract.toLowerCase() === factory.toLowerCase() && e.raw === '49000000').length, 1);
  const pool = depth.pools.find(p => p.poolId === created.poolId);
  assert.equal(pool.stack, 'v7.1');
  assert.ok(volume.pools.includes(pool.pair));
  assert.deepEqual(json('apps/web/components/revenue/revenue-proof.json'), revenue);
  for (const file of ['depth', 'volume', 'depth-history']) {
    assert.deepEqual(json('apps/web/components/integrate/' + file + '.json'), json('evidence/integrations/' + file + '.json'));
  }
});

test('both new keeper paths are configured in execute mode', () => {
  for (const [file, key] of [['wrangler', 'BELL_V7_RECOVERY'], ['wrangler.close', 'CLOSE_MODE']]) {
    const config = readFileSync('workers/keeper-b/' + file + '.jsonc', 'utf8');
    const values = [...config.matchAll(new RegExp('"' + key + '" *: *"([^"]+)"', 'g'))];
    assert.deepEqual(values.map(v => v[1]), ['execute']);
  }
});

test('per-manager volume reconciles with every wallet bucket in micro-USDG', () => {
  const { byPool, totals, pools } = json('evidence/integrations/volume.json');
  const units = s => BigInt(s.split('.')[0]) * 1000000n + BigInt((s.split('.')[1] ?? '').padEnd(6, '0'));
  const sum = (rows, fn) => rows.reduce((n, row) => n + BigInt(fn(row)), 0n);
  assert.deepEqual(byPool.map(p => p.pair), pools);
  assert.equal(new Set(byPool.map(p => p.poolManager + p.poolId)).size, byPool.length);
  assert.equal(sum(byPool, p => p.swaps), sum(Object.values(totals), t => t.swaps));
  assert.equal(sum(byPool, p => units(p.usdg)), sum(Object.values(totals), t => units(t.usdg)));
  assert.equal(sum(byPool, p => units(p.outsideUsdg)), units(totals.outside.usdg));
  assert.equal(sum(byPool, p => p.outsideSwaps), BigInt(totals.outside.swaps));
});

test('v7.1 lean-gas mode pauses legacy crons while keeping v7.1 shared recovery active', () => {
  const mainCfg = readFileSync('workers/keeper-b/wrangler.jsonc', 'utf8');
  assert.match(mainCfg, /"BELL_LEGACY_MAINTENANCE"\s*:\s*"off"/);
  assert.match(mainCfg, /"BELL_ANT_KEEPER"\s*:\s*"off"/);
  for (const retired of ['wrangler.pq.jsonc', 'wrangler.run4.jsonc']) {
    const cfg = readFileSync('workers/keeper-b/' + retired, 'utf8');
    assert.match(cfg, /"crons"\s*:\s*\[\s*\]/);
  }
  for (const wf of ['clock-relay', 'ant-delegate-renew', 'ant-session-swaps', 'ant-session-chain', 'einstein-auction', 'v3-evolve-bot']) {
    const yml = readFileSync('.github/workflows/' + wf + '.yml', 'utf8');
    assert.doesNotMatch(yml, /^\s*schedule:/m, `${wf}.yml should not have an active schedule`);
    assert.match(yml, /^\s*workflow_dispatch:/m, `${wf}.yml should keep manual dispatch`);
  }
});
