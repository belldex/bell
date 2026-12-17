#!/usr/bin/env node
/**
 * Depth of the BELL stock pools, read from chain only. No keys and no dependencies: plain JSON-RPC over fetch, so a clean clone needs only Node 20+.
 *
 *   node scripts/integrations/depth-snapshot.mjs                 print a fresh reading near the head
 *   node scripts/integrations/depth-snapshot.mjs --write         write evidence/integrations/depth.json, the web copy and the daily history
 *   node scripts/integrations/depth-snapshot.mjs --verify        rebuild the committed block and compare it with depth.json (needs an archive RPC)
 *   --block N   read at block N        --rpc <url> (or RPC_URL) use another endpoint; the default is the public Robinhood Chain RPC
 *
 * Depth is measured the way an aggregator asks for it: how much USDG it takes to move the pool price by 1 percent and by 5 percent, in each
 * direction, walking the pool's real liquidity tick by tick from the PoolManager's StateView. Before fees. Selling side is the stock amount
 * valued in USDG at the current pool price. If the liquidity runs out before the target price, the amount is what the pool can absorb and
 * `reachable` is false.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const CHAIN_ID = 4663;
const STATE_VIEW = '0x840da6739baebfe1bd3a6dfb2f8544883828d463'; // StateView of BELL's own PoolManager
const POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';
const CANONICAL_POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
const CANONICAL_STATE_VIEW = '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b';
const V7_HOOK = '0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0';
const V7_LENS = '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853';
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168';
const KNOWN_STOCKS = {
  '0xd0601ce157db5bdc3162bbac2a2c8af5320d9eec': 'NVDA',
  '0xbbb6c29bcc3a1028a2b54310df73f4f7a3bcb373': 'ANT',
  '0x322f0929c4625ed5bad873c95208d54e1c003b2d': 'TSLA',
  '0xaf3d76f1834a1d425780943c99ea8a608f8a93f9': 'AAPL',
};
const POOLS = [
  { pair: 'NVDA/USDG', stock: 'NVDA', hook: '0x745a56cA016502c3e5571070ac64E3Be9EBd2cc0', poolId: '0x8a96c3e3ef5a1cca5c4db6254b3451b959877c2595fed7b04c124eb9d3bfffef' },
  { pair: 'ANT/USDG', stock: 'ANT', hook: '0x5839006Fdb458b81e50d9d393A775c1B5F406cc0', poolId: '0x4a956b0c5cd1c87f7480d652099a2f346667b7d978b6d8d6441a1c39664e5940' },
];
const SEL = {
  slot0: '0xc815641c', liquidity: '0xfa6793d5', bitmap: '0x1c7ccb4c', tick: '0xcaedab54',
  config: '0x79502c55', decimals: '0x313ce567', listPools: '0x68795862', lensConfig: '0xcc718f76',
};
const OUT = 'evidence/integrations/depth.json';
const COPY = 'apps/web/components/integrate/depth.json';
const HISTORY = 'evidence/integrations/depth-history.json';
const HISTORY_COPY = 'apps/web/components/integrate/depth-history.json';
const WINDOW_TICKS = 700; // 5 percent is about 490 ticks; the rest is margin

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const RPC = arg('rpc') || process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const Q96 = 1n << 96n;

// ---------- JSON-RPC with pacing and retries ----------
let gap = 120;
async function rpc(method, params) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await wait(gap);
      const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(45000) });
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), { retry: /too many requests|rate limit/i.test(body.error.message) });
      gap = Math.max(120, Math.floor(gap * 0.9));
      return body.result;
    } catch (e) {
      if (attempt >= 6 || !(e.retry || e.name === 'TimeoutError' || e.name === 'TypeError')) throw e;
      gap = Math.min(4000, gap * 2);
      await wait(gap);
    }
  }
}

// ---------- ABI helpers ----------
const word = (n) => (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0');
const signed = (w) => (w >= 1n << 255n ? w - (1n << 256n) : w);
const words = (data) => { const h = data.slice(2); const out = []; for (let i = 0; i < h.length; i += 64) out.push(BigInt(`0x${h.slice(i, i + 64)}`)); return out; };
const addr = (w) => `0x${w.toString(16).padStart(40, '0')}`;
let atBlock = 'latest';
const call = async (to, data) => rpc('eth_call', [{ to, data }, atBlock]);

// ---------- Uniswap TickMath (v3/v4), exact ----------
const MAGIC = [
  [0x1n, 0xfffcb933bd6fad37aa2d162d1a594001n], [0x2n, 0xfff97272373d413259a46990580e213an], [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n], [0x10n, 0xffcb9843d60f6159c9db58835c926644n], [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40n, 0xff2ea16466c96a3843ec78b326b52861n], [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n], [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200n, 0xf987a7253ac413176f2b074cf7815e54n], [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n], [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n], [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n], [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000n, 0x31be135f97d08fd981231505542fcfa6n], [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n], [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000n, 0x2216e584f5fa1ea926041bedfe98n], [0x80000n, 0x48a170391f7dc42444e8fa2n],
];
function sqrtAtTick(tick) {
  const abs = BigInt(tick < 0 ? -tick : tick);
  let ratio = abs & 1n ? MAGIC[0][1] : 1n << 128n;
  for (const [bit, mul] of MAGIC.slice(1)) if (abs & bit) ratio = (ratio * mul) >> 128n;
  if (tick > 0) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}
// The table is checked against the closed form before anything is read from chain.
for (const t of [-887272, -60000, -1200, -60, -1, 0, 1, 60, 480, 225000, 231420, 887272]) {
  const exact = Number(sqrtAtTick(t)) / Number(Q96);
  const float = 1.0001 ** (t / 2);
  if (Math.abs(exact / float - 1) > 1e-9) throw new Error(`TickMath table is wrong at tick ${t}`);
}

const amount0Delta = (a, b, L) => (L * Q96 * (b - a)) / (b * a); // a < b
const amount1Delta = (a, b, L) => (L * (b - a)) / Q96;
const isqrtScaled = (x) => BigInt(Math.round(Math.sqrt(x) * 1e18)); // sqrt of a price factor, 1e18 scale

/** Walks initialized ticks until the sqrt price reaches `target`. Returns the input amount and whether the target was reached. */
function walk({ s, L, tick, ticks, target, down }) {
  let amount = 0n;
  const list = down ? ticks.filter((t) => t.tick <= tick).sort((x, y) => y.tick - x.tick) : ticks.filter((t) => t.tick > tick).sort((x, y) => x.tick - y.tick);
  for (const t of list) {
    const edge = sqrtAtTick(t.tick);
    if (down ? edge <= target : edge >= target) break;
    if (L > 0n) amount += down ? amount0Delta(edge, s, L) : amount1Delta(s, edge, L);
    s = edge;
    L = down ? L - t.net : L + t.net;
    if (L < 0n) throw new Error('negative liquidity while walking ticks');
  }
  if (L === 0n) return { amount, reachable: false };
  amount += down ? amount0Delta(target, s, L) : amount1Delta(s, target, L);
  return { amount, reachable: true };
}

const fmt = (raw, dec) => { const s = raw.toString().padStart(dec + 1, '0'); const i = s.slice(0, -dec); const f = s.slice(-dec).replace(/0+$/, ''); return f ? `${i}.${f}` : i; };

async function discoverV7Pools() {
  const raw = await call(V7_LENS, SEL.listPools);
  if (!raw || raw.length < 130) throw new Error('Shared Lens returned no pool list');
  const ws = words(raw);
  const len = Number(ws[1] ?? 0n);
  if (ws[0] !== 32n || ws.length !== len + 2) throw new Error('Invalid shared pool list');
  const out = [];
  for (let i = 0; i < len; i += 1) {
    const poolId = `0x${ws[2 + i].toString(16).padStart(64, '0')}`;
    const cfg = words(await call(V7_LENS, `${SEL.lensConfig}${poolId.slice(2)}`));
    const token0 = addr(cfg[0]).toLowerCase();
    const token1 = addr(cfg[1]).toLowerCase();
    if (token0 !== USDG) continue;
    const stock = KNOWN_STOCKS[token1] ?? token1.slice(0, 8);
    out.push({ pair: `${stock}/USDG (v7.1)`, stock, hook: V7_HOOK, poolId, stateView: CANONICAL_STATE_VIEW, poolManager: CANONICAL_POOL_MANAGER, v7: true });
  }
  return out;
}

async function readPool(p) {
  const sv = p.stateView ?? STATE_VIEW;
  const cfg = p.v7
    ? words(await call(V7_LENS, `${SEL.lensConfig}${p.poolId.slice(2)}`))
    : words(await call(p.hook, SEL.config));
  const token0 = addr(cfg[0]); const token1 = addr(cfg[1]);
  if (token0.toLowerCase() !== USDG) throw new Error(`${p.pair}: expected USDG as token0, got ${token0}`);
  const spacing = Number(signed(cfg[14]));
  const tradeCapUsdg = cfg[15];
  const [d0, d1] = await Promise.all([call(token0, SEL.decimals), call(token1, SEL.decimals)]).then((r) => r.map((x) => Number(BigInt(x))));
  const [sqrtP, tickWord] = words(await call(sv, `${SEL.slot0}${p.poolId.slice(2)}`));
  const tick = Number(signed(tickWord));
  const L = words(await call(sv, `${SEL.liquidity}${p.poolId.slice(2)}`))[0];
  // initialized ticks inside the window
  const lo = Math.floor((tick - WINDOW_TICKS) / spacing); const hi = Math.floor((tick + WINDOW_TICKS) / spacing);
  const ticks = [];
  for (let w = lo >> 8; w <= hi >> 8; w += 1) {
    const map = words(await call(sv, `${SEL.bitmap}${p.poolId.slice(2)}${word(BigInt(w))}`))[0];
    for (let bit = 0; bit < 256; bit += 1) {
      if (!((map >> BigInt(bit)) & 1n)) continue;
      const c = w * 256 + bit;
      if (c < lo || c > hi) continue;
      const net = signed(words(await call(sv, `${SEL.tick}${p.poolId.slice(2)}${word(BigInt(c * spacing))}`))[1]);
      ticks.push({ tick: c * spacing, net });
    }
  }
  const stockPerUsdg = (Number(sqrtP) / Number(Q96)) ** 2 * 10 ** (d0 - d1);
  const depth = {};
  for (const pct of [1, 5]) {
    const f = pct / 100;
    // stock price up by pct: sqrt price falls, USDG goes in
    const buy = walk({ s: sqrtP, L, tick, ticks, target: (sqrtP * 10n ** 18n) / isqrtScaled(1 + f), down: true });
    // stock price down by pct: sqrt price rises, stock goes in; value it in USDG at the current pool price
    const sell = walk({ s: sqrtP, L, tick, ticks, target: (sqrtP * 10n ** 18n) / isqrtScaled(1 - f), down: false });
    const sellUsdg = (sell.amount * Q96 * Q96) / (sqrtP * sqrtP);
    depth[`buy${pct}`] = { raw: buy.amount.toString(), usdg: fmt(buy.amount, d0), reachable: buy.reachable };
    depth[`sell${pct}`] = { raw: sellUsdg.toString(), usdg: fmt(sellUsdg, d0), reachable: sell.reachable };
  }
  return {
    pair: p.pair, poolId: p.poolId, hook: p.hook, stock: p.stock, token1, tickSpacing: spacing, tick, activeLiquidity: L.toString(),
    priceUsdgPerStock: stockPerUsdg > 0 ? Number((1 / stockPerUsdg).toPrecision(8)) : null,
    initializedTicksInWindow: ticks.length, perTradeCapUsdg: fmt(tradeCapUsdg, d0),
    ...(p.v7 ? { poolManager: p.poolManager, stateView: sv, stack: 'v7.1' } : {}),
    depth,
  };
}

async function build(blockNumber) {
  if (Number(await rpc('eth_chainId', [])) !== CHAIN_ID) throw new Error('Wrong chain');
  atBlock = `0x${blockNumber.toString(16)}`;
  const block = await rpc('eth_getBlockByNumber', [atBlock, false]);
  const v7Pools = await discoverV7Pools();
  const allPools = [...POOLS, ...v7Pools];
  const pools = [];
  for (const p of allPools) pools.push(await readPool(p));
  return {
    chainId: CHAIN_ID, block: blockNumber, time: new Date(Number(BigInt(block.timestamp)) * 1000).toISOString(),
    poolManager: POOL_MANAGER, stateView: STATE_VIEW,
    ...(v7Pools.length ? { canonicalPoolManager: CANONICAL_POOL_MANAGER, canonicalStateView: CANONICAL_STATE_VIEW } : {}),
    method: 'USDG needed to move the pool price by 1 and 5 percent, from the pool\'s initialized ticks and active liquidity at one block. Before fees. The selling side is the stock amount valued in USDG at the current pool price.',
    pools,
  };
}

const write = (file, value) => { mkdirSync(file.replace(/\/[^/]+$/, ''), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

if (process.argv.includes('--verify')) {
  const saved = JSON.parse(readFileSync(OUT, 'utf8'));
  const fresh = await build(saved.block);
  const same = JSON.stringify(fresh) === JSON.stringify(saved);
  console.log(same ? `OK: block ${saved.block} rebuilds to the committed depth.json` : 'MISMATCH: the committed depth.json does not rebuild');
  if (!same) { console.log(JSON.stringify(fresh.pools.map((p) => [p.pair, p.depth.buy1.usdg, p.depth.sell1.usdg]))); process.exit(1); }
} else {
  const head = arg('block') ? Number(arg('block')) : Number(BigInt(await rpc('eth_blockNumber', []))) - 3;
  const snap = await build(head);
  for (const p of snap.pools) console.log(`${p.pair.padEnd(10)} tick ${p.tick}  price ${p.priceUsdgPerStock}  L ${p.activeLiquidity}  buy1 ${p.depth.buy1.usdg} sell1 ${p.depth.sell1.usdg} buy5 ${p.depth.buy5.usdg}${p.depth.buy5.reachable ? '' : '*'} sell5 ${p.depth.sell5.usdg}${p.depth.sell5.reachable ? '' : '*'}  cap ${p.perTradeCapUsdg}`);
  if (process.argv.includes('--write')) {
    write(OUT, snap); write(COPY, snap);
    let history = []; try { history = JSON.parse(readFileSync(HISTORY, 'utf8')); } catch { /* first run */ }
    const day = snap.time.slice(0, 10);
    const row = { date: day, block: snap.block, pools: Object.fromEntries(snap.pools.map((p) => [p.pair, { buy1: p.depth.buy1.usdg, sell1: p.depth.sell1.usdg, buy5: p.depth.buy5.usdg, sell5: p.depth.sell5.usdg }])) };
    history = [...history.filter((r) => r.date !== day), row].sort((a, b) => a.date.localeCompare(b.date)).slice(-90);
    write(HISTORY, history); write(HISTORY_COPY, history);
    console.log(`written: ${OUT}, ${COPY}, ${HISTORY}`);
  }
}
