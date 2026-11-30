#!/usr/bin/env node
/**
 * Removes part of the Specialist's registered liquidity straight through the PositionManager, with no hook call and no signature. This is the exit of the
 * "exits stay open" claim: the withdrawal succeeds, and the registry records the floor duty as failed for the next checkpoints because the depth is
 * under the minimum. Dry run (a simulation) unless --broadcast.
 *
 *   node scripts/specialist/floor-exit.mjs --label ant --percent 50 [--broadcast]
 *
 * Writes evidence/specialist/exit-<label>.json ({ tx, tokenId, ... }), which the proof replay reads.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeAbiParameters } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const label = arg('label', 'test');
const percent = BigInt(arg('percent', '50'));
if (percent < 1n || percent > 100n) throw new Error('--percent must be between 1 and 100');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const deploy = JSON.parse(readFileSync(`evidence/deploy/specialist-4663-${label}.json`, 'utf8'));
const R = deploy.contract; const stock = deploy.constructor.stocks[0]; const POSM = deploy.constructor.positionManager;
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const key = env.LP_TEST_PRIVATE_KEY; // the test Specialist wallet
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const pc = createPublicClient({ transport: http(rpc) });
const wc = createWalletClient({ account, transport: http(rpc) });
const pm = parseAbi([
  'function getPositionLiquidity(uint256) view returns (uint128)', 'function ownerOf(uint256) view returns (address)',
  'function getPoolAndPositionInfo(uint256) view returns ((address,address,uint24,int24,address),uint256)', 'function modifyLiquidities(bytes unlockData, uint256 deadline) payable',
]);
const tokenId = await pc.readContract({ address: R, abi: parseAbi(['function positionOf(bytes32) view returns (uint256)']), functionName: 'positionOf', args: [stock.stockId] });
if (tokenId === 0n) throw new Error('no position is registered for this stock');
const [liquidity, owner, [poolKey]] = await Promise.all([
  pc.readContract({ address: POSM, abi: pm, functionName: 'getPositionLiquidity', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: pm, functionName: 'ownerOf', args: [tokenId] }),
  pc.readContract({ address: POSM, abi: pm, functionName: 'getPoolAndPositionInfo', args: [tokenId] }),
]);
if (owner.toLowerCase() !== account.address.toLowerCase()) throw new Error(`position ${tokenId} is owned by ${owner}, not ${account.address}`);
const remove = (liquidity * percent) / 100n;
const left = liquidity - remove;
console.log(`position ${tokenId} holds ${liquidity}; removing ${percent}% = ${remove}; ${left} would remain against a registry minimum of ${stock.minLiquidity}`);

const actions = '0x0111'; // DECREASE_LIQUIDITY, TAKE_PAIR
const params = [
  encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint128' }, { type: 'uint128' }, { type: 'bytes' }], [tokenId, remove, 0n, 0n, '0x']),
  encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'address' }], [poolKey[0], poolKey[1], account.address]),
];
const unlockData = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [actions, params]);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
const sim = await pc.simulateContract({ address: POSM, abi: pm, functionName: 'modifyLiquidities', args: [unlockData, deadline], account });
console.log('simulation passed');
if (!broadcast) { console.log('DRY RUN OK. Add --broadcast to send.'); process.exit(0); }
const hash = await wc.writeContract(sim.request);
const receipt = await pc.waitForTransactionReceipt({ hash });
const block = await pc.getBlock({ blockNumber: receipt.blockNumber });
const after = await pc.readContract({ address: POSM, abi: pm, functionName: 'getPositionLiquidity', args: [tokenId], blockNumber: receipt.blockNumber });
const hookTouched = receipt.logs.some((l) => stock.hook && l.address.toLowerCase() === stock.hook.toLowerCase());
const out = { tx: hash, tokenId: String(tokenId), block: Number(receipt.blockNumber), timestamp: Number(block.timestamp), status: receipt.status, percent: Number(percent), liquidityBefore: String(liquidity), liquidityAfter: String(after), hookEmittedLogs: hookTouched };
writeFileSync(label === 'test' ? 'evidence/specialist/exit.json' : `evidence/specialist/exit-${label}.json`, `${JSON.stringify(out, null, 2)}
`);
console.log(`exit ${hash} status ${receipt.status}; liquidity ${liquidity} -> ${after}; hook emitted logs: ${hookTouched}`);
