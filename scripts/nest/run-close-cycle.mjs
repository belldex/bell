#!/usr/bin/env node
/**
 * Autonomous daily closing-window runner for BELL v6 Nest.
 *   1. Permissionlessly activates any queued plans whose 24-hour timelock has elapsed.
 *   2. Inside BellClosingAuction's OPEN window (15:50-16:00 ET), aggregates all due Nest accounts
 *      per asset (NVDA, ANT) and calls NestCloseRouter.submitBatch().
 *   3. After settlement, calls NestCloseRouter.distributeBatch() to split fills/refunds pro rata.
 *
 * Usage:
 *   node scripts/nest/run-close-cycle.mjs [--broadcast] [--no-wait]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import {
  ADDR,
  AUCTION_ABI,
  CLOSE_REGISTRY_ABI,
  NEST_ACCOUNT_ABI,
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
  const hash = await wc.writeContract(sim.request);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`${label} failed ${hash}`);
  console.log(`[ok] ${label} tx=${hash} block=${r.blockNumber}`);
  return r;
};

// 1. Discover all Nest accounts & activate any ready queued plans
const count = Number(await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestCount' }));
const nests = [];
for (let i = 0; i < count; i++) {
  nests.push(await pc.readContract({ address: factory, abi: NEST_FACTORY_ABI, functionName: 'nestAt', args: [BigInt(i)] }));
}
console.log(`found ${nests.length} Nest account(s) on factory ${factory}`);

const nowTs = (await pc.getBlock()).timestamp;
for (const acct of nests) {
  const readyAt = await pc.readContract({ address: acct, abi: NEST_ACCOUNT_ABI, functionName: 'pendingPlanReadyAt' });
  if (readyAt > 0n && nowTs >= readyAt) {
    await send(`activatePlan(${acct})`, { address: acct, abi: NEST_ACCOUNT_ABI, functionName: 'activatePlan', args: [] });
  }
}

if (nests.length === 0) process.exit(0);

// 2. Submit batches for any asset whose closing auction is currently OPEN (stage == 2)
const batchReadAbi = parseAbi([
  'function batches(address,uint64) view returns (uint32 tradingDay, bool hasBuy, bool hasSell, uint32 buyOrderId, uint32 sellOrderId, uint256 totalBuyGross, uint256 totalBuyOrder, uint256 totalBuyMaxFee, uint256 totalSellBase, bool submitted, bool distributed)',
]);
const summaryAbi = parseAbi([
  'function cycleSummary(uint64) view returns (uint64 cycleCloseTime, uint64 deadline, uint8 cycleStage, uint160 priceX96, uint128 matchedBase, bool finalized)',
]);

const submitted = [];
for (const [sym, asset] of [['NVDA', ADDR.nvda], ['ANT', ADDR.ant]]) {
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

// 3. Wait for settlement (up to 16 minutes) and distribute batches pro-rata
if (submitted.length && !noWait) {
  const deadlineMs = Date.now() + 16 * 60 * 1000;
  const pending = new Set(submitted.map((_, i) => i));
  while (pending.size > 0 && Date.now() < deadlineMs) {
    for (const idx of [...pending]) {
      const { sym, asset, auction, cycleId } = submitted[idx];
      const summary = await pc.readContract({ address: auction, abi: summaryAbi, functionName: 'cycleSummary', args: [cycleId] });
      if (summary[5]) {
        await send(`distributeBatch(${sym}, cycle=${cycleId})`, {
          address: router, abi: NEST_ROUTER_ABI, functionName: 'distributeBatch', args: [asset, cycleId],
        });
        pending.delete(idx);
      }
    }
    if (pending.size > 0) await new Promise((r) => setTimeout(r, 15_000));
  }
}
