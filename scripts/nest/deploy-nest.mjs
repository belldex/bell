#!/usr/bin/env node
/**
 * Deploys BELL v6 NestFactory (which atomically deploys immutable NestCloseRouter in its constructor)
 * on Robinhood Chain mainnet. Dry run by default: verifies all live dependencies, IPFS metadata suffix
 * (for Sourcify exact match N1), and gas cost without broadcasting unless --broadcast is explicitly passed.
 *
 *   node scripts/nest/deploy-nest.mjs [--broadcast]
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createPublicClient, createWalletClient, encodeDeployData, http, parseAbi } from 'viem';
import { ADDR, CAP_USDG, NEST_FACTORY_ABI, account, artifact, loadEnv, root } from './common.mjs';

const broadcast = process.argv.includes('--broadcast');
const forceRedeploy = process.argv.includes('--force');
const env = loadEnv();
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RH_MAINNET_RPC_SECONDARY or RH_MAINNET_RPC_PRIMARY is required');

const pc = createPublicClient({ transport: http(rpc) });
const chainId = await pc.getChainId();
if (chainId !== ADDR.chainId) throw new Error(`Expected chain ${ADDR.chainId}, got ${chainId}`);

const deployOut = path.join(root, 'evidence/nest/deploy.json');
if (broadcast && !forceRedeploy && existsSync(deployOut)) {
  throw new Error('evidence/nest/deploy.json already exists: pass --force to redeploy');
}

// Verify every live dependency contract has code and expected bindings
const deps = [
  ['USDG', ADDR.usdg],
  ['CloseRegistry', ADDR.closeRegistry],
  ['AssetRegistry', ADDR.assetRegistry],
  ['HashSigVerifier', ADDR.verifier],
  ['NVDA', ADDR.nvda],
  ['ANT', ADDR.ant],
];
for (const [label, addr] of deps) {
  const code = await pc.getCode({ address: addr });
  if (!code || code === '0x') throw new Error(`Dependency ${label} at ${addr} has no bytecode`);
}

const shrincs = await pc.readContract({
  address: ADDR.verifier,
  abi: parseAbi(['function shrincsVerifier() view returns (address)']),
  functionName: 'shrincsVerifier',
});
if (shrincs.toLowerCase() !== ADDR.shrincs.toLowerCase()) {
  throw new Error(`HashSigVerifier points to ${shrincs}, expected ${ADDR.shrincs}`);
}

const assetAbi = parseAbi(['function descriptorIdForToken(address) view returns (bytes32)']);
const closeAbi = parseAbi(['function auctionOf(address) view returns (address)']);
for (const [sym, tok] of [['NVDA', ADDR.nvda], ['ANT', ADDR.ant]]) {
  const descId = await pc.readContract({ address: ADDR.assetRegistry, abi: assetAbi, functionName: 'descriptorIdForToken', args: [tok] });
  const auc = await pc.readContract({ address: ADDR.closeRegistry, abi: closeAbi, functionName: 'auctionOf', args: [tok] });
  if (descId === '0x0000000000000000000000000000000000000000000000000000000000000000') {
    throw new Error(`${sym} not admitted in AssetRegistry ${ADDR.assetRegistry}`);
  }
  if (auc === '0x0000000000000000000000000000000000000000') {
    throw new Error(`${sym} has no closing auction bound in CloseRegistry ${ADDR.closeRegistry}`);
  }
  console.log(`verified ${sym}: AssetRegistry ok, CloseRegistry auction ${auc}`);
}

// Confirm IPFS metadata CBOR hash is present in compiled Nest artifacts (for N1 Sourcify exact match)
for (const name of ['NestFactory', 'NestAccount', 'NestCloseRouter']) {
  const art = artifact(name);
  const deployedBytecode = art.deployedBytecode?.object || '';
  if (!deployedBytecode.includes('64697066735822')) {
    throw new Error(`${name} bytecode is missing IPFS CBOR metadata marker — check [profile.nest]`);
  }
}
console.log('verified IPFS CBOR metadata hash present on NestFactory, NestAccount, NestCloseRouter (Sourcify exact match ready)');

const factoryArt = artifact('NestFactory');
const args = [
  ADDR.usdg,
  ADDR.closeRegistry,
  ADDR.assetRegistry,
  ADDR.verifier,
  ADDR.feeRecipient,
  CAP_USDG,
];

const deployer = env.RH_MAINNET_DEPLOYER_PRIVATE_KEY
  ? account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY')
  : null;
const estimatorAddr = deployer?.address || '0x6C3659988bd5f9E94F927B3FD7d0Ee3746f8d399';

const data = encodeDeployData({ abi: factoryArt.abi, bytecode: factoryArt.bytecode.object, args });
const gas = await pc.estimateGas({ account: estimatorAddr, data });
const gasPrice = await pc.getGasPrice();
const balance = await pc.getBalance({ address: estimatorAddr });
const estEth = Number(gas * gasPrice) / 1e18;

console.log(`CloseRegistry ${ADDR.closeRegistry} | AssetRegistry ${ADDR.assetRegistry} | Verifier ${ADDR.verifier}`);
console.log(`FeeRecipient ${ADDR.feeRecipient} (5 bps on AUCTION fills) | Account Cap ${Number(CAP_USDG) / 1e6} USDG`);
console.log(`Deploy gas ~${gas.toString()} (~${estEth.toFixed(6)} ETH), deployer ${estimatorAddr} holds ${(Number(balance) / 1e18).toFixed(6)} ETH`);

if (!broadcast) {
  console.log('dry run complete: nothing broadcast (pass --broadcast to deploy)');
  process.exit(0);
}

if (!deployer) throw new Error('RH_MAINNET_DEPLOYER_PRIVATE_KEY is required for --broadcast');
if (balance < (gas * gasPrice * 12n) / 10n) throw new Error('Insufficient ETH with 1.2x safety margin: nothing sent');

const wc = createWalletClient({ account: deployer, transport: http(rpc) });
const hash = await wc.deployContract({
  abi: factoryArt.abi,
  bytecode: factoryArt.bytecode.object,
  args,
  gas: (gas * 112n) / 100n,
  maxFeePerGas: (gasPrice * 115n) / 100n,
  maxPriorityFeePerGas: 0n,
});
const receipt = await pc.waitForTransactionReceipt({ hash });
if (receipt.status !== 'success' || !receipt.contractAddress) {
  throw new Error(`Deployment failed: ${hash}`);
}

const routerAddress = await pc.readContract({
  address: receipt.contractAddress,
  abi: NEST_FACTORY_ABI,
  functionName: 'ROUTER',
});

mkdirSync(path.dirname(deployOut), { recursive: true });
writeFileSync(
  deployOut,
  `${JSON.stringify(
    {
      chainId: ADDR.chainId,
      deployedAt: new Date().toISOString(),
      deployer: deployer.address,
      deployTx: hash,
      block: Number(receipt.blockNumber),
      factory: receipt.contractAddress,
      router: routerAddress,
      constructor: {
        usdg: ADDR.usdg,
        closeRegistry: ADDR.closeRegistry,
        assetRegistry: ADDR.assetRegistry,
        verifier: ADDR.verifier,
        shrincsVerifier: shrincs,
        feeRecipient: ADDR.feeRecipient,
        accountCapUsdg: String(CAP_USDG),
      },
      compiler: {
        profile: 'nest',
        solc: '0.8.26',
        optimizerRuns: 200,
        viaIr: true,
        bytecodeHash: 'ipfs',
      },
      note: 'Immutable contracts, no owner, no proxy. Not independently audited.',
    },
    null,
    2,
  )}\n`,
);
console.log(`deployed NestFactory=${receipt.contractAddress} NestCloseRouter=${routerAddress} tx=${hash} block=${receipt.blockNumber}`);
