#!/usr/bin/env node
// Nest for Machines keeper: calls sweep() on every deposit address that has something it may send, once a day, ahead of the Nest buy window.
// sweep() can be called by anyone, so this script only saves owners the trouble; it can never move money anywhere but the owner's Nest.
//
//   Plan (reads only):  node scripts/machines/sweep-keeper.mjs --factory 0x...
//   Send sweeps:        node scripts/machines/sweep-keeper.mjs --factory 0x... --key MACHINES_KEEPER_PRIVATE_KEY --broadcast
//   --from-block N      the block the factory was deployed at (deposits are found from its MachineRegistered events)
//   --batch 25          deposits per sweepMany transaction (one transaction for many deposits saves 21,000 base gas each)
//   --min-eth 0.0005    alarm level for the keeper's gas balance (exit code 2 when below it, so a workflow can alert)
//
// The gas balance is checked first: a keeper that ran out of gas overnight must not stay silent here.
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, parseAbiItem, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {};
try {
  for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;

const factoryAddr = arg('factory');
if (!factoryAddr) throw new Error('--factory is required');
const rpc = arg('rpc', env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY);
const minEth = Number(arg('min-eth', '0.0005'));
const broadcast = process.argv.includes('--broadcast');
const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [rpc] } } };
const pc = createPublicClient({ chain, transport: http(rpc) });

const fromBlock = BigInt(arg('from-block', '0'));
const batchSize = Number(arg('batch', '25'));
const factoryAbi = parseAbi(['function pilotRoom() view returns (uint256)', 'function sweepMany(address[]) returns (uint256)']);
const registeredEvent = parseAbiItem('event MachineRegistered(address indexed owner, address indexed machineAccount, address indexed deposit, bytes32 statementHash)');
const depositAbi = parseAbi([
  'function owner() view returns (address)',
  'function machine() view returns (address)',
  'function balance() view returns (uint256)',
  'function sweepable() view returns (uint256)',
  'function sweep() returns (uint256)',
]);

let account;
if (broadcast) {
  const k = env[arg('key', 'MACHINES_KEEPER_PRIVATE_KEY')];
  if (!k) throw new Error('key not found in .env');
  account = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  const eth = Number(await pc.getBalance({ address: account.address })) / 1e18;
  console.log('keeper', account.address, 'gas balance', eth.toFixed(6), 'ETH');
  if (eth < minEth) { console.error(`ALARM: keeper gas ${formatEther(BigInt(Math.floor(eth * 1e18)))} ETH is below ${minEth} ETH`); process.exitCode = 2; }
}

const head = await pc.getBlockNumber();
const deposits = [];
for (let from = fromBlock; from <= head; from += 400_000n) {
  const to = from + 399_999n < head ? from + 399_999n : head;
  const logs = await pc.getLogs({ address: factoryAddr, event: registeredEvent, fromBlock: from, toBlock: to });
  for (const l of logs) deposits.push(l.args.deposit);
}
const room = await pc.readContract({ address: factoryAddr, abi: factoryAbi, functionName: 'pilotRoom' });
console.log('deposits', deposits.length, '| pilot room', Number(room) / 1e6, 'USDG');
const wallet = broadcast ? createWalletClient({ account, chain, transport: http(rpc, { timeout: 120000 }) }) : undefined;

const ready = [];
for (const dep of deposits) {
  const [bal, can] = await Promise.all([
    pc.readContract({ address: dep, abi: depositAbi, functionName: 'balance' }),
    pc.readContract({ address: dep, abi: depositAbi, functionName: 'sweepable' }),
  ]);
  if (bal === 0n) continue;
  console.log(dep, 'balance', Number(bal) / 1e6, 'sweepable', Number(can) / 1e6);
  if (can > 0n) ready.push(dep);
}
let sent = 0;
if (broadcast) {
  for (let i = 0; i < ready.length; i += batchSize) {
    const batch = ready.slice(i, i + batchSize);
    try {
      const { request } = await pc.simulateContract({ address: factoryAddr, abi: factoryAbi, functionName: 'sweepMany', args: [batch], account });
      const hash = await wallet.writeContract(request);
      const rc = await pc.waitForTransactionReceipt({ hash });
      console.log('  swept', batch.length, 'deposit(s)', hash, rc.status, 'gas', rc.gasUsed.toString());
      sent += batch.length;
    } catch (e) { console.error('  batch failed:', (e.shortMessage || e.message).slice(0, 160)); }
  }
}
console.log(broadcast ? `done: ${sent} deposit(s) swept` : `plan only: ${ready.length} deposit(s) ready, nothing sent`);
