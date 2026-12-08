#!/usr/bin/env node
/**
 * Puts the calendar interval running now onto the CalendarRegistry for NVDA and ANT, if it is empty. The closing auctions read it, and it goes empty when
 * no keeper activates the next one. Anyone may call this; it spends gas only. Dry run unless --broadcast.
 *
 *   node scripts/v5/activate-calendar.mjs [--key LP_TEST_PRIVATE_KEY_2] [--broadcast]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, fallback, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { buildCalendarActivation } from '../../workers/keeper-b/src/calendar-maintenance.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const transport = fallback([...new Set([env.RH_MAINNET_RPC_SECONDARY, env.RH_MAINNET_RPC_PRIMARY].filter(Boolean))].map((url) => http(url)));
const pc = createPublicClient({ transport });
const raw = env[arg('key', 'LP_TEST_PRIVATE_KEY_2')]; // not a wallet the run sends from, so nonces cannot clash
const account = privateKeyToAccount(raw.startsWith('0x') ? raw : `0x${raw}`);
const leaf = '(bytes32 assetId,uint32 year,uint32 index,uint64 start,uint64 end,uint8 phase,bytes32 provenanceHash)';
const write = parseAbi([`function activateInterval(bytes32 assetId,${leaf} current,${leaf} previous,${leaf} next,bytes32[][] proofs)`]);
const read = parseAbi([
  'struct Leaf { bytes32 assetId; uint16 year; uint32 index; uint64 start; uint64 end; uint8 phase; bytes32 provenanceHash; }',
  'function currentInterval(bytes32) view returns (Leaf)',
]);

const chainId = await pc.getChainId();
let failed = 0;
for (const symbol of ['NVDA', 'ANT']) {
  try {
    const file = JSON.parse(readFileSync(`evidence/deploy/calendar-roots-${symbol}.json`, 'utf8'));
    const nowSeconds = Number((await pc.getBlock()).timestamp); // the chain's clock
    const { calendarRegistry, assetId } = file;
    const have = await pc.readContract({ address: calendarRegistry, abi: read, functionName: 'currentInterval', args: [assetId] });
    if (have.phase !== 0) { console.log(`${symbol}: already current, phase ${have.phase}`); continue; }
    const config = file.roots.find((r) => nowSeconds >= r.coverageStart && nowSeconds < r.coverageEnd);
    const a = buildCalendarActivation({ config, chainId, calendarRegistry, assetId, nowSeconds });
    const { request } = await pc.simulateContract({ address: calendarRegistry, abi: write, functionName: 'activateInterval', args: [assetId, a.current, a.previous, a.next, a.proofs], account });
    if (!broadcast) { console.log(`${symbol}: would activate phase ${a.current.phase} (simulated, nothing sent)`); continue; }
    const hash = await createWalletClient({ account, transport }).writeContract(request);
    const receipt = await pc.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`reverted ${hash}`);
    console.log(`${symbol}: activated phase ${a.current.phase}, ${hash}`);
  } catch (e) {
    failed += 1;
    console.log(`${symbol}: ${String(e?.shortMessage ?? e?.message ?? e).split(/\r?\n/)[0].slice(0, 200)}`);
  }
}
process.exitCode = failed ? 1 : 0;
