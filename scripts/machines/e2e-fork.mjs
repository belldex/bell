#!/usr/bin/env node
// End-to-end rehearsal of Nest for Machines on a LOCAL FORK of Robinhood Chain mainnet. Nothing is sent to mainnet.
//
//   node scripts/machines/e2e-fork.mjs            (needs anvil from Foundry; RPC from RH_MAINNET_RPC_SECONDARY in .env)
//
// What it does, with the real HEPH machine account, the real EntryPoint and paymaster and the real BELL Nest:
//   1. the machine owner (impersonated) gets a Nest with an NVDA plan, lists the Nest as a payment address on the HEPH account, sets a
//      session key and a gas budget;  2. the machine is funded with USDG;  3. machine-save.mjs signs `pay` with the session key and a relayer
//      submits it through the EntryPoint;  4. the Nest must hold the USDG afterwards, and HEPH's own limits must still refuse an over-limit payment.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, toBytes, stringToHex, parseEther, formatUnits } from 'viem';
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

const ANVIL = process.env.ANVIL_BIN || 'C:/Users/sifaq/.foundry/bin/anvil.exe';
const PORT = 8599;
const LOCAL = `http://127.0.0.1:${PORT}`;
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const NVDA = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC';
const NEST_FACTORY = '0x59962Fa1933e9A853dE86b60335a44776f4A0448';
const PAYMASTER = '0xa1739BC3CAd77BE357b687c6328801a884180973';
const MACHINE = '0x45cb7160cAB7B85454391eDE1a5B04f4Cae08C40';
const OWNER = '0x23155e3B47821A4cc53ec0675040ad451bf78360';
const PAYER = '0x8366a39CC670B4001A1121B8F6A443A643e40951'; // the canonical PoolManager holds plenty of USDG; plays the machine's income

const anvil = spawn(ANVIL, ['--fork-url', upstream, '--port', String(PORT), '--compute-units-per-second', '25', '--retries', '10', '--fork-retry-backoff', '2000', '--silent'], { stdio: 'ignore' });
const stop = () => { try { anvil.kill(); } catch { /* already gone */ } };
process.on('exit', stop);
let steps = 0;
const say = (t) => console.log(`[${++steps}] ${t}`);

const pc = createPublicClient({ transport: http(LOCAL) });
for (let i = 0; i < 90; i++) { try { await pc.getBlockNumber(); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } if (i === 89) throw new Error('anvil did not start'); }
const rpc = (method, params) => pc.request({ method, params });
const as = async (address) => { await rpc('anvil_setBalance', [address, '0x56bc75e2d63100000']); await rpc('anvil_impersonateAccount', [address]); return createWalletClient({ account: address, transport: http(LOCAL) }); };
const send = async (wallet, address, abi, functionName, args) => { const hash = await wallet.writeContract({ address, abi, functionName, args, gas: 8_000_000n, chain: null }); const r = await pc.waitForTransactionReceipt({ hash }); if (r.status !== 'success') throw new Error(`${functionName} reverted`); };

const accountAbi = parseAbi([
  'function dailyLimit() view returns (uint256)', 'function allocatedDaily() view returns (uint256)',
  'function setDailyLimit(uint256)', 'function setVendor(bytes32,uint256,uint256)', 'function setVendorRecipient(bytes32,address,bool)',
  'function setSessionKey(address,uint48,uint48)', 'function setSessionGasBudget(uint256)', 'function pay(address,uint256)',
]);
const erc20Abi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)']);
const nestFactoryAbi = parseAbi(['function nestOf(address) view returns (address)', 'function create(bytes32,address,uint32) returns (address)']);
const nestAbi = parseAbi(['function setPlan((uint256 contributionUsdg, uint8 cadence, address[] assets, uint16[] weightsBps, uint16 driftBps))', 'function hasActivePlan() view returns (bool)']);
const paymasterAbi = parseAbi(['function depositCredit(address,uint256)', 'function creditOf(address) view returns (uint256)']);

try {
  const owner = await as(OWNER);
  const payer = await as(PAYER);

  say('the owner gets a Nest with an NVDA plan (his own if he has one)');
  let nest = await pc.readContract({ address: NEST_FACTORY, abi: nestFactoryAbi, functionName: 'nestOf', args: [OWNER] });
  if (/^0x0+$/.test(nest)) {
    await send(owner, NEST_FACTORY, nestFactoryAbi, 'create', [keccak256(toBytes('machines-e2e-fork')), '0x000000000000000000000000000000000000dEaD', 64]);
    nest = await pc.readContract({ address: NEST_FACTORY, abi: nestFactoryAbi, functionName: 'nestOf', args: [OWNER] });
  }
  await send(owner, nest, nestAbi, 'setPlan', [{ contributionUsdg: 5_000_000n, cadence: 2, assets: [NVDA], weightsBps: [10_000], driftBps: 0 }]);
  console.log(`    Nest ${nest}, active plan: ${await pc.readContract({ address: nest, abi: nestAbi, functionName: 'hasActivePlan' })}`);

  say('the owner lists the Nest as a payment address on the HEPH account, with limits (what owner-setup.mjs prints)');
  const vendor = stringToHex('bell-nest', { size: 32 });
  const [limit, allocated] = await Promise.all([pc.readContract({ address: MACHINE, abi: accountAbi, functionName: 'dailyLimit' }), pc.readContract({ address: MACHINE, abi: accountAbi, functionName: 'allocatedDaily' })]);
  if (limit < allocated + 25_000_000n) await send(owner, MACHINE, accountAbi, 'setDailyLimit', [allocated + 25_000_000n]);
  await send(owner, MACHINE, accountAbi, 'setVendor', [vendor, 5_000_000n, 25_000_000n]);
  await send(owner, MACHINE, accountAbi, 'setVendorRecipient', [vendor, nest, true]);

  say('the robot gets a session key and a gas budget; the machine gets USDG income and gas credit');
  const sessionPk = generatePrivateKey();
  const relayerPk = generatePrivateKey();
  const sessionAddr = privateKeyToAccount(sessionPk).address;
  const relayerAddr = privateKeyToAccount(relayerPk).address;
  const until = Math.floor(Date.now() / 1000) + 86_400;
  await send(owner, MACHINE, accountAbi, 'setSessionKey', [sessionAddr, until, 0]);
  await send(owner, MACHINE, accountAbi, 'setSessionGasBudget', [parseEther('0.01')]);
  await send(payer, USDG, erc20Abi, 'transfer', [MACHINE, 20_000_000n]);
  await send(payer, USDG, erc20Abi, 'approve', [PAYMASTER, 2_000_000n]);
  await send(payer, PAYMASTER, paymasterAbi, 'depositCredit', [MACHINE, 2_000_000n]);
  await rpc('anvil_setBalance', [relayerAddr, '0x56bc75e2d63100000']);

  say('machine-save.mjs: the session key signs pay(Nest, 5 USDG), the relayer submits it through the EntryPoint');
  const runSave = (amount, broadcast) => spawnSync('node', ['scripts/machines/machine-save.mjs', '--account', MACHINE, '--nest', nest, '--amount', amount, '--rpc', LOCAL, ...(broadcast ? ['--broadcast'] : [])],
    { env: { ...process.env, ...env, MACHINE_SESSION_KEY: sessionPk, MACHINE_RELAYER_KEY: relayerPk }, encoding: 'utf8' });
  const before = await pc.readContract({ address: USDG, abi: erc20Abi, functionName: 'balanceOf', args: [nest] });
  const ok = runSave('5', true);
  console.log(ok.stdout.split('\n').map((l) => `    ${l}`).join('\n'));
  if (ok.status !== 0) { console.log(ok.stderr); throw new Error('machine-save failed'); }
  const after = await pc.readContract({ address: USDG, abi: erc20Abi, functionName: 'balanceOf', args: [nest] });
  if (after - before !== 5_000_000n) throw new Error(`Nest balance changed by ${after - before}, expected 5000000`);

  say('the pre-flight check, which mirrors the HEPH limit check, refuses 6 USDG (the limit is 5; the on-chain refusal is covered by the Foundry fork test)');
  const over = runSave('6', false);
  if (over.status === 0) throw new Error('an over-limit payment was accepted');
  console.log(over.stdout.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => `    ${l}`).join('\n'));

  console.log(`\nPASS: the Nest gained ${formatUnits(after - before, 6)} USDG from the HEPH machine through the real EntryPoint and paymaster; the over-limit payment was refused.`);
  console.log('Nothing was sent to mainnet.');
} catch (e) {
  console.error(`\nFAIL: ${e.shortMessage || e.message}`);
  process.exitCode = 1;
} finally {
  stop();
}
