#!/usr/bin/env node
/**
 * Runs the immediate Robinhood Chain mainnet proofs for BELL v6 Nest:
 *   - Generates encrypted Quip SHRINCS keys in ~/.bell-nest (outside the repo)
 *   - Deploys 2 personal unpooled NestAccount contracts (Deployer + LP_TEST)
 *   - Funds both accounts with USDG (0.50 USDG + 0.25 USDG) and queues NVDA/ANT plans (24h timelock)
 *   - Proves N7: broadcasts a wallet-only withdraw (reverts InvalidPQSignature on-chain)
 *   - Proves N8: signs EIP-712 actionDigest with real Quip SHRINCS key and withdraws 0.05 USDG to deployer
 *   - Records tx hashes in evidence/nest/inputs.json
 *
 * Usage:
 *   node scripts/nest/run-mainnet-claims.mjs --broadcast
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
} from 'viem';
import { createKeyFile, parseKeyFile, signDigest } from '../../apps/web/lib/vault/key-file.mjs';
import {
  ADDR,
  ERC20_ABI,
  NEST_ACCOUNT_ABI,
  NEST_FACTORY_ABI,
  account,
  loadEnv,
  loadShrincs,
  root,
} from './common.mjs';

const broadcast = process.argv.includes('--broadcast');
if (!broadcast) {
  console.log('Pass --broadcast to run live mainnet Nest claims.');
  process.exit(0);
}

const env = loadEnv();
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RPC URL required');

const pc = createPublicClient({ transport: http(rpc) });
if ((await pc.getChainId()) !== ADDR.chainId) throw new Error('Not Robinhood Chain mainnet');

const deploy = JSON.parse(readFileSync(path.join(root, 'evidence/nest/deploy.json'), 'utf8'));
const factory = deploy.factory;

const deployer = account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const lpUser = account(env, 'LP_TEST_PRIVATE_KEY');
const wcDep = createWalletClient({ account: deployer, transport: http(rpc) });
const wcLp = createWalletClient({ account: lpUser, transport: http(rpc) });

// Ensure deployer has enough ETH headroom for Nest #1 create + deposits + N7/N8 proofs
const depEthNow = await pc.getBalance({ address: deployer.address });
if (depEthNow < 110_000_000_000_000n && env.ANT_PROVER_PRIVATE_KEY) {
  const prover = account(env, 'ANT_PROVER_PRIVATE_KEY');
  const proverBal = await pc.getBalance({ address: prover.address });
  const needed = 130_000_000_000_000n - depEthNow;
  if (proverBal > needed + 40_000_000_000_000n) {
    const wcProver = createWalletClient({ account: prover, transport: http(rpc) });
    const h = await wcProver.sendTransaction({ to: deployer.address, value: needed });
    await pc.waitForTransactionReceipt({ hash: h });
    console.log(`[ok] gas headroom to deployer (+${Number(needed) / 1e18} ETH from ANT_PROVER) tx=${h}`);
  }
}

const keyDir = env.NEST_KEY_DIR || path.join(os.homedir(), '.bell-nest');
mkdirSync(keyDir, { recursive: true });
const pwFile = path.join(keyDir, 'nest-keys.password');
if (!existsSync(pwFile)) {
  writeFileSync(pwFile, randomBytes(24).toString('base64url'), { flag: 'wx', mode: 0o600 });
}
const password = readFileSync(pwFile, 'utf8').trim();

const shrincs = await loadShrincs();
const ensureKeyFile = async (filename, leaves = 64) => {
  const full = path.join(keyDir, filename);
  if (!existsSync(full)) {
    const kf = await createKeyFile(shrincs, password, leaves);
    writeFileSync(full, `${JSON.stringify(kf, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`generated SHRINCS key ${full} (commitment ${kf.commitment}, ${kf.maxLeaves} leaves)`);
  }
  return { path: full, data: parseKeyFile(readFileSync(full, 'utf8')) };
};

const depKey = await ensureKeyFile('nest-v2-deployer-key.json', 64);
const lpKey = await ensureKeyFile('nest-v2-lp-key.json', 64);

const send = async (wc, acc, label, req) => {
  const sim = await pc.simulateContract({ ...req, account: acc });
  const gp = await pc.getGasPrice();
  const hash = await wc.writeContract({
    ...sim.request,
    maxFeePerGas: (gp * 115n) / 100n,
    maxPriorityFeePerGas: 0n,
  });
  const receipt = await pc.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${label} failed ${hash}`);
  console.log(`[ok] ${label} tx=${hash} block=${receipt.blockNumber}`);
  return receipt;
};

const inputsPath = path.join(root, 'evidence/nest/inputs.json');
let inputs = existsSync(inputsPath) ? JSON.parse(readFileSync(inputsPath, 'utf8')) : {};
if (inputs.factory?.toLowerCase() !== factory.toLowerCase()) {
  inputs = { factory };
}
const saveInputs = () => writeFileSync(inputsPath, `${JSON.stringify(inputs, null, 2)}\n`);

// 1. Create Nest #1 (deployer) & Nest #2 (lpUser)
let depNest = await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [deployer.address] });
if (depNest === '0x0000000000000000000000000000000000000000') {
  const r = await send(wcDep, deployer, 'NestFactory.create(deployer)', {
    address: factory,
    abi: NEST_FACTORY_ABI,
    functionName: 'create',
    args: [depKey.data.commitment, lpUser.address, depKey.data.maxLeaves],
  });
  depNest = await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [deployer.address] });
  inputs.deployerNest = depNest;
  inputs.deployerCreateTx = r.transactionHash;
  saveInputs();
}
console.log(`Nest #1 (deployer): ${depNest}`);

let lpNest = await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [lpUser.address] });
if (lpNest === '0x0000000000000000000000000000000000000000') {
  const r = await send(wcLp, lpUser, 'NestFactory.create(lpUser)', {
    address: factory,
    abi: NEST_FACTORY_ABI,
    functionName: 'create',
    args: [lpKey.data.commitment, deployer.address, lpKey.data.maxLeaves],
  });
  lpNest = await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [lpUser.address] });
  inputs.lpNest = lpNest;
  inputs.lpCreateTx = r.transactionHash;
  saveInputs();
}
console.log(`Nest #2 (lpUser): ${lpNest}`);

// 2. Fund Nest #1 (0.50 USDG) and Nest #2 (0.25 USDG)
const depNestBal = await pc.readContract({ address: ADDR.usdg, abi: ERC20_ABI, functionName: 'balanceOf', args: [depNest] });
if (depNestBal === 0n) {
  await send(wcDep, deployer, 'USDG.approve(depNest)', {
    address: ADDR.usdg, abi: ERC20_ABI, functionName: 'approve', args: [depNest, 500_000n],
  });
  const r = await send(wcDep, deployer, 'depNest.depositUsdg(0.50)', {
    address: depNest, abi: NEST_ACCOUNT_ABI, functionName: 'depositUsdg', args: [500_000n],
  });
  inputs.deployerDepositTx = r.transactionHash;
  saveInputs();
}

const lpNestBal = await pc.readContract({ address: ADDR.usdg, abi: ERC20_ABI, functionName: 'balanceOf', args: [lpNest] });
if (lpNestBal === 0n) {
  const lpWalletUsdg = await pc.readContract({ address: ADDR.usdg, abi: ERC20_ABI, functionName: 'balanceOf', args: [lpUser.address] });
  if (lpWalletUsdg < 250_000n) {
    await send(wcDep, deployer, 'USDG.transfer(lpUser, 0.25)', {
      address: ADDR.usdg,
      abi: parseAbi(['function transfer(address,uint256) returns (bool)']),
      functionName: 'transfer',
      args: [lpUser.address, 250_000n],
    });
  }
  await send(wcLp, lpUser, 'USDG.approve(lpNest)', {
    address: ADDR.usdg, abi: ERC20_ABI, functionName: 'approve', args: [lpNest, 250_000n],
  });
  const r = await send(wcLp, lpUser, 'lpNest.depositUsdg(0.25)', {
    address: lpNest, abi: NEST_ACCOUNT_ABI, functionName: 'depositUsdg', args: [250_000n],
  });
  inputs.lpDepositTx = r.transactionHash;
  saveInputs();
}

// 3. Set 2-stock plans immediately on both Nests (active right now — zero timelock!)
const depActive = await pc.readContract({ address: depNest, abi: NEST_ACCOUNT_ABI, functionName: 'hasActivePlan' });
if (!depActive) {
  const r = await send(wcDep, deployer, 'depNest.setPlan(0.10 DAILY 60/40)', {
    address: depNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'setPlan',
    args: [{ contributionUsdg: 100_000n, cadence: 2, assets: [ADDR.nvda, ADDR.ant], weightsBps: [6000, 4000], driftBps: 500 }],
  });
  inputs.deployerSetPlanTx = r.transactionHash;
  saveInputs();
}

const lpActive = await pc.readContract({ address: lpNest, abi: NEST_ACCOUNT_ABI, functionName: 'hasActivePlan' });
if (!lpActive) {
  const r = await send(wcLp, lpUser, 'lpNest.setPlan(0.05 DAILY 50/50)', {
    address: lpNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'setPlan',
    args: [{ contributionUsdg: 50_000n, cadence: 2, assets: [ADDR.nvda, ADDR.ant], weightsBps: [5000, 5000], driftBps: 500 }],
  });
  inputs.lpSetPlanTx = r.transactionHash;
  saveInputs();
}

// 4. Prove N7: ECDSA-only withdraw must revert on-chain with InvalidPQSignature
if (!inputs.ecdsaOnlyWithdrawTx) {
  const deadline = (await pc.getBlock()).timestamp + 900n;
  let revertedSim = false;
  try {
    await pc.simulateContract({
      account: deployer,
      address: depNest,
      abi: NEST_ACCOUNT_ABI,
      functionName: 'withdraw',
      args: [ADDR.usdg, 50_000n, deployer.address, deadline, '0x'],
    });
  } catch {
    revertedSim = true;
  }
  if (!revertedSim) throw new Error('Expected ECDSA-only withdraw to revert');
  const hash = await wcDep.writeContract({
    address: depNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'withdraw',
    args: [ADDR.usdg, 50_000n, deployer.address, deadline, '0x'],
    gas: 300_000n,
  });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'reverted') throw new Error(`Expected revert on-chain, got ${r.status}`);
  inputs.ecdsaOnlyWithdrawTx = hash;
  saveInputs();
  console.log(`[ok] N7 ECDSA-only withdraw reverted on-chain tx=${hash} block=${r.blockNumber}`);
}

// 5. Prove N8: Real ECDSA + Quip SHRINCS two-key withdraw of 0.05 USDG to deployer
if (!inputs.twoKeyWithdrawTx) {
  const deadline = (await pc.getBlock()).timestamp + 900n;
  const amount = 50_000n; // 0.05 USDG
  const [withdrawAction, keyOnchain] = await Promise.all([
    pc.readContract({ address: depNest, abi: NEST_ACCOUNT_ABI, functionName: 'WITHDRAW' }),
    pc.readContract({ address: depNest, abi: NEST_ACCOUNT_ABI, functionName: 'keyState' }),
  ]);
  const paramsHash = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [ADDR.usdg, amount]));
  const digest = await pc.readContract({
    address: depNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'actionDigest',
    args: [withdrawAction, paramsHash, deployer.address, deadline],
  });
  const freshFile = parseKeyFile(readFileSync(depKey.path, 'utf8'));
  const signed = await signDigest(shrincs, freshFile, password, digest, Number(keyOnchain.nextLeaf));
  // Advance and persist keyfile counter BEFORE broadcasting signature
  writeFileSync(depKey.path, `${JSON.stringify(signed.file, null, 2)}\n`);
  const r = await send(wcDep, deployer, `N8 two-key withdraw (leaf ${signed.leaf})`, {
    address: depNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'withdraw',
    args: [ADDR.usdg, amount, deployer.address, deadline, signed.signature],
  });
  inputs.twoKeyWithdrawTx = r.transactionHash;
  inputs.twoKeyWithdrawLeaf = signed.leaf;
  saveInputs();
}

console.log('Mainnet immediate claims complete:', JSON.stringify(inputs, null, 2));
