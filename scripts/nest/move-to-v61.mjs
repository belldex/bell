#!/usr/bin/env node
/**
 * Moves the two team Nests from v6 to v6.1: creates the v6.1 Nest with a new SHRINCS key, copies the plan, and withdraws every balance
 * of the v6 Nest straight into the new one (two-key withdrawal). It moves real money, so the owner of the keys runs it.
 *
 * Without --broadcast it only reads the chain and prints what it would do; it signs nothing and uses up no SHRINCS leaf.
 * Safe to run again: each step is skipped when the chain shows it is already done.
 *
 * Usage:
 *   node scripts/nest/move-to-v61.mjs [--broadcast] [--rpc <url>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, encodeAbiParameters, formatEther, formatUnits, http, keccak256, zeroAddress } from 'viem';
import { createKeyFile, parseKeyFile, signDigest } from '../../apps/web/lib/vault/key-file.mjs';
import { ADDR, ERC20_ABI, NEST_ACCOUNT_ABI, NEST_FACTORY_ABI, account, loadEnv, loadShrincs, root } from './common.mjs';

const flag = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const broadcast = process.argv.includes('--broadcast');
const env = loadEnv();
const rpc = flag('rpc') || env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RPC URL required');
const pc = createPublicClient({ transport: http(rpc, { retryCount: 5, retryDelay: 1000 }) });
if ((await pc.getChainId()) !== ADDR.chainId) throw new Error('Not Robinhood Chain mainnet');

const GAS_FLOOR = 120_000_000_000_000n; // 0.00012 ETH
const GAS_TOP_UP = 120_000_000_000_000n;

const record = (name) => JSON.parse(readFileSync(path.join(root, 'evidence/nest', name), 'utf8'));
const OLD = record('deploy.json').factory;
const NEW = record('deploy-v61.json').factory;

const keyDir = env.NEST_KEY_DIR || path.join(os.homedir(), '.bell-nest');
const passwordFile = path.join(keyDir, 'nest-keys.password');
if (!existsSync(passwordFile)) throw new Error(`Missing ${passwordFile}`);
const password = readFileSync(passwordFile, 'utf8').trim();
const shrincs = await loadShrincs();

const deployer = account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const second = account(env, 'LP_TEST_PRIVATE_KEY');
const TEAM = [
  { name: 'Nest 1 (deployer)', owner: deployer, recovery: second.address, oldKey: 'nest-v2-deployer-key.json', newKey: 'nest-v61-deployer-key.json' },
  { name: 'Nest 2 (second wallet)', owner: second, recovery: deployer.address, oldKey: 'nest-v2-lp-key.json', newKey: 'nest-v61-lp-key.json' },
];

const read = (address, functionName, args = [], abi = NEST_ACCOUNT_ABI) => pc.readContract({ address, abi, functionName, args });

async function send(owner, label, request) {
  const wallet = createWalletClient({ account: owner, transport: http(rpc) });
  const { request: simulated } = await pc.simulateContract({ ...request, account: owner });
  const hash = await wallet.writeContract(simulated);
  const receipt = await pc.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${label} failed: ${hash}`);
  console.log(`  [ok] ${label} tx=${hash}`);
}

// Check every key before anything is sent: the old one must open the old Nest.
for (const nest of TEAM) {
  nest.old = await read(OLD, 'nestOf', [nest.owner.address], NEST_FACTORY_ABI);
  if (nest.old === zeroAddress) continue;
  const file = parseKeyFile(readFileSync(path.join(keyDir, nest.oldKey), 'utf8'));
  const onchain = await read(nest.old, 'keyState');
  if (file.commitment.toLowerCase() !== onchain.commitment.toLowerCase()) throw new Error(`${nest.oldKey} is not the key of ${nest.old}`);
}

for (const nest of TEAM) {
  if (nest.old === zeroAddress) continue;
  console.log(`\n${nest.name}: v6 ${nest.old}`);
  let target = await read(NEW, 'nestOf', [nest.owner.address], NEST_FACTORY_ABI);

  // Creating a Nest and three withdrawals cost about 0.0001 ETH. The second team wallet holds less, so the deployer tops it up.
  if (target === zeroAddress && nest.owner !== deployer && (await pc.getBalance({ address: nest.owner.address })) < GAS_FLOOR) {
    if (!broadcast) console.log(`  would send ${formatEther(GAS_TOP_UP)} ETH of gas from the deployer`);
    else {
      const wallet = createWalletClient({ account: deployer, transport: http(rpc) });
      const hash = await wallet.sendTransaction({ to: nest.owner.address, value: GAS_TOP_UP, chain: null });
      await pc.waitForTransactionReceipt({ hash });
      console.log(`  [ok] sent ${formatEther(GAS_TOP_UP)} ETH of gas tx=${hash}`);
    }
  }

  if (target === zeroAddress) {
    if (!broadcast) console.log('  would create a v6.1 Nest with a new SHRINCS key');
    else {
      mkdirSync(keyDir, { recursive: true });
      const keyPath = path.join(keyDir, nest.newKey);
      if (!existsSync(keyPath)) writeFileSync(keyPath, `${JSON.stringify(await createKeyFile(shrincs, password, 64), null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      const key = parseKeyFile(readFileSync(keyPath, 'utf8'));
      await send(nest.owner, 'create v6.1 Nest', { address: NEW, abi: NEST_FACTORY_ABI, functionName: 'create', args: [key.commitment, nest.recovery, key.maxLeaves] });
      target = await read(NEW, 'nestOf', [nest.owner.address], NEST_FACTORY_ABI);
    }
  }
  if (target !== zeroAddress) console.log(`  v6.1 ${target}`);

  const hasPlan = await read(nest.old, 'hasActivePlan');
  const plan = hasPlan ? await read(nest.old, 'activePlan') : null;
  if (plan && (target === zeroAddress || !(await read(target, 'hasActivePlan')))) {
    const text = `plan ${formatUnits(plan.contributionUsdg, 6)} USDG ${plan.cadence === 1 ? 'weekly' : 'daily'}, weights ${plan.weightsBps.join('/')}`;
    if (!broadcast) console.log(`  would copy the ${text}`);
    else await send(nest.owner, `set ${text}`, { address: target, abi: NEST_ACCOUNT_ABI, functionName: 'setPlan', args: [plan] });
  }

  for (const asset of [ADDR.usdg, ...(plan?.assets ?? [ADDR.nvda, ADDR.ant])]) {
    const [amount, symbol, decimals] = await Promise.all([
      read(asset, 'balanceOf', [nest.old], ERC20_ABI),
      pc.readContract({ address: asset, abi: [{ type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }], functionName: 'symbol' }),
      pc.readContract({ address: asset, abi: [{ type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] }], functionName: 'decimals' }),
    ]);
    if (amount === 0n) continue;
    const text = `${formatUnits(amount, decimals)} ${symbol} to the v6.1 Nest`;
    if (!broadcast) {
      console.log(`  would withdraw ${text}`);
      continue;
    }
    const keyPath = path.join(keyDir, nest.oldKey);
    const [action, keyState, block] = await Promise.all([read(nest.old, 'WITHDRAW'), read(nest.old, 'keyState'), pc.getBlock()]);
    const deadline = block.timestamp + 900n;
    const params = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [asset, amount]));
    const digest = await read(nest.old, 'actionDigest', [action, params, target, deadline]);
    const signed = await signDigest(shrincs, parseKeyFile(readFileSync(keyPath, 'utf8')), password, digest, Number(keyState.nextLeaf));
    // The counter is saved before the signature leaves this machine, so a leaf is never used twice.
    writeFileSync(keyPath, `${JSON.stringify(signed.file, null, 2)}\n`);
    await send(nest.owner, `withdraw ${text}`, { address: nest.old, abi: NEST_ACCOUNT_ABI, functionName: 'withdraw', args: [asset, amount, target, deadline, signed.signature] });
  }
}

console.log(broadcast
  ? `\nDone. Back up the new key files in ${keyDir} (nest-v61-*.json).`
  : '\nDry run: nothing was signed or sent. Add --broadcast to do it.');
