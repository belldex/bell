#!/usr/bin/env node
/**
 * End-to-end local Anvil rehearsal for BELL v6 Nest.
 * Spins up an ephemeral local Anvil EVM, deploys real CloseRegistry + BellClosingAuction (NVDA & ANT)
 * + NestFactory + NestCloseRouter, executes a complete 4-week multi-Nest lifecycle (including a
 * FALLBACK_TWAP refund day, a drift-triggered rebalance, a reverted ECDSA-only withdrawal, and a
 * two-key withdrawal), then runs the real verify-nest.mjs replay script against the Anvil RPC to
 * prove 9/9 claims (N1-N9) and 0-wei exact daily statement reconstruction.
 *
 * Usage:
 *   node scripts/nest/simulate-local.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPublicClient, createWalletClient, encodeAbiParameters, http, keccak256, parseAbi, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  CLOSE_REGISTRY_ABI,
  ERC20_ABI,
  NEST_ACCOUNT_ABI,
  NEST_FACTORY_ABI,
  NEST_ROUTER_ABI,
  artifact,
  root,
} from './common.mjs';

const ANVIL_BIN = process.platform === 'win32'
  ? 'C:\\Users\\sifaq\\.foundry\\bin\\anvil.exe'
  : 'anvil';

const PORT = 18549;
const RPC = `http://127.0.0.1:${PORT}`;
const Q96 = 1n << 96n;
const pxQ96 = (p18) => (p18 * Q96) / 10n ** 30n;

// Standard Anvil deterministic test accounts (local ephemeral only)
const deployer = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const alice = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const bob = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');
const specialist = privateKeyToAccount('0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6');
const feeRecipient = '0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC';
const aliceRecovery = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const bobRecovery = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';
const aliceRecipient = '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc';

const DAY1_OPEN = 1796653800n; // Mon Dec 7 2026 09:30 ET
const DAY1_CLOSE = 1796677200n; // Mon Dec 7 2026 16:00 ET

const anvil = spawn(ANVIL_BIN, ['--port', String(PORT), '--silent', '--timestamp', String(DAY1_OPEN - 3n * 86400n)], {
  stdio: 'ignore',
});

const pc = createPublicClient({ transport: http(RPC) });
const wcOf = (acc) => createWalletClient({ account: acc, transport: http(RPC) });

const rpcCall = async (method, params = []) => {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const j = await res.json();
  if (j.error) throw new Error(`${method} failed: ${j.error.message}`);
  return j.result;
};

const warpTo = async (ts) => {
  await rpcCall('evm_setNextBlockTimestamp', [Number(ts)]);
  await rpcCall('evm_mine', []);
};

const waitAnvil = async () => {
  for (let i = 0; i < 40; i++) {
    try {
      await pc.getChainId();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error('Anvil failed to start');
};

const loadTestArt = (solFile, contractName) =>
  JSON.parse(readFileSync(path.join(root, 'contracts/out-nest', solFile, `${contractName}.json`), 'utf8'));

const deployContract = async (wc, art, args = []) => {
  const hash = await wc.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args });
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`Deploy failed ${hash}`);
  return { address: r.contractAddress, hash, block: Number(r.blockNumber) };
};

const sendTx = async (wc, req) => {
  const hash = await wc.writeContract(req);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`Tx reverted ${hash}`);
  return r;
};

const tmpDir = path.join(os.tmpdir(), `bell-nest-sim-${Date.now()}`);
mkdirSync(tmpDir, { recursive: true });

try {
  await waitAnvil();
  const wDep = wcOf(deployer);
  const wAlice = wcOf(alice);
  const wBob = wcOf(bob);
  const wSpec = wcOf(specialist);

  // Deploy tokens & local fixtures (reusing compiled NestLifecycle.t.sol fixtures + real CloseRegistry & BellClosingAuction)
  const tokArt = loadTestArt('TestToken.sol', 'TestToken');
  const usdg = (await deployContract(wDep, tokArt, ['USDG (BELL test)', 'USDG', 6, deployer.address, 0n])).address;
  const nvda = (await deployContract(wDep, tokArt, ['NVDA (BELL test)', 'NVDA', 18, deployer.address, 0n])).address;
  const ant = (await deployContract(wDep, tokArt, ['ANT (BELL test)', 'ANT', 18, deployer.address, 0n])).address;

  const verifier = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockNestHashSig'))).address;
  const assetReg = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockAssetRegistry'))).address;
  const calReg = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockCalendarRegistry'))).address;
  const haltReg = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockHaltRegistry'))).address;
  const poolMgr = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockPoolManager'))).address;
  const nvdaRef = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockAttestedRef'))).address;
  const antRef = (await deployContract(wDep, loadTestArt('NestLifecycle.t.sol', 'MockAttestedRef'))).address;

  const NVDA_ID = keccak256(toHex('NVDA'));
  const ANT_ID = keccak256(toHex('ANT'));
  const NVDA_POOL = keccak256(toHex('NVDA_POOL'));
  const ANT_POOL = keccak256(toHex('ANT_POOL'));

  await sendTx(wDep, { address: assetReg, abi: parseAbi(['function admit(address,bytes32)']), functionName: 'admit', args: [nvda, NVDA_ID] });
  await sendTx(wDep, { address: assetReg, abi: parseAbi(['function admit(address,bytes32)']), functionName: 'admit', args: [ant, ANT_ID] });

  const closeReg = (await deployContract(wDep, loadTestArt('CloseRegistry.sol', 'CloseRegistry'), [deployer.address])).address;
  const aucArt = loadTestArt('BellClosingAuction.sol', 'BellClosingAuction');

  const nvdaAuc = (await deployContract(wDep, aucArt, [{
    calendarRegistry: calReg, haltRegistry: haltReg, closeRegistry: closeReg, assetId: NVDA_ID,
    quoteToken: usdg, baseToken: nvda, poolManager: poolMgr, poolId: NVDA_POOL, quoteIsCurrency0: true,
    referenceKind: 2, referenceSource: nvdaRef, referenceFeedDecimals: 0, maxReferenceAge: 3600,
    auctionLead: 600, settleTimeout: 900, maxOrders: 25, minOrderSizeQuote: 10_000n, minOrderSizeBase: 10n ** 12n,
  }])).address;

  const antAuc = (await deployContract(wDep, aucArt, [{
    calendarRegistry: calReg, haltRegistry: haltReg, closeRegistry: closeReg, assetId: ANT_ID,
    quoteToken: usdg, baseToken: ant, poolManager: poolMgr, poolId: ANT_POOL, quoteIsCurrency0: true,
    referenceKind: 2, referenceSource: antRef, referenceFeedDecimals: 0, maxReferenceAge: 3600,
    auctionLead: 600, settleTimeout: 900, maxOrders: 25, minOrderSizeQuote: 10_000n, minOrderSizeBase: 10n ** 12n,
  }])).address;

  const crBindAbi = parseAbi(['function bind(address,address)', 'function lock()']);
  await sendTx(wDep, { address: closeReg, abi: crBindAbi, functionName: 'bind', args: [nvda, nvdaAuc] });
  await sendTx(wDep, { address: closeReg, abi: crBindAbi, functionName: 'bind', args: [ant, antAuc] });
  await sendTx(wDep, { address: closeReg, abi: crBindAbi, functionName: 'lock', args: [] });

  const pmAbi = parseAbi(['function setSlot0SqrtPrice(bytes32,uint160)']);
  // Realistic pool sqrtPriceX96 for quoteDec=6 / baseDec=18: sqrt(price * 1e-12) * 2^96
  // NVDA ~$130 -> 903482246095156594173698; ANT ~$87 -> 739092708462403437920256
  await sendTx(wDep, { address: poolMgr, abi: pmAbi, functionName: 'setSlot0SqrtPrice', args: [NVDA_POOL, 903482246095156594173698n] });
  await sendTx(wDep, { address: poolMgr, abi: pmAbi, functionName: 'setSlot0SqrtPrice', args: [ANT_POOL, 739092708462403437920256n] });

  // Deploy immutable NestFactory + NestCloseRouter
  const factoryDep = await deployContract(wDep, artifact('NestFactory'), [
    usdg, closeReg, assetReg, verifier, feeRecipient, 5_000_000_000n,
  ]);
  const routerAddr = await pc.readContract({ address: factoryDep.address, abi: NEST_FACTORY_ABI, functionName: 'ROUTER' });

  // Mint tokens for specialist, Alice, Bob
  const mintAbi = parseAbi(['function mint(address,uint256)']);
  await sendTx(wDep, { address: usdg, abi: mintAbi, functionName: 'mint', args: [specialist.address, 1_000_000_000_000n] });
  await sendTx(wDep, { address: nvda, abi: mintAbi, functionName: 'mint', args: [specialist.address, 10_000n * 10n ** 18n] });
  await sendTx(wDep, { address: ant, abi: mintAbi, functionName: 'mint', args: [specialist.address, 10_000n * 10n ** 18n] });
  await sendTx(wDep, { address: usdg, abi: mintAbi, functionName: 'mint', args: [alice.address, 1_000_000_000n] });
  await sendTx(wDep, { address: usdg, abi: mintAbi, functionName: 'mint', args: [bob.address, 1_000_000_000n] });

  for (const [tok, auc] of [[usdg, nvdaAuc], [nvda, nvdaAuc], [usdg, antAuc], [ant, antAuc]]) {
    await sendTx(wSpec, { address: tok, abi: ERC20_ABI, functionName: 'approve', args: [auc, (1n << 255n)] });
  }

  // Create two personal Nests
  const aliceCommit = keccak256(toHex('alice-shrincs-rehearsal'));
  const bobCommit = keccak256(toHex('bob-shrincs-rehearsal'));
  await sendTx(wAlice, { address: factoryDep.address, abi: NEST_FACTORY_ABI, functionName: 'create', args: [aliceCommit, aliceRecovery, 64] });
  await sendTx(wBob, { address: factoryDep.address, abi: NEST_FACTORY_ABI, functionName: 'create', args: [bobCommit, bobRecovery, 64] });

  const aliceNest = await pc.readContract({ address: factoryDep.address, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [alice.address] });
  const bobNest = await pc.readContract({ address: factoryDep.address, abi: NEST_FACTORY_ABI, functionName: 'nestOf', args: [bob.address] });

  // Queue plans (Alice: 100 USDG weekly 60/40; Bob: 200 USDG weekly 50/50)
  await sendTx(wAlice, {
    address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'queuePlan',
    args: [{ contributionUsdg: 100_000_000n, cadence: 1, assets: [nvda, ant], weightsBps: [6000, 4000], driftBps: 500 }],
  });
  await sendTx(wBob, {
    address: bobNest, abi: NEST_ACCOUNT_ABI, functionName: 'queuePlan',
    args: [{ contributionUsdg: 200_000_000n, cadence: 1, assets: [nvda, ant], weightsBps: [5000, 5000], driftBps: 500 }],
  });

  // Deposit USDG & activate after 24h timelock
  await sendTx(wAlice, { address: usdg, abi: ERC20_ABI, functionName: 'approve', args: [aliceNest, 1_000_000_000n] });
  await sendTx(wAlice, { address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'depositUsdg', args: [1_000_000_000n] });
  await sendTx(wBob, { address: usdg, abi: ERC20_ABI, functionName: 'approve', args: [bobNest, 1_000_000_000n] });
  await sendTx(wBob, { address: bobNest, abi: NEST_ACCOUNT_ABI, functionName: 'depositUsdg', args: [1_000_000_000n] });

  await warpTo(DAY1_OPEN - 1n * 86400n);
  await sendTx(wAlice, { address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'activatePlan', args: [] });
  await sendTx(wBob, { address: bobNest, abi: NEST_ACCOUNT_ABI, functionName: 'activatePlan', args: [] });

  const calAbi = parseAbi(['function setRegularSession(bytes32,uint64,uint64)']);
  const refAbi = parseAbi(['function setPrice(uint128,uint64)']);
  const aucOpsAbi = parseAbi([
    'function armNext() returns (bool)',
    'function sample()',
    'function submitOrder(bool,uint128,uint160) returns (uint32)',
    'function settle()',
    'function cycleId() view returns (uint64)',
  ]);

  const runCloseDay = async (dOpen, dClose, nvdaP, antP, opts = {}) => {
    const armT = dOpen + 3600n;
    await warpTo(armT);
    await sendTx(wDep, { address: calReg, abi: calAbi, functionName: 'setRegularSession', args: [NVDA_ID, dOpen, dClose] });
    await sendTx(wDep, { address: calReg, abi: calAbi, functionName: 'setRegularSession', args: [ANT_ID, dOpen, dClose] });
    await sendTx(wDep, { address: nvdaRef, abi: refAbi, functionName: 'setPrice', args: [nvdaP, armT] });
    await sendTx(wDep, { address: antRef, abi: refAbi, functionName: 'setPrice', args: [antP, armT] });
    await sendTx(wDep, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'armNext', args: [] });
    await sendTx(wDep, { address: antAuc, abi: aucOpsAbi, functionName: 'armNext', args: [] });

    const winT = dClose - 500n;
    await warpTo(winT);
    await sendTx(wDep, { address: nvdaRef, abi: refAbi, functionName: 'setPrice', args: [nvdaP, winT] });
    await sendTx(wDep, { address: antRef, abi: refAbi, functionName: 'setPrice', args: [antP, winT] });

    if (opts.fallbackDay) {
      // No counterparty sell on NVDA -> 3 samples -> FALLBACK_TWAP
      await sendTx(wDep, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'sample', args: [] });
      await warpTo(dClose - 430n);
      await sendTx(wDep, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'sample', args: [] });
      await warpTo(dClose - 360n);
      await sendTx(wDep, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'sample', args: [] });
    } else {
      if (opts.specBuysNvda) {
        await sendTx(wSpec, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'submitOrder', args: [true, 10_000_000_000n, pxQ96(nvdaP)] });
      }
      if (!opts.skipSpecSellNvda) {
        await sendTx(wSpec, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'submitOrder', args: [false, 50n * 10n ** 18n, pxQ96(nvdaP)] });
      }
      await sendTx(wSpec, { address: antAuc, abi: aucOpsAbi, functionName: 'submitOrder', args: [false, 50n * 10n ** 18n, pxQ96(antP)] });
    }

    const cN = await pc.readContract({ address: nvdaAuc, abi: aucOpsAbi, functionName: 'cycleId' });
    const cA = await pc.readContract({ address: antAuc, abi: aucOpsAbi, functionName: 'cycleId' });

    if (!opts.specialistOnly) {
      await sendTx(wDep, {
        address: routerAddr, abi: NEST_ROUTER_ABI, functionName: 'submitBatch',
        args: [nvda, [aliceNest, bobNest], pxQ96((nvdaP * 101n) / 100n), pxQ96((nvdaP * 99n) / 100n)],
      });
      if (!opts.fallbackDay) {
        await sendTx(wDep, {
          address: routerAddr, abi: NEST_ROUTER_ABI, functionName: 'submitBatch',
          args: [ant, [aliceNest, bobNest], pxQ96((antP * 101n) / 100n), pxQ96((antP * 99n) / 100n)],
        });
      }
    }

    await warpTo(dClose + 5n);
    await sendTx(wDep, { address: nvdaAuc, abi: aucOpsAbi, functionName: 'settle', args: [] });
    if (!opts.fallbackDay) {
      await sendTx(wDep, { address: antAuc, abi: aucOpsAbi, functionName: 'settle', args: [] });
    }

    if (!opts.specialistOnly) {
      await sendTx(wDep, { address: routerAddr, abi: NEST_ROUTER_ABI, functionName: 'distributeBatch', args: [nvda, cN] });
      if (!opts.fallbackDay) {
        await sendTx(wDep, { address: routerAddr, abi: NEST_ROUTER_ABI, functionName: 'distributeBatch', args: [ant, cA] });
      }
    }
  };

  // Week 1 Mon: FALLBACK_TWAP on NVDA (N4: refunded, retries Tue!)
  await runCloseDay(DAY1_OPEN, DAY1_CLOSE, 130n * 10n ** 18n, 87n * 10n ** 18n, { fallbackDay: true });
  // Week 1 Tue: Real auction close on NVDA + ANT (retries NVDA cleanly!)
  await runCloseDay(DAY1_OPEN + 86400n, DAY1_CLOSE + 86400n, 130n * 10n ** 18n, 87n * 10n ** 18n);
  // Week 2 Mon: Real auction close
  await runCloseDay(DAY1_OPEN + 7n * 86400n, DAY1_CLOSE + 7n * 86400n, 132n * 10n ** 18n, 88n * 10n ** 18n);
  // Week 3 Mon: Real auction close
  await runCloseDay(DAY1_OPEN + 14n * 86400n, DAY1_CLOSE + 14n * 86400n, 135n * 10n ** 18n, 89n * 10n ** 18n);
  // Mid-week specialist print at $230 NVDA -> induces >500 bps drift before Week 4
  await runCloseDay(DAY1_OPEN + 17n * 86400n, DAY1_CLOSE + 17n * 86400n, 230n * 10n ** 18n, 89n * 10n ** 18n, { specialistOnly: true, specBuysNvda: true });
  // Week 4 Mon: Drift rebalance! Sells overweight NVDA, buys extra ANT at $230 / $89
  await runCloseDay(DAY1_OPEN + 21n * 86400n, DAY1_CLOSE + 21n * 86400n, 230n * 10n ** 18n, 89n * 10n ** 18n, { specBuysNvda: true, skipSpecSellNvda: true });

  // N7: Send an on-chain reverted ECDSA-only withdraw tx
  const nowBlock = await pc.getBlock();
  const deadline = nowBlock.timestamp + 3600n;
  const badWithdrawHash = await wAlice.writeContract({
    address: aliceNest,
    abi: NEST_ACCOUNT_ABI,
    functionName: 'withdraw',
    args: [usdg, 50_000_000n, aliceRecipient, deadline, '0xdeadbeef'],
    gas: 300_000n,
  });
  const badReceipt = await pc.waitForTransactionReceipt({ hash: badWithdrawHash });
  if (badReceipt.status !== 'reverted') throw new Error('Expected ECDSA-only withdraw to revert');

  // N8: Valid two-key (ECDSA + SHRINCS) withdraw of 50 USDG to signed recipient
  const withdrawAction = await pc.readContract({ address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'WITHDRAW' });
  const paramsHash = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [usdg, 50_000_000n]));
  const digest = await pc.readContract({
    address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'actionDigest',
    args: [withdrawAction, paramsHash, aliceRecipient, deadline],
  });
  const pqSig = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint32' }], [aliceCommit, digest, 1]);
  await sendTx(wAlice, {
    address: aliceNest, abi: NEST_ACCOUNT_ABI, functionName: 'withdraw',
    args: [usdg, 50_000_000n, aliceRecipient, deadline, pqSig],
  });

  // Write ephemeral deploy + inputs and run the REAL verify-nest.mjs against Anvil
  const simDeploy = path.join(tmpDir, 'deploy.json');
  const simInputs = path.join(tmpDir, 'inputs.json');
  const simProof = path.join(root, 'evidence/nest/rehearsal-proof.json');
  const simStmts = path.join(tmpDir, 'statements');

  writeFileSync(simDeploy, JSON.stringify({
    chainId: 31337,
    block: factoryDep.block,
    factory: factoryDep.address,
    router: routerAddr,
    constructor: { usdg, closeRegistry: closeReg, assetRegistry: assetReg, verifier, feeRecipient, accountCapUsdg: '5000000000' },
  }, null, 2));
  writeFileSync(simInputs, JSON.stringify({ ecdsaOnlyWithdrawTx: badWithdrawHash }, null, 2));

  execFileSync(
    process.execPath,
    [
      path.join(root, 'scripts/nest/verify-nest.mjs'),
      '--rpc', RPC,
      '--deploy', simDeploy,
      '--inputs', simInputs,
      '--out', simProof,
      '--statements-dir', simStmts,
    ],
    { stdio: 'inherit' },
  );

  const verified = JSON.parse(readFileSync(simProof, 'utf8'));
  const failed = Object.entries(verified.replay).filter(([, v]) => v.verdict !== 'PASS');
  if (failed.length) {
    throw new Error(`Rehearsal failed claims: ${JSON.stringify(failed)}`);
  }

  // Save Alice's verified 4-week daily statement as reference sample for /nest UI
  const aliceStmt = readFileSync(path.join(simStmts, `${aliceNest.toLowerCase()}.json`), 'utf8');
  writeFileSync(path.join(root, 'evidence/nest/rehearsal-statement.json'), aliceStmt);
  console.log(`ALL 9/9 CLAIMS (N1-N9) PASSED in local Anvil 4-week rehearsal! Sample statement saved to evidence/nest/rehearsal-statement.json`);
} finally {
  anvil.kill();
  rmSync(tmpDir, { recursive: true, force: true });
}
