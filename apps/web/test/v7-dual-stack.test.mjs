import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

test('v7.1 dual-stack wiring resolves canonical addresses from deployments/v7/mainnet-4663.json', async () => {
  const [live, poolsPage, swapPage, manifestText] = await Promise.all([
    read('../lib/mainnet-live.ts'),
    read('../app/(app)/pools/page.tsx'),
    read('../app/(app)/swap/page.tsx'),
    read('../../../deployments/v7/mainnet-4663.json'),
  ]);

  const v7 = JSON.parse(manifestText);
  assert.equal(v7.chainId, 4663);
  const byName = Object.fromEntries(v7.entries.map((e) => [e.name, e.address]));
  for (const name of ['BellSharedHook', 'BellSharedFactory', 'BellSharedRouter', 'BellSharedLens']) {
    assert.match(byName[name], /^0x[0-9a-fA-F]{40}$/, `manifest has valid ${name}`);
  }

  // Single source of truth import from v7 deployment manifest
  assert.match(live, /import v7Deployment from ['"].*deployments\/v7\/mainnet-4663\.json['"]/);
  assert.match(live, /0x8366a39CC670B4001A1121B8F6A443A643e40951/);
  assert.match(live, /export async function readV7Pools/);
  assert.match(live, /export const v7RouterAbi/);
  assert.match(live, /export const v7HookAbi/);

  // /pools keys by poolId (safe for shared hook) and displays v7.1 canonical label
  assert.match(poolsPage, /key=\{`\$\{pool\.stack \?\? 'legacy'\}-\$\{pool\.poolId\}`\}/);
  assert.match(poolsPage, /Canonical v4 · v7\.1/);
  assert.match(poolsPage, /\/swap\?poolId=\$\{pool\.poolId\}/);

  // /swap supports ?poolId=, routes approval/swap to activeRouter, and uses v7HookAbi refreshState(poolId)
  assert.match(swapPage, /params\.get\('poolId'\)/);
  assert.match(swapPage, /params\.get\('hook'\)/);
  assert.match(swapPage, /const activeRouter = pool\?\.routerAddress \?\? MAINNET\.router/);
  assert.match(swapPage, /args:\s*\[activeRouter,\s*approvalAmount\]/);
  assert.match(swapPage, /isV7 \? v7RouterAbi : routerAbi/);
  assert.match(swapPage, /abi:\s*v7HookAbi,\s*functionName:\s*'refreshState',\s*args:\s*\[pool\.poolId\]/);
});
