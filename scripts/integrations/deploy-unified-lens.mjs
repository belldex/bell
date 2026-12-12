#!/usr/bin/env node
/**
 * Deploys BellUnifiedLens (built with FOUNDRY_PROFILE=lens) and registers every pool in evidence/integrations/pools.json.
 * Dry run by default; --broadcast sends. Re-running skips what is already done.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, encodeDeployData, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const broadcast = process.argv.includes('--broadcast');
const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim().replace(/^['"]|['"]$/g, '')]));
const artifact = JSON.parse(readFileSync('contracts/out-lens-ipfs/BellUnifiedLens.sol/BellUnifiedLens.json', 'utf8'));
const { pools } = JSON.parse(readFileSync('evidence/integrations/pools.json', 'utf8'));
const factories = [...new Set(pools.map((p) => p.factory.toLowerCase()))];
const out = 'evidence/integrations/lens.json';
const record = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { chainId: 4663, factories, registered: {} };

const transport = http(env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY, { timeout: 40_000, retryCount: 5 });
const key = env.RH_MAINNET_DEPLOYER_PRIVATE_KEY;
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } };
const pc = createPublicClient({ chain, transport });
const wc = createWalletClient({ account, chain, transport });
const save = () => writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
const before = await pc.getBalance({ address: account.address });

if (!record.address) {
  const data = encodeDeployData({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [factories] });
  const gas = await pc.estimateGas({ account, data });
  const price = await pc.getGasPrice();
  console.log('deploy gas', gas, 'cost', formatEther(gas * price), 'balance', formatEther(before));
  if (!broadcast) process.exit(0);
  const hash = await wc.sendTransaction({ data, gas: (gas * 12n) / 10n });
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`deploy reverted ${hash}`);
  Object.assign(record, { address: receipt.contractAddress, deployTx: hash, deployBlock: Number(receipt.blockNumber), deployer: account.address });
  save();
}
console.log('lens', record.address);
const listed = new Set((await pc.readContract({ address: record.address, abi: artifact.abi, functionName: 'listPools' })).map((x) => x.toLowerCase()));
for (const p of pools) {
  if (listed.has(p.poolId.toLowerCase())) continue;
  if (!broadcast) continue;
  const { request } = await pc.simulateContract({ account, address: record.address, abi: artifact.abi, functionName: 'register', args: [p.hook, p.salt] });
  const hash = await wc.writeContract(request);
  const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`register reverted ${hash}`);
  record.registered[p.poolId] = hash;
  save();
  console.log('registered', p.pair, p.hook);
}
console.log('pools listed', (await pc.readContract({ address: record.address, abi: parseAbi(['function listPools() view returns (bytes32[])']), functionName: 'listPools' })).length, 'ETH spent', formatEther(before - (await pc.getBalance({ address: account.address }))));
