#!/usr/bin/env node
/** Deploys Uniswap's StateView for BELL's PoolManager so indexers can read pool state. Dry run unless --broadcast. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeDeployData, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim().replace(/^['"]|['"]$/g, '')]));
const out = 'evidence/integrations/state-view.json';
if (existsSync(out)) { console.log('already deployed', JSON.parse(readFileSync(out, 'utf8')).address); process.exit(0); }
const artifact = JSON.parse(readFileSync('contracts/out-lens-ipfs/StateView.sol/StateView.json', 'utf8'));
const poolManager = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const transport = http(env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY, { timeout: 40_000, retryCount: 5 });
const key = env.RH_MAINNET_DEPLOYER_PRIVATE_KEY;
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } };
const pc = createPublicClient({ chain, transport });
const wc = createWalletClient({ account, chain, transport });
const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [poolManager] });
const gas = await pc.estimateGas({ account, data });
console.log('gas', gas, 'cost', formatEther(gas * (await pc.getGasPrice())), 'balance', formatEther(await pc.getBalance({ address: account.address })));
if (!process.argv.includes('--broadcast')) process.exit(0);
const hash = await wc.sendTransaction({ data, gas: (gas * 12n) / 10n });
const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
if (receipt.status !== 'success') throw new Error(`deploy reverted ${hash}`);
writeFileSync(out, `${JSON.stringify({ chainId: 4663, address: receipt.contractAddress, poolManager, deployTx: hash, deployBlock: Number(receipt.blockNumber) }, null, 2)}\n`);
console.log('stateView', receipt.contractAddress);
