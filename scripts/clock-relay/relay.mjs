#!/usr/bin/env node
/**
 * Sends one asset's clock from Robinhood Chain to Base through the deployed ClockRelaySender, then (with --wait) polls the receiver.
 *   node scripts/clock-relay/relay.mjs --asset 0x20c5...ecea [--wait] [--broadcast]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim(); }
const st = JSON.parse(readFileSync('evidence/clock-relay/deploy.json', 'utf8'));
const asset = arg('asset'); const key = env.CLOCK_RELAY_PRIVATE_KEY; const acct = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);
const rh = createPublicClient({ transport: http(env.RH_MAINNET_RPC_SECONDARY) }); const base = createPublicClient({ transport: http('https://base-rpc.publicnode.com') });
const wc = createWalletClient({ account: acct, transport: http(env.RH_MAINNET_RPC_SECONDARY) });
const S = parseAbi(['function quote(bytes32) view returns (uint256)', 'function relay(bytes32) payable returns (bytes32)', 'function readState(bytes32) view returns ((uint8 version,bytes32 assetId,uint8 session,uint8 haltPhase,uint64 validUntil,bytes32 intervalHash,uint64 sourceBlock),(bytes32,uint32,uint32,uint64,uint64,uint8,bytes32))']);
const R = parseAbi(['function getClock(bytes32) view returns ((uint8 session,uint8 haltPhase,bool stale,uint64 validUntil,uint64 sourceBlock,uint64 receivedAt,uint256 age,bytes32 intervalHash))', 'function isOpen(bytes32) view returns (bool)']);
const fee = await rh.readContract({ address: st.sender, abi: S, functionName: 'quote', args: [asset] });
console.log('quote', formatEther(fee), 'ETH');
if (!process.argv.includes('--broadcast')) { console.log('DRY RUN OK. Add --broadcast.'); process.exit(0); }
const hash = await wc.writeContract({ address: st.sender, abi: S, functionName: 'relay', args: [asset], value: fee + fee / 10n });
const r = await rh.waitForTransactionReceipt({ hash }); console.log('relay', r.status, hash, 'block', r.blockNumber);
if (process.argv.includes('--wait')) for (let i = 0; i < 60; i++) {
  const c = await base.readContract({ address: st.receiver, abi: R, functionName: 'getClock', args: [asset] });
  if (c.sourceBlock > 0n) { console.log('landed on Base', JSON.stringify(c, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); break; }
  await new Promise((s) => setTimeout(s, 15000));
}
