#!/usr/bin/env node
/**
 * BELL protocol revenue, counted from onchain events only. No keys, no dependencies: plain JSON-RPC over fetch, so a clean clone needs only Node 20+.
 *
 *   node scripts/revenue/verify-revenue.mjs                          rebuild at the committed end block and compare with evidence/revenue/proof.json
 *   node scripts/revenue/verify-revenue.mjs --write                  take a new snapshot near the current head and write proof.json
 *   node scripts/revenue/verify-revenue.mjs --write --end-block N    take a snapshot at block N
 *   --rpc <url> (or RPC_URL) uses another endpoint; the default is the public Robinhood Chain RPC.
 *
 * Counts: the pool service fee (a ServiceFeePaid event of a BellPoolFactory with the matching USDG transfer in the same transaction) and the Upstairs
 * block fee (a BlockPrint with feeUsdg and the matching transfer). Every other USDG transfer into a fee address is listed as unclassified and never
 * counted. Specialist slashes and burned BELL are reported apart: neither is protocol income. Swap fees go to LPs.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

// Event topics and call selectors (keccak256 of the signature shown).
const TOPIC = {
  serviceFee: '0x3622e6c53f74e4dada10e7f51dacbf786fa1e56ccab78eb656d5650431811afc', // ServiceFeePaid(address,address,uint128,address)
  poolCreated: '0xf77c85c0e4ded95080c651c6c1416de9759e5c0caa3bc16b784e7c4d780a8548', // PoolCreated(address,bytes32,bytes32,address,address)
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', // Transfer(address,address,uint256)
  blockPrint: '0x661c3c4a152908ad19b6cc04d6695fc55d64f1289ea2f22bdbf738d1d9110ab0', // BlockPrint(address,address,address,bool,uint256,uint256,uint256,uint8,uint256)
  slashed: '0xa10ccc9ece2e9ebea1c9758d4d27fc1312796038172a53f0b9fcaf69ac6cc20f', // Slashed(bytes32,address,uint64,uint256,uint256,bool)
};
const CALL = { serviceRecipient: '0x7f32dcfb', serviceFee: '0x8abdf5aa', feeRecipient: '0xebd09054' };
const OUT = 'evidence/revenue/proof.json';
const COPY = 'apps/web/components/revenue/revenue-proof.json';

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const write = process.argv.includes('--write');
const cfg = JSON.parse(readFileSync('config/revenue/config.json', 'utf8'));
const RPC = arg('rpc') ?? process.env.RPC_URL ?? cfg.publicRpc;
const low = (a) => a.toLowerCase();
const hex = (n) => `0x${n.toString(16)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const topicAddress = (a) => `0x${'0'.repeat(24)}${low(a).slice(2)}`;
const addressOf = (w) => `0x${w.slice(-40)}`;
const word = (data, i) => BigInt(`0x${data.slice(2 + i * 64, 66 + i * 64)}`);

// The public endpoint limits the request rate, so requests are paced: the gap grows when it refuses and shrinks again while it answers.
let gap = 250;
async function rpc(method, params) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await wait(gap);
      const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(45000) });
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      const body = await res.json();
      if (body.error) throw Object.assign(new Error(body.error.message), { retry: /too many requests|rate limit/i.test(body.error.message) });
      gap = Math.max(250, Math.floor(gap * 0.9));
      return body.result;
    } catch (e) {
      // A log query that is too wide is split by the caller; a refusal for rate or a network fault is retried with a growing pause.
      const transient = e.retry || /fetch failed|aborted|timeout/i.test(e.message);
      if ((method === 'eth_getLogs' && !transient) || attempt >= 40) throw e;
      if (e.retry) gap = Math.min(5000, Math.floor(gap * 1.6) + 200);
      await wait(Math.min(20000, 1000 * (attempt + 1)));
    }
  }
}

async function logsBetween(filter, from, to) {
  try {
    return await rpc('eth_getLogs', [{ ...filter, fromBlock: hex(from), toBlock: hex(to) }]);
  } catch (e) {
    if (to - from < 2000 || e.retry) throw e;
    const mid = Math.floor((from + to) / 2);
    return [...await logsBetween(filter, from, mid), ...await logsBetween(filter, mid + 1, to)];
  }
}
async function getLogs(filter, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 10_000_000) out.push(...await logsBetween(filter, a, Math.min(to, a + 9_999_999)));
  return out.sort((x, y) => parseInt(x.blockNumber, 16) - parseInt(y.blockNumber, 16) || parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16));
}

// The public endpoint allows a wide block range only for a query on one address; a list of addresses or no address is limited to a very narrow one.
// So lists are read one address at a time and merged back into chain order.
const chainOrder = (x, y) => parseInt(x.blockNumber, 16) - parseInt(y.blockNumber, 16) || parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16);
async function eachAddress(addresses, topics, from, to) {
  const out = [];
  for (const address of addresses) out.push(...await getLogs({ address, topics }, from, to));
  return out.sort(chainOrder);
}

const times = new Map();
async function timeOf(block) {
  if (!times.has(block)) times.set(block, parseInt((await rpc('eth_getBlockByNumber', [hex(block), false])).timestamp, 16));
  return new Date(times.get(block) * 1000).toISOString().replace('.000Z', 'Z');
}

/** Full precision, no rounding: raw integer to a decimal string. */
const units = (raw, decimals) => { const s = BigInt(raw).toString().padStart(decimals + 1, '0'); return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`; };
/** Two decimals, cut off and never rounded up. */
const two = (full) => full.slice(0, full.indexOf('.') + 3);
const sum = (rows, f = (r) => r.raw) => rows.reduce((n, r) => n + BigInt(f(r)), 0n);

async function build(endBlock) {
  const step = (name) => process.stderr.write(`reading ${name}\n`);
  if (parseInt(await rpc('eth_chainId', []), 16) !== cfg.chainId) throw new Error('wrong chain');
  const team = new Map(cfg.teamWallets.map((w) => [low(w.address), w.label]));
  const payer = (a) => ({ payer: low(a), payerTag: team.has(low(a)) ? 'team' : 'outside', payerLabel: team.get(low(a)) ?? null });
  const service = low(cfg.serviceRecipient);
  // No fee, pool or BELL transfer exists before this block: the first pool is at 104,263,457 and the first BELL transfer at 106,132,755.
  const from0 = cfg.scanFromBlock;
  const upstairs = cfg.upstairs;

  step('factories');
  const factories = [];
  for (const f of cfg.factories) {
    const recipient = addressOf(await rpc('eth_call', [{ to: f, data: CALL.serviceRecipient }, 'latest']));
    const fee = BigInt(await rpc('eth_call', [{ to: f, data: CALL.serviceFee }, 'latest']));
    if (recipient !== service) throw new Error(`factory ${f} pays ${recipient}, not the listed service address`);
    factories.push({ address: low(f), serviceFee: units(fee, 6), recipient });
  }
  const upRecipient = addressOf(await rpc('eth_call', [{ to: upstairs.contract, data: CALL.feeRecipient }, 'latest']));
  if (upRecipient !== low(upstairs.feeRecipient)) throw new Error(`Upstairs pays ${upRecipient}`);

  step('fee events, pools, Upstairs and transfers');
  const listed = new Set(cfg.factories.map(low));
  const feeEvents = await eachAddress(cfg.factories, [TOPIC.serviceFee], from0, endBlock);
  const created = await eachAddress(cfg.factories, [TOPIC.poolCreated], from0, endBlock);
  const prints = await getLogs({ address: upstairs.contract, topics: [TOPIC.blockPrint] }, upstairs.deployBlock, endBlock);
  const intoService = await getLogs({ address: cfg.usdg, topics: [TOPIC.transfer, null, topicAddress(service)] }, from0, endBlock);
  const intoUpstairs = await getLogs({ address: cfg.usdg, topics: [TOPIC.transfer, null, topicAddress(upRecipient)] }, upstairs.deployBlock, endBlock);

  const counted = [];
  const used = new Set();
  const key = (t) => `${t.transactionHash}:${t.logIndex}`;
  const take = (transfers, tx, raw) => {
    const t = transfers.find((x) => x.transactionHash === tx && !used.has(key(x)) && BigInt(x.data) === raw);
    if (t) used.add(key(t));
    return t;
  };
  for (const e of feeEvents) {
    const raw = word(e.data, 0);
    if (addressOf(e.topics[2]) !== low(cfg.usdg) || !take(intoService, e.transactionHash, raw)) throw new Error(`no USDG transfer behind the service fee in ${e.transactionHash}`);
    const block = parseInt(e.blockNumber, 16);
    counted.push({ source: 'pool-service-fee', tx: e.transactionHash, block, time: await timeOf(block), contract: low(e.address), to: service, raw: raw.toString(), usdg: units(raw, 6), ...payer(addressOf(e.topics[1])) });
  }
  for (const p of prints) {
    const raw = word(p.data, 5);
    if (raw === 0n) continue;
    if (!take(intoUpstairs, p.transactionHash, raw)) throw new Error(`no USDG transfer behind the block fee in ${p.transactionHash}`);
    const block = parseInt(p.blockNumber, 16);
    counted.push({ source: 'upstairs-block-fee', tx: p.transactionHash, block, time: await timeOf(block), contract: low(upstairs.contract), to: upRecipient, raw: raw.toString(), usdg: units(raw, 6), ...payer(addressOf(p.topics[3])) });
  }
  counted.sort((a, b) => a.block - b.block || a.tx.localeCompare(b.tx));

  // A factory missing from the list cannot go unnoticed: whatever it charged arrives at the service address, so every transfer left over there is opened.
  for (const x of intoService.filter((y) => !used.has(key(y)))) {
    const receipt = await rpc('eth_getTransactionReceipt', [x.transactionHash]);
    const hidden = receipt.logs.find((l) => l.topics[0] === TOPIC.serviceFee && !listed.has(low(l.address)));
    if (hidden) throw new Error(`a factory missing from the list pays the service address: ${hidden.address}`);
  }

  const unclassified = [];
  for (const [address, rows] of [[service, intoService], [upRecipient, intoUpstairs]]) {
    for (const t of rows) {
      if (used.has(key(t))) continue;
      const block = parseInt(t.blockNumber, 16);
      const from = addressOf(t.topics[1]);
      unclassified.push({ to: address, from, fromLabel: team.get(from) ?? null, tx: t.transactionHash, block, time: await timeOf(block), raw: BigInt(t.data).toString(), usdg: units(BigInt(t.data), 6) });
    }
  }

  step('pools and outgoing transfers');
  const feeTx = new Set(feeEvents.map((e) => e.transactionHash));
  const directory = new Set(cfg.directoryFactories.map(low));
  const pools = [];
  for (const p of created) {
    const block = parseInt(p.blockNumber, 16);
    pools.push({ poolId: p.topics[2], factory: low(p.address), creator: addressOf(p.topics[3]), tx: p.transactionHash, block, time: await timeOf(block), inDirectory: directory.has(low(p.address)), serviceFeePaid: feeTx.has(p.transactionHash) });
  }

  const sentOut = [];
  for (const t of await getLogs({ address: cfg.usdg, topics: [TOPIC.transfer, topicAddress(service)] }, from0, endBlock)) {
    const to = addressOf(t.topics[2]);
    const block = parseInt(t.blockNumber, 16);
    sentOut.push({ to, toLabel: team.get(to) ?? null, tx: t.transactionHash, block, time: await timeOf(block), raw: BigInt(t.data).toString(), usdg: units(BigInt(t.data), 6) });
  }

  step('slashes and burns');
  const slashes = [];
  for (const s of await eachAddress(cfg.specialistRegistries, [TOPIC.slashed], cfg.specialistFromBlock, endBlock)) {
    const block = parseInt(s.blockNumber, 16);
    slashes.push({ registry: low(s.address), tx: s.transactionHash, block, time: await timeOf(block), usdgRaw: word(s.data, 2).toString(), usdgToRewardPool: units(word(s.data, 2), 6), bellBurned: units(word(s.data, 1), 18) });
  }

  const registries = new Set(cfg.specialistRegistries.map(low));
  const burns = [];
  const zero = '0x0000000000000000000000000000000000000000';
  for (const sink of [zero, '0x000000000000000000000000000000000000dead']) {
    for (const x of await getLogs({ address: cfg.bell, topics: [TOPIC.transfer, null, topicAddress(sink)] }, from0, endBlock)) {
      const from = addressOf(x.topics[1]);
      if (from === zero) continue;
      const block = parseInt(x.blockNumber, 16);
      burns.push({ from, fromLabel: team.get(from) ?? (registries.has(from) ? 'Specialist registry (slash)' : null), to: sink, tx: x.transactionHash, block, time: await timeOf(block), raw: BigInt(x.data).toString(), bell: units(BigInt(x.data), 18) });
    }
  }
  burns.sort((a, b) => a.block - b.block || a.tx.localeCompare(b.tx));

  const bySource = (source) => {
    const rows = counted.filter((c) => c.source === source);
    const outside = rows.filter((c) => c.payerTag === 'outside');
    return { count: rows.length, usdg: units(sum(rows), 6), outsideCount: outside.length, outsideUsdg: units(sum(outside), 6) };
  };
  const pool = bySource('pool-service-fee');
  const block = bySource('upstairs-block-fee');
  const totals = {
    poolServiceFees: pool,
    upstairsBlockFees: block,
    revenueUsdg: units(sum(counted), 6),
    outsidePaidUsdg: units(sum(counted.filter((c) => c.payerTag === 'outside')), 6),
    teamPaidUsdg: units(sum(counted.filter((c) => c.payerTag === 'team')), 6),
    unclassifiedCount: unclassified.length,
    sentOutOfServiceAddressUsdg: units(sum(sentOut), 6),
    sentOutToTeamWalletsUsdg: units(sum(sentOut.filter((o) => o.toLabel)), 6),
    specialistRewardPoolUsdg: units(sum(slashes, (s) => s.usdgRaw), 6),
    bellBurned: units(sum(burns), 18),
  };
  const endTime = await timeOf(endBlock);
  const summary = [
    `Snapshot: block ${endBlock}, ${endTime.slice(0, 10)} ${endTime.slice(11, 19)} UTC`,
    `Pools created: ${pool.count} × 49 USDG = ${two(pool.usdg)} USDG (outside-paid: ${two(pool.outsideUsdg)})`,
    `Upstairs fees: ${two(block.usdg)} USDG from ${block.count} block${block.count === 1 ? '' : 's'} (outside-paid: ${two(block.outsideUsdg)})`,
    `Total protocol revenue: ${two(totals.revenueUsdg)} USDG (outside-paid: ${two(totals.outsidePaidUsdg)})`,
    `Unclassified transfers: ${unclassified.length}, not counted`,
    'Page: https://www.bellstocks.tech/revenue',
  ];
  return {
    chainId: cfg.chainId, explorer: cfg.explorer, usdg: low(cfg.usdg), endBlock, endTime,
    feeAddresses: [
      { address: service, role: 'Pool service fee', scannedFromBlock: from0 },
      { address: upRecipient, role: 'Upstairs block fee. Immutable fee recipient, which is also the deployer wallet', scannedFromBlock: upstairs.deployBlock },
    ],
    factories,
    upstairs: { contract: low(upstairs.contract), feeRecipient: upRecipient, blockPrints: prints.length, feeUsdgSum: units(prints.reduce((n, p) => n + word(p.data, 5), 0n), 6) },
    teamWallets: cfg.teamWallets.map((w) => ({ address: low(w.address), label: w.label })),
    totals, counted, unclassified, pools, sentOutOfServiceAddress: sentOut, specialistSlashes: slashes, burns, summary,
  };
}

const text = (p) => `${JSON.stringify(p, null, 2)}\n`;
const previous = existsSync(OUT) ? readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') : null;
if (!write && !previous) { console.error(`no ${OUT} yet: run with --write`); process.exit(2); }
let end = arg('end-block') ? Number(arg('end-block')) : null;
if (!end) end = write ? parseInt(await rpc('eth_blockNumber', []), 16) - 600 : JSON.parse(previous).endBlock;
const proof = await build(end);
console.log(proof.summary.join('\n'));
if (write) {
  mkdirSync('evidence/revenue', { recursive: true });
  mkdirSync('apps/web/components/revenue', { recursive: true });
  writeFileSync(OUT, text(proof));
  writeFileSync(COPY, text(proof));
  console.log(`\nwrote ${OUT}`);
} else if (text(proof) === previous) {
  console.log(`\nMATCH: ${OUT} was rebuilt exactly at block ${end}.`);
} else {
  console.error(`\nDIFFERENT: the chain at block ${end} does not rebuild ${OUT}.`);
  process.exit(1);
}
