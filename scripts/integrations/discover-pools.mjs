#!/usr/bin/env node
/** Lists every BELL pool from the factories' PoolCreated logs, with the CREATE2 salt register() needs. Read-only. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi, parseAbiItem, decodeFunctionData, encodeAbiParameters, keccak256, erc20Abi } from 'viem';

const env = Object.fromEntries(readFileSync('.env', 'utf8').split(/\r?\n/).map((l) => l.match(/^\s*([A-Za-z_]\w*)\s*=\s*(.*)$/)).filter(Boolean).map((m) => [m[1], m[2].trim().replace(/^['"]|['"]$/g, '')]));
const pc = createPublicClient({ transport: http(env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY, { timeout: 60000, retryCount: 4 }) });
export const CANDIDATES = [
  '0xf677edc6346be53686e6dd42374a744cab9d0a5b', '0xF6b38e322Ce6d8F9F836921278e13aE55F525569', '0x86e770E2f2B7Fb9511bC5901DcdEC12E0b916a91',
  '0xcf3e5c2ae1915631055ca47aaf353f4d2743af50', '0xbD3CB6B27625b9BA13eF66D05828A210116C9c3f', '0xe2d4b96ab395f8c30e4cbf5e1506f9f1395a7ce5',
  '0x4C7E5dEc779217B3ADF7EE4E95E9665342D0008a', '0xafa3d9de6fec9535a94b4eebf193536de0b69b97',
];
const artifact = JSON.parse(readFileSync('contracts/out/BellPoolFactory.sol/BellPoolFactory.json', 'utf8'));
const event = parseAbiItem('event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)');
const latest = await pc.getBlockNumber();
let logs = [];
const range = async (from, to) => {
  try { logs.push(...await pc.getLogs({ address: CANDIDATES, event, fromBlock: from, toBlock: to })); }
  catch (error) { if (to - from < 10_000n) throw error; const mid = (from + to) / 2n; await range(from, mid); await range(mid + 1n, to); }
};
await range(100_000_000n, latest);
const pools = [];
for (const log of logs) {
  const { hook, poolId, creator } = log.args;
  const tx = await pc.getTransaction({ hash: log.transactionHash });
  let salt = null;
  try {
    const { functionName, args } = decodeFunctionData({ abi: artifact.abi, data: tx.input });
    if (functionName === 'createAndSeed') {
      const r = args[0];
      salt = keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint64' }, { type: 'bytes32' }], [4663n, log.address, creator, r.nonce, r.salt]));
    }
  } catch {}
  const config = await pc.readContract({ address: hook, abi: parseAbi(['function config() view returns ((address token0,address token1,bytes32 asset0,bytes32 asset1,address poolManager,address positionManager,address factory,address assetRegistry,address calendarRegistry,address safetyController,address treasuryAdapter,uint8 poolClass,uint8 liquidityMode,uint8 referenceMode,int24 tickSpacing,uint128[2] tradeCap,uint128[2] windowCap,uint128[2] closureCap,bytes32 policyId,address referenceAdapter0,address referenceAdapter1))']), functionName: 'config' }).catch(() => null);
  const symbols = config ? await Promise.all([config.token0, config.token1].map((t) => pc.readContract({ address: t, abi: erc20Abi, functionName: 'symbol' }).catch(() => '?'))) : ['?', '?'];
  pools.push({ pair: symbols.join('/'), poolId, hook, factory: log.address, creator, salt, block: Number(log.blockNumber), tx: log.transactionHash, token0: config?.token0, token1: config?.token1 });
}
writeFileSync('evidence/integrations/pools.json', `${JSON.stringify({ chainId: 4663, observedBlock: Number(latest), pools }, null, 2)}\n`);
for (const p of pools) console.log(p.pair.padEnd(14), p.hook, p.factory.slice(0, 8), p.salt ? 'salt ok' : 'NO SALT', p.block);
