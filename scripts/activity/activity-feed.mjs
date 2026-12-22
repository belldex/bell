#!/usr/bin/env node
/**
 * The latest swaps in the BELL stock pools, one row per swap, straight from the PoolManager Swap events. Chain only, no keys, no dependencies.
 *
 *   node scripts/activity/activity-feed.mjs              print the latest rows
 *   node scripts/activity/activity-feed.mjs --write      also write evidence/activity/feed.json and the web copy
 *   --days N (default 14)   --limit N (default 200)   --rpc <url> (or RPC_URL)
 *
 * A swap's wallet is the sender of the transaction. "buy" means the wallet paid USDG and received the stock token; "sell" is the reverse.
 * Volume is the USDG leg of the event, before fees. A wallet is labelled "team" only when it is on config/integrations/team-wallets.json;
 * everything else is just "wallet": this page does not claim that a wallet is independent.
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
const POOLS = [
  { pair: 'NVDA/USDG', version: 'v5', poolId: '0x8a96c3e3ef5a1cca5c4db6254b3451b959877c2595fed7b04c124eb9d3bfffef', stock: '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec', poolManager: POOL_MANAGER },
  { pair: 'ANT/USDG', version: 'v5', poolId: '0x4a956b0c5cd1c87f7480d652099a2f346667b7d978b6d8d6441a1c39664e5940', stock: '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373', poolManager: POOL_MANAGER },
];
const OUT = 'evidence/activity/feed.json';
const COPY = 'apps/web/components/activity/feed.json';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const DAYS = Number(arg('days') ?? 14);
const LIMIT = Number(arg('limit') ?? 200);
const RPC = arg('rpc') || process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const low = (a) => a.toLowerCase();
const hex = (n) => `0x${n.toString(16)}`;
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

const words = (data) => { const h = data.slice(2); const out = []; for (let i = 0; i < h.length; i += 64) out.push(BigInt(`0x${h.slice(i, i + 64)}`)); return out; };
const addrOf = (w) => `0x${w.toString(16).padStart(40, '0')}`;
const dec = (raw, d, keep) => {
  const base = 10n ** BigInt(d);
  const frac = String(raw % base).padStart(d, '0').slice(0, keep).replace(/0+$/, '');
  return `${raw / base}${frac ? `.${frac}` : ''}`;
};

async function discoverV7Pools(atBlockHex) {
  const raw = await rpc('eth_call', [{ to: V7_LENS, data: '0x68795862' }, atBlockHex]);
  if (!raw || raw.length < 130) throw new Error('Shared Lens returned no pool list');
  const ws = words(raw);
  const len = Number(ws[1] ?? 0n);
  if (ws[0] !== 32n || ws.length !== len + 2) throw new Error('Invalid shared pool list');
  const out = [];
  for (let i = 0; i < len; i += 1) {
    const poolId = `0x${ws[2 + i].toString(16).padStart(64, '0')}`;
    const cfg = words(await rpc('eth_call', [{ to: V7_LENS, data: `0xcc718f76${poolId.slice(2)}` }, atBlockHex]));
    const token0 = low(addrOf(cfg[0]));
    const token1 = low(addrOf(cfg[1]));
    if (token0 !== USDG) continue;
    out.push({ pair: `${KNOWN_STOCKS[token1] ?? token1.slice(0, 8)}/USDG`, version: 'v7.1', poolId, stock: token1, poolManager: CANONICAL_POOL_MANAGER });
  }
  return out;
}

const teamFile = JSON.parse(readFileSync('config/integrations/team-wallets.json', 'utf8'));
const team = new Set(teamFile.wallets.map((w) => low(w.address)));

if (Number(await rpc('eth_chainId', [])) !== 4663) throw new Error('Wrong chain');
const head = Number(arg('block') || await rpc('eth_blockNumber', []));
const headBlock = await rpc('eth_getBlockByNumber', [hex(head), false]);
const cutoff = Number(headBlock.timestamp) - DAYS * 86400;
let from = 0, high = head;
while (from < high) {
  const mid = Math.floor((from + high) / 2);
  const block = await rpc('eth_getBlockByNumber', [hex(mid), false]);
  if (Number(block.timestamp) < cutoff) from = mid + 1;
  else high = mid;
}

const allPools = [...POOLS, ...await discoverV7Pools(hex(head))];
const managers = [...new Set(allPools.map((p) => p.poolManager))];
const raw = [];
for (const pm of managers) {
  const ids = allPools.filter((p) => p.poolManager === pm).map((p) => p.poolId);
  raw.push(...await logs({ address: pm, topics: [SWAP_TOPIC, ids] }, from, head));
}
raw.sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)) || Number(BigInt(b.logIndex) - BigInt(a.logIndex)));
const newest = raw.slice(0, LIMIT);
console.log(`${raw.length} swaps in ${DAYS} days, keeping the newest ${newest.length}`);

const blockTime = new Map();
const rows = [];
for (const l of newest) {
  const pool = allPools.find((p) => low(p.poolId) === low(l.topics[1]) && low(p.poolManager) === low(l.address));
  if (!pool) continue;
  const bn = Number(BigInt(l.blockNumber));
  if (!blockTime.has(bn)) blockTime.set(bn, Number((await rpc('eth_getBlockByNumber', [l.blockNumber, false])).timestamp));
  const tx = await rpc('eth_getTransactionByHash', [l.transactionHash]);
  const w = words(l.data);
  const a0 = signed(w[0]);
  const a1 = signed(w[1]);
  const wallet = low(tx.from);
  rows.push({
    time: new Date(blockTime.get(bn) * 1000).toISOString(),
    block: bn,
    pair: pool.pair,
    version: pool.version,
    side: a0 < 0n ? 'buy' : 'sell',
    usdg: dec(abs(a0), 6, 4),
    stock: dec(abs(a1), 18, 6),
    wallet,
    team: team.has(wallet),
    tx: l.transactionHash,
  });
}

const dayKey = (r) => r.time.slice(0, 10);
const byDay = new Map();
for (const r of rows) {
  const e = byDay.get(dayKey(r)) ?? { day: dayKey(r), swaps: 0, wallets: new Set(), usdgMicro: 0n };
  e.swaps += 1;
  e.wallets.add(r.wallet);
  e.usdgMicro += BigInt(Math.round(Number(r.usdg) * 1e6));
  byDay.set(dayKey(r), e);
}
const feed = {
  chainId: 4663,
  headBlock: head,
  time: new Date(Number(BigInt(headBlock.timestamp)) * 1000).toISOString(),
  days: DAYS,
  totalSwapsInWindow: raw.length,
  pools: allPools.map((p) => ({ pair: p.pair, version: p.version, poolId: p.poolId })),
  daily: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).map((e) => ({ day: e.day, swaps: e.swaps, wallets: e.wallets.size, usdg: dec(e.usdgMicro, 6, 2) })),
  rows,
  note: 'One row per swap from the PoolManager Swap event. USDG is the USDG leg before fees. The wallet is the sender of the transaction. "team" means the wallet is on BELL\'s own wallet list; every other wallet is simply a wallet, not a claim of independence.',
};
for (const r of rows.slice(0, 8)) console.log(`${r.time} ${r.pair} ${r.side.padEnd(4)} ${r.usdg} USDG ${r.wallet.slice(0, 8)}…${r.team ? ' (team)' : ''}`);
if (process.argv.includes('--write')) {
  for (const f of [OUT, COPY]) { mkdirSync(f.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(f, `${JSON.stringify(feed, null, 2)}\n`); }
  console.log(`written: ${OUT}, ${COPY}`);
}
