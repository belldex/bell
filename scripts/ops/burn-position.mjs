#!/usr/bin/env node
// Takes all liquidity out of a v4 position through the PositionManager (no hook call), burns the NFT, sends the tokens to the owner wallet.
// node scripts/ops/burn-position.mjs --token 8 --key SPECIALIST_2_PRIVATE_KEY [--broadcast]
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, encodeAbiParameters, parseAbiParameters, encodePacked } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {}; try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim(); } } catch { /* the environment carries the values */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const POSM = '0x84da249aafa359886c6a2ae1ebdc78a6059b662d'; const tokenId = BigInt(arg('token'));
const k = env[arg('key')]; const acct = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
const pc = createPublicClient({ transport: http(env.RH_MAINNET_RPC_SECONDARY) }); const wc = createWalletClient({ account: acct, transport: http(env.RH_MAINNET_RPC_SECONDARY) });
const abi = parseAbi(['function modifyLiquidities(bytes,uint256) payable', 'function getPositionLiquidity(uint256) view returns (uint128)', 'function ownerOf(uint256) view returns (address)', 'function getPoolAndPositionInfo(uint256) view returns ((address,address,uint24,int24,address),uint256)']);
const [owner, liq, [pk]] = await Promise.all([pc.readContract({ address: POSM, abi, functionName: 'ownerOf', args: [tokenId] }), pc.readContract({ address: POSM, abi, functionName: 'getPositionLiquidity', args: [tokenId] }), pc.readContract({ address: POSM, abi, functionName: 'getPoolAndPositionInfo', args: [tokenId] })]);
if (owner.toLowerCase() !== acct.address.toLowerCase()) throw new Error(`owner is ${owner}`);
console.log('position', tokenId, 'liquidity', liq);
const burn = encodeAbiParameters(parseAbiParameters('uint256,uint128,uint128,bytes'), [tokenId, 0n, 0n, '0x']);
const take = encodeAbiParameters(parseAbiParameters('address,address,address'), [pk[0], pk[1], acct.address]);
const data = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), [encodePacked(['uint8', 'uint8'], [0x03, 0x11]), [burn, take]]);
const dl = BigInt(Math.floor(Date.now() / 1000) + 900);
const sim = await pc.simulateContract({ address: POSM, abi, functionName: 'modifyLiquidities', args: [data, dl], account: acct });
console.log('simulated ok');
if (process.argv.includes('--broadcast')) { const h = await wc.writeContract(sim.request); const r = await pc.waitForTransactionReceipt({ hash: h }); console.log('burn', r.status, h); }
