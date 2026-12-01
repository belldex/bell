#!/usr/bin/env node
/**
 * Relays a clock to Base only when Base is behind Robinhood Chain, so the relay wallet pays only at a real change: a session boundary,
 * a halt or a resume. It does not send a heartbeat while a session is open (that would cost one message per 15 minutes per asset); once the
 * stored state is older than the receiver's maxAge the receiver already reads CLOSED, which is the safe answer. Anyone can pay for a fresh
 * relay at any time, and `--heartbeat` makes this script do it too.
 *
 *   node scripts/clock-relay/relay-auto.mjs [--broadcast] [--heartbeat]
 * Env: CLOCK_RELAY_PRIVATE_KEY, RH_MAINNET_RPC_PRIMARY (or RH_MAINNET_RPC_SECONDARY); BASE_RPC optional. Reads .env when present.
 * Exit codes: 0 nothing to do or done, 2 a relay is needed but the wallet cannot pay, 1 error.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, formatEther } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const env = { ...process.env };
if (existsSync('.env')) for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m && !env[m[1]]) env[m[1]] = m[2].trim(); }
const broadcast = process.argv.includes('--broadcast');
const heartbeat = process.argv.includes('--heartbeat');
const st = JSON.parse(readFileSync('evidence/clock-relay/deploy.json', 'utf8'));
const ASSETS = { ANT: '0x20c51040b2883238f3a070778b4fafe3f42bf072e07d762511ffe4380643ecea', NVDA: '0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7' };
const MIN_GAP_S = 600; // never relay the same asset twice within 10 minutes
const MAX_FEE = 300000000000000n; // 0.0003 ETH per message
const RESERVE = 20000000000000n; // keep 0.00002 ETH on the wallet

const rpc = env.RH_MAINNET_RPC_PRIMARY || env.RH_MAINNET_RPC_SECONDARY;
const rh = createPublicClient({ transport: http(rpc) });
const base = createPublicClient({ transport: http(env.BASE_RPC || 'https://base-rpc.publicnode.com') });
const S = parseAbi(['function quote(bytes32) view returns (uint256)', 'function relay(bytes32) payable returns (bytes32)', 'function readState(bytes32) view returns ((uint8 version,bytes32 assetId,uint8 session,uint8 haltPhase,uint64 validUntil,bytes32 intervalHash,uint64 sourceBlock),(bytes32,uint32,uint32,uint64,uint64,uint8,bytes32))']);
const R = parseAbi(['function getClock(bytes32) view returns ((uint8 session,uint8 haltPhase,bool stale,uint64 validUntil,uint64 sourceBlock,uint64 receivedAt,uint256 age,bytes32 intervalHash))']);

const key = env.CLOCK_RELAY_PRIVATE_KEY;
const acct = key ? privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`) : null;
const wc = acct ? createWalletClient({ account: acct, transport: http(rpc) }) : null;
const now = Math.floor(Date.now() / 1000);
let code = 0;

for (const [name, id] of Object.entries(ASSETS)) {
  let src;
  try { [src] = await rh.readContract({ address: st.sender, abi: S, functionName: 'readState', args: [id] }); }
  catch (e) { console.log(`${name}: no clock on Robinhood (${e.shortMessage || e.message}), skipped`); continue; }
  const dst = await base.readContract({ address: st.receiver, abi: R, functionName: 'getClock', args: [id] });
  const never = dst.sourceBlock === 0n;
  const changed = never || dst.intervalHash !== src.intervalHash || dst.haltPhase !== src.haltPhase || dst.validUntil !== src.validUntil;
  const agedOpen = dst.stale && src.session >= 1 && src.session <= 4 && BigInt(now) <= src.validUntil;
  const recent = !never && BigInt(now) - dst.receivedAt < BigInt(MIN_GAP_S);
  const why = changed ? 'Base is behind Robinhood' : heartbeat && agedOpen ? 'heartbeat, stored state is older than maxAge' : '';
  console.log(`${name}: robinhood session ${src.session} halt ${src.haltPhase} | base session ${dst.session} halt ${dst.haltPhase} stale ${dst.stale} age ${dst.age}s | ${why ? 'RELAY: ' + why : 'in sync'}`);
  if (!why) continue;
  if (recent) { console.log(`${name}: relayed less than ${MIN_GAP_S}s ago, waiting`); continue; }
  const fee = await rh.readContract({ address: st.sender, abi: S, functionName: 'quote', args: [id] });
  if (fee > MAX_FEE) { console.log(`${name}: fee ${formatEther(fee)} ETH is over the cap, not sending`); code = 2; continue; }
  if (!broadcast) { console.log(`${name}: dry run, would pay ${formatEther(fee)} ETH`); continue; }
  if (!acct) { console.log('CLOCK_RELAY_PRIVATE_KEY missing'); process.exit(1); }
  const bal = await rh.getBalance({ address: acct.address });
  const value = fee + fee / 10n;
  if (bal < value + RESERVE) { console.log(`${name}: wallet ${acct.address} has ${formatEther(bal)} ETH, needs ${formatEther(value + RESERVE)}. Top it up on Robinhood Chain.`); code = 2; continue; }
  const hash = await wc.writeContract({ address: st.sender, abi: S, functionName: 'relay', args: [id], value });
  const r = await rh.waitForTransactionReceipt({ hash });
  console.log(`${name}: relay ${r.status} ${hash} block ${r.blockNumber}`);
  if (r.status !== 'success') code = 1;
}
process.exit(code);
