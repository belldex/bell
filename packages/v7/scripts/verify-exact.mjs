#!/usr/bin/env node
/**
 * The exact-match gate for the v7 stack. For every address in deployments/v7/mainnet-4663.json (and, with --auctions, every
 * per-pool auction the factory has created) it
 *   1. checks the contract exists on chain (eth_getCode) and that its runtime code equals the v7 build outside the immutable
 *      slots, so nothing that is not the audited-by-the-tests build is ever submitted;
 *   2. submits it to Sourcify v2 with its own metadata and the LF-normalised sources that metadata names;
 *   3. reads the verification state back and EXITS 1 unless every address is an exact_match.
 *
 *   node scripts/verify-exact.mjs --dry-run [--manifest path] [--auctions]   # prints what would be sent; contacts nothing
 *   node scripts/verify-exact.mjs [--check-only] [--manifest path] [--auctions]
 * --dry-run never contacts Sourcify; it reads the chain only if an RPC is configured (RH_MAINNET_RPC_PRIMARY or --rpc).
 * A real run refuses to start when any address has no code, so nothing is sent to Sourcify before the contracts exist.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createPublicClient, http, parseAbiItem } from 'viem';
import { MANIFEST, CONTRACTS, artifact, metadataOf, hashText } from './lib.mjs';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const dryRun = flag('dry-run');
const checkOnly = flag('check-only');
const manifest = JSON.parse(readFileSync(opt('manifest') ?? MANIFEST, 'utf8'));
const chainId = manifest.chainId ?? 4663;
const API = process.env.SOURCIFY_API || 'https://sourcify.dev/server';
const rpc = opt('rpc') ?? process.env.RH_MAINNET_RPC_PRIMARY;
const client = rpc ? createPublicClient({ transport: http(rpc) }) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sourcesFor(meta) {
  const files = {};
  for (const [key, info] of Object.entries(meta.sources)) {
    // solc records the hash of the LF-normalised text, so that is what Sourcify must receive
    const text = readFileSync(resolve(CONTRACTS, key), 'utf8').replace(/\r\n/g, '\n');
    if (hashText(text) !== info.keccak256) throw new Error(`${key} does not reproduce its recorded hash; nothing was submitted`);
    files[key] = text;
  }
  return files;
}

/** Runtime code equals the artifact's, byte for byte, outside the immutable slots. Returns null if equal, else the reason. */
function codeMismatch(onChainHex, art) {
  const built = art.deployedBytecode.object;
  if (onChainHex.length !== built.length) return `runtime length ${(onChainHex.length - 2) / 2} differs from the build ${(built.length - 2) / 2}`;
  const masked = new Set();
  for (const refs of Object.values(art.deployedBytecode.immutableReferences ?? {})) {
    for (const { start, length } of refs) for (let i = 0; i < length; i += 1) masked.add(start + i);
  }
  for (let i = 0; i < (built.length - 2) / 2; i += 1) {
    if (masked.has(i)) continue;
    const a = onChainHex.slice(2 + 2 * i, 4 + 2 * i).toLowerCase();
    const b = built.slice(2 + 2 * i, 4 + 2 * i).toLowerCase();
    if (a !== b) return `byte ${i} differs from the v7 build`;
  }
  return null;
}

async function auctionEntries() {
  if (!client) throw new Error('--auctions needs an RPC (RH_MAINNET_RPC_PRIMARY or --rpc)');
  const factory = manifest.entries.find((e) => e.name === 'BellSharedFactory')?.address;
  const registry = manifest.entries.find((e) => e.name === 'BellSharedAuctionRegistry')?.address;
  if (!factory || !registry) throw new Error('--auctions requires BellSharedFactory and BellSharedAuctionRegistry in manifest');
  const created = parseAbiItem('event PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)');
  const fromBlock = manifest.deployBlock != null ? BigInt(manifest.deployBlock) : 0n;
  const logs = await client.getLogs({ address: factory, event: created, fromBlock });
  const out = [];
  for (const l of logs) {
    const a = await client.readContract({ address: registry, abi: [{ type: 'function', name: 'auctionFor', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'address' }] }], functionName: 'auctionFor', args: [l.args.poolId] });
    if (a !== '0x0000000000000000000000000000000000000000') out.push({ name: `BellSharedOpeningAuction(${l.args.poolId.slice(0, 10)})`, artifact: 'BellSharedOpeningAuction', address: a, kind: 'created-by-contract' });
  }
  return out;
}

async function submit(entry, meta) {
  const res = await fetch(`${API}/v2/verify/metadata/${chainId}/${entry.address}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sources: sourcesFor(meta), metadata: meta }),
  });
  const body = await res.text();
  let id = null;
  try { id = JSON.parse(body).verificationId; } catch { /* keep the raw body for the log */ }
  for (let i = 0; id && i < 30; i += 1) {
    await sleep(4000);
    const poll = await fetch(`${API}/v2/verify/${id}`);
    if (!poll.ok) continue;
    let job;
    try { job = await poll.json(); } catch { continue; }
    if (job.isJobCompleted) return job.error?.message ?? null;
  }
  return res.ok ? null : `HTTP ${res.status} ${body.slice(0, 160)}`;
}

async function matchOf(address) {
  const r = await fetch(`${API}/v2/contract/${chainId}/${address}`);
  if (!r.ok) return 'none';
  const j = await r.json();
  return j.runtimeMatch === 'exact_match' || j.match === 'exact_match' ? 'exact_match' : (j.match ?? 'none');
}

const entries = [...manifest.entries, ...(flag('auctions') ? await auctionEntries() : [])];

// 1. preflight on chain: code present and equal to the build, and all source hashes match before submitting anything
const problems = [];
const plan = [];
if (!dryRun && !checkOnly && !client) {
  problems.push('an RPC (RH_MAINNET_RPC_PRIMARY or --rpc) is required for on-chain preflight before submitting to Sourcify');
}
for (const e of entries) {
  const art = artifact(e.artifact ?? e.name);
  const meta = metadataOf(art);
  let bytes = 0;
  try {
    const files = sourcesFor(meta);
    bytes = Object.values(files).reduce((n, text) => n + Buffer.byteLength(text), 0);
  } catch (err) {
    problems.push(`${e.name}: ${err.message}`);
  }
  let state = 'chain not checked (no RPC)';
  if (client) {
    const code = await client.getCode({ address: e.address });
    if (!code || code === '0x') { state = 'NOT ON CHAIN YET'; problems.push(`${e.name}: no code at ${e.address}`); }
    else {
      const why = codeMismatch(code, art);
      state = why ? `CODE DIFFERS: ${why}` : 'on chain, runtime equals the v7 build';
      if (why) problems.push(`${e.name}: ${why}`);
    }
  }
  plan.push({ name: e.name, address: e.address, artifact: e.artifact ?? e.name, sources: Object.keys(meta.sources).length, bytes, state, url: `${API}/v2/verify/metadata/${chainId}/${e.address}` });
}

if (dryRun) {
  console.log(`DRY RUN: nothing is sent to Sourcify. ${plan.length} contract(s) on chain ${chainId}:`);
  for (const p of plan) console.log(`  ${p.name.padEnd(46)} ${p.address}  ${p.sources} sources, ${p.bytes} bytes (LF)  -> POST ${p.url}   [${p.state}]`);
  if (problems.length) console.log(`\nA real run would stop here:\n  ${problems.join('\n  ')}`);
  process.exit(0);
}
if (problems.length) {
  console.error(`Refusing to contact Sourcify:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}

// 2 and 3. submit, then read back
const failures = [];
for (const e of entries) {
  let note = '';
  if (!checkOnly) note = (await submit(e, metadataOf(artifact(e.artifact ?? e.name)))) ?? '';
  const m = await matchOf(e.address);
  console.log(`${m === 'exact_match' ? 'OK  ' : 'FAIL'} ${e.name.padEnd(46)} ${e.address} ${m}${note ? ` (${note})` : ''}`);
  if (m !== 'exact_match') failures.push(e.name);
}
if (failures.length) {
  console.error(`\n${failures.length} contract(s) are not an exact match: ${failures.join(', ')}`);
  process.exit(1);
}
console.log(`\nall ${entries.length} contracts are exact_match on chain ${chainId}`);
