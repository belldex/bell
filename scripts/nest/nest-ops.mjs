#!/usr/bin/env node
/**
 * Operational CLI for BELL v6 Nest accounts and close-batch routing.
 * Dry-run by default; pass --broadcast to send transactions.
 *
 * Commands:
 *   status           --nest <addr> [--rpc <url>]
 *   create           --factory <addr> --key <ENV_VAR> --recovery <addr> --commitment <bytes32> [--leaves 64] [--broadcast]
 *   queue-plan       --nest <addr> --key <ENV_VAR> --usdg <6dec> --cadence <weekly|daily> --assets NVDA:6000,ANT:4000 [--drift 500] [--broadcast]
 *   activate-plan    --nest <addr> --key <ENV_VAR> [--broadcast]
 *   deposit          --nest <addr> --key <ENV_VAR> --usdg <6dec> [--broadcast]
 *   submit-batch     --router <addr> --asset <NVDA|ANT|0x..> --accounts 0x..,0x.. --key <ENV_VAR> [--broadcast]
 *   distribute-batch --router <addr> --asset <NVDA|ANT|0x..> --cycle <n> --key <ENV_VAR> [--broadcast]
 */
import { createPublicClient, createWalletClient, http } from 'viem';
import {
  ADDR,
  AUCTION_ABI,
  CLOSE_REGISTRY_ABI,
  ERC20_ABI,
  NEST_ACCOUNT_ABI,
  NEST_FACTORY_ABI,
  NEST_ROUTER_ABI,
  account,
  loadEnv,
} from './common.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, def = null) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : def;
};
const broadcast = args.includes('--broadcast');
const env = loadEnv();
const rpc = flag('rpc') || env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RPC URL required via --rpc or .env');

const pc = createPublicClient({ transport: http(rpc) });

const resolveAsset = (v) => {
  if (!v) throw new Error('--asset required');
  if (v.toUpperCase() === 'NVDA') return ADDR.nvda;
  if (v.toUpperCase() === 'ANT') return ADDR.ant;
  if (v.toUpperCase() === 'USDG') return ADDR.usdg;
  return v;
};

if (cmd === 'status') {
  const nest = flag('nest');
  if (!nest) throw new Error('--nest required');
  const [owner, hasActive, readyAt, active, key, leaves, valueUsdg, usdgBal] = await Promise.all([
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'OWNER' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'hasActivePlan' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'pendingPlanReadyAt' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'activePlan' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'keyState' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'leavesLeft' }),
    pc.readContract({ address: nest, abi: NEST_ACCOUNT_ABI, functionName: 'accountValueUsdg' }),
    pc.readContract({ address: ADDR.usdg, abi: ERC20_ABI, functionName: 'balanceOf', args: [nest] }),
  ]);
  console.log(
    JSON.stringify(
      {
        nest,
        owner,
        hasActivePlan: hasActive,
        pendingPlanReadyAt: Number(readyAt),
        activePlan: hasActive
          ? {
              contributionUsdg: active.contributionUsdg.toString(),
              cadence: Number(active.cadence) === 1 ? 'WEEKLY' : 'DAILY',
              assets: active.assets,
              weightsBps: active.weightsBps.map(Number),
              driftBps: Number(active.driftBps),
            }
          : null,
        usdgBalance: usdgBal.toString(),
        accountValueUsdg: valueUsdg.toString(),
        twoKey: {
          commitment: key.commitment,
          recovery: key.recovery,
          leavesLeft: Number(leaves),
          version: Number(key.version),
          nonce: Number(key.nonce),
        },
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

const keyEnv = flag('key', 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const signer = account(env, keyEnv);
const wc = createWalletClient({ account: signer, transport: http(rpc) });

async function sendOrDryRun(label, txReq) {
  const sim = await pc.simulateContract({ ...txReq, account: signer });
  console.log(`[sim ok] ${label} -> result=${JSON.stringify(sim.result, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  if (!broadcast) {
    console.log('dry run: nothing broadcast (pass --broadcast to execute)');
    return null;
  }
  const hash = await wc.writeContract(sim.request);
  const receipt = await pc.waitForTransactionReceipt({ hash });
  console.log(`[tx ${receipt.status}] ${label} hash=${hash} block=${receipt.blockNumber}`);
  return receipt;
}

if (cmd === 'create') {
  const factory = flag('factory');
  const recovery = flag('recovery');
  const commitment = flag('commitment');
  const leaves = Number(flag('leaves', '64'));
  await sendOrDryRun('NestFactory.create', {
    address: factory,
    abi: NEST_FACTORY_ABI,
    functionName: 'create',
    args: [commitment, recovery, leaves],
  });
} else if (cmd === 'queue-plan') {
  const nest = flag('nest');
  const contributionUsdg = BigInt(flag('usdg'));
  const cadence = flag('cadence', 'weekly').toLowerCase() === 'daily' ? 2 : 1;
  const driftBps = Number(flag('drift', '500'));
  const pairs = flag('assets').split(',').map((s) => s.split(':'));
  const assets = pairs.map(([a]) => resolveAsset(a));
  const weightsBps = pairs.map(([, w]) => Number(w));
  await sendOrDryRun('NestAccount.queuePlan', {
    address: nest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'queuePlan',
    args: [{ contributionUsdg, cadence, assets, weightsBps, driftBps }],
  });
} else if (cmd === 'activate-plan') {
  await sendOrDryRun('NestAccount.activatePlan', {
    address: flag('nest'),
    abi: NEST_ACCOUNT_ABI,
    functionName: 'activatePlan',
    args: [],
  });
} else if (cmd === 'deposit') {
  const nest = flag('nest');
  const amount = BigInt(flag('usdg'));
  if (broadcast) {
    const appHash = await wc.writeContract({
      address: ADDR.usdg,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [nest, amount],
    });
    await pc.waitForTransactionReceipt({ hash: appHash });
  }
  await sendOrDryRun('NestAccount.depositUsdg', {
    address: nest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'depositUsdg',
    args: [amount],
  });
} else if (cmd === 'submit-batch') {
  const router = flag('router');
  const asset = resolveAsset(flag('asset'));
  const accounts = flag('accounts').split(',').map((a) => a.trim());
  const auction = await pc.readContract({
    address: ADDR.closeRegistry,
    abi: CLOSE_REGISTRY_ABI,
    functionName: 'auctionOf',
    args: [asset],
  });
  const [ref18, , fresh] = await pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'referenceNow' });
  if (!fresh || ref18 === 0n) throw new Error('Auction reference price is not fresh');
  const [baseDec, quoteDec] = await Promise.all([
    pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'BASE_DECIMALS' }),
    pc.readContract({ address: auction, abi: AUCTION_ABI, functionName: 'QUOTE_DECIMALS' }),
  ]);
  const q96 = 1n << 96n;
  const refQ96 = (ref18 * (10n ** BigInt(quoteDec)) * q96) / (10n ** BigInt(baseDec) * 10n ** 18n);
  // 140 bps inside the 150 bps band to guarantee band compliance
  const buyLimitX96 = (refQ96 * 10140n) / 10000n;
  const sellLimitX96 = (refQ96 * 9860n) / 10000n;
  await sendOrDryRun('NestCloseRouter.submitBatch', {
    address: router,
    abi: NEST_ROUTER_ABI,
    functionName: 'submitBatch',
    args: [asset, accounts, buyLimitX96, sellLimitX96],
  });
} else if (cmd === 'distribute-batch') {
  const router = flag('router');
  const asset = resolveAsset(flag('asset'));
  const cycleId = BigInt(flag('cycle'));
  await sendOrDryRun('NestCloseRouter.distributeBatch', {
    address: router,
    abi: NEST_ROUTER_ABI,
    functionName: 'distributeBatch',
    args: [asset, cycleId],
  });
} else {
  console.error('Unknown command. Supported: status, create, queue-plan, activate-plan, deposit, submit-batch, distribute-batch');
  process.exit(1);
}
