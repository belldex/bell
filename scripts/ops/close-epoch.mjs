#!/usr/bin/env node
// closeEpoch is permissionless. Usage: node scripts/ops/close-epoch.mjs --label ant --key SPECIALIST_2_PRIVATE_KEY [--broadcast]
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim(); }
const d = JSON.parse(readFileSync(`evidence/deploy/specialist-4663-${arg('label')}.json`, 'utf8'));
const k = env[arg('key')]; const acct = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
const pc = createPublicClient({ transport: http(env.RH_MAINNET_RPC_SECONDARY) }); const wc = createWalletClient({ account: acct, transport: http(env.RH_MAINNET_RPC_SECONDARY) });
const abi = parseAbi(['function closeEpoch(bytes32)']);
const sim = await pc.simulateContract({ address: d.contract, abi, functionName: 'closeEpoch', args: [d.constructor.stocks[0].stockId], account: acct });
console.log('simulated ok');
if (process.argv.includes('--broadcast')) { const h = await wc.writeContract({ ...sim.request, gas: 800000n }); const r = await pc.waitForTransactionReceipt({ hash: h }); console.log('closeEpoch', r.status, h); }
