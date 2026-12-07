#!/usr/bin/env node
/**
 * Deploys EinsteinVault on Robinhood Chain mainnet. Dry run by default: it checks the contracts the vault points at, estimates the cost and sends
 * nothing without --broadcast. No owner, no setter: the verifier and the deposit cap are fixed here for good.
 *
 *   node scripts/vault/deploy-vault.mjs [--broadcast]
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeDeployData } from 'viem';
import { ADDR, CAP_USDG, account, artifact, loadEnv } from './common.mjs';

const broadcast = process.argv.includes('--broadcast');
const env = loadEnv();
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const deployer = account(env, 'RH_MAINNET_DEPLOYER_PRIVATE_KEY');
const pc = createPublicClient({ transport: http(rpc) });
if (await pc.getChainId() !== 4663) throw new Error('RPC is not Robinhood mainnet');
if (existsSync('evidence/vault/deploy.json')) throw new Error('evidence/vault/deploy.json exists: the vault is already deployed');

const codes = await Promise.all([ADDR.positions, ADDR.poolManager, ADDR.verifier, ADDR.usdg].map((a) => pc.getCode({ address: a })));
if (codes.some((c) => !c || c === '0x')) throw new Error('one of the contracts the vault points at has no code');
const shrincs = await pc.readContract({ address: ADDR.verifier, abi: parseAbi(['function shrincsVerifier() view returns (address)']), functionName: 'shrincsVerifier' });
if (shrincs.toLowerCase() !== ADDR.shrincs) throw new Error(`the adapter points at ${shrincs}, not the live SHRINCS verifier`);

const art = artifact();
const args = [ADDR.positions, ADDR.poolManager, ADDR.verifier, ADDR.usdg, CAP_USDG];
const gas = await pc.estimateGas({ account: deployer.address, data: encodeDeployData({ abi: art.abi, bytecode: art.bytecode.object, args }) });
const price = await pc.getGasPrice();
const balance = await pc.getBalance({ address: deployer.address });
console.log(`verifier ${ADDR.verifier} -> SHRINCS ${shrincs}, cap ${Number(CAP_USDG) / 1e6} USDG per position`);
console.log(`deploy gas about ${gas}, cost about ${Number(gas * price) / 1e18} ETH, deployer holds ${Number(balance) / 1e18} ETH`);
if (!broadcast) { console.log('dry run: nothing sent'); process.exit(0); }
if (balance < gas * price * 2n) throw new Error('not enough ETH for the deployment with a margin: nothing sent');
const hash = await createWalletClient({ account: deployer, transport: http(rpc) }).deployContract({ abi: art.abi, bytecode: art.bytecode.object, args, gas: (gas * 13n) / 10n });
const receipt = await pc.waitForTransactionReceipt({ hash });
if (receipt.status !== 'success') throw new Error(`deployment failed ${hash}`);
mkdirSync('evidence/vault', { recursive: true });
writeFileSync('evidence/vault/deploy.json', `${JSON.stringify({
  chainId: 4663, contract: receipt.contractAddress, deployTx: hash, block: Number(receipt.blockNumber), deployedAt: new Date().toISOString(), deployer: deployer.address,
  constructor: { positionManager: ADDR.positions, poolManager: ADDR.poolManager, verifier: ADDR.verifier, shrincsVerifier: shrincs, usdg: ADDR.usdg, depositCap: String(CAP_USDG) },
  note: 'No owner, no pause, no proxy. Not independently audited. The deposit cap is fixed.',
}, null, 2)}\n`);
console.log(`deployed EinsteinVault at ${receipt.contractAddress}, tx ${hash}, block ${receipt.blockNumber}`);
