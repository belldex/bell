#!/usr/bin/env node
/**
 * Lists in BellUnifiedLens any pool the BELL factories created that it does not know yet. register() is permissionless,
 * so any funded key does. Looks back LOOKBACK_BLOCKS by default; --full scans from the first factory.
 *
 *   RH_MAINNET_RPC_PRIMARY=... [LIST_PRIVATE_KEY=...] node scripts/integrations/list-new-pools.mjs [--full]
 *
 * Logs are read from RH_LOG_RPC (default: the public RPC, 100,000 blocks a request) because the keyed plan allows only ten.
 * Without a key it only reports. Exits 1 if a pool is missing and could not be listed.
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, decodeFunctionData, encodeAbiParameters, http, keccak256, parseAbi, parseAbiItem } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const LOOKBACK_BLOCKS = 3_000_000n; // about five days, so a missed daily run is still covered
const FIRST_BLOCK = 102_269_278n;
const { address: LENS, factories: FACTORIES } = JSON.parse(readFileSync('evidence/integrations/lens.json', 'utf8'));
const rpc = process.env.RH_MAINNET_RPC_PRIMARY;
if (!rpc) throw new Error('RH_MAINNET_RPC_PRIMARY is not set');
const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [] } } };
const transport = http(rpc, { timeout: 40_000, retryCount: 5 });
const pc = createPublicClient({ chain, transport });
const logClient = createPublicClient({ chain, transport: http(process.env.RH_LOG_RPC || 'https://rpc.mainnet.chain.robinhood.com', { timeout: 40_000, retryCount: 8, retryDelay: 1_000 }) });

const lensAbi = parseAbi(['function hookForPool(bytes32) view returns (address)', 'function register(address hook, bytes32 salt) returns (bytes32)']);
const poolCreated = parseAbiItem('event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)');
const createAbi = parseAbi([
  'struct PoolConfig { address token0; address token1; bytes32 asset0; bytes32 asset1; address poolManager; address positionManager; address factory; address assetRegistry; address calendarRegistry; address safetyController; address treasuryAdapter; uint8 poolClass; uint8 liquidityMode; uint8 referenceMode; int24 tickSpacing; uint128[2] tradeCap; uint128[2] windowCap; uint128[2] closureCap; bytes32 policyId; address referenceAdapter0; address referenceAdapter1; }',
  'struct CreateRequest { PoolConfig config; bytes32 salt; uint64 nonce; uint64 deadline; address recipient; uint160 sqrtPriceX96; int24 tickLower; int24 tickUpper; uint128 liquidity; uint128[2] amountMax; uint128 maxServiceFee; }',
  'function createAndSeed(CreateRequest request)',
]);

const latest = await pc.getBlockNumber();
const from = process.argv.includes('--full') || latest - LOOKBACK_BLOCKS < FIRST_BLOCK ? FIRST_BLOCK : latest - LOOKBACK_BLOCKS;
const logs = [];
for (let start = from; start <= latest; start += 100_000n) {
  const end = start + 99_999n < latest ? start + 99_999n : latest;
  logs.push(...await logClient.getLogs({ address: FACTORIES, event: poolCreated, fromBlock: start, toBlock: end }));
}

const missing = [];
for (const log of logs) {
  const listed = await pc.readContract({ address: LENS, abi: lensAbi, functionName: 'hookForPool', args: [log.args.poolId] });
  if (/^0x0{40}$/.test(listed)) missing.push(log);
}
console.log(`blocks ${from}-${latest}: ${logs.length} pool(s) created, ${missing.length} not listed`);
if (missing.length === 0) process.exit(0);

const key = process.env.LIST_PRIVATE_KEY?.trim();
const account = key ? privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`) : null;
const wc = account ? createWalletClient({ account, chain, transport }) : null;
let failed = 0;
for (const log of missing) {
  const { hook, poolId, creator } = log.args;
  try {
    const tx = await pc.getTransaction({ hash: log.transactionHash });
    const request = decodeFunctionData({ abi: createAbi, data: tx.input }).args[0];
    const salt = keccak256(encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint64' }, { type: 'bytes32' }],
      [4663n, log.address, creator, request.nonce, request.salt],
    ));
    const call = { address: LENS, abi: lensAbi, functionName: 'register', args: [hook, salt] };
    await pc.simulateContract({ ...call, account: account ?? creator });
    if (!wc) throw new Error('no LIST_PRIVATE_KEY, not sent');
    const hash = await wc.writeContract(call);
    const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== 'success') throw new Error(`reverted ${hash}`);
    console.log(`listed ${poolId} (hook ${hook}) in ${hash}`);
  } catch (error) {
    failed += 1;
    console.log(`not listed ${poolId} (hook ${hook}): ${error.shortMessage ?? error.message}`);
  }
}
process.exit(failed ? 1 : 0);
