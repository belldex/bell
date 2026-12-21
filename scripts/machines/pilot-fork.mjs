#!/usr/bin/env node
// Rehearses scripts/machines/pilot.mjs on a LOCAL FORK of Robinhood Chain mainnet with a brand-new owner wallet: it must create the HEPH
// machine, register it, fund it, connect the owner's Nest and make the first payment, all with the real HEPH and BELL contracts.
// Nothing is sent to mainnet.   node scripts/machines/pilot-fork.mjs
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, toBytes, parseEther, formatUnits } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const env = {};
try {
  for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const upstream = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!upstream) throw new Error('set RH_MAINNET_RPC_SECONDARY in .env');

const PORT = 8598;
const LOCAL = `http://127.0.0.1:${PORT}`;
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const NVDA = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC';
const NEST_FACTORY = '0x59962Fa1933e9A853dE86b60335a44776f4A0448';
const PAYER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const anvil = spawn(process.env.ANVIL_BIN || 'C:/Users/sifaq/.foundry/bin/anvil.exe', ['--fork-url', upstream, '--port', String(PORT), '--compute-units-per-second', '25', '--retries', '10', '--fork-retry-backoff', '2000', '--silent'], { stdio: 'ignore' });
const stop = () => { try { anvil.kill(); } catch { /* gone */ } };
process.on('exit', stop);
const pc = createPublicClient({ transport: http(LOCAL) });
for (let i = 0; i < 90; i++) { try { await pc.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } if (i === 89) throw new Error('anvil did not start'); }

try {
  const ownerPk = generatePrivateKey();
  const owner = privateKeyToAccount(ownerPk);
  const rpc = (m, p) => pc.request({ method: m, params: p });
  await rpc('anvil_setBalance', [owner.address, '0x' + parseEther('1').toString(16)]);
  await rpc('anvil_setBalance', [PAYER, '0x56bc75e2d63100000']);
  await rpc('anvil_impersonateAccount', [PAYER]);
  const payer = createWalletClient({ account: PAYER, transport: http(LOCAL) });
  await payer.writeContract({ address: USDG, abi: parseAbi(['function transfer(address,uint256) returns (bool)']), functionName: 'transfer', args: [owner.address, 6_000_000n], chain: null });
  const w = createWalletClient({ account: owner, transport: http(LOCAL) });
  const wr = async (address, abi, functionName, args) => { const h = await w.writeContract({ address, abi: parseAbi(abi), functionName, args, gas: 8_000_000n, chain: null }); const r = await pc.waitForTransactionReceipt({ hash: h }); if (r.status !== 'success') throw new Error(`${functionName} reverted`); };
  console.log('[1] a brand-new owner wallet (6 USDG, 1 ETH) gets a BELL Nest with an NVDA plan, as it would on bellstocks.tech');
  await wr(NEST_FACTORY, ['function create(bytes32,address,uint32) returns (address)'], 'create', [keccak256(toBytes('pilot-fork')), '0x000000000000000000000000000000000000dEaD', 64]);
  const nest = await pc.readContract({ address: NEST_FACTORY, abi: parseAbi(['function nestOf(address) view returns (address)']), functionName: 'nestOf', args: [owner.address] });
  await wr(nest, ['function setPlan((uint256 contributionUsdg, uint8 cadence, address[] assets, uint16[] weightsBps, uint16 driftBps))'], 'setPlan', [{ contributionUsdg: 2_000_000n, cadence: 2, assets: [NVDA], weightsBps: [10_000], driftBps: 0 }]);

  console.log('[2] pilot.mjs --broadcast (plan first, then run)');
  const childEnv = { ...process.env, ...env, PILOT_OWNER_KEY: ownerPk, MACHINE_SESSION_KEY: generatePrivateKey() };
  const run = (extra) => spawnSync('node', ['scripts/machines/pilot.mjs', '--owner-key-env', 'PILOT_OWNER_KEY', '--rpc', LOCAL, ...extra], { env: childEnv, encoding: 'utf8' });
  const plan = run([]);
  console.log(plan.stdout.split('\n').map((l) => `    ${l}`).join('\n'));
  if (plan.status !== 0) throw new Error('plan failed');
  const go = run(['--broadcast']);
  console.log(go.stdout.split('\n').map((l) => `    ${l}`).join('\n'));
  if (go.status !== 0) { console.log(go.stderr); throw new Error('pilot failed'); }
  const again = run(['--broadcast', '--first-save', '0']);
  if (again.status !== 0 || !/skip/.test(again.stdout)) { console.log(again.stdout, again.stderr); throw new Error('second run was not idempotent'); }
  const bal = await pc.readContract({ address: USDG, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [nest] });
  if (bal !== 2_000_000n) throw new Error(`the Nest holds ${formatUnits(bal, 6)} USDG, expected 2`);
  console.log(`\nPASS: from an empty owner wallet to ${formatUnits(bal, 6)} USDG in the owner's Nest, in one command; a second run changed nothing.`);
  console.log('Nothing was sent to mainnet.');
} catch (e) {
  console.error(`\nFAIL: ${e.shortMessage || e.message}`);
  process.exitCode = 1;
} finally {
  stop();
}
