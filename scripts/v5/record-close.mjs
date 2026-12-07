#!/usr/bin/env node
/**
 * Records every finished closing cycle on SpecialistRegistryV2 as the duty D3. Anyone may call it; it spends gas only. Dry run unless --broadcast.
 *
 *   node scripts/v5/record-close.mjs --registry 0x... [--stock NVDA] [--key RH_MAINNET_DEPLOYER_PRIVATE_KEY] [--broadcast]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const env = {};
try { for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); } } catch { /* CI */ }
for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
const rpc = env.RH_MAINNET_RPC_SECONDARY || env.RH_MAINNET_RPC_PRIMARY;
const raw = env[arg('key', 'RH_MAINNET_DEPLOYER_PRIVATE_KEY')];
const account = privateKeyToAccount(raw.startsWith('0x') ? raw : `0x${raw}`);
const pc = createPublicClient({ transport: http(rpc) });
const registry = arg('registry');
const abi = parseAbi(['function recordClose(bytes32)', 'error NoSpecialist()', 'error NoSuchCycle()', 'error CycleNotFinal()']);
const stock = keccak256(stringToHex(arg('stock', 'NVDA')));

let recorded = 0;
for (;;) {
  let request;
  try {
    ({ request } = await pc.simulateContract({ account, address: registry, abi, functionName: 'recordClose', args: [stock] }));
  } catch (e) {
    const why = e?.cause?.data?.errorName ?? String(e?.shortMessage ?? e).split(/\r?\n/)[0].slice(0, 160);
    console.log(recorded ? `recorded ${recorded}, nothing else to record (${why})` : `nothing recorded: ${why}`);
    process.exitCode = recorded || why === 'NoSuchCycle' ? 0 : 1;
    break;
  }
  if (!broadcast) { console.log('simulated ok: recordClose (nothing sent)'); break; }
  const hash = await createWalletClient({ account, transport: http(rpc) }).writeContract(request);
  const r = await pc.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`recordClose reverted ${hash}`);
  console.log(`recordClose: ${hash} block ${r.blockNumber}`);
  recorded += 1;
}
