#!/usr/bin/env node
/**
 * Autonomous daily closing-window runner for BELL v6 Nest.
 *   1. Waits cleanly until BellClosingAuction enters stage OPEN (15:50-16:00 ET) so GitHub cron jitter never misses the window.
 *   2. For ANT (where bell-close does not post a seller), posts a small counterparty sell order from deployer (if deployer holds ANT)
 *      so aggregated Nest ANT buys clear at the official AUCTION close.
 *   3. Aggregates all active Nest accounts per asset (NVDA, ANT) via NestCloseRouter.submitBatch().
 *   4. Waits for settlement, calls NestCloseRouter.distributeBatch(), and claims any deployer counterparty order.
 *
 * Usage:
 *   node scripts/nest/run-close-cycle.mjs [--broadcast] [--no-wait]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits } from 'viem';
import {
  ADDR,
  AUCTION_ABI,
  CLOSE_REGISTRY_ABI,
  ERC20_ABI,
  NEST_FACTORY_ABI,
  NEST_ROUTER_ABI,
  account,
  loadEnv,
  root,
} from './common.mjs';

const broadcast = process.argv.includes('--broadcast');
const noWait = process.argv.includes('--no-wait');
const env = loadEnv();
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RPC URL required');

const pc = createPublicClient({ transport: http(rpc) });
if ((await pc.getChainId()) !== ADDR.chainId) throw new Error('Expected Robinhood Chain mainnet');

const deploy = JSON.parse(readFileSync(path.join(root, 'evidence/nest/deploy.json'), 'utf8'));
const factory = deploy.factory;
const router = deploy.router;
const signer = account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const wc = createWalletClient({ account: signer, transport: http(rpc) });

const send = async (label, req) => {
  const sim = await pc.simulateContract({ ...req, account: signer });
  if (!broadcast) {
    console.log(`[dry-run ok] ${label}`);
    return null;
  }
  const gp = await pc.getGasPrice();
  const hash = await wc.writeContract({
    ...sim.request,
    maxFeePerGas: (gp * 115n) / 100n,
    maxPriorityFeePerGas: 0n,
  });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed ${hash}`);
  console.log(`[ok] ${label} tx=${hash} block=${r.blockNumber}`);
  return r;
};

// 1. Discover all Nest accounts
const count = Number(await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestCount' }));
const nests = [];
for (let i = 0; i < count; i++) {
  nests.push(await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestAt', args: [BigInt(i)] }));
}
console.log(`found ${nests.length} Nest account(s) on factory ${factory}`);
if (nests.length === 0) process.exit(0);

const batchReadAbi = parseAbi([
  'function batches(address,uint64) view returns (uint32 tradingDay, bool hasBuy, bool hasSell, uint32 buyOrderId, uint32 sellOrderId, uint256 totalBuyGross, uint256 totalBuyOrder, uint256 totalBuyMaxFee, uint256 totalSellBase, bool submitted, bool distributed)',
]);
const aucExtraAbi = parseAbi([
  'function cycleSummary(uint64) view returns (uint64 cycleCloseTime, uint64 deadline, uint8 cycleStage, uint160 priceX96, uint128 matchedBase, bool finalized)',
  'function submitOrder(bool,uint128,uint160) returns (uint32)',
  'function claimUnfilled(uint64,uint32)',
  'function cycleOrderCount(uint64) view returns (uint32)',
  'function cycleOrderId(uint64,uint32) view returns (uint32)',
  'function order(uint32) view returns (address,uint128,uint160,uint64,bool,bool,bool)',
]);

const assets = [
  ['NVDA', ADDR.nvda],
  ['ANT', ADDR.ant],
];

// If invoked a few minutes early (e.g. 15:45 ET), wait up to 11 minutes for stage OPEN (2)
if (!noWait) {
  const waitDeadline = Date.now() + 11 * 60 * 1000;
  while (Date.now() < waitDeadline) {
    let anyArmed = false;
    let anyOpen = false;
    for (const [, asset] of assets) {
      const auction = await pc.readContract({ address: ADDR.closeRegistry, abi: CLOSE_REGISTRY_ABI, functionName: 'auctionOf', args: [asset] });
      const stage = Number(await pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'currentStage' }));
      if (stage === 1) anyArmed = true;
      if (stage === 2) anyOpen = true;
    }
    if (anyOpen || !anyArmed) break;
    console.log('[wait] auction armed, waiting for 15:50 ET OPEN window...');
    await new Promise((r) => setTimeout(r, 15_000));
  }
}

// 2. Submit counterparty ANT sell (so ANT clears AUCTION cleanly) + aggregated NestCloseRouter batches
const submitted = [];
const deployerOrdersToClaim = [];

for (const [sym, asset] of assets) {
  const auction = await pc.readContract({
    address: ADDR.closeRegistry, abi: CLOSE_REGISTRY_ABI, functionName: 'auctionOf', args: [asset],
  });
  const [stage, cycleId] = await Promise.all([
    pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'currentStage' }),
    pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'cycleId' }),
  ]);
  const b = await pc.readContract({ address: router, abi: batchReadAbi, functionName: 'batches', args: [asset, cycleId] });

  if (Number(stage) === 2 && !b[9]) {
    const [ref18, , fresh] = await pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'referenceNow' });
    if (!fresh || ref18 === 0n) {
      console.log(`[skip] ${sym} cycle ${cycleId}: reference price not fresh`);
      continue;
    }
    const [baseDec, quoteDec] = await Promise.all([
      pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'BASE_DECIMALS' }),
      pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'QUOTE_DECIMALS' }),
    ]);
    const q96 = 1n << 96n;
    const refQ96 = (ref18 * 10n ** BigInt(quoteDec) * q96) / (10n ** BigInt(baseDec) * 10n ** 18n);
    const buyLimitX96 = (refQ96 * 10140n) / 10000n;
    const sellLimitX96 = (refQ96 * 9860n) / 10000n;

    // Provide a small counterparty sell order on ANT from deployer if none exists yet
    if (sym === 'ANT') {
      const antSell = parseUnits('0.002', 18); // ~$0.17 ANT (above 0.000558 ANT min)
      const depAnt = await pc.readContract({ address: asset, abi: ERC20_ABI, functionName: 'balanceOf', args: [signer.address] });
      const ordCount = Number(await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'cycleOrderCount', args: [cycleId] }));
      let hasSeller = false;
      for (let i = 0; i < ordCount; i++) {
        const oid = await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'cycleOrderId', args: [cycleId, i] });
        const o = await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'order', args: [oid] });
        if (!o[4] && !o[5]) hasSeller = true;
      }
      if (!hasSeller && depAnt >= antSell) {
        await send('approve ANT for counterparty sell', {
          address: asset, abi: ERC20_ABI, functionName: 'approve', args: [auction, antSell],
        });
        await send(`ANT counterparty sell (0.002 ANT, cycle=${cycleId})`, {
          address: auction, abi: aucExtraAbi, functionName: 'submitOrder', args: [false, antSell, refQ96],
        });
        deployerOrdersToClaim.push({ sym, auction, cycleId });
      }
    }

    await send(`submitBatch(${sym}, cycle=${cycleId})`, {
      address: router, abi: NEST_ROUTER_ABI, functionName: 'submitBatch',
      args: [asset, nests, buyLimitX96, sellLimitX96],
    });
    submitted.push({ sym, asset, auction, cycleId });
  } else if (b[9] && !b[10]) {
    submitted.push({ sym, asset, auction, cycleId });
  } else {
    console.log(`[idle] ${sym} cycle=${cycleId} stage=${stage} submitted=${b[9]} distributed=${b[10]}`);
  }
}

// 3. Wait for settlement (up to 16 minutes), distribute Nest batches pro-rata, and claim deployer counterparty orders
if (submitted.length && !noWait) {
  const deadlineMs = Date.now() + 16 * 60 * 1000;
  const pending = new Set(submitted.map((_, i) => i));
  while (pending.size > 0 && Date.now() < deadlineMs) {
    for (const idx of [...pending]) {
      const { sym, asset, auction, cycleId } = submitted[idx];
      const summary = await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'cycleSummary', args: [cycleId] });
      if (summary[5]) {
        await send(`distributeBatch(${sym}, cycle=${cycleId})`, {
          address: router, abi: NEST_ROUTER_ABI, functionName: 'distributeBatch', args: [asset, cycleId],
        });
        pending.delete(idx);
      }
    }
    if (pending.size > 0) await new Promise((r) => setTimeout(r, 15_000));
  }

  for (const { sym, auction, cycleId } of deployerOrdersToClaim) {
    const ordCount = Number(await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'cycleOrderCount', args: [cycleId] }));
    for (let i = 0; i < ordCount; i++) {
      const oid = await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'cycleOrderId', args: [cycleId, i] });
      const o = await pc.readContract({ address: auction, abi: aucExtraAbi, functionName: 'order', args: [oid] });
      if (o[0].toLowerCase() === signer.address.toLowerCase() && !o[5] && !o[6]) {
        await send(`claimUnfilled(${sym}, order=${oid})`, {
          address: auction, abi: aucExtraAbi, functionName: 'claimUnfilled', args: [cycleId, oid],
        });
      }
    }
  }
}
