#!/usr/bin/env node
/**
 * Moves loose BELL, USDG, ANT and NVDA from the listed team wallets to one team address. Never touches ETH, bonds or positions.
 * Dry run unless --broadcast.
 *   node scripts/ops/sweep-tokens.mjs --to 0x6C36... --from LP_TEST_PRIVATE_KEY,LP_TEST_PRIVATE_KEY_2 [--broadcast]
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, formatUnits, getAddress } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const broadcast = process.argv.includes('--broadcast');
const to = getAddress(arg('to'));
const froms = arg('from').split(',');
const env = {};
for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) env[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, ''); }
const rpc = env.RH_MAINNET_RPC_SECONDARY;
const pc = createPublicClient({ transport: http(rpc) });
const TOK = { BELL: ['0xc5d6c1d90c8a87a07e2670b99b1556e818803228', 18], USDG: ['0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', 6], ANT: ['0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373', 18], NVDA: ['0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', 18] };
const abi = parseAbi(['function balanceOf(address) view returns (uint256)', 'function transfer(address,uint256) returns (bool)']);
for (const name of froms) {
  const k = env[name]; if (!k) { console.log(name, 'not in .env'); continue; }
  const acct = privateKeyToAccount(k.startsWith('0x') ? k : `0x${k}`);
  if (acct.address.toLowerCase() === to.toLowerCase()) { console.log(name, 'is the target, skipped'); continue; }
  const wc = createWalletClient({ account: acct, transport: http(rpc) });
  for (const [sym, [addr, dec]] of Object.entries(TOK)) {
    const bal = await pc.readContract({ address: addr, abi, functionName: 'balanceOf', args: [acct.address] });
    if (bal === 0n) continue;
    console.log(`${name} ${acct.address} ${sym} ${formatUnits(bal, dec)} -> ${to}`);
    if (!broadcast) continue;
    const sim = await pc.simulateContract({ address: addr, abi, functionName: 'transfer', args: [to, bal], account: acct });
    const h = await wc.writeContract(sim.request);
    const r = await pc.waitForTransactionReceipt({ hash: h });
    console.log('  ', r.status, h);
  }
}
if (!broadcast) console.log('DRY RUN OK. Add --broadcast.');
