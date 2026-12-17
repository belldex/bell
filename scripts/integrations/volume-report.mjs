#!/usr/bin/env node
/**
 * 30 days of swaps in the BELL stock pools, split into team wallets, linked wallets and outside wallets. Chain only, no keys, no dependencies.
 *
 *   node scripts/integrations/volume-report.mjs                print the report
 *   node scripts/integrations/volume-report.mjs --write        also write evidence/integrations/volume.json and the web copy
 *   --days N (default 30)   --rpc <url> (or RPC_URL)
 *
 * A swap's wallet is the sender of the transaction. Volume is the USDG leg of the PoolManager Swap event (before fees).
 *   team     the wallet is in config/integrations/team-wallets.json
 *   linked   not on that list, but it has moved USDG or the stock token directly to or from a team wallet
 *   outside  neither of the above
 * "Outside" is a floor on what could be hidden, not a proof of independence: the script does NOT trace where a wallet's ETH came from, so
 * anyone using these numbers must read the caveat printed in the file. Add any linked wallet to the team list and run it again.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const CANONICAL_POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const V7_LENS = '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const KNOWN_STOCKS = {
  '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec': 'NVDA',
  '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373': 'ANT',
  '0x322f0929c4625ed5bad873c95208d54e1c003b2d': 'TSLA',
  '0xaf3d76f1834a1d425780943c99ea8a608f8a93f9': 'AAPL',
};
const SWAP_TOPIC = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f';
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const POOLS = [
  { pair: 'NVDA/USDG', poolId: '0x8a96c3e3ef5a1cca5c4db6254b3451b959877c2595fed7b04c124eb9d3bfffef', stock: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', poolManager: POOL_MANAGER },
  { pair: 'ANT/USDG', poolId: '0x4a956b0c5cd1c87f7480d652099a2f346667b7d978b6d8d6441a1c39664e5940', stock: '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373', poolManager: POOL_MANAGER },
];
const OUT = 'evidence/integrations/volume.json';
const COPY = 'apps/web/components/integrate/volume.json';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const DAYS = Number(arg('days') ?? 30);
const RPC = arg('rpc') || process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const low = (a) => a.toLowerCase();
const hex = (n) => `0x${n.toString(16)}`;
const topicOf = (a) => `0x${'0'.repeat(24)}${low(a).slice(2)}`;
const signed = (w) => (w >= 1n << 255n ? w - (1n << 256n) : w);
const abs = (x) => (x < 0n ? -x : x);

let gap = 150;
async function rpc(method, params) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await wait(gap);
      const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(60000) });
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), { retry: /too many requests|rate limit/i.test(body.error.message), range: /range|limit|exceed|too (large|many)|response size/i.test(body.error.message) });
      gap = Math.max(150, Math.floor(gap * 0.9));
      return body.result;
    } catch (e) {
      if ((e.range && !e.retry) || attempt >= 6 || !(e.retry || e.name === 'TimeoutError' || e.name === 'TypeError')) throw e;
      gap = Math.min(4000, gap * 2);
      await wait(gap);
    }
  }
}

/** getLogs over a long range: starts wide and halves the window whenever the endpoint refuses it. */
async function logs(filter, from, to) {
  const out = [];
  let span = 10_000_000;
  for (let start = from; start <= to;) {
    const end = Math.min(to, start + span - 1);
    try {
      out.push(...await rpc('eth_getLogs', [{ ...filter, fromBlock: hex(start), toBlock: hex(end) }]));
      start = end + 1;
    } catch (e) {
      if (e.retry || !e.range || span <= 500) throw e;
      span = Math.floor(span / 2);
    }
  }
  return out;
}

const teamFile = JSON.parse(readFileSync('config/integrations/team-wallets.json', 'utf8'));
const team = new Map(teamFile.wallets.map((w) => [low(w.address), w.label]));

if (Number(await rpc('eth_chainId', [])) !== 4663) throw new Error('Wrong chain');
const head = Number(arg('block') || await rpc('eth_blockNumber', []));
const headBlock = await rpc('eth_getBlockByNumber', [hex(head), false]);
const cutoff = Number(headBlock.timestamp) - DAYS * 86400;
// Variable block times make a blocks-per-second estimate drift by days.
let from = 0, high = head;
while (from < high) {
  const mid = Math.floor((from + high) / 2);
  const block = await rpc('eth_getBlockByNumber', [hex(mid), false]);
  if (Number(block.timestamp) < cutoff) from = mid + 1;
  else high = mid;
}

const words = (data) => { const h = data.slice(2); const out = []; for (let i = 0; i < h.length; i += 64) out.push(BigInt(`0x${h.slice(i, i + 64)}`)); return out; };
const addrOf = (w) => `0x${w.toString(16).padStart(40, '0')}`;

async function discoverV7Pools(atBlockHex) {
  const raw = await rpc('eth_call', [{ to: V7_LENS, data: '0x68795862' }, atBlockHex]);
  if (!raw || raw.length < 130) throw new Error('Shared Lens returned no pool list');
  const ws = words(raw);
  const len = Number(ws[1] ?? 0n);
  if (ws[0] !== 32n || ws.length !== len + 2) throw new Error('Invalid shared pool list');
  const out = [];
  for (let i = 0; i < len; i += 1) {
    const poolId = `0x${ws[2 + i].toString(16).padStart(64, '0')}`;
    const cfgRaw = await rpc('eth_call', [{ to: V7_LENS, data: `0xcc718f76${poolId.slice(2)}` }, atBlockHex]);
    const cfg = words(cfgRaw);
    const token0 = low(addrOf(cfg[0]));
    const token1 = low(addrOf(cfg[1]));
    if (token0 !== USDG) continue;
    const sym = KNOWN_STOCKS[token1] ?? token1.slice(0, 8);
    out.push({ pair: `${sym}/USDG (v7.1)`, poolId, stock: token1, poolManager: CANONICAL_POOL_MANAGER });
  }
  return out;
}

const v7Pools = await discoverV7Pools(hex(head));
const allPools = [...POOLS, ...v7Pools];
const managers = [...new Set(allPools.map((p) => p.poolManager))];
const raw = [];
for (const pm of managers) {
  const ids = allPools.filter((p) => p.poolManager === pm).map((p) => p.poolId);
  raw.push(...await logs({ address: pm, topics: [SWAP_TOPIC, ids] }, from, head));
}
console.log(`Checking ${raw.length} swap events through block ${head}`);
const swaps = [];
for (const l of raw) {
  const pool = allPools.find((p) => low(p.poolId) === low(l.topics[1]) && low(p.poolManager) === low(l.address));
  if (!pool) continue;
  const tx = await rpc('eth_getTransactionByHash', [l.transactionHash]);
  const a0 = signed(BigInt(`0x${l.data.slice(2, 66)}`)); // token0 is USDG in all covered pools
  swaps.push({ pool, wallet: low(tx.from), usdg: abs(a0), tx: l.transactionHash, block: Number(BigInt(l.blockNumber)) });
}

// Wallets not on the team list: has it moved USDG or the stock token directly with a team wallet?
const others = [...new Set(swaps.map((s) => s.wallet))].filter((w) => !team.has(w));
const linkedTo = new Map();
const trackedTokens = [...new Set([USDG, ...allPools.map((p) => low(p.stock))])];
// Restrict both indexed topics at the RPC. This avoids a full transfer-history scan per wallet and token.
console.log(`Checking transfers for ${others.length} wallets`);
const teamTopics = [...team.keys()].map(topicOf);
for (let i = 0; i < others.length && teamTopics.length; i += 32) {
  const batch = others.slice(i, i + 32).map(topicOf);
  for (const topics of [[TRANSFER_TOPIC, batch, teamTopics], [TRANSFER_TOPIC, teamTopics, batch]]) {
    for (const log of await logs({ address: trackedTokens, topics }, 0, head)) {
      const [, from, to] = log.topics.map(t => low(`0x${t.slice(-40)}`));
      const [wallet, member] = team.has(from) ? [to, from] : [from, to];
      if (!team.has(member) || !batch.includes(topicOf(wallet))) throw new Error('Invalid transfer filter result');
      const hits = linkedTo.get(wallet) ?? [];
      if (!hits.includes(team.get(member))) hits.push(team.get(member));
      linkedTo.set(wallet, hits);
    }
  }
}

const kind = (w) => (team.has(w) ? 'team' : linkedTo.has(w) ? 'linked' : 'outside');
const units = (raw6) => `${raw6 / 1000000n}.${String(raw6 % 1000000n).padStart(6, '0')}`.replace(/\.?0+$/, '');
const byPool = allPools.map(pool => {
  const trades = swaps.filter(s => s.pool === pool);
  const outside = trades.filter(s => kind(s.wallet) === 'outside');
  const volume = rows => units(rows.reduce((sum, s) => sum + s.usdg, 0n));
  return {
    pair: pool.pair, poolId: pool.poolId, poolManager: pool.poolManager,
    swaps: trades.length, usdg: volume(trades),
    outsideSwaps: outside.length, outsideUsdg: volume(outside),
  };
});
const buckets = { team: [0, 0n], linked: [0, 0n], outside: [0, 0n] };
const wallets = new Map();
for (const s of swaps) {
  const k = kind(s.wallet);
  buckets[k][0] += 1; buckets[k][1] += s.usdg;
  const e = wallets.get(s.wallet) ?? { wallet: s.wallet, kind: k, swaps: 0, usdgRaw: 0n, first: s.block, last: s.block, via: linkedTo.get(s.wallet) ?? (team.has(s.wallet) ? [team.get(s.wallet)] : []) };
  e.swaps += 1; e.usdgRaw += s.usdg; e.first = Math.min(e.first, s.block); e.last = Math.max(e.last, s.block);
  wallets.set(s.wallet, e);
}
const report = {
  chainId: 4663, headBlock: head, from: { block: from }, days: DAYS, time: new Date(Number(BigInt(headBlock.timestamp)) * 1000).toISOString(),
  pools: allPools.map((p) => p.pair), byPool, poolManager: POOL_MANAGER,
  ...(v7Pools.length ? { canonicalPoolManager: CANONICAL_POOL_MANAGER } : {}),
  totals: Object.fromEntries(Object.entries(buckets).map(([k, [n, v]]) => [k, { swaps: n, usdg: units(v) }])),
  uniqueOutsideWallets: [...wallets.values()].filter((w) => w.kind === 'outside').length,
  wallets: [...wallets.values()].sort((a, b) => Number(b.usdgRaw - a.usdgRaw)).map((w) => ({ wallet: w.wallet, kind: w.kind, swaps: w.swaps, usdg: units(w.usdgRaw), firstBlock: w.first, lastBlock: w.last, tiedTo: w.via })),
  caveat: 'Volume is the USDG leg of each swap, before fees. "Outside" means: not on the team list and no direct USDG or stock-token transfer with a team wallet. Where a wallet got its ETH is not traced, so outside is not proof of independence.',
};
for (const [k, v] of Object.entries(report.totals)) console.log(`${k.padEnd(8)} ${String(v.swaps).padStart(4)} swaps  ${v.usdg} USDG`);
console.log(`unique outside wallets: ${report.uniqueOutsideWallets}  (window ${DAYS} days, blocks ${from}..${head}, ${swaps.length} swaps)`);
for (const w of report.wallets.slice(0, 8)) console.log(` ${w.kind.padEnd(8)} ${w.wallet} ${String(w.swaps).padStart(3)} swaps ${w.usdg} USDG ${w.tiedTo.join('; ')}`);
if (process.argv.includes('--write')) {
  for (const f of [OUT, COPY]) { mkdirSync(f.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(f, `${JSON.stringify(report, null, 2)}\n`); }
  console.log(`written: ${OUT}, ${COPY}`);
}
